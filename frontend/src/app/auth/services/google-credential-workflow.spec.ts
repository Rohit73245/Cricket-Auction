import { AuthRecoveryService } from './auth-recovery.service';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { of, Subject, throwError } from 'rxjs';

import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';
import { AuthStateService } from '../state/auth-state.service';
import { GoogleAuthWorkflowService } from './google-auth-workflow.service';

import type {
  OwnAccountResponse,
  AccessCredentialsResponse,
} from '../models/auth.models';

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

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

describe('Google credential authentication workflow', () => {
  const NOW = Date.parse('2026-12-12T10:00:00.000Z');

  const CHALLENGE = {
    nonce: 'A'.repeat(43),
    expiresAt: new Date(NOW + 120_000).toISOString(),
  };

  const GOOGLE_CREDENTIAL = 'header.payload.signature';

  const AUTHENTICATED = {
    ...CREDENTIALS,
    status: 'AUTHENTICATED',
  };

  const ENROLLMENT = {
    status: 'REGISTRATION_REQUIRED',
    token: 'C'.repeat(42) + 'A',
    fullName: 'Fixture User',
    expiresAt: new Date(NOW + 300_000).toISOString(),
  };

  const api = {
    googleChallenge: vi.fn(),
    googleLogin: vi.fn(),
    me: vi.fn(),
    logout: vi.fn(),
  };

  let workflow: GoogleAuthWorkflowService;
  let state: AuthStateService;
  let session: AuthSessionService;

  function initializeAnonymous(): void {
    const generation = state.beginRestoration();
    state.finishAsAnonymous(generation);
  }

  async function prepare(): Promise<void> {
    initializeAnonymous();

    expect(
      (await workflow.requestChallenge()).kind,
    ).toBe('CHALLENGE_READY');
  }

  function authenticate() {
    return workflow.authenticate(
      GOOGLE_CREDENTIAL,
      CHALLENGE.nonce,
    );
  }

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);

    for (const mock of Object.values(api)) {
      mock.mockReset();
    }

    api.googleChallenge.mockReturnValue(of(CHALLENGE));
    api.googleLogin.mockReturnValue(of(AUTHENTICATED));
    api.me.mockReturnValue(of(ACCOUNT));
    api.logout.mockReturnValue(of(undefined));

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthApiService,
          useValue: api,
        },
      ],
    });

    workflow = TestBed.inject(GoogleAuthWorkflowService);
    state = TestBed.inject(AuthStateService);
    session = TestBed.inject(AuthSessionService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('rejects authentication before initialization', async () => {
    expect(await authenticate()).toEqual({
      kind: 'NOT_INITIALIZED',
    });

    expect(api.googleLogin).not.toHaveBeenCalled();
  });

  it('rejects authentication without a challenge', async () => {
    initializeAnonymous();

    expect(await authenticate()).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(api.googleLogin).not.toHaveBeenCalled();
  });

  it('rejects authentication for an existing local session', async () => {
    initializeAnonymous();

    const generation = state.beginAuthentication();

    expect(state.establishSession(
      generation,
      CREDENTIALS,
      ACCOUNT,
      NOW,
    )).toBe(true);

    expect(await authenticate()).toEqual({
      kind: 'ALREADY_AUTHENTICATED',
    });

    expect(api.googleLogin).not.toHaveBeenCalled();
    expect(state.status()).toBe('AUTHENTICATED');
  });

  it('rejects challenge issuance for an authenticated user', async () => {
    initializeAnonymous();

    const generation = state.beginAuthentication();

    expect(state.establishSession(
      generation,
      CREDENTIALS,
      ACCOUNT,
      NOW,
    )).toBe(true);

    expect(await workflow.requestChallenge()).toEqual({
      kind: 'ALREADY_AUTHENTICATED',
    });

    expect(api.googleChallenge).not.toHaveBeenCalled();
  });

  it('establishes an existing Google account session', async () => {
    await prepare();

    expect(await authenticate()).toEqual({
      kind: 'AUTHENTICATED',
      account: ACCOUNT,
      sessionLifecycleId: state.getSessionLifecycleId(),
    });

    expect(Number.isSafeInteger(
      state.getSessionLifecycleId(),
    )).toBe(true);

    expect(state.status()).toBe('AUTHENTICATED');
    expect(state.account()).toEqual(ACCOUNT);

    expect(state.getAccessToken()).toBe(
      CREDENTIALS.accessToken,
    );

    expect(api.logout).not.toHaveBeenCalled();
  });

  it('submits only the credential and bound nonce', async () => {
    await prepare();
    await authenticate();

    expect(api.googleLogin).toHaveBeenCalledExactlyOnceWith({
      credential: GOOGLE_CREDENTIAL,
      nonce: CHALLENGE.nonce,
    });
  });

  it('retrieves the account using the issued token', async () => {
    await prepare();
    await authenticate();

    expect(api.me).toHaveBeenCalledExactlyOnceWith(
      CREDENTIALS.accessToken,
    );
  });

  it('does not expose access credentials in the result', async () => {
    await prepare();

    const result = await authenticate();

    expect(JSON.stringify(result)).not.toContain(
      CREDENTIALS.accessToken,
    );

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('consumes the local challenge after authentication', async () => {
    await prepare();
    await authenticate();

    expect(workflow.hasPendingChallenge()).toBe(false);
    expect(api.googleLogin).toHaveBeenCalledTimes(1);
  });

  it('rejects an older callback without consuming the current challenge', async () => {
    await prepare();

    expect(await workflow.authenticate(
      GOOGLE_CREDENTIAL,
      'B'.repeat(43),
    )).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(workflow.hasPendingChallenge()).toBe(true);
    expect(api.googleLogin).not.toHaveBeenCalled();
  });

  it('rejects an expired challenge', async () => {
    await prepare();

    vi.mocked(Date.now).mockReturnValue(NOW + 120_000);

    expect(await authenticate()).toEqual({
      kind: 'EXPIRED',
    });

    expect(api.googleLogin).not.toHaveBeenCalled();
    expect(workflow.hasPendingChallenge()).toBe(false);
  });

  it.each([
    '',
    'invalid',
    'a.b',
    'a.b.c.d',
    'a.b.c ',
    'a.b.c\n',
    'a.b.c=',
    'a.b.' + 'c'.repeat(16385),
  ])('rejects malformed credential %j', async (credential) => {
    await prepare();

    expect(await workflow.authenticate(
      credential,
      CHALLENGE.nonce,
    )).toEqual({
      kind: 'INVALID_REQUEST',
    });

    expect(api.googleLogin).not.toHaveBeenCalled();
  });

  it('returns new-account enrollment metadata only', async () => {
    await prepare();

    api.googleLogin.mockReturnValue(of(ENROLLMENT));

    const result = await authenticate();

    expect(result).toEqual({
      kind: 'REGISTRATION_REQUIRED',
      enrollmentIdentity: workflow.getPendingEnrollmentIdentity(),
      fullName: ENROLLMENT.fullName,
      expiresAt: ENROLLMENT.expiresAt,
    });

    expect(result.kind).toBe('REGISTRATION_REQUIRED');

    if (result.kind !== 'REGISTRATION_REQUIRED') {
      throw new Error('Expected enrollment result');
    }

    expect(typeof result.enrollmentIdentity).toBe('symbol');

    expect(result.enrollmentIdentity)
      .toBe(workflow.getPendingEnrollmentIdentity());

    expect(Object.isFrozen(result)).toBe(true);

    expect(JSON.stringify(result)).not.toContain(
      ENROLLMENT.token,
    );

    expect(state.status()).toBe('ANONYMOUS');
    expect(state.getAccessToken()).toBeNull();
    expect(api.me).not.toHaveBeenCalled();
  });

  it('retains only safe enrollment metadata for the UI', async () => {
    await prepare();

    api.googleLogin.mockReturnValue(of(ENROLLMENT));
    await authenticate();

    expect(workflow.getPendingEnrollment()).toEqual({
      fullName: ENROLLMENT.fullName,
      expiresAt: ENROLLMENT.expiresAt,
    });

    expect(Object.isFrozen(
      workflow.getPendingEnrollment(),
    )).toBe(true);
  });

  it('supports the approved missing-name fallback', async () => {
    await prepare();

    api.googleLogin.mockReturnValue(of({
      ...ENROLLMENT,
      fullName: null,
    }));

    expect(await authenticate()).toEqual({
      kind: 'REGISTRATION_REQUIRED',
      enrollmentIdentity: workflow.getPendingEnrollmentIdentity(),
      fullName: null,
      expiresAt: ENROLLMENT.expiresAt,
    });
  });

  it('rejects expired enrollment responses', async () => {
    await prepare();

    api.googleLogin.mockReturnValue(of({
      ...ENROLLMENT,
      expiresAt: new Date(NOW).toISOString(),
    }));

    expect(await authenticate()).toEqual({
      kind: 'EXPIRED',
    });

    expect(workflow.getPendingEnrollment()).toBeNull();
  });

  it('clears enrollment metadata after expiry', async () => {
    await prepare();

    api.googleLogin.mockReturnValue(of(ENROLLMENT));
    await authenticate();

    vi.mocked(Date.now).mockReturnValue(NOW + 300_000);

    expect(workflow.getPendingEnrollment()).toBeNull();
  });

  it('clears enrollment on cancellation', async () => {
    await prepare();

    api.googleLogin.mockReturnValue(of(ENROLLMENT));
    await authenticate();

    workflow.cancel();

    expect(workflow.getPendingEnrollment()).toBeNull();
  });

  it('invalidates enrollment after a generation change', async () => {
    await prepare();

    api.googleLogin.mockReturnValue(of(ENROLLMENT));
    await authenticate();

    state.clearSession();

    expect(workflow.getPendingEnrollment()).toBeNull();
  });

  it('rejects repeated credential submission after enrollment', async () => {
    await prepare();

    api.googleLogin.mockReturnValue(of(ENROLLMENT));
    await authenticate();

    expect(await authenticate()).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(api.googleLogin).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed enrollment responses', async () => {
    await prepare();

    api.googleLogin.mockReturnValue(of({
      ...ENROLLMENT,
      fullName: 123,
    }));

    expect(await authenticate()).toEqual({
      kind: 'INVALID_RESPONSE',
    });

    expect(workflow.getPendingEnrollment()).toBeNull();
  });

  it('compensates when account identity does not match', async () => {
    await prepare();

    api.me.mockReturnValue(of({
      ...ACCOUNT,
      id: '22222222-2222-4222-8222-222222222222',
    }));

    expect(await authenticate()).toEqual({
      kind: 'INVALID_RESPONSE',
    });

    expect(api.logout).toHaveBeenCalledExactlyOnceWith(
      CREDENTIALS.accessToken,
    );

    expect(state.status()).toBe('ANONYMOUS');
  });

  it('compensates when account retrieval fails', async () => {
    await prepare();

    api.me.mockReturnValue(
      throwError(() => new HttpErrorResponse({
        status: 503,
      })),
    );

    expect(await authenticate()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(api.logout).toHaveBeenCalledExactlyOnceWith(
      CREDENTIALS.accessToken,
    );
  });

  it('reports unconfirmed session cleanup', async () => {
    await prepare();

    api.me.mockReturnValue(
      throwError(() => new Error('account failure')),
    );

    api.logout.mockReturnValue(
      throwError(() => new Error('cleanup failure')),
    );

    expect(await authenticate()).toEqual({
      kind: 'SESSION_CLEANUP_UNCONFIRMED',
    });
    expect(TestBed.inject(AuthRecoveryService).required()).toBe(true);

    expect(state.status()).toBe('ANONYMOUS');
    expect(session.isExclusiveOperationPending()).toBe(false);
  });

  it('compensates a session issued after cancellation', async () => {
    await prepare();

    const response = new Subject<typeof AUTHENTICATED>();

    api.googleLogin.mockReturnValue(response);

    const pending = authenticate();

    workflow.cancel();

    response.next(AUTHENTICATED);
    response.complete();

    expect(await pending).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(api.logout).toHaveBeenCalledExactlyOnceWith(
      CREDENTIALS.accessToken,
    );

    expect(api.me).not.toHaveBeenCalled();
  });

  it('discards enrollment returned after cancellation', async () => {
    await prepare();

    const response = new Subject<typeof ENROLLMENT>();

    api.googleLogin.mockReturnValue(response);

    const pending = authenticate();

    workflow.cancel();

    response.next(ENROLLMENT);
    response.complete();

    expect(await pending).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(workflow.getPendingEnrollment()).toBeNull();
    expect(api.logout).not.toHaveBeenCalled();
  });


  function establishNewerSession(): string {
    const newerId =
      '33333333-3333-4333-8333-333333333333';

    const newerToken = 'newer.payload.signature';

    expect(newerId).not.toBe(CREDENTIALS.userId);
    expect(newerToken).not.toBe(CREDENTIALS.accessToken);

    state.clearSession();

    const generation = state.beginAuthentication();

    expect(state.establishSession(
      generation,
      {
        ...CREDENTIALS,
        userId: newerId,
        accessToken: newerToken,
      },
      {
        ...ACCOUNT,
        id: newerId,
      },
      NOW,
    )).toBe(true);

    return newerToken;
  }

  it('preserves a newer session when Google login returns late', async () => {
    await prepare();

    const response = new Subject<typeof AUTHENTICATED>();

    api.googleLogin.mockReturnValue(response);

    const pending = authenticate();

    expect(api.googleLogin).toHaveBeenCalledTimes(1);

    const newerToken = establishNewerSession();
    const generation = state.getGeneration();

    response.next(AUTHENTICATED);
    response.complete();

    expect(await pending).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(state.status()).toBe('AUTHENTICATED');
    expect(state.getAccessToken()).toBe(newerToken);
    expect(state.getGeneration()).toBe(generation);

    expect(api.me).not.toHaveBeenCalled();

    expect(api.logout).toHaveBeenCalledExactlyOnceWith(
      CREDENTIALS.accessToken,
    );
  });

  it('preserves a newer session when enrollment returns late', async () => {
    await prepare();

    const response = new Subject<typeof ENROLLMENT>();

    api.googleLogin.mockReturnValue(response);

    const pending = authenticate();

    expect(api.googleLogin).toHaveBeenCalledTimes(1);

    const newerToken = establishNewerSession();
    const generation = state.getGeneration();

    response.next(ENROLLMENT);
    response.complete();

    expect(await pending).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(workflow.getPendingEnrollment()).toBeNull();
    expect(state.getAccessToken()).toBe(newerToken);
    expect(state.getGeneration()).toBe(generation);

    expect(api.logout).not.toHaveBeenCalled();
  });

  it('preserves a newer session during account retrieval', async () => {
    await prepare();

    const response = new Subject<typeof ACCOUNT>();

    api.me.mockReturnValue(response);

    const pending = authenticate();

    await Promise.resolve();

    expect(api.me).toHaveBeenCalledExactlyOnceWith(
      CREDENTIALS.accessToken,
    );

    const newerToken = establishNewerSession();
    const generation = state.getGeneration();

    response.next(ACCOUNT);
    response.complete();

    expect(await pending).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(state.getAccessToken()).toBe(newerToken);
    expect(state.getGeneration()).toBe(generation);

    expect(api.logout).toHaveBeenCalledExactlyOnceWith(
      CREDENTIALS.accessToken,
    );
  });

  it('compensates after cancellation during account retrieval', async () => {
    await prepare();

    const response = new Subject<typeof ACCOUNT>();

    api.me.mockReturnValue(response);

    const pending = authenticate();

    await Promise.resolve();

    expect(api.me).toHaveBeenCalledTimes(1);

    workflow.cancel();

    response.next(ACCOUNT);
    response.complete();

    expect(await pending).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(state.status()).toBe('ANONYMOUS');
    expect(state.getAccessToken()).toBeNull();

    expect(api.logout).toHaveBeenCalledExactlyOnceWith(
      CREDENTIALS.accessToken,
    );

    expect(session.isExclusiveOperationPending()).toBe(false);
  });

  it('preserves a newer session even when compensation fails', async () => {
    await prepare();

    const response = new Subject<typeof AUTHENTICATED>();

    api.googleLogin.mockReturnValue(response);

    api.logout.mockReturnValue(
      throwError(() => new Error('cleanup failed')),
    );

    const pending = authenticate();

    expect(api.googleLogin).toHaveBeenCalledTimes(1);

    const newerToken = establishNewerSession();
    const generation = state.getGeneration();

    response.next(AUTHENTICATED);
    response.complete();

    expect(await pending).toEqual({
      kind: 'SESSION_CLEANUP_UNCONFIRMED',
    });
    expect(TestBed.inject(AuthRecoveryService).required()).toBe(true);

    expect(state.getAccessToken()).toBe(newerToken);
    expect(state.getGeneration()).toBe(generation);

    expect(api.logout).toHaveBeenCalledExactlyOnceWith(
      CREDENTIALS.accessToken,
    );

    expect(session.isExclusiveOperationPending()).toBe(false);
  });

  it('preserves a newer session after a delayed Google error', async () => {
    await prepare();

    const response = new Subject<typeof AUTHENTICATED>();

    api.googleLogin.mockReturnValue(response);

    const pending = authenticate();

    expect(api.googleLogin).toHaveBeenCalledTimes(1);

    const newerToken = establishNewerSession();
    const generation = state.getGeneration();

    response.error(new HttpErrorResponse({
      status: 401,
    }));

    expect(await pending).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(state.getAccessToken()).toBe(newerToken);
    expect(state.getGeneration()).toBe(generation);

    expect(api.logout).not.toHaveBeenCalled();
  });

  it('rejects concurrent credential submission', async () => {
    await prepare();

    const response = new Subject<typeof AUTHENTICATED>();

    api.googleLogin.mockReturnValue(response);

    const pending = authenticate();

    expect(await authenticate()).toEqual({
      kind: 'BUSY',
    });

    response.next(AUTHENTICATED);
    response.complete();

    expect((await pending).kind).toBe('AUTHENTICATED');
    expect(api.googleLogin).toHaveBeenCalledTimes(1);
  });

  it.each([
    [400, 'INVALID_REQUEST'],
    [401, 'INVALID_CREDENTIALS'],
    [403, 'FORBIDDEN'],
    [409, 'CONFLICT'],
    [429, 'RATE_LIMITED'],
    [503, 'UNAVAILABLE'],
  ])('sanitizes Google HTTP status %s', async (status, kind) => {
    await prepare();

    api.googleLogin.mockReturnValue(
      throwError(() => new HttpErrorResponse({
        status: Number(status),
        error: { privateDetails: 'secret' },
      })),
    );

    expect(await authenticate()).toEqual({ kind });

    expect(api.logout).not.toHaveBeenCalled();
    expect(state.status()).toBe('ANONYMOUS');
    expect(session.isExclusiveOperationPending()).toBe(false);
  });

  it('retains its original lifecycle ID after session clearing', async () => {
    await prepare();

    const result = await authenticate();

    expect(result.kind).toBe('AUTHENTICATED');

    if (result.kind !== 'AUTHENTICATED') {
      throw new Error('Expected successful authentication');
    }

    const originalLifecycleId = result.sessionLifecycleId;

    expect(Number.isSafeInteger(originalLifecycleId))
      .toBe(true);

    expect(originalLifecycleId)
      .toBe(state.getSessionLifecycleId());

    state.clearSession();

    expect(state.getSessionLifecycleId()).toBeNull();

    expect(result.sessionLifecycleId)
      .toBe(originalLifecycleId);
  });

  it('retains its original lifecycle ID after same-account session replacement', async () => {
    await prepare();

    const result = await authenticate();

    if (result.kind !== 'AUTHENTICATED') {
      throw new Error('Expected successful authentication');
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

    expect(state.account()).toEqual(result.account);
  });

  it('does not expose credentials in the authenticated result', async () => {
    await prepare();

    const result = await authenticate();

    if (result.kind !== 'AUTHENTICATED') {
      throw new Error('Expected successful authentication');
    }

    expect(Object.keys(result).sort()).toEqual([
      'account',
      'kind',
      'sessionLifecycleId',
    ]);

    expect(result.account).toEqual(ACCOUNT);

    expect(Object.isFrozen(result)).toBe(true);

    expect(Object.isFrozen(result.account)).toBe(true);
  });

});
