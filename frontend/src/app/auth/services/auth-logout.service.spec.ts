import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  EMPTY,
  of,
  Subject,
  throwError,
} from 'rxjs';

import { AuthApiService } from './auth-api.service';
import { AuthLogoutService } from './auth-logout.service';
import { AuthSessionService } from './auth-session.service';
import { AuthStateService } from '../state/auth-state.service';

import {
  AuthResponseValidationError,
} from '../models/auth-response.validation';

import type {
  AccessCredentialsResponse,
  OwnAccountResponse,
} from '../models/auth.models';

const NOW = Date.parse('2026-12-11T12:00:00.000Z');

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const OTHER_ID =
  '22222222-2222-4222-8222-222222222222';

const ACCOUNT: OwnAccountResponse = {
  id: USER_ID,
  fullName: 'Fixture User',
  username: 'fixture_user',
  email: 'fixture@example.invalid',
  emailVerified: false,
  createdAt: new Date(NOW).toISOString(),
  updatedAt: new Date(NOW).toISOString(),
};

const CREDENTIALS: AccessCredentialsResponse = {
  userId: USER_ID,
  accessToken: 'fixture.header.signature',
  tokenType: 'Bearer',
  expiresIn: 900,
};

describe('AuthLogoutService', () => {
  let service: AuthLogoutService;
  let state: AuthStateService;
  let session: AuthSessionService;

  const api = {
    logout: vi.fn(),
    refresh: vi.fn(),
    me: vi.fn(),
  };

  function initializeAnonymous(): void {
    const generation = state.beginRestoration();

    expect(generation).not.toBeNull();

    if (generation === null) {
      throw new Error('Fixture initialization failed');
    }

    expect(
      state.finishAsAnonymous(generation),
    ).toBe(true);
  }

  function authenticate(
    credentials = CREDENTIALS,
    account = ACCOUNT,
    receivedAt = NOW,
  ): void {
    const generation = state.beginAuthentication();

    expect(
      state.establishSession(
        generation,
        credentials,
        account,
        receivedAt,
      ),
    ).toBe(true);
  }

  function httpFailure(status: number): HttpErrorResponse {
    return new HttpErrorResponse({
      status,
      error: {
        message: 'Synthetic private detail',
      },
    });
  }

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);

    api.logout.mockReset();
    api.refresh.mockReset();
    api.me.mockReset();

    api.logout.mockReturnValue(of(undefined));
    api.refresh.mockReturnValue(of(CREDENTIALS));
    api.me.mockReturnValue(of(ACCOUNT));

    TestBed.configureTestingModule({
      providers: [
        AuthLogoutService,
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

    service = TestBed.inject(AuthLogoutService);
    state = TestBed.inject(AuthStateService);
    session = TestBed.inject(AuthSessionService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  describe('Initialization and successful logout', () => {
    it('rejects logout before initialization', async () => {
      expect(await service.logout()).toEqual({
        kind: 'NOT_INITIALIZED',
      });

      expect(api.logout).not.toHaveBeenCalled();
      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('does not send logout when already anonymous', async () => {
      initializeAnonymous();

      const generation = state.getGeneration();

      expect(await service.logout()).toEqual({
        kind: 'ALREADY_ANONYMOUS',
      });

      expect(state.getGeneration()).toBe(generation);
      expect(api.logout).not.toHaveBeenCalled();
      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('revokes using exactly the current access token', async () => {
      authenticate();

      expect(await service.logout()).toEqual({
        kind: 'LOGGED_OUT',
      });

      expect(
        api.logout,
      ).toHaveBeenCalledExactlyOnceWith(
        CREDENTIALS.accessToken,
      );

      expect(api.refresh).not.toHaveBeenCalled();
      expect(api.me).not.toHaveBeenCalled();
    });

    it('clears authentication after confirmed revocation', async () => {
      authenticate();

      const generation = state.getGeneration();

      await service.logout();

      expect(state.status()).toBe('ANONYMOUS');
      expect(state.account()).toBeNull();
      expect(state.getAccessToken()).toBeNull();
      expect(state.getSessionLifecycleId()).toBeNull();

      expect(state.getGeneration()).toBe(generation + 1);
    });

    it('returns an immutable result without credentials', async () => {
      authenticate();

      const result = await service.logout();

      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.keys(result)).toEqual(['kind']);
    });

    it('does not repeat logout after confirmed revocation', async () => {
      authenticate();

      await service.logout();

      expect(await service.logout()).toEqual({
        kind: 'ALREADY_ANONYMOUS',
      });

      expect(api.logout).toHaveBeenCalledTimes(1);
    });
  });

  describe('Expired access credentials', () => {
    it.each([0, 1, 1000, 60000])(
      'revokes using retained credentials expired by %i milliseconds',
      async (offset) => {
        authenticate();

        vi.mocked(Date.now).mockReturnValue(
          NOW + CREDENTIALS.expiresIn * 1000 + offset,
        );

        const generation = state.getGeneration();

        expect(state.getAccessToken()).toBeNull();

        expect(await service.logout()).toEqual({
          kind: 'LOGGED_OUT',
        });

        expect(api.logout)
          .toHaveBeenCalledExactlyOnceWith(
            CREDENTIALS.accessToken,
          );

        expect(api.refresh).not.toHaveBeenCalled();

        expect(state.getGeneration())
          .toBeGreaterThan(generation);

        expect(state.status()).toBe('ANONYMOUS');
        expect(state.getAccessToken()).toBeNull();
        expect(state.getAccessTokenForLogout()).toBeNull();

        expect(
          session.isExclusiveOperationPending(),
        ).toBe(false);
      },
    );

    it('accepts credentials immediately before local expiry', async () => {
      authenticate();

      vi.mocked(Date.now).mockReturnValue(
        NOW + CREDENTIALS.expiresIn * 1000 - 1,
      );

      expect(await service.logout()).toEqual({
        kind: 'LOGGED_OUT',
      });

      expect(api.logout).toHaveBeenCalledTimes(1);
    });
  });

  describe('Unconfirmed revocation', () => {
    it.each([0, 400, 401, 403, 404, 409, 429, 500, 503])(
      'does not report successful logout after HTTP %i',
      async (status) => {
        authenticate();

        const generation = state.getGeneration();
        const lifecycle = state.getSessionLifecycleId();

        api.logout.mockReturnValue(
          throwError(() => httpFailure(status)),
        );

        const result = await service.logout();

        expect(result).toEqual({
          kind: 'REVOCATION_UNCONFIRMED',
        });

        expect(Object.isFrozen(result)).toBe(true);
        expect(Object.keys(result)).toEqual(['kind']);

        expect(state.status()).toBe('AUTHENTICATED');
        expect(state.getGeneration()).toBe(generation);

        expect(
          state.getSessionLifecycleId(),
        ).toBe(lifecycle);

        expect(state.getAccessToken()).toBe(
          CREDENTIALS.accessToken,
        );

        expect(api.logout).toHaveBeenCalledTimes(1);
        expect(api.refresh).not.toHaveBeenCalled();

        expect(
          session.isExclusiveOperationPending(),
        ).toBe(false);
      },
    );

    it('handles synchronous transport exceptions', async () => {
      authenticate();

      api.logout.mockImplementation(() => {
        throw new Error('Synthetic private detail');
      });

      expect(await service.logout()).toEqual({
        kind: 'REVOCATION_UNCONFIRMED',
      });

      expect(state.account()).toEqual(ACCOUNT);

      expect(
        session.isExclusiveOperationPending(),
      ).toBe(false);
    });

    it('handles malformed logout responses', async () => {
      authenticate();

      api.logout.mockReturnValue(
        throwError(
          () => new AuthResponseValidationError(),
        ),
      );

      expect(await service.logout()).toEqual({
        kind: 'REVOCATION_UNCONFIRMED',
      });

      expect(state.status()).toBe('AUTHENTICATED');
    });

    it('does not accept an empty observable as confirmation', async () => {
      authenticate();

      api.logout.mockReturnValue(EMPTY);

      expect(await service.logout()).toEqual({
        kind: 'REVOCATION_UNCONFIRMED',
      });

      expect(state.status()).toBe('AUTHENTICATED');
    });
  });

  describe('Exclusive operation protection', () => {
    it.each([1, 2, 10, 50, 100])(
      'rejects %i overlapping logout requests',
      async (count) => {
        authenticate();

        const response = new Subject<void>();

        api.logout.mockReturnValue(response);

        const pending = service.logout();

        expect(
          session.isExclusiveOperationPending(),
        ).toBe(true);

        const overlapping = await Promise.all(
          Array.from(
            { length: count },
            () => service.logout(),
          ),
        );

        for (const result of overlapping) {
          expect(result).toEqual({ kind: 'BUSY' });
        }

        expect(api.logout).toHaveBeenCalledTimes(1);

        response.next(undefined);
        response.complete();

        expect(await pending).toEqual({
          kind: 'LOGGED_OUT',
        });

        expect(
          session.isExclusiveOperationPending(),
        ).toBe(false);
      },
    );

    it('blocks refresh and restoration during logout', async () => {
      authenticate();

      const response = new Subject<void>();

      api.logout.mockReturnValue(response);

      const pending = service.logout();

      expect(await session.refreshSession()).toEqual({
        kind: 'UNAVAILABLE',
      });

      expect(await session.restoreSession()).toEqual({
        kind: 'UNAVAILABLE',
      });

      expect(
        await session.getValidAccessToken(),
      ).toBeNull();

      expect(api.refresh).not.toHaveBeenCalled();

      response.next(undefined);
      response.complete();

      expect(await pending).toEqual({
        kind: 'LOGGED_OUT',
      });
    });

    it('rejects logout during another exclusive operation', async () => {
      authenticate();

      let release!: () => void;

      const blocker = new Promise<void>((resolve) => {
        release = resolve;
      });

      const pending =
        session.runExclusiveSessionOperation(
          () => blocker,
        );

      expect(await service.logout()).toEqual({
        kind: 'BUSY',
      });

      expect(api.logout).not.toHaveBeenCalled();

      release();

      await pending;

      expect(
        session.isExclusiveOperationPending(),
      ).toBe(false);
    });

    it('rejects logout while refresh is pending', async () => {
      authenticate();

      const response =
        new Subject<AccessCredentialsResponse>();

      api.refresh.mockReturnValue(response);

      const pending = session.refreshSession();

      expect(await service.logout()).toEqual({
        kind: 'BUSY',
      });

      expect(api.logout).not.toHaveBeenCalled();

      response.next(CREDENTIALS);
      response.complete();

      expect(await pending).toEqual({
        kind: 'AUTHENTICATED',
      });
    });

    it('rejects logout while restoration is pending', async () => {
      const response =
        new Subject<AccessCredentialsResponse>();

      api.refresh.mockReturnValue(response);

      const pending = session.restoreSession();

      expect(await service.logout()).toEqual({
        kind: 'BUSY',
      });

      expect(api.logout).not.toHaveBeenCalled();

      response.next(CREDENTIALS);
      response.complete();

      expect(await pending).toEqual({
        kind: 'AUTHENTICATED',
      });
    });

    it('retains local state until backend confirmation', async () => {
      authenticate();

      const response = new Subject<void>();

      api.logout.mockReturnValue(response);

      const pending = service.logout();

      expect(state.status()).toBe('AUTHENTICATED');

      response.next(undefined);
      response.complete();

      expect(await pending).toEqual({
        kind: 'LOGGED_OUT',
      });

      expect(state.status()).toBe('ANONYMOUS');
    });

    it('releases the gate after asynchronous failure', async () => {
      authenticate();

      const response = new Subject<void>();

      api.logout.mockReturnValue(response);

      const pending = service.logout();

      expect(
        session.isExclusiveOperationPending(),
      ).toBe(true);

      response.error(httpFailure(503));

      expect(await pending).toEqual({
        kind: 'REVOCATION_UNCONFIRMED',
      });

      expect(
        session.isExclusiveOperationPending(),
      ).toBe(false);
    });
  });

  describe('Superseded logout operations', () => {
    it.each([false, true])(
      'preserves a newer session after old logout failure=%s',
      async (fails) => {
        authenticate();

        const response = new Subject<void>();

        api.logout.mockReturnValue(response);

        const pending = service.logout();

        const newerCredentials: AccessCredentialsResponse = {
          ...CREDENTIALS,
          userId: OTHER_ID,
          accessToken: 'newer.fixture.signature',
        };

        const newerAccount: OwnAccountResponse = {
          ...ACCOUNT,
          id: OTHER_ID,
        };

        authenticate(newerCredentials, newerAccount);

        const generation = state.getGeneration();
        const lifecycle = state.getSessionLifecycleId();

        if (fails) {
          response.error(httpFailure(503));
        } else {
          response.next(undefined);
          response.complete();
        }

        expect(await pending).toEqual({
          kind: 'SUPERSEDED',
        });

        expect(
          api.logout,
        ).toHaveBeenCalledExactlyOnceWith(
          CREDENTIALS.accessToken,
        );

        expect(state.getGeneration()).toBe(generation);

        expect(
          state.getSessionLifecycleId(),
        ).toBe(lifecycle);

        expect(state.account()).toEqual(newerAccount);

        expect(state.getAccessToken()).toBe(
          newerCredentials.accessToken,
        );
      },
    );

    it('preserves a newer session for the same account', async () => {
      authenticate();

      const response = new Subject<void>();

      api.logout.mockReturnValue(response);

      const pending = service.logout();

      const newerCredentials: AccessCredentialsResponse = {
        ...CREDENTIALS,
        accessToken: 'same.account.newsession',
      };

      authenticate(newerCredentials);

      const generation = state.getGeneration();

      response.next(undefined);
      response.complete();

      expect(await pending).toEqual({
        kind: 'SUPERSEDED',
      });

      expect(state.getGeneration()).toBe(generation);

      expect(state.getAccessToken()).toBe(
        newerCredentials.accessToken,
      );
    });

    it('does not overwrite a newer anonymous state', async () => {
      authenticate();

      const response = new Subject<void>();

      api.logout.mockReturnValue(response);

      const pending = service.logout();

      state.clearSession();

      const generation = state.getGeneration();

      response.next(undefined);
      response.complete();

      expect(await pending).toEqual({
        kind: 'SUPERSEDED',
      });

      expect(state.getGeneration()).toBe(generation);
      expect(state.status()).toBe('ANONYMOUS');
    });
  });

  describe('Restricted expired logout security', () => {
    function expireAccessToken(offset = 0): void {
      vi.mocked(Date.now).mockReturnValue(
        NOW + CREDENTIALS.expiresIn * 1000 + offset,
      );
    }

    it.each([0, 1, 999, 1000, 60000, 86400000])(
      'isolates retained credentials after expiry: %i ms',
      offset => {
        authenticate();
        expireAccessToken(offset);

        const generation = state.getGeneration();
        const lifecycle = state.getSessionLifecycleId();

        expect(state.getAccessToken()).toBeNull();

        expect(state.getAccessTokenForLogout())
          .toBe(CREDENTIALS.accessToken);

        expect(state.getGeneration()).toBe(generation);

        expect(state.getSessionLifecycleId())
          .toBe(lifecycle);

        expect(state.getAccessToken()).toBeNull();

        expect(api.logout).not.toHaveBeenCalled();
        expect(api.refresh).not.toHaveBeenCalled();
      },
    );

    it('removes retained credentials when session is cleared', () => {
      authenticate();
      expireAccessToken();

      expect(state.getAccessTokenForLogout())
        .toBe(CREDENTIALS.accessToken);

      state.clearSession();

      expect(state.getAccessTokenForLogout()).toBeNull();
      expect(state.getAccessToken()).toBeNull();
      expect(state.status()).toBe('ANONYMOUS');
    });

    it('returns only the current retained credential', () => {
      authenticate();
      expireAccessToken();

      const replacement: AccessCredentialsResponse = {
        ...CREDENTIALS,
        accessToken: 'replacement.fixture.signature',
      };

      authenticate(replacement, ACCOUNT, Date.now());

      expect(state.getAccessTokenForLogout())
        .toBe(replacement.accessToken);

      expect(state.getAccessTokenForLogout())
        .not.toBe(CREDENTIALS.accessToken);
    });

    it.each([0, 400, 401, 403, 404, 409, 429, 500, 503])(
      'preserves expired session after logout HTTP %i',
      async status => {
        authenticate();
        expireAccessToken();

        const generation = state.getGeneration();
        const lifecycle = state.getSessionLifecycleId();

        api.logout.mockReturnValue(
          throwError(() => httpFailure(status)),
        );

        expect(await service.logout()).toEqual({
          kind: 'REVOCATION_UNCONFIRMED',
        });

        expect(api.logout)
          .toHaveBeenCalledExactlyOnceWith(
            CREDENTIALS.accessToken,
          );

        expect(api.refresh).not.toHaveBeenCalled();

        expect(state.status()).toBe('AUTHENTICATED');
        expect(state.getGeneration()).toBe(generation);

        expect(state.getSessionLifecycleId())
          .toBe(lifecycle);

        expect(state.getAccessToken()).toBeNull();

        expect(state.getAccessTokenForLogout())
          .toBe(CREDENTIALS.accessToken);

        expect(session.isExclusiveOperationPending())
          .toBe(false);
      },
    );

    it('waits for confirmed expired-token revocation', async () => {
      authenticate();
      expireAccessToken();

      const response = new Subject<void>();
      api.logout.mockReturnValue(response);

      const generation = state.getGeneration();
      const pending = service.logout();

      expect(state.status()).toBe('AUTHENTICATED');
      expect(state.getGeneration()).toBe(generation);
      expect(state.getAccessToken()).toBeNull();

      expect(session.isExclusiveOperationPending())
        .toBe(true);

      expect(await service.logout()).toEqual({
        kind: 'BUSY',
      });

      expect(api.logout)
        .toHaveBeenCalledExactlyOnceWith(
          CREDENTIALS.accessToken,
        );

      expect(api.refresh).not.toHaveBeenCalled();

      response.next(undefined);
      response.complete();

      expect(await pending).toEqual({
        kind: 'LOGGED_OUT',
      });

      expect(state.status()).toBe('ANONYMOUS');
      expect(state.getAccessTokenForLogout()).toBeNull();

      expect(session.isExclusiveOperationPending())
        .toBe(false);
    });

    it.each([false, true])(
      'preserves newer same-account session after expired logout failure=%s',
      async fails => {
        authenticate();
        expireAccessToken();

        const response = new Subject<void>();
        api.logout.mockReturnValue(response);

        const pending = service.logout();

        const replacement: AccessCredentialsResponse = {
          ...CREDENTIALS,
          accessToken: 'replacement.fixture.signature',
        };

        authenticate(replacement, ACCOUNT, Date.now());

        const generation = state.getGeneration();
        const lifecycle = state.getSessionLifecycleId();

        if (fails) {
          response.error(httpFailure(503));
        } else {
          response.next(undefined);
          response.complete();
        }

        expect(await pending).toEqual({
          kind: 'SUPERSEDED',
        });

        expect(state.getGeneration()).toBe(generation);

        expect(state.getSessionLifecycleId())
          .toBe(lifecycle);

        expect(state.getAccessTokenForLogout())
          .toBe(replacement.accessToken);

        expect(api.logout)
          .toHaveBeenCalledExactlyOnceWith(
            CREDENTIALS.accessToken,
          );

        expect(api.refresh).not.toHaveBeenCalled();

        expect(session.isExclusiveOperationPending())
          .toBe(false);
      },
    );

    it.each([false, true])(
      'preserves newer different-account session after expired logout failure=%s',
      async fails => {
        authenticate();
        expireAccessToken();

        const response = new Subject<void>();
        api.logout.mockReturnValue(response);

        const pending = service.logout();

        const replacement: AccessCredentialsResponse = {
          ...CREDENTIALS,
          userId: OTHER_ID,
          accessToken: 'other.fixture.signature',
        };

        const account: OwnAccountResponse = {
          ...ACCOUNT,
          id: OTHER_ID,
        };

        authenticate(replacement, account, Date.now());

        const generation = state.getGeneration();
        const lifecycle = state.getSessionLifecycleId();

        if (fails) {
          response.error(httpFailure(401));
        } else {
          response.next(undefined);
          response.complete();
        }

        expect(await pending).toEqual({
          kind: 'SUPERSEDED',
        });

        expect(state.account()).toEqual(account);
        expect(state.getGeneration()).toBe(generation);

        expect(state.getSessionLifecycleId())
          .toBe(lifecycle);

        expect(state.getAccessTokenForLogout())
          .toBe(replacement.accessToken);

        expect(api.refresh).not.toHaveBeenCalled();
      },
    );

    it.each([false, true])(
      'preserves newer anonymous state after expired logout failure=%s',
      async fails => {
        authenticate();
        expireAccessToken();

        const response = new Subject<void>();
        api.logout.mockReturnValue(response);

        const pending = service.logout();

        state.clearSession();

        const generation = state.getGeneration();

        if (fails) {
          response.error(httpFailure(503));
        } else {
          response.next(undefined);
          response.complete();
        }

        expect(await pending).toEqual({
          kind: 'SUPERSEDED',
        });

        expect(state.getGeneration()).toBe(generation);
        expect(state.status()).toBe('ANONYMOUS');
        expect(state.getAccessTokenForLogout()).toBeNull();
        expect(api.refresh).not.toHaveBeenCalled();
      },
    );

    it('fails safely when retained credential is unavailable', async () => {
      authenticate();
      expireAccessToken();

      const generation = state.getGeneration();

      const getter = vi.spyOn(
        state,
        'getAccessTokenForLogout',
      ).mockReturnValue(null);

      try {
        expect(await service.logout()).toEqual({
          kind: 'REVOCATION_UNCONFIRMED',
        });

        expect(api.logout).not.toHaveBeenCalled();
        expect(api.refresh).not.toHaveBeenCalled();
        expect(state.getGeneration()).toBe(generation);
        expect(state.status()).toBe('AUTHENTICATED');

        expect(session.isExclusiveOperationPending())
          .toBe(false);
      } finally {
        getter.mockRestore();
      }
    });
  });
});
