import { AuthRecoveryService } from './auth-recovery.service';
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
import { AuthWorkflowService } from './auth-workflow.service';
import { AuthStateService } from '../state/auth-state.service';

import {
  AuthResponseValidationError,
} from '../models/auth-response.validation';

import type {
  AccessCredentialsResponse,
  LoginRequest,
  OwnAccountResponse,
  RegisterRequest,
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
  createdAt: '2026-12-11T12:00:00.000Z',
  updatedAt: '2026-12-11T12:00:00.000Z',
};

const CREDENTIALS: AccessCredentialsResponse = {
  userId: USER_ID,
  accessToken: 'fixture.header.signature',
  tokenType: 'Bearer',
  expiresIn: 900,
};

const REGISTER: RegisterRequest = {
  fullName: 'Fixture User',
  username: 'fixture_user',
  email: 'fixture@example.invalid',
  password: '  Synthetic Password  ',
  confirmPassword: '  Synthetic Password  ',
};

const LOGIN: LoginRequest = {
  identifier: 'fixture_user',
  password: '  Synthetic Password  ',
};

function httpFailure(status: number) {
  return new HttpErrorResponse({
    status,
    statusText: 'Synthetic HTTP failure',
    error: {
      message: 'Synthetic private backend detail',
    },
  });
}

describe('AuthWorkflowService registration and login', () => {
  let workflow: AuthWorkflowService;
  let session: AuthSessionService;
  let state: AuthStateService;

  const api = {
    register: vi.fn(),
    login: vi.fn(),
    me: vi.fn(),
    refresh: vi.fn(),
    logout: vi.fn(),
  };

  function initializeAnonymous(): void {
    const generation = state.beginRestoration();

    state.finishAsAnonymous(generation);

    expect(state.status()).toBe('ANONYMOUS');
  }

  function authenticate(): void {
    const generation = state.beginAuthentication();

    expect(
      state.establishSession(
        generation,
        CREDENTIALS,
        ACCOUNT,
        NOW,
      ),
    ).toBe(true);
  }

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);

    for (const mock of Object.values(api)) {
      mock.mockReset();
    }

    api.register.mockReturnValue(of(ACCOUNT));
    api.login.mockReturnValue(of(CREDENTIALS));
    api.me.mockReturnValue(of(ACCOUNT));
    api.refresh.mockReturnValue(of(CREDENTIALS));
    api.logout.mockReturnValue(of(undefined));

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthApiService,
          useValue: api,
        },
      ],
    });

    workflow = TestBed.inject(AuthWorkflowService);
    session = TestBed.inject(AuthSessionService);
    state = TestBed.inject(AuthStateService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  describe('Initialization and account boundaries', () => {
    it('creates the workflow service', () => {
      expect(workflow).toBeTruthy();
    });

    it('rejects registration before initialization', async () => {
      expect(
        await workflow.register(REGISTER),
      ).toEqual({ kind: 'NOT_INITIALIZED' });

      expect(api.register).not.toHaveBeenCalled();
    });

    it('rejects login before initialization', async () => {
      expect(
        await workflow.login(LOGIN),
      ).toEqual({ kind: 'NOT_INITIALIZED' });

      expect(api.login).not.toHaveBeenCalled();
    });

    it('rejects registration during restoration', async () => {
      state.beginRestoration();

      expect(
        await workflow.register(REGISTER),
      ).toEqual({ kind: 'BUSY' });

      expect(api.register).not.toHaveBeenCalled();
    });

    it('rejects login during restoration', async () => {
      state.beginRestoration();

      expect(
        await workflow.login(LOGIN),
      ).toEqual({ kind: 'BUSY' });

      expect(api.login).not.toHaveBeenCalled();
    });

    it('rejects registration while authenticated', async () => {
      authenticate();

      const generation = state.getGeneration();

      expect(
        await workflow.register(REGISTER),
      ).toEqual({ kind: 'ALREADY_AUTHENTICATED' });

      expect(api.register).not.toHaveBeenCalled();
      expect(state.getGeneration()).toBe(generation);
    });

    it('rejects login while authenticated', async () => {
      authenticate();

      const generation = state.getGeneration();

      expect(
        await workflow.login(LOGIN),
      ).toEqual({ kind: 'ALREADY_AUTHENTICATED' });

      expect(api.login).not.toHaveBeenCalled();
      expect(state.getGeneration()).toBe(generation);

      expect(
        state.getAccessToken(),
      ).toBe(CREDENTIALS.accessToken);
    });
  });

  describe('Registration success', () => {
    beforeEach(() => {
      initializeAnonymous();
    });

    it('returns the registered account', async () => {
      expect(
        await workflow.register(REGISTER),
      ).toEqual({
        kind: 'REGISTERED',
        account: ACCOUNT,
      });
    });

    it('does not authenticate after registration', async () => {
      const generation = state.getGeneration();

      await workflow.register(REGISTER);

      expect(state.status()).toBe('ANONYMOUS');
      expect(state.getGeneration()).toBe(generation);
      expect(state.getAccessToken()).toBeNull();
      expect(state.account()).toBeNull();

      expect(api.login).not.toHaveBeenCalled();
      expect(api.me).not.toHaveBeenCalled();
      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('preserves the exact registration password', async () => {
      await workflow.register(REGISTER);

      expect(api.register).toHaveBeenCalledExactlyOnceWith(
        REGISTER,
      );
    });

    it('does not forward unrelated request properties', async () => {
      const request = {
        ...REGISTER,
        role: 'ADMIN',
        emailVerified: true,
      };

      await workflow.register(request);

      expect(api.register).toHaveBeenCalledExactlyOnceWith(
        REGISTER,
      );
    });

    it('returns a frozen result and account copy', async () => {
      const result = await workflow.register(REGISTER);

      expect(Object.isFrozen(result)).toBe(true);

      if (result.kind !== 'REGISTERED') {
        throw new Error('Expected registered result');
      }

      expect(Object.isFrozen(result.account)).toBe(true);
      expect(result.account).not.toBe(ACCOUNT);
    });

    it('releases the exclusive gate after registration', async () => {
      await workflow.register(REGISTER);

      expect(
        session.isExclusiveOperationPending(),
      ).toBe(false);
    });
  });

  describe('Login success', () => {
    beforeEach(() => {
      initializeAnonymous();
    });

    it('returns the authenticated account', async () => {
      expect(
        await workflow.login(LOGIN),
      ).toEqual({
        kind: 'AUTHENTICATED',
        account: ACCOUNT,
        sessionLifecycleId: expect.any(Number),
      });
    });

    it('returns the exact established session lifecycle ID', async () => {
      const result = await workflow.login(LOGIN);

      expect(result.kind).toBe('AUTHENTICATED');

      if (result.kind !== 'AUTHENTICATED') {
        throw new Error('Expected successful login');
      }

      expect(Number.isSafeInteger(result.sessionLifecycleId))
        .toBe(true);

      expect(result.sessionLifecycleId)
        .toBe(state.getSessionLifecycleId());

      expect(Object.isFrozen(result)).toBe(true);
    });

    it('preserves the original lifecycle ID after session replacement', async () => {
      const result = await workflow.login(LOGIN);

      if (result.kind !== 'AUTHENTICATED') {
        throw new Error('Expected successful login');
      }

      const originalLifecycleId = result.sessionLifecycleId;

      state.clearSession();

      const generation = state.beginAuthentication();

      expect(
        state.establishSession(
          generation,
          CREDENTIALS,
          ACCOUNT,
          NOW,
        ),
      ).toBe(true);

      expect(state.getSessionLifecycleId())
        .not.toBe(originalLifecycleId);

      expect(result.sessionLifecycleId)
        .toBe(originalLifecycleId);
    });

    it('establishes an authenticated session', async () => {
      await workflow.login(LOGIN);

      expect(state.status()).toBe('AUTHENTICATED');
      expect(state.account()).toEqual(ACCOUNT);

      expect(
        state.getAccessToken(),
      ).toBe(CREDENTIALS.accessToken);
    });

    it('preserves the exact login password', async () => {
      await workflow.login(LOGIN);

      expect(api.login).toHaveBeenCalledExactlyOnceWith(
        LOGIN,
      );
    });

    it('does not forward unrelated login properties', async () => {
      await workflow.login({
        ...LOGIN,
        role: 'ADMIN',
      } as LoginRequest);

      expect(api.login).toHaveBeenCalledExactlyOnceWith(
        LOGIN,
      );
    });

    it('retrieves the account using the issued access token', async () => {
      await workflow.login(LOGIN);

      expect(api.me).toHaveBeenCalledExactlyOnceWith(
        CREDENTIALS.accessToken,
      );

      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('does not expose credentials in the workflow result', async () => {
      const result = await workflow.login(LOGIN);

      expect(Object.keys(result).sort()).toEqual([
        'account',
        'kind',
        'sessionLifecycleId',
      ]);

      expect(JSON.stringify(result)).not.toContain(
        CREDENTIALS.accessToken,
      );
    });

    it('returns a frozen result and account copy', async () => {
      const result = await workflow.login(LOGIN);

      expect(Object.isFrozen(result)).toBe(true);

      if (result.kind !== 'AUTHENTICATED') {
        throw new Error('Expected authenticated result');
      }

      expect(Object.isFrozen(result.account)).toBe(true);
      expect(result.account).not.toBe(ACCOUNT);
    });

    it('preserves the email verification status', async () => {
      await workflow.login(LOGIN);

      expect(state.account()?.emailVerified).toBe(false);
    });

    it('accepts a verified account', async () => {
      api.me.mockReturnValue(
        of({
          ...ACCOUNT,
          emailVerified: true,
        }),
      );

      await workflow.login(LOGIN);

      expect(state.account()?.emailVerified).toBe(true);
    });

    it('uses credential receipt time for token expiration', async () => {
      await workflow.login(LOGIN);

      expect(
        state.getAccessTokenExpiresAt(),
      ).toBe(NOW + 900_000);
    });

    it('releases the gate after successful login', async () => {
      await workflow.login(LOGIN);

      expect(
        session.isExclusiveOperationPending(),
      ).toBe(false);
    });
  });

  describe('Registration error sanitization', () => {
    beforeEach(() => {
      initializeAnonymous();
    });

    it.each([
      [400, 'INVALID_REQUEST'],
      [401, 'UNAVAILABLE'],
      [403, 'FORBIDDEN'],
      [404, 'UNAVAILABLE'],
      [409, 'CONFLICT'],
      [429, 'RATE_LIMITED'],
      [500, 'UNAVAILABLE'],
      [503, 'UNAVAILABLE'],
      [0, 'UNAVAILABLE'],
    ])(
      'maps HTTP %i to %s',
      async (status, kind) => {
        api.register.mockReturnValue(
          throwError(() => httpFailure(status)),
        );

        const generation = state.getGeneration();

        const result = await workflow.register(REGISTER);

        expect(result).toEqual({ kind });
        expect(Object.isFrozen(result)).toBe(true);

        expect(api.register).toHaveBeenCalledTimes(1);
        expect(state.status()).toBe('ANONYMOUS');
        expect(state.getGeneration()).toBe(generation);

        expect(
          session.isExclusiveOperationPending(),
        ).toBe(false);
      },
    );

    it('sanitizes unexpected exceptions', async () => {
      api.register.mockImplementation(() => {
        throw new Error('Synthetic private detail');
      });

      expect(
        await workflow.register(REGISTER),
      ).toEqual({ kind: 'UNAVAILABLE' });
    });

    it('maps invalid registration responses', async () => {
      api.register.mockReturnValue(
        throwError(
          () => new AuthResponseValidationError(),
        ),
      );

      expect(
        await workflow.register(REGISTER),
      ).toEqual({ kind: 'INVALID_RESPONSE' });
    });
  });

  describe('Login error sanitization', () => {
    beforeEach(() => {
      initializeAnonymous();
    });

    it.each([
      [400, 'INVALID_REQUEST'],
      [401, 'INVALID_CREDENTIALS'],
      [403, 'FORBIDDEN'],
      [404, 'UNAVAILABLE'],
      [409, 'CONFLICT'],
      [429, 'RATE_LIMITED'],
      [500, 'UNAVAILABLE'],
      [503, 'UNAVAILABLE'],
      [0, 'UNAVAILABLE'],
    ])(
      'maps HTTP %i to %s',
      async (status, kind) => {
        api.login.mockReturnValue(
          throwError(() => httpFailure(status)),
        );

        const result = await workflow.login(LOGIN);

        expect(result).toEqual({ kind });
        expect(Object.isFrozen(result)).toBe(true);

        expect(api.login).toHaveBeenCalledTimes(1);
        expect(api.me).not.toHaveBeenCalled();

        expect(state.status()).toBe('ANONYMOUS');
        expect(state.getAccessToken()).toBeNull();
        expect(state.account()).toBeNull();

        expect(
          session.isExclusiveOperationPending(),
        ).toBe(false);
      },
    );

    it('sanitizes unexpected login exceptions', async () => {
      api.login.mockImplementation(() => {
        throw new Error('Synthetic private detail');
      });

      expect(
        await workflow.login(LOGIN),
      ).toEqual({ kind: 'UNAVAILABLE' });

      expect(state.getAccessToken()).toBeNull();
    });

    it('maps invalid login responses', async () => {
      api.login.mockReturnValue(
        throwError(
          () => new AuthResponseValidationError(),
        ),
      );

      expect(
        await workflow.login(LOGIN),
      ).toEqual({ kind: 'INVALID_RESPONSE' });

      expect(api.me).not.toHaveBeenCalled();
    });

    it('rejects a mismatched account identity', async () => {
      api.me.mockReturnValue(
        of({
          ...ACCOUNT,
          id: OTHER_ID,
        }),
      );

      expect(
        await workflow.login(LOGIN),
      ).toEqual({ kind: 'INVALID_RESPONSE' });

      expect(state.status()).toBe('ANONYMOUS');
      expect(state.getAccessToken()).toBeNull();
    });

    it('does not establish a local session when account retrieval fails', async () => {
      api.me.mockReturnValue(
        throwError(() => httpFailure(503)),
      );

      expect(
        await workflow.login(LOGIN),
      ).toEqual({ kind: 'UNAVAILABLE' });

      expect(state.status()).toBe('ANONYMOUS');
      expect(state.getAccessToken()).toBeNull();

      expect(api.login).toHaveBeenCalledTimes(1);
      expect(api.me).toHaveBeenCalledTimes(1);
      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('rejects malformed account responses', async () => {
      api.me.mockReturnValue(
        throwError(
          () => new AuthResponseValidationError(),
        ),
      );

      expect(
        await workflow.login(LOGIN),
      ).toEqual({ kind: 'INVALID_RESPONSE' });

      expect(state.getAccessToken()).toBeNull();
    });
  });

  describe('Concurrent workflow protection', () => {
    beforeEach(() => {
      initializeAnonymous();
    });

    it('rejects a second login while the first is pending', async () => {
      const response =
        new Subject<AccessCredentialsResponse>();

      api.login.mockReturnValue(response);

      const pending = workflow.login(LOGIN);

      expect(
        await workflow.login(LOGIN),
      ).toEqual({ kind: 'BUSY' });

      expect(api.login).toHaveBeenCalledTimes(1);

      response.next(CREDENTIALS);
      response.complete();

      expect((await pending).kind).toBe('AUTHENTICATED');
    });

    it('rejects registration while login is pending', async () => {
      const response =
        new Subject<AccessCredentialsResponse>();

      api.login.mockReturnValue(response);

      const pending = workflow.login(LOGIN);

      expect(
        await workflow.register(REGISTER),
      ).toEqual({ kind: 'BUSY' });

      expect(api.register).not.toHaveBeenCalled();

      response.next(CREDENTIALS);
      response.complete();

      await pending;
    });

    it('rejects login while registration is pending', async () => {
      const response =
        new Subject<OwnAccountResponse>();

      api.register.mockReturnValue(response);

      const pending = workflow.register(REGISTER);

      expect(
        await workflow.login(LOGIN),
      ).toEqual({ kind: 'BUSY' });

      expect(api.login).not.toHaveBeenCalled();

      response.next(ACCOUNT);
      response.complete();

      await pending;
    });

    it('rejects duplicate registration without queueing', async () => {
      const response =
        new Subject<OwnAccountResponse>();

      api.register.mockReturnValue(response);

      const pending = workflow.register(REGISTER);

      expect(
        await workflow.register(REGISTER),
      ).toEqual({ kind: 'BUSY' });

      response.next(ACCOUNT);
      response.complete();

      await pending;

      expect(api.register).toHaveBeenCalledTimes(1);
    });

    it('holds the exclusive gate during account retrieval', async () => {
      const response =
        new Subject<OwnAccountResponse>();

      let entered!: () => void;

      const accountRequested = new Promise<void>(
        (resolve) => {
          entered = resolve;
        },
      );

      api.me.mockImplementation(() => {
        entered();
        return response;
      });

      const pending = workflow.login(LOGIN);

      await accountRequested;

      expect(
        session.isExclusiveOperationPending(),
      ).toBe(true);

      expect(state.getAccessToken()).toBeNull();

      expect(
        await session.refreshSession(),
      ).toEqual({ kind: 'UNAVAILABLE' });

      expect(
        await session.restoreSession(),
      ).toEqual({ kind: 'UNAVAILABLE' });

      expect(
        await session.getValidAccessToken(),
      ).toBeNull();

      expect(
        await workflow.login(LOGIN),
      ).toEqual({ kind: 'BUSY' });

      response.next(ACCOUNT);
      response.complete();

      expect((await pending).kind).toBe('AUTHENTICATED');
    });

    it('rejects many concurrent login requests', async () => {
      const response =
        new Subject<AccessCredentialsResponse>();

      api.login.mockReturnValue(response);

      const pending = workflow.login(LOGIN);

      const results = await Promise.all(
        Array.from(
          { length: 50 },
          () => workflow.login(LOGIN),
        ),
      );

      for (const result of results) {
        expect(result).toEqual({ kind: 'BUSY' });
      }

      expect(api.login).toHaveBeenCalledTimes(1);

      response.next(CREDENTIALS);
      response.complete();

      await pending;
    });
  });

  describe('Superseded responses', () => {
    beforeEach(() => {
      initializeAnonymous();
    });

    it('rejects a superseded registration response', async () => {
      const response =
        new Subject<OwnAccountResponse>();

      api.register.mockReturnValue(response);

      const pending = workflow.register(REGISTER);

      state.clearSession();

      response.next(ACCOUNT);
      response.complete();

      expect(await pending).toEqual({
        kind: 'SUPERSEDED',
      });
    });

    it('rejects a superseded registration failure', async () => {
      const response =
        new Subject<OwnAccountResponse>();

      api.register.mockReturnValue(response);

      const pending = workflow.register(REGISTER);

      state.clearSession();

      response.error(httpFailure(503));

      expect(await pending).toEqual({
        kind: 'SUPERSEDED',
      });
    });

    it('rejects superseded login credentials before account retrieval', async () => {
      const response =
        new Subject<AccessCredentialsResponse>();

      api.login.mockReturnValue(response);

      const pending = workflow.login(LOGIN);

      state.clearSession();

      response.next(CREDENTIALS);
      response.complete();

      expect(await pending).toEqual({
        kind: 'SUPERSEDED',
      });

      expect(api.me).not.toHaveBeenCalled();
      expect(state.getAccessToken()).toBeNull();
    });

    it('does not clear newer state after a superseded login failure', async () => {
      const response =
        new Subject<AccessCredentialsResponse>();

      api.login.mockReturnValue(response);

      const pending = workflow.login(LOGIN);

      authenticate();

      const generation = state.getGeneration();

      response.error(httpFailure(401));

      expect(await pending).toEqual({
        kind: 'SUPERSEDED',
      });

      expect(state.getGeneration()).toBe(generation);
      expect(state.status()).toBe('AUTHENTICATED');
    });

    it('does not overwrite newer state after account retrieval', async () => {
      const response =
        new Subject<OwnAccountResponse>();

      let entered!: () => void;

      const accountRequested = new Promise<void>(
        (resolve) => {
          entered = resolve;
        },
      );

      api.me.mockImplementation(() => {
        entered();
        return response;
      });

      const pending = workflow.login(LOGIN);

      await accountRequested;

      const generation = state.beginAuthentication();

      const otherAccount = {
        ...ACCOUNT,
        id: OTHER_ID,
      };

      const otherCredentials = {
        ...CREDENTIALS,
        userId: OTHER_ID,
        accessToken: 'other.fixture.signature',
      };

      expect(
        state.establishSession(
          generation,
          otherCredentials,
          otherAccount,
          NOW,
        ),
      ).toBe(true);

      response.next(ACCOUNT);
      response.complete();

      expect(await pending).toEqual({
        kind: 'SUPERSEDED',
      });

      expect(state.account()?.id).toBe(OTHER_ID);

      expect(
        state.getAccessToken(),
      ).toBe(otherCredentials.accessToken);
    });
  });

  describe('Partial login recovery', () => {
    beforeEach(() => {
      initializeAnonymous();
    });

    it('never compensates a successful login', async () => {
      expect(
        await workflow.login(LOGIN),
      ).toEqual({
        kind: 'AUTHENTICATED',
        account: ACCOUNT,
        sessionLifecycleId: expect.any(Number),
      });

      expect(api.logout).not.toHaveBeenCalled();
      expect(api.refresh).not.toHaveBeenCalled();
    });

    it.each([400, 401, 403, 409, 429, 500, 503, 0])(
      'does not compensate a login rejected with HTTP %i',
      async (status) => {
        api.login.mockReturnValue(
          throwError(() => httpFailure(status)),
        );

        await workflow.login(LOGIN);

        expect(api.logout).not.toHaveBeenCalled();
        expect(api.me).not.toHaveBeenCalled();
        expect(api.refresh).not.toHaveBeenCalled();
        expect(api.login).toHaveBeenCalledTimes(1);
        expect(state.getAccessToken()).toBeNull();
      },
    );

    it.each([
      [400, 'INVALID_REQUEST'],
      [401, 'UNAVAILABLE'],
      [403, 'FORBIDDEN'],
      [404, 'UNAVAILABLE'],
      [409, 'CONFLICT'],
      [429, 'RATE_LIMITED'],
      [500, 'UNAVAILABLE'],
      [503, 'UNAVAILABLE'],
      [0, 'UNAVAILABLE'],
    ])(
      'compensates account HTTP %i and returns %s',
      async (status, kind) => {
        api.me.mockReturnValue(
          throwError(() => httpFailure(status)),
        );

        expect(
          await workflow.login(LOGIN),
        ).toEqual({ kind });

        expect(
          api.logout,
        ).toHaveBeenCalledExactlyOnceWith(
          CREDENTIALS.accessToken,
        );

        expect(api.login).toHaveBeenCalledTimes(1);
        expect(api.me).toHaveBeenCalledTimes(1);
        expect(api.refresh).not.toHaveBeenCalled();

        expect(state.status()).toBe('ANONYMOUS');
        expect(state.account()).toBeNull();
        expect(state.getAccessToken()).toBeNull();

        expect(
          session.isExclusiveOperationPending(),
        ).toBe(false);
      },
    );

    it('compensates an account identity mismatch', async () => {
      api.me.mockReturnValue(
        of({
          ...ACCOUNT,
          id: OTHER_ID,
        }),
      );

      expect(
        await workflow.login(LOGIN),
      ).toEqual({
        kind: 'INVALID_RESPONSE',
      });

      expect(
        api.logout,
      ).toHaveBeenCalledExactlyOnceWith(
        CREDENTIALS.accessToken,
      );

      expect(state.getAccessToken()).toBeNull();
    });

    it('compensates a malformed account response', async () => {
      api.me.mockReturnValue(
        throwError(
          () => new AuthResponseValidationError(),
        ),
      );

      expect(
        await workflow.login(LOGIN),
      ).toEqual({
        kind: 'INVALID_RESPONSE',
      });

      expect(
        api.logout,
      ).toHaveBeenCalledExactlyOnceWith(
        CREDENTIALS.accessToken,
      );
    });

    it('compensates an unexpected account exception', async () => {
      api.me.mockImplementation(() => {
        throw new Error('Synthetic private detail');
      });

      expect(
        await workflow.login(LOGIN),
      ).toEqual({
        kind: 'UNAVAILABLE',
      });

      expect(
        api.logout,
      ).toHaveBeenCalledExactlyOnceWith(
        CREDENTIALS.accessToken,
      );
    });

    it.each([400, 401, 403, 409, 429, 500, 503, 0])(
      'reports unconfirmed cleanup for logout HTTP %i',
      async (status) => {
        api.me.mockReturnValue(
          throwError(() => httpFailure(503)),
        );

        api.logout.mockReturnValue(
          throwError(() => httpFailure(status)),
        );

        const result = await workflow.login(LOGIN);

        expect(result).toEqual({
          kind: 'SESSION_CLEANUP_UNCONFIRMED',
        });
        expect(TestBed.inject(AuthRecoveryService).required()).toBe(true);

        expect(Object.isFrozen(result)).toBe(true);

        expect(Object.keys(result)).toEqual(['kind']);

        expect(api.logout).toHaveBeenCalledTimes(1);
        expect(api.login).toHaveBeenCalledTimes(1);
        expect(api.refresh).not.toHaveBeenCalled();

        expect(state.status()).toBe('ANONYMOUS');
        expect(state.getAccessToken()).toBeNull();

        expect(
          session.isExclusiveOperationPending(),
        ).toBe(false);
      },
    );

    it('reports a synchronous cleanup exception safely', async () => {
      api.me.mockReturnValue(
        throwError(() => httpFailure(503)),
      );

      api.logout.mockImplementation(() => {
        throw new Error('Synthetic private detail');
      });

      expect(
        await workflow.login(LOGIN),
      ).toEqual({
        kind: 'SESSION_CLEANUP_UNCONFIRMED',
      });

      expect(api.logout).toHaveBeenCalledTimes(1);
      expect(state.getAccessToken()).toBeNull();
    });

    it('reports malformed logout responses as unconfirmed', async () => {
      api.me.mockReturnValue(
        throwError(() => httpFailure(503)),
      );

      api.logout.mockReturnValue(
        throwError(
          () => new AuthResponseValidationError(),
        ),
      );

      expect(
        await workflow.login(LOGIN),
      ).toEqual({
        kind: 'SESSION_CLEANUP_UNCONFIRMED',
      });
    });

    it('does not use an invalid login token for cleanup', async () => {
      api.login.mockReturnValue(
        of({
          ...CREDENTIALS,
          accessToken: 'invalid token',
        }),
      );

      expect(
        await workflow.login(LOGIN),
      ).toEqual({
        kind: 'INVALID_RESPONSE',
      });

      expect(api.logout).not.toHaveBeenCalled();
      expect(api.me).not.toHaveBeenCalled();
      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('does not compensate a registration failure', async () => {
      api.register.mockReturnValue(
        throwError(() => httpFailure(503)),
      );

      await workflow.register(REGISTER);

      expect(api.logout).not.toHaveBeenCalled();
      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('keeps the exclusive gate until cleanup completes', async () => {
      const cleanup = new Subject<void>();

      let entered!: () => void;

      const cleanupStarted = new Promise<void>(
        (resolve) => {
          entered = resolve;
        },
      );

      api.me.mockReturnValue(
        throwError(() => httpFailure(503)),
      );

      api.logout.mockImplementation(() => {
        entered();
        return cleanup;
      });

      const pending = workflow.login(LOGIN);

      await cleanupStarted;

      expect(
        session.isExclusiveOperationPending(),
      ).toBe(true);

      expect(
        await workflow.login(LOGIN),
      ).toEqual({ kind: 'BUSY' });

      expect(
        await workflow.register(REGISTER),
      ).toEqual({ kind: 'BUSY' });

      expect(
        await session.refreshSession(),
      ).toEqual({ kind: 'UNAVAILABLE' });

      expect(
        await session.restoreSession(),
      ).toEqual({ kind: 'UNAVAILABLE' });

      expect(
        await session.getValidAccessToken(),
      ).toBeNull();

      expect(api.login).toHaveBeenCalledTimes(1);
      expect(api.logout).toHaveBeenCalledTimes(1);
      expect(api.register).not.toHaveBeenCalled();
      expect(api.refresh).not.toHaveBeenCalled();

      cleanup.next(undefined);
      cleanup.complete();

      expect(await pending).toEqual({
        kind: 'UNAVAILABLE',
      });

      expect(
        session.isExclusiveOperationPending(),
      ).toBe(false);
    });

    it('uses only the superseded login token for compensation', async () => {
      const response =
        new Subject<AccessCredentialsResponse>();

      api.login.mockReturnValue(response);

      const pending = workflow.login(LOGIN);

      const generation = state.beginAuthentication();

      const newerCredentials = {
        ...CREDENTIALS,
        userId: OTHER_ID,
        accessToken: 'newer.fixture.signature',
      };

      const newerAccount = {
        ...ACCOUNT,
        id: OTHER_ID,
      };

      expect(
        state.establishSession(
          generation,
          newerCredentials,
          newerAccount,
          NOW,
        ),
      ).toBe(true);

      const newerGeneration = state.getGeneration();

      response.next(CREDENTIALS);
      response.complete();

      expect(await pending).toEqual({
        kind: 'SUPERSEDED',
      });

      expect(
        api.logout,
      ).toHaveBeenCalledExactlyOnceWith(
        CREDENTIALS.accessToken,
      );

      expect(api.me).not.toHaveBeenCalled();

      expect(state.getGeneration()).toBe(
        newerGeneration,
      );

      expect(state.account()?.id).toBe(OTHER_ID);

      expect(state.getAccessToken()).toBe(
        newerCredentials.accessToken,
      );
    });

    it('preserves newer state when compensation fails', async () => {
      const response =
        new Subject<AccessCredentialsResponse>();

      api.login.mockReturnValue(response);

      api.logout.mockReturnValue(
        throwError(() => httpFailure(503)),
      );

      const pending = workflow.login(LOGIN);

      const generation = state.beginAuthentication();

      const newerCredentials = {
        ...CREDENTIALS,
        userId: OTHER_ID,
        accessToken: 'newer.fixture.signature',
      };

      expect(
        state.establishSession(
          generation,
          newerCredentials,
          {
            ...ACCOUNT,
            id: OTHER_ID,
          },
          NOW,
        ),
      ).toBe(true);

      const newerGeneration = state.getGeneration();

      response.next(CREDENTIALS);
      response.complete();

      expect(await pending).toEqual({
        kind: 'SESSION_CLEANUP_UNCONFIRMED',
      });
      expect(TestBed.inject(AuthRecoveryService).required()).toBe(true);

      expect(
        api.logout,
      ).toHaveBeenCalledExactlyOnceWith(
        CREDENTIALS.accessToken,
      );

      expect(state.getGeneration()).toBe(
        newerGeneration,
      );

      expect(state.getAccessToken()).toBe(
        newerCredentials.accessToken,
      );

      expect(state.account()?.id).toBe(OTHER_ID);
    });

    it('releases the gate after asynchronous cleanup failure', async () => {
      const cleanup = new Subject<void>();

      let entered!: () => void;

      const cleanupStarted = new Promise<void>(
        (resolve) => {
          entered = resolve;
        },
      );

      api.me.mockReturnValue(
        throwError(() => httpFailure(503)),
      );

      api.logout.mockImplementation(() => {
        entered();
        return cleanup;
      });

      const pending = workflow.login(LOGIN);

      await cleanupStarted;

      expect(
        session.isExclusiveOperationPending(),
      ).toBe(true);

      cleanup.error(httpFailure(503));

      expect(await pending).toEqual({
        kind: 'SESSION_CLEANUP_UNCONFIRMED',
      });
      expect(TestBed.inject(AuthRecoveryService).required()).toBe(true);

      expect(
        session.isExclusiveOperationPending(),
      ).toBe(false);

      expect(api.logout).toHaveBeenCalledTimes(1);
      expect(api.refresh).not.toHaveBeenCalled();
    });
  });

});
