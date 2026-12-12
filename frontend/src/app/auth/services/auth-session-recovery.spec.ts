import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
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

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const ACCOUNT: OwnAccountResponse = {
  id: USER_ID,
  fullName: 'Fixture User',
  username: 'fixture_user',
  email: 'fixture@example.invalid',
  emailVerified: true,
  createdAt: '2026-12-11T12:00:00.000Z',
  updatedAt: '2026-12-11T12:00:00.000Z',
};

const CREDENTIALS: AccessCredentialsResponse = {
  userId: USER_ID,
  accessToken: 'fixture.header.signature',
  tokenType: 'Bearer',
  expiresIn: 900,
};

const REFRESHED: AccessCredentialsResponse = {
  ...CREDENTIALS,
  accessToken: 'refreshed.header.signature',
};

const FAILURES = [
  [0, 'UNAVAILABLE'],
  [400, 'UNAVAILABLE'],
  [403, 'UNAVAILABLE'],
  [404, 'UNAVAILABLE'],
  [409, 'CONFLICT'],
  [429, 'RATE_LIMITED'],
  [500, 'UNAVAILABLE'],
  [502, 'UNAVAILABLE'],
  [503, 'UNAVAILABLE'],
  [504, 'UNAVAILABLE'],
] as const;

describe('AuthSessionService refresh recovery barrier', () => {
  let state: AuthStateService;
  let session: AuthSessionService;
  let refresh: ReturnType<typeof vi.fn>;
  let me: ReturnType<typeof vi.fn>;

  function establish(
    credentials = CREDENTIALS,
  ): void {
    const generation = state.beginAuthentication();

    expect(
      state.establishSession(
        generation,
        credentials,
        ACCOUNT,
        Date.now(),
      ),
    ).toBe(true);
  }

  function failWith(status: number): void {
    refresh.mockReturnValue(
      throwError(
        () => new HttpErrorResponse({ status }),
      ),
    );
  }

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);

    refresh = vi.fn();
    me = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        AuthStateService,
        AuthSessionService,
        {
          provide: AuthApiService,
          useValue: {
            refresh,
            refreshBound: refresh,
            me,
          },
        },
      ],
    });

    state = TestBed.inject(AuthStateService);
    session = TestBed.inject(AuthSessionService);

    establish();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it.each(FAILURES)(
    'blocks repeated refresh after HTTP %s',
    async (status, kind) => {
      failWith(status);

      const generation = state.getGeneration();

      expect(
        await session.refreshSession(),
      ).toEqual({ kind });

      refresh.mockReturnValue(of(REFRESHED));

      for (let index = 0; index < 10; index++) {
        expect(
          await session.refreshSession(),
        ).toEqual({ kind });
      }

      expect(refresh).toHaveBeenCalledTimes(1);
      expect(me).not.toHaveBeenCalled();
      expect(state.getGeneration()).toBe(generation);
      expect(state.isAuthenticated()).toBe(true);
      expect(session.isOperationPending()).toBe(false);
    },
  );

  it.each(FAILURES)(
    'preserves original valid token after HTTP %s',
    async (status, kind) => {
      failWith(status);

      const expiry = state.getAccessTokenExpiresAt();

      expect(
        await session.refreshSession(),
      ).toEqual({ kind });

      expect(
        await session.getValidAccessToken(),
      ).toBe(CREDENTIALS.accessToken);

      expect(state.getAccessTokenExpiresAt()).toBe(expiry);
      expect(refresh).toHaveBeenCalledTimes(1);
    },
  );

  it.each(FAILURES)(
    'does not refresh again after token expiry and HTTP %s',
    async (status, kind) => {
      failWith(status);

      expect(
        await session.refreshSession(),
      ).toEqual({ kind });

      vi.mocked(Date.now).mockReturnValue(
        NOW + 900_000,
      );

      for (let index = 0; index < 10; index++) {
        expect(
          await session.getValidAccessToken(),
        ).toBeNull();
      }

      expect(refresh).toHaveBeenCalledTimes(1);
      expect(state.getAccessToken()).toBeNull();

      expect(
        state.getAccessTokenExpiresAt(),
      ).toBe(NOW + 900_000);
    },
  );

  it.each([0, 409, 429, 503])(
    'blocks concurrent callers after HTTP %s',
    async (status) => {
      failWith(status);

      const first = await session.refreshSession();

      const results = await Promise.all(
        Array.from(
          { length: 50 },
          () => session.refreshSession(),
        ),
      );

      for (const result of results) {
        expect(result).toEqual(first);
      }

      expect(refresh).toHaveBeenCalledTimes(1);
      expect(session.isOperationPending()).toBe(false);
    },
  );

  it('shares one pending refresh and blocks later retries', async () => {
    const response =
      new Subject<AccessCredentialsResponse>();

    refresh.mockReturnValue(response);

    const callers = Array.from(
      { length: 25 },
      () => session.refreshSession(),
    );

    await Promise.resolve();

    expect(refresh).toHaveBeenCalledTimes(1);

    response.error(
      new HttpErrorResponse({ status: 503 }),
    );

    const results = await Promise.all(callers);

    for (const result of results) {
      expect(result).toEqual({
        kind: 'UNAVAILABLE',
      });
    }

    expect(
      await session.refreshSession(),
    ).toEqual({ kind: 'UNAVAILABLE' });

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it.each([0, 409, 429, 503])(
    'allows refresh after establishing a new session following HTTP %s',
    async (status) => {
      failWith(status);

      await session.refreshSession();

      state.clearSession();
      establish();

      refresh.mockReturnValue(of(REFRESHED));

      expect(
        await session.refreshSession(),
      ).toEqual({ kind: 'AUTHENTICATED' });

      expect(refresh).toHaveBeenCalledTimes(2);

      expect(
        state.getAccessToken(),
      ).toBe(REFRESHED.accessToken);
    },
  );

  it('does not prevent consecutive successful refresh operations', async () => {
    refresh.mockReturnValue(of(REFRESHED));

    expect(
      await session.refreshSession(),
    ).toEqual({ kind: 'AUTHENTICATED' });

    expect(
      await session.refreshSession(),
    ).toEqual({ kind: 'AUTHENTICATED' });

    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('clears authentication after HTTP 401', async () => {
    failWith(401);

    expect(
      await session.refreshSession(),
    ).toEqual({ kind: 'ANONYMOUS' });

    expect(state.isAuthenticated()).toBe(false);

    expect(
      await session.getValidAccessToken(),
    ).toBeNull();

    expect(
      await session.refreshSession(),
    ).toEqual({ kind: 'ANONYMOUS' });

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('clears authentication after malformed credentials', async () => {
    refresh.mockReturnValue(of(null));

    expect(
      await session.refreshSession(),
    ).toEqual({ kind: 'INVALID_RESPONSE' });

    expect(state.isAuthenticated()).toBe(false);

    expect(
      await session.getValidAccessToken(),
    ).toBeNull();

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('blocks repeated refresh after an unexpected exception', async () => {
    refresh.mockImplementation(() => {
      throw new Error('Synthetic transport failure');
    });

    const first = await session.refreshSession();

    expect(first).toEqual({ kind: 'UNAVAILABLE' });

    expect(
      await session.refreshSession(),
    ).toEqual(first);

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(Object.isFrozen(first)).toBe(true);
  });

  it('does not retain a blocked refresh as a pending operation', async () => {
    failWith(503);

    await session.refreshSession();
    await session.waitForIdle();

    expect(session.isOperationPending()).toBe(false);

    await session.refreshSession();
    await session.waitForIdle();

    expect(session.isOperationPending()).toBe(false);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
