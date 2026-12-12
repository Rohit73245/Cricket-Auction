import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { of, Subject, throwError } from 'rxjs';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';
import { AuthStateService } from '../state/auth-state.service';

import type {
  AccessCredentialsResponse,
  OwnAccountResponse,
} from '../models/auth.models';

const NOW = Date.parse('2026-12-11T12:00:00.000Z');

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';

function credentials(
  userId = USER_ID,
  accessToken = 'fixture.header.signature',
): AccessCredentialsResponse {
  return {
    userId,
    accessToken,
    tokenType: 'Bearer',
    expiresIn: 900,
  };
}

function account(
  id = USER_ID,
): OwnAccountResponse {
  return {
    id,
    fullName: 'Fixture User',
    username: 'fixture_user',
    email: 'fixture@example.invalid',
    emailVerified: false,
    createdAt: '2026-12-11T12:00:00.000Z',
    updatedAt: '2026-12-11T12:00:00.000Z',
  };
}

describe('Authentication session lifecycle security', () => {
  let state: AuthStateService;
  let session: AuthSessionService;

  const api = {
    refresh: vi.fn(),
    me: vi.fn(),
  };

  function establish(
    userId = USER_ID,
  ): number {
    const generation = state.beginAuthentication();

    expect(
      state.establishSession(
        generation,
        credentials(userId),
        account(userId),
        NOW,
      ),
    ).toBe(true);

    const lifecycle = state.getSessionLifecycleId();

    expect(lifecycle).not.toBeNull();

    return lifecycle!;
  }

  function updateAccount(): void {
    const current = state.account();

    expect(current).not.toBeNull();

    expect(
      state.updateAccount(
        state.getGeneration(),
        {
          ...current!,
          fullName: 'Updated Fixture User',
          emailVerified: true,
        },
      ),
    ).toBe(true);
  }

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);

    api.refresh.mockReset();
    api.me.mockReset();

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthApiService,
          useValue: {
            ...api,
            refreshBound: api.refresh,
          },
        },
      ],
    });

    state = TestBed.inject(AuthStateService);
    session = TestBed.inject(AuthSessionService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  describe('Lifecycle identity', () => {
    it('has no lifecycle before initialization', () => {
      expect(state.getSessionLifecycleId()).toBeNull();
    });

    it('has no lifecycle during restoration', () => {
      state.beginRestoration();

      expect(state.getSessionLifecycleId()).toBeNull();
    });

    it('has no lifecycle before authentication succeeds', () => {
      state.beginAuthentication();

      expect(state.getSessionLifecycleId()).toBeNull();
    });

    it('assigns the establishment generation as lifecycle', () => {
      const lifecycle = establish();

      expect(lifecycle).toBe(state.getGeneration());
    });

    it('preserves lifecycle across account updates', () => {
      const lifecycle = establish();
      const generation = state.getGeneration();

      updateAccount();

      expect(state.getGeneration()).toBeGreaterThan(
        generation,
      );

      expect(state.getSessionLifecycleId()).toBe(lifecycle);
    });

    it('preserves lifecycle across credential replacement', () => {
      const lifecycle = establish();
      const generation = state.getGeneration();

      expect(
        state.replaceCredentials(
          generation,
          credentials(
            USER_ID,
            'replacement.header.signature',
          ),
          NOW,
        ),
      ).toBe(true);

      expect(state.getGeneration()).toBeGreaterThan(
        generation,
      );

      expect(state.getSessionLifecycleId()).toBe(lifecycle);
    });

    it('preserves lifecycle across repeated account updates', () => {
      const lifecycle = establish();

      for (let index = 0; index < 10; index++) {
        updateAccount();
      }

      expect(state.getSessionLifecycleId()).toBe(lifecycle);
    });

    it('invalidates lifecycle when session is cleared', () => {
      establish();

      state.clearSession();

      expect(state.getSessionLifecycleId()).toBeNull();
    });

    it('invalidates lifecycle when authentication begins', () => {
      establish();

      state.beginAuthentication();

      expect(state.getSessionLifecycleId()).toBeNull();
    });

    it('invalidates lifecycle when finishing anonymously', () => {
      establish();

      expect(
        state.finishAsAnonymous(state.getGeneration()),
      ).toBe(true);

      expect(state.getSessionLifecycleId()).toBeNull();
    });

    it('assigns a different lifecycle for the same account', () => {
      const first = establish();
      const second = establish();

      expect(second).toBeGreaterThan(first);
    });

    it('assigns a different lifecycle for another account', () => {
      const first = establish();
      const second = establish(OTHER_USER_ID);

      expect(second).toBeGreaterThan(first);
    });

    it('does not change lifecycle after stale account updates', () => {
      const lifecycle = establish();
      const stale = state.getGeneration();

      updateAccount();

      expect(
        state.updateAccount(stale, account()),
      ).toBe(false);

      expect(state.getSessionLifecycleId()).toBe(lifecycle);
    });

    it('does not change lifecycle after stale credentials', () => {
      const lifecycle = establish();
      const stale = state.getGeneration();

      updateAccount();

      expect(
        state.replaceCredentials(
          stale,
          credentials(),
          NOW,
        ),
      ).toBe(false);

      expect(state.getSessionLifecycleId()).toBe(lifecycle);
    });
  });

  describe('Refresh recovery barrier', () => {
    it.each([
      [0, 'UNAVAILABLE'],
      [409, 'CONFLICT'],
      [429, 'RATE_LIMITED'],
      [503, 'UNAVAILABLE'],
    ])(
      'preserves HTTP %s barrier after account update',
      async (status, expectedKind) => {
        const lifecycle = establish();

        api.refresh.mockReturnValue(
          throwError(
            () => new HttpErrorResponse({
              status: Number(status),
            }),
          ),
        );

        const first = await session.refreshSession();

        expect(first.kind).toBe(expectedKind);

        updateAccount();

        expect(state.getSessionLifecycleId()).toBe(
          lifecycle,
        );

        const second = await session.refreshSession();

        expect(second.kind).toBe(expectedKind);
        expect(api.refresh).toHaveBeenCalledTimes(1);
      },
    );

    it('preserves barrier across repeated account updates', async () => {
      establish();

      api.refresh.mockReturnValue(
        throwError(
          () => new HttpErrorResponse({ status: 503 }),
        ),
      );

      expect(
        (await session.refreshSession()).kind,
      ).toBe('UNAVAILABLE');

      for (let index = 0; index < 10; index++) {
        updateAccount();

        expect(
          (await session.refreshSession()).kind,
        ).toBe('UNAVAILABLE');
      }

      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it('prevents expired-token access from bypassing barrier', async () => {
      establish();

      api.refresh.mockReturnValue(
        throwError(
          () => new HttpErrorResponse({ status: 503 }),
        ),
      );

      await session.refreshSession();

      updateAccount();

      vi.mocked(Date.now).mockReturnValue(
        NOW + 900_000,
      );

      expect(
        await session.getValidAccessToken(),
      ).toBeNull();

      expect(
        await session.getValidAccessToken(),
      ).toBeNull();

      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it('allows refresh after a genuinely new session', async () => {
      const first = establish();

      api.refresh.mockReturnValueOnce(
        throwError(
          () => new HttpErrorResponse({ status: 503 }),
        ),
      );

      await session.refreshSession();

      const second = establish();

      expect(second).not.toBe(first);

      api.refresh.mockReturnValueOnce(
        of(
          credentials(
            USER_ID,
            'new.header.signature',
          ),
        ),
      );

      expect(
        (await session.refreshSession()).kind,
      ).toBe('AUTHENTICATED');

      expect(api.refresh).toHaveBeenCalledTimes(2);
      expect(state.getSessionLifecycleId()).toBe(second);
    });

    it('does not transfer old barrier to another account', async () => {
      establish();

      api.refresh.mockReturnValueOnce(
        throwError(
          () => new HttpErrorResponse({ status: 409 }),
        ),
      );

      await session.refreshSession();

      establish(OTHER_USER_ID);

      api.refresh.mockReturnValueOnce(
        of(credentials(OTHER_USER_ID)),
      );

      expect(
        (await session.refreshSession()).kind,
      ).toBe('AUTHENTICATED');

      expect(state.account()?.id).toBe(OTHER_USER_ID);
      expect(api.refresh).toHaveBeenCalledTimes(2);
    });
  });

  describe('Superseded refresh isolation', () => {
    it('blocks further refresh after superseded success', async () => {
      const lifecycle = establish();

      const response =
        new Subject<AccessCredentialsResponse>();

      api.refresh.mockReturnValue(response);

      const pending = session.refreshSession();

      await Promise.resolve();

      expect(api.refresh).toHaveBeenCalledTimes(1);

      updateAccount();

      response.next(
        credentials(
          USER_ID,
          'superseded.header.signature',
        ),
      );

      response.complete();

      expect((await pending).kind).toBe('SUPERSEDED');

      expect(state.getSessionLifecycleId()).toBe(
        lifecycle,
      );

      expect(state.getAccessToken()).toBe(
        'fixture.header.signature',
      );

      expect(
        (await session.refreshSession()).kind,
      ).toBe('UNAVAILABLE');

      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it.each([0, 401, 409, 429, 503])(
      'blocks further refresh after superseded HTTP %s',
      async (status) => {
        const lifecycle = establish();

        const response =
          new Subject<AccessCredentialsResponse>();

        api.refresh.mockReturnValue(response);

        const pending = session.refreshSession();

        await Promise.resolve();

        expect(api.refresh).toHaveBeenCalledTimes(1);

        updateAccount();

        response.error(
          new HttpErrorResponse({ status }),
        );

        expect((await pending).kind).toBe('SUPERSEDED');

        expect(state.getSessionLifecycleId()).toBe(
          lifecycle,
        );

        expect(
          (await session.refreshSession()).kind,
        ).toBe('UNAVAILABLE');

        expect(api.refresh).toHaveBeenCalledTimes(1);
      },
    );

    it('does not block a new lifecycle after old success', async () => {
      establish();

      const response =
        new Subject<AccessCredentialsResponse>();

      api.refresh.mockReturnValueOnce(response);

      const pending = session.refreshSession();

      await Promise.resolve();

      expect(api.refresh).toHaveBeenCalledTimes(1);

      const lifecycle = establish(OTHER_USER_ID);

      response.next(credentials());
      response.complete();

      expect((await pending).kind).toBe('SUPERSEDED');

      api.refresh.mockReturnValueOnce(
        of(credentials(OTHER_USER_ID)),
      );

      expect(
        (await session.refreshSession()).kind,
      ).toBe('AUTHENTICATED');

      expect(state.getSessionLifecycleId()).toBe(
        lifecycle,
      );

      expect(state.account()?.id).toBe(OTHER_USER_ID);
      expect(api.refresh).toHaveBeenCalledTimes(2);
    });

    it('does not block a new lifecycle after old failure', async () => {
      establish();

      const response =
        new Subject<AccessCredentialsResponse>();

      api.refresh.mockReturnValueOnce(response);

      const pending = session.refreshSession();

      await Promise.resolve();

      expect(api.refresh).toHaveBeenCalledTimes(1);

      const lifecycle = establish();

      response.error(
        new HttpErrorResponse({ status: 503 }),
      );

      expect((await pending).kind).toBe('SUPERSEDED');

      api.refresh.mockReturnValueOnce(
        of(credentials()),
      );

      expect(
        (await session.refreshSession()).kind,
      ).toBe('AUTHENTICATED');

      expect(state.getSessionLifecycleId()).toBe(
        lifecycle,
      );

      expect(api.refresh).toHaveBeenCalledTimes(2);
    });

    it('does not recreate a cleared session', async () => {
      establish();

      const response =
        new Subject<AccessCredentialsResponse>();

      api.refresh.mockReturnValue(response);

      const pending = session.refreshSession();

      await Promise.resolve();

      expect(api.refresh).toHaveBeenCalledTimes(1);

      state.clearSession();

      response.next(credentials());
      response.complete();

      expect((await pending).kind).toBe('SUPERSEDED');
      expect(state.getSessionLifecycleId()).toBeNull();
      expect(state.getAccessToken()).toBeNull();

      expect(
        (await session.refreshSession()).kind,
      ).toBe('ANONYMOUS');

      expect(api.refresh).toHaveBeenCalledTimes(1);
    });
  });

  describe('Successful session operations', () => {
    it('assigns lifecycle during successful restoration', async () => {
      api.refresh.mockReturnValue(of(credentials()));
      api.me.mockReturnValue(of(account()));

      expect(
        (await session.restoreSession()).kind,
      ).toBe('AUTHENTICATED');

      expect(state.getSessionLifecycleId()).not.toBeNull();

      expect(state.getSessionLifecycleId()).toBe(
        state.getGeneration(),
      );
    });

    it('preserves lifecycle across successful refreshes', async () => {
      const lifecycle = establish();

      api.refresh.mockReturnValue(of(credentials()));

      for (let index = 0; index < 5; index++) {
        expect(
          (await session.refreshSession()).kind,
        ).toBe('AUTHENTICATED');

        expect(state.getSessionLifecycleId()).toBe(
          lifecycle,
        );
      }

      expect(api.refresh).toHaveBeenCalledTimes(5);
    });

    it('does not activate barrier after ordinary account update', async () => {
      const lifecycle = establish();

      updateAccount();

      api.refresh.mockReturnValue(of(credentials()));

      expect(
        (await session.refreshSession()).kind,
      ).toBe('AUTHENTICATED');

      expect(state.getSessionLifecycleId()).toBe(
        lifecycle,
      );

      expect(api.refresh).toHaveBeenCalledTimes(1);
    });
  });
});
