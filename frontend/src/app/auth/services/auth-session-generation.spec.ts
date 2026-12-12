import { TestBed } from '@angular/core/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { of, Subject } from 'rxjs';

import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';
import { AuthStateService } from '../state/auth-state.service';

import type {
  AccessCredentialsResponse,
  OwnAccountResponse,
} from '../models/auth.models';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

function account(
  id = USER_A,
): OwnAccountResponse {
  return {
    id,
    fullName: 'Fixture User',
    username: 'fixture_user',
    email: 'fixture@example.invalid',
    emailVerified: true,
    createdAt: '2026-12-11T12:00:00.000Z',
    updatedAt: '2026-12-11T12:00:00.000Z',
  };
}

function credentials(
  id = USER_A,
  token = 'fixture.refresh.signature',
): AccessCredentialsResponse {
  return {
    userId: id,
    accessToken: token,
    tokenType: 'Bearer',
    expiresIn: 900,
  };
}

describe('AuthSessionService generation security', () => {
  let service: AuthSessionService;
  let state: AuthStateService;

  let api: {
    refresh: ReturnType<typeof vi.fn>;
    me: ReturnType<typeof vi.fn>;
  };

  function establish(
    id = USER_A,
    token = 'fixture.original.signature',
    receivedAt = Date.now(),
  ): void {
    const generation = state.beginAuthentication();

    expect(
      state.establishSession(
        generation,
        credentials(id, token),
        account(id),
        receivedAt,
      ),
    ).toBe(true);
  }

  function afterRefreshCommit(
    action: () => void,
  ): void {
    const original =
      state.replaceCredentials.bind(state);

    vi.spyOn(
      state,
      'replaceCredentials',
    ).mockImplementation(
      (generation, response, receivedAt) => {
        const committed = original(
          generation,
          response,
          receivedAt,
        );

        if (committed) {
          queueMicrotask(action);
        }

        return committed;
      },
    );
  }

  function afterRestorationCommit(
    action: () => void,
  ): void {
    const original =
      state.establishSession.bind(state);

    vi.spyOn(
      state,
      'establishSession',
    ).mockImplementation(
      (
        generation,
        response,
        ownAccount,
        receivedAt,
      ) => {
        const committed = original(
          generation,
          response,
          ownAccount,
          receivedAt,
        );

        if (committed) {
          queueMicrotask(action);
        }

        return committed;
      },
    );
  }

  beforeEach(() => {
    api = {
      refresh: vi.fn(),
      me: vi.fn(),
    };

    api.refresh.mockReturnValue(
      of(credentials()),
    );

    api.me.mockReturnValue(
      of(account()),
    );

    TestBed.configureTestingModule({
      providers: [
        AuthSessionService,
        AuthStateService,
        {
          provide: AuthApiService,
          useValue: {
            ...api,
            refreshBound: api.refresh,
          },
        },
      ],
    });

    service = TestBed.inject(
      AuthSessionService,
    );

    state = TestBed.inject(
      AuthStateService,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('returns credentials from successful restoration', async () => {
    expect(
      await service.getValidAccessToken(),
    ).toBe('fixture.refresh.signature');

    expect(state.status()).toBe(
      'AUTHENTICATED',
    );

    expect(api.refresh).toHaveBeenCalledTimes(1);
    expect(api.me).toHaveBeenCalledTimes(1);
  });

  it('returns credentials from successful active refresh', async () => {
    establish();

    const operation = service.refreshSession();

    const token = service.getValidAccessToken();

    expect(await operation).toEqual({
      kind: 'AUTHENTICATED',
    });

    expect(await token).toBe(
      'fixture.refresh.signature',
    );

    expect(api.refresh).toHaveBeenCalledTimes(1);
  });

  it('rejects token retrieval after restoration followed by logout', async () => {
    afterRestorationCommit(() => {
      state.clearSession();
    });

    expect(
      await service.getValidAccessToken(),
    ).toBeNull();

    expect(state.status()).toBe('ANONYMOUS');
    expect(state.getAccessToken()).toBeNull();
  });

  it('rejects token retrieval after refresh followed by logout', async () => {
    establish();

    afterRefreshCommit(() => {
      state.clearSession();
    });

    const operation = service.refreshSession();
    const token = service.getValidAccessToken();

    await operation;

    expect(await token).toBeNull();
    expect(state.status()).toBe('ANONYMOUS');
  });

  it('never returns another account token after successful refresh', async () => {
    establish();

    afterRefreshCommit(() => {
      establish(
        USER_B,
        'fixture.other.signature',
      );
    });

    const operation = service.refreshSession();
    const token = service.getValidAccessToken();

    await operation;

    expect(await token).toBeNull();

    expect(state.account()?.id).toBe(USER_B);

    expect(state.getAccessToken()).toBe(
      'fixture.other.signature',
    );

    expect(api.refresh).toHaveBeenCalledTimes(1);
  });

  it('rejects a newer session token even for the same account', async () => {
    establish();

    afterRefreshCommit(() => {
      establish(
        USER_A,
        'fixture.newsession.signature',
      );
    });

    const operation = service.refreshSession();
    const token = service.getValidAccessToken();

    await operation;

    expect(await token).toBeNull();

    expect(state.account()?.id).toBe(USER_A);

    expect(state.getAccessToken()).toBe(
      'fixture.newsession.signature',
    );
  });

  it('rejects every concurrent caller after account replacement', async () => {
    establish();

    afterRefreshCommit(() => {
      establish(
        USER_B,
        'fixture.replacement.signature',
      );
    });

    const operation = service.refreshSession();

    const callers = Array.from(
      { length: 20 },
      () => service.getValidAccessToken(),
    );

    await operation;

    expect(
      await Promise.all(callers),
    ).toEqual(Array(20).fill(null));

    expect(api.refresh).toHaveBeenCalledTimes(1);

    expect(state.account()?.id).toBe(USER_B);

    expect(state.getAccessToken()).toBe(
      'fixture.replacement.signature',
    );
  });

  it('rejects retrieval after an additional account update', async () => {
    establish();

    afterRefreshCommit(() => {
      const generation = state.getGeneration();

      expect(
        state.updateAccount(
          generation,
          {
            ...account(),
            fullName: 'Updated Fixture User',
          },
        ),
      ).toBe(true);
    });

    const operation = service.refreshSession();
    const token = service.getValidAccessToken();

    await operation;

    expect(await token).toBeNull();

    expect(state.account()?.fullName).toBe(
      'Updated Fixture User',
    );

    expect(state.getAccessToken()).toBe(
      'fixture.refresh.signature',
    );
  });

  it('rejects an obsolete operation before joining it', async () => {
    establish();

    const response =
      new Subject<AccessCredentialsResponse>();

    api.refresh.mockReturnValue(response);

    const operation = service.refreshSession();

    await Promise.resolve();

    establish(
      USER_B,
      'fixture.replacement.signature',
    );

    expect(
      await service.getValidAccessToken(),
    ).toBeNull();

    response.next(credentials());
    response.complete();

    expect(await operation).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(state.account()?.id).toBe(USER_B);

    expect(api.refresh).toHaveBeenCalledTimes(1);
  });

  it('permits a fresh token request after superseded retrieval finishes', async () => {
    establish();

    afterRefreshCommit(() => {
      establish(
        USER_B,
        'fixture.current.signature',
      );
    });

    const operation = service.refreshSession();
    const obsolete = service.getValidAccessToken();

    await operation;

    expect(await obsolete).toBeNull();

    expect(
      await service.getValidAccessToken(),
    ).toBe('fixture.current.signature');

    expect(api.refresh).toHaveBeenCalledTimes(1);
  });
});
