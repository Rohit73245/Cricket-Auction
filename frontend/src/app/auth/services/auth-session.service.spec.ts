import {
  SessionValidationRestrictionService,
} from './session-validation-restriction.service';

import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';

import {
  EMPTY,
  of,
  Subject,
  throwError,
} from 'rxjs';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  AccessCredentialsResponse,
  OwnAccountResponse,
} from '../models/auth.models';

import {
  AuthResponseValidationError,
} from '../models/auth-response.validation';

import {
  AuthStateService,
} from '../state/auth-state.service';

import {
  AuthApiService,
} from './auth-api.service';

import {
  AuthSessionService,
} from './auth-session.service';

const NOW = Date.parse(
  '2026-12-11T12:00:00.000Z',
);

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const OTHER_USER_ID =
  '22222222-2222-4222-8222-222222222222';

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

describe('AuthSessionService', () => {
  let service: AuthSessionService;
  let state: AuthStateService;

  const api = {
    refresh: vi.fn(),
    me: vi.fn(),
  };

  beforeEach(() => {
    vi.resetAllMocks();

    vi.spyOn(Date, 'now').mockReturnValue(NOW);

    api.refresh.mockReturnValue(
      of(REFRESHED),
    );

    api.me.mockReturnValue(
      of(ACCOUNT),
    );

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

    service = TestBed.inject(
      AuthSessionService,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function authenticate(): number {
    const generation =
      state.beginAuthentication();

    state.establishSession(
      generation,
      CREDENTIALS,
      ACCOUNT,
      NOW,
    );

    return state.getGeneration();
  }

  function httpFailure(status: number) {
    return throwError(
      () => new HttpErrorResponse({
        status,
        error: {
          message: 'Synthetic internal detail',
        },
      }),
    );
  }

  describe('session validation restriction enforcement', () => {
    function restrictCurrentLifecycle() {
      const lifecycle = state.getSessionLifecycleId();

      expect(lifecycle).not.toBeNull();

      return vi.spyOn(
        TestBed.inject(SessionValidationRestrictionService),
        'isRestricted',
      ).mockImplementation(value => value === lifecycle);
    }

    it('blocks restoration without clearing credentials', async () => {
      authenticate();
      restrictCurrentLifecycle();

      expect(await service.restoreSession()).toEqual({
        kind: 'UNAVAILABLE',
      });

      expect(api.refresh).not.toHaveBeenCalled();
      expect(api.me).not.toHaveBeenCalled();
      expect(state.getAccessToken()).toBe(CREDENTIALS.accessToken);
      expect(state.account()).toEqual(ACCOUNT);
    });

    it('blocks explicit refresh without clearing credentials', async () => {
      authenticate();
      restrictCurrentLifecycle();

      expect(await service.refreshSession()).toEqual({
        kind: 'UNAVAILABLE',
      });

      expect(api.refresh).not.toHaveBeenCalled();
      expect(api.me).not.toHaveBeenCalled();
      expect(state.getAccessToken()).toBe(CREDENTIALS.accessToken);
    });

    it('does not return a restricted valid access token', async () => {
      authenticate();
      restrictCurrentLifecycle();

      expect(await service.getValidAccessToken()).toBeNull();
      expect(api.refresh).not.toHaveBeenCalled();
      expect(state.getAccessToken()).toBe(CREDENTIALS.accessToken);
    });

    it('does not automatically refresh restricted expired credentials', async () => {
      authenticate();
      restrictCurrentLifecycle();

      vi.mocked(Date.now).mockReturnValue(NOW + 900000);

      expect(await service.getValidAccessToken()).toBeNull();
      expect(api.refresh).not.toHaveBeenCalled();
      expect(state.account()).toEqual(ACCOUNT);
    });

    it('blocks concurrent restricted token callers', async () => {
      authenticate();
      restrictCurrentLifecycle();

      const results = await Promise.all(
        Array.from({ length: 25 }, () =>
          service.getValidAccessToken(),
        ),
      );

      expect(results).toEqual(Array(25).fill(null));
      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('withholds a token when restriction starts during refresh', async () => {
      authenticate();

      const response = new Subject<AccessCredentialsResponse>();
      api.refresh.mockReturnValue(response);

      const refresh = service.refreshSession();
      const token = service.getValidAccessToken();

      await Promise.resolve();

      restrictCurrentLifecycle();

      response.next(REFRESHED);
      response.complete();

      await refresh;

      expect(await token).toBeNull();
      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it('does not restrict a newer independently established lifecycle', async () => {
      authenticate();
      restrictCurrentLifecycle();

      const generation = state.beginAuthentication();

      state.establishSession(
        generation,
        { ...CREDENTIALS, userId: OTHER_USER_ID },
        { ...ACCOUNT, id: OTHER_USER_ID },
        NOW,
      );

      expect(await service.getValidAccessToken())
        .toBe(CREDENTIALS.accessToken);

      expect(state.account()?.id).toBe(OTHER_USER_ID);
      expect(api.refresh).not.toHaveBeenCalled();
    });
  });

  describe('initial restoration', () => {
    it('starts without a pending operation', () => {
      expect(
        service.isOperationPending(),
      ).toBe(false);
    });

    it('restores a valid browser session', async () => {
      expect(
        await service.restoreSession(),
      ).toEqual({
        kind: 'AUTHENTICATED',
      });

      expect(state.account()).toEqual(ACCOUNT);

      expect(state.getAccessToken()).toBe(
        REFRESHED.accessToken,
      );
    });

    it('uses the refreshed token for account retrieval', async () => {
      await service.restoreSession();

      expect(api.refresh).toHaveBeenCalledTimes(1);

      expect(api.me).toHaveBeenCalledExactlyOnceWith(
        REFRESHED.accessToken,
      );
    });

    it('enters restoring state before HTTP completion', async () => {
      const response =
        new Subject<AccessCredentialsResponse>();

      api.refresh.mockReturnValue(response);

      const operation = service.restoreSession();

      expect(state.status()).toBe('RESTORING');

      expect(
        service.isOperationPending(),
      ).toBe(true);

      await Promise.resolve();

      response.next(REFRESHED);
      response.complete();

      await operation;

      expect(state.status()).toBe('AUTHENTICATED');
    });

    it('clears the pending operation after success', async () => {
      await service.restoreSession();

      expect(
        service.isOperationPending(),
      ).toBe(false);
    });

    it('does not restore twice after success', async () => {
      await service.restoreSession();
      await service.restoreSession();

      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(api.me).toHaveBeenCalledTimes(1);
    });

    it('does not restore an explicitly anonymous state', async () => {
      state.clearSession();

      expect(
        await service.restoreSession(),
      ).toEqual({
        kind: 'ANONYMOUS',
      });

      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('preserves a valid existing access token', async () => {
      authenticate();

      expect(
        await service.restoreSession(),
      ).toEqual({
        kind: 'AUTHENTICATED',
      });

      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('refreshes an expired authenticated session', async () => {
      authenticate();

      vi.mocked(Date.now).mockReturnValue(
        NOW + 900000,
      );

      expect(
        await service.restoreSession(),
      ).toEqual({
        kind: 'AUTHENTICATED',
      });

      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(api.me).not.toHaveBeenCalled();
    });

    it('does not start a second externally initiated restoration', async () => {
      state.beginRestoration();

      expect(
        await service.restoreSession(),
      ).toEqual({
        kind: 'UNAVAILABLE',
      });

      expect(api.refresh).not.toHaveBeenCalled();
    });
  });

  describe('restoration failures', () => {
    it.each([
      [401, 'ANONYMOUS'],
      [409, 'CONFLICT'],
      [429, 'RATE_LIMITED'],
      [0, 'UNAVAILABLE'],
      [400, 'UNAVAILABLE'],
      [403, 'UNAVAILABLE'],
      [404, 'UNAVAILABLE'],
      [500, 'UNAVAILABLE'],
      [502, 'UNAVAILABLE'],
      [503, 'UNAVAILABLE'],
      [504, 'UNAVAILABLE'],
    ])('maps HTTP %s to %s', async (status, kind) => {
      api.refresh.mockReturnValue(
        httpFailure(status as number),
      );

      expect(
        await service.restoreSession(),
      ).toEqual({ kind });

      expect(state.status()).toBe('ANONYMOUS');
      expect(state.getAccessToken()).toBeNull();

      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(api.me).not.toHaveBeenCalled();

      expect(
        service.isOperationPending(),
      ).toBe(false);
    });

    it.each([
      401,
      403,
      409,
      429,
      500,
      503,
    ])('handles account retrieval failure %s', async (status) => {
      api.me.mockReturnValue(
        httpFailure(status),
      );

      const result = await service.restoreSession();

      expect(result.kind).not.toBe('AUTHENTICATED');
      expect(state.status()).toBe('ANONYMOUS');
      expect(state.getAccessToken()).toBeNull();

      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(api.me).toHaveBeenCalledTimes(1);
    });

    it('rejects mismatched restored account identity', async () => {
      api.me.mockReturnValue(
        of({
          ...ACCOUNT,
          id: OTHER_USER_ID,
        }),
      );

      expect(
        await service.restoreSession(),
      ).toEqual({
        kind: 'INVALID_RESPONSE',
      });

      expect(state.account()).toBeNull();
      expect(state.getAccessToken()).toBeNull();
    });

    it('rejects malformed refresh credentials', async () => {
      api.refresh.mockReturnValue(
        of({
          ...REFRESHED,
          accessToken: 'invalid',
        }),
      );

      expect(
        await service.restoreSession(),
      ).toEqual({
        kind: 'INVALID_RESPONSE',
      });

      expect(api.me).not.toHaveBeenCalled();
    });

    it('rejects oversized access credentials', async () => {
      api.refresh.mockReturnValue(
        of({
          ...REFRESHED,
          accessToken: `${'a'.repeat(4093)}.b.c`,
        }),
      );

      expect(
        await service.restoreSession(),
      ).toEqual({
        kind: 'INVALID_RESPONSE',
      });

      expect(api.me).not.toHaveBeenCalled();
    });

    it('handles response parser failures', async () => {
      api.refresh.mockReturnValue(
        throwError(
          () => new AuthResponseValidationError(),
        ),
      );

      expect(
        await service.restoreSession(),
      ).toEqual({
        kind: 'INVALID_RESPONSE',
      });
    });

    it('handles an empty refresh observable', async () => {
      api.refresh.mockReturnValue(EMPTY);

      expect(
        await service.restoreSession(),
      ).toEqual({
        kind: 'UNAVAILABLE',
      });

      expect(state.status()).toBe('ANONYMOUS');
    });

    it('handles a synchronous HTTP service failure', async () => {
      api.refresh.mockImplementation(() => {
        throw new Error('Synthetic internal detail');
      });

      expect(
        await service.restoreSession(),
      ).toEqual({
        kind: 'UNAVAILABLE',
      });

      expect(state.status()).toBe('ANONYMOUS');
    });

    it('does not blindly retry a failed restoration', async () => {
      api.refresh.mockReturnValue(
        httpFailure(503),
      );

      await service.restoreSession();
      await service.restoreSession();

      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it('does not expose raw HTTP error details', async () => {
      api.refresh.mockReturnValue(
        httpFailure(503),
      );

      const result = await service.restoreSession();

      expect(JSON.stringify(result)).toBe(
        '{"kind":"UNAVAILABLE"}',
      );

      expect(Object.isFrozen(result)).toBe(true);
    });
  });

  describe('authenticated refresh', () => {
    it('replaces credentials for the existing account', async () => {
      authenticate();

      expect(
        await service.refreshSession(),
      ).toEqual({
        kind: 'AUTHENTICATED',
      });

      expect(state.getAccessToken()).toBe(
        REFRESHED.accessToken,
      );

      expect(state.account()).toEqual(ACCOUNT);
      expect(api.me).not.toHaveBeenCalled();
    });

    it('updates the credential expiry', async () => {
      authenticate();

      vi.mocked(Date.now).mockReturnValue(
        NOW + 10000,
      );

      await service.refreshSession();

      expect(
        state.getAccessTokenExpiresAt(),
      ).toBe(NOW + 910000);
    });

    it('refreshes an expired access token', async () => {
      authenticate();

      vi.mocked(Date.now).mockReturnValue(
        NOW + 900000,
      );

      expect(state.getAccessToken()).toBeNull();

      await service.refreshSession();

      expect(state.getAccessToken()).toBe(
        REFRESHED.accessToken,
      );
    });

    it('does not refresh an uninitialized account', async () => {
      expect(
        await service.refreshSession(),
      ).toEqual({
        kind: 'ANONYMOUS',
      });

      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('does not refresh an anonymous account', async () => {
      state.clearSession();

      expect(
        await service.refreshSession(),
      ).toEqual({
        kind: 'ANONYMOUS',
      });

      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('rejects refresh credentials belonging to another account', async () => {
      authenticate();

      api.refresh.mockReturnValue(
        of({
          ...REFRESHED,
          userId: OTHER_USER_ID,
        }),
      );

      expect(
        await service.refreshSession(),
      ).toEqual({
        kind: 'INVALID_RESPONSE',
      });

      expect(state.account()).toBeNull();
      expect(state.getAccessToken()).toBeNull();
    });

    it('clears local authentication on HTTP 401', async () => {
      authenticate();

      api.refresh.mockReturnValue(
        httpFailure(401),
      );

      expect(
        await service.refreshSession(),
      ).toEqual({
        kind: 'ANONYMOUS',
      });

      expect(state.status()).toBe('ANONYMOUS');
      expect(state.getAccessToken()).toBeNull();
    });

    it('clears authentication for malformed credentials', async () => {
      authenticate();

      api.refresh.mockReturnValue(
        of({
          ...REFRESHED,
          tokenType: 'Invalid',
        }),
      );

      expect(
        await service.refreshSession(),
      ).toEqual({
        kind: 'INVALID_RESPONSE',
      });

      expect(state.status()).toBe('ANONYMOUS');
    });

    it.each([
      [409, 'CONFLICT'],
      [429, 'RATE_LIMITED'],
      [0, 'UNAVAILABLE'],
      [403, 'UNAVAILABLE'],
      [500, 'UNAVAILABLE'],
      [503, 'UNAVAILABLE'],
    ])('preserves valid credentials after HTTP %s', async (status, kind) => {
      authenticate();

      api.refresh.mockReturnValue(
        httpFailure(status as number),
      );

      expect(
        await service.refreshSession(),
      ).toEqual({ kind });

      expect(state.status()).toBe('AUTHENTICATED');

      expect(state.getAccessToken()).toBe(
        CREDENTIALS.accessToken,
      );

      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it.each([
      409,
      429,
      0,
      503,
    ])('does not expose expired credentials after HTTP %s', async (status) => {
      authenticate();

      vi.mocked(Date.now).mockReturnValue(
        NOW + 900000,
      );

      api.refresh.mockReturnValue(
        httpFailure(status),
      );

      await service.refreshSession();

      expect(state.getAccessToken()).toBeNull();
    });
  });

  describe('single-flight coordination', () => {
    it.each([
      2,
      5,
      10,
      25,
      50,
    ])('shares restoration among %s callers', async (count) => {
      const operations = Array.from(
        { length: count },
        () => service.restoreSession(),
      );

      for (const operation of operations) {
        expect(operation).toBe(operations[0]);
      }

      const results = await Promise.all(operations);

      expect(
        results.every(
          result => result.kind === 'AUTHENTICATED',
        ),
      ).toBe(true);

      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(api.me).toHaveBeenCalledTimes(1);
    });

    it.each([
      2,
      5,
      10,
      25,
      50,
    ])('shares refresh among %s callers', async (count) => {
      authenticate();

      const operations = Array.from(
        { length: count },
        () => service.refreshSession(),
      );

      for (const operation of operations) {
        expect(operation).toBe(operations[0]);
      }

      await Promise.all(operations);

      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(api.me).not.toHaveBeenCalled();
    });

    it('shares restoration with a refresh caller', async () => {
      const first = service.restoreSession();
      const second = service.refreshSession();

      expect(second).toBe(first);

      await Promise.all([first, second]);

      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it('shares refresh with a restoration caller', async () => {
      authenticate();

      const first = service.refreshSession();
      const second = service.restoreSession();

      expect(second).toBe(first);

      await Promise.all([first, second]);

      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it('shares a failed refresh without retrying', async () => {
      authenticate();

      api.refresh.mockReturnValue(
        httpFailure(409),
      );

      const results = await Promise.all([
        service.refreshSession(),
        service.refreshSession(),
        service.refreshSession(),
      ]);

      expect(results).toEqual([
        { kind: 'CONFLICT' },
        { kind: 'CONFLICT' },
        { kind: 'CONFLICT' },
      ]);

      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it('permits a separate explicit refresh after completion', async () => {
      authenticate();

      await service.refreshSession();
      await service.refreshSession();

      expect(api.refresh).toHaveBeenCalledTimes(2);
    });

    it('waits for active HTTP work to finish', async () => {
      const response =
        new Subject<AccessCredentialsResponse>();

      api.refresh.mockReturnValue(response);

      const operation = service.restoreSession();

      let idle = false;

      const waiting = service.waitForIdle()
        .then(() => {
          idle = true;
        });

      await Promise.resolve();

      expect(idle).toBe(false);

      response.next(REFRESHED);
      response.complete();

      await Promise.all([operation, waiting]);

      expect(idle).toBe(true);
      expect(service.isOperationPending()).toBe(false);
    });

    it('resolves idle waiting after HTTP failure', async () => {
      api.refresh.mockReturnValue(
        httpFailure(503),
      );

      const operation = service.restoreSession();

      await Promise.all([
        operation,
        service.waitForIdle(),
      ]);

      expect(service.isOperationPending()).toBe(false);
    });
  });

  describe('access token retrieval', () => {
    it('returns a valid existing token without HTTP', async () => {
      authenticate();

      expect(
        await service.getValidAccessToken(),
      ).toBe(CREDENTIALS.accessToken);

      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('restores an uninitialized session', async () => {
      expect(
        await service.getValidAccessToken(),
      ).toBe(REFRESHED.accessToken);

      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it('returns null for anonymous state', async () => {
      state.clearSession();

      expect(
        await service.getValidAccessToken(),
      ).toBeNull();

      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('refreshes an expired token', async () => {
      authenticate();

      vi.mocked(Date.now).mockReturnValue(
        NOW + 900000,
      );

      expect(
        await service.getValidAccessToken(),
      ).toBe(REFRESHED.accessToken);

      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it.each([
      2,
      10,
      50,
    ])('coordinates %s concurrent token callers', async (count) => {
      const results = await Promise.all(
        Array.from(
          { length: count },
          () => service.getValidAccessToken(),
        ),
      );

      expect(results).toEqual(
        Array(count).fill(REFRESHED.accessToken),
      );

      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it.each([
      401,
      409,
      429,
      503,
      0,
    ])('returns null after failed restoration %s', async (status) => {
      api.refresh.mockReturnValue(
        httpFailure(status),
      );

      expect(
        await service.getValidAccessToken(),
      ).toBeNull();

      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it('waits for an active refresh instead of returning the old token', async () => {
      authenticate();

      const response =
        new Subject<AccessCredentialsResponse>();

      api.refresh.mockReturnValue(response);

      const refresh = service.refreshSession();
      const token = service.getValidAccessToken();

      await Promise.resolve();

      response.next(REFRESHED);
      response.complete();

      await refresh;

      expect(await token).toBe(
        REFRESHED.accessToken,
      );
    });
  });

  describe('stale operation protection', () => {
    it('avoids starting HTTP after immediate session clearing', async () => {
      const operation = service.restoreSession();

      state.clearSession();

      expect(await operation).toEqual({
        kind: 'SUPERSEDED',
      });

      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('ignores refresh completion after local logout', async () => {
      authenticate();

      const response =
        new Subject<AccessCredentialsResponse>();

      api.refresh.mockReturnValue(response);

      const operation = service.refreshSession();

      await Promise.resolve();

      state.clearSession();

      response.next(REFRESHED);
      response.complete();

      expect(await operation).toEqual({
        kind: 'SUPERSEDED',
      });

      expect(state.getAccessToken()).toBeNull();
      expect(state.status()).toBe('ANONYMOUS');
    });

    it('ignores restoration completion after local logout', async () => {
      const response =
        new Subject<AccessCredentialsResponse>();

      api.refresh.mockReturnValue(response);

      const operation = service.restoreSession();

      await Promise.resolve();

      state.clearSession();

      response.next(REFRESHED);
      response.complete();

      expect(await operation).toEqual({
        kind: 'SUPERSEDED',
      });

      expect(api.me).not.toHaveBeenCalled();
      expect(state.getAccessToken()).toBeNull();
    });

    it('ignores delayed account retrieval after logout', async () => {
      const accountResponse =
        new Subject<OwnAccountResponse>();

      api.me.mockReturnValue(accountResponse);

      const operation = service.restoreSession();

      await Promise.resolve();
      await Promise.resolve();

      expect(api.me).toHaveBeenCalledTimes(1);

      state.clearSession();

      accountResponse.next(ACCOUNT);
      accountResponse.complete();

      expect(await operation).toEqual({
        kind: 'SUPERSEDED',
      });

      expect(state.account()).toBeNull();
    });

    it('does not clear a newer session after an old HTTP failure', async () => {
      authenticate();

      const response =
        new Subject<AccessCredentialsResponse>();

      api.refresh.mockReturnValue(response);

      const operation = service.refreshSession();

      await Promise.resolve();

      const generation =
        state.beginAuthentication();

      state.establishSession(
        generation,
        {
          ...CREDENTIALS,
          userId: OTHER_USER_ID,
        },
        {
          ...ACCOUNT,
          id: OTHER_USER_ID,
        },
        NOW,
      );

      response.error(
        new HttpErrorResponse({ status: 401 }),
      );

      expect(await operation).toEqual({
        kind: 'SUPERSEDED',
      });

      expect(state.account()?.id).toBe(
        OTHER_USER_ID,
      );
    });

    it('rejects joining an obsolete pending operation', async () => {
      const response =
        new Subject<AccessCredentialsResponse>();

      api.refresh.mockReturnValue(response);

      const operation = service.restoreSession();

      await Promise.resolve();

      state.clearSession();

      expect(
        await service.restoreSession(),
      ).toEqual({
        kind: 'SUPERSEDED',
      });

      response.next(REFRESHED);
      response.complete();

      await operation;

      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it('does not return a token from a superseded refresh', async () => {
      authenticate();

      const response =
        new Subject<AccessCredentialsResponse>();

      api.refresh.mockReturnValue(response);

      const operation = service.refreshSession();
      const token = service.getValidAccessToken();

      await Promise.resolve();

      state.clearSession();

      response.next(REFRESHED);
      response.complete();

      await operation;

      expect(await token).toBeNull();
    });

    it('ignores refresh completion after an account generation change', async () => {
      const generation = authenticate();

      const response =
        new Subject<AccessCredentialsResponse>();

      api.refresh.mockReturnValue(response);

      const operation = service.refreshSession();

      await Promise.resolve();

      state.updateAccount(
        generation,
        {
          ...ACCOUNT,
          fullName: 'Updated Fixture',
        },
      );

      response.next(REFRESHED);
      response.complete();

      expect(await operation).toEqual({
        kind: 'SUPERSEDED',
      });

      expect(state.account()?.fullName).toBe(
        'Updated Fixture',
      );

      expect(state.getAccessToken()).toBe(
        CREDENTIALS.accessToken,
      );
    });
  });

  describe('credential isolation', () => {
    it('does not write credentials to browser storage', async () => {
      const write = vi.spyOn(
        Storage.prototype,
        'setItem',
      );

      await service.restoreSession();
      await service.refreshSession();

      expect(write).not.toHaveBeenCalled();
    });

    it('does not read credentials from browser storage', async () => {
      const read = vi.spyOn(
        Storage.prototype,
        'getItem',
      );

      await service.restoreSession();

      expect(read).not.toHaveBeenCalled();
    });

    it('does not expose credentials in operation results', async () => {
      const result = await service.restoreSession();

      expect(JSON.stringify(result)).toBe(
        '{"kind":"AUTHENTICATED"}',
      );

      expect(Object.isFrozen(result)).toBe(true);
    });

    it('does not expose credentials in enumerable coordinator fields', async () => {
      await service.restoreSession();

      expect(
        JSON.stringify(service),
      ).not.toContain(REFRESHED.accessToken);
    });
  });
});
