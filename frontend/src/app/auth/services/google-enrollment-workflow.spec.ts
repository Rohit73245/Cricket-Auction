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

describe('Google enrollment completion workflow', () => {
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
    googleEnrollment: vi.fn(),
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


  const COMPLETED = {
    ...CREDENTIALS,
    status: 'AUTHENTICATED',
    account: ACCOUNT,
  };

  async function prepareEnrollment(
    fullName: string | null = ACCOUNT.fullName,
  ): Promise<void> {
    await prepare();

    api.googleLogin.mockReturnValue(
      of({ ...ENROLLMENT, fullName }),
    );

    expect((await authenticate()).kind)
      .toBe('REGISTRATION_REQUIRED');

    api.googleEnrollment.mockReturnValue(
      of(COMPLETED),
    );
  }

  function complete(
    username = ACCOUNT.username,
    fullName?: string,
  ) {
    return workflow.completeEnrollment(
      username,
      fullName,
    );
  }

  it('rejects completion before initialization', async () => {
    expect(await complete()).toEqual({
      kind: 'NOT_INITIALIZED',
    });

    expect(api.googleEnrollment)
      .not.toHaveBeenCalled();
  });

  it('rejects completion without enrollment', async () => {
    initializeAnonymous();

    expect(await complete()).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(api.googleEnrollment)
      .not.toHaveBeenCalled();
  });

  it('establishes the authenticated account', async () => {
    await prepareEnrollment();

    expect(await complete()).toEqual({
      kind: 'AUTHENTICATED',
      account: ACCOUNT,
      sessionLifecycleId: state.getSessionLifecycleId(),
    });

    expect(Number.isSafeInteger(
      state.getSessionLifecycleId(),
    )).toBe(true);

    expect(state.status()).toBe('AUTHENTICATED');
    expect(workflow.getPendingEnrollment()).toBeNull();

    expect(api.googleEnrollment)
      .toHaveBeenCalledTimes(1);

    expect(api.logout).not.toHaveBeenCalled();
  });

  it('sends only token and username for a verified name', async () => {
    await prepareEnrollment();

    await complete();

    expect(api.googleEnrollment)
      .toHaveBeenCalledWith({
        token: ENROLLMENT.token,
        username: ACCOUNT.username,
      });
  });

  it('ignores a client replacement of the verified name', async () => {
    await prepareEnrollment();

    expect((await complete(
      ACCOUNT.username,
      'Untrusted Replacement',
    )).kind).toBe('AUTHENTICATED');

    expect(api.googleEnrollment)
      .toHaveBeenCalledWith({
        token: ENROLLMENT.token,
        username: ACCOUNT.username,
      });
  });

  it('accepts the required fallback name', async () => {
    await prepareEnrollment(null);

    expect((await complete(
      ACCOUNT.username,
      '  Fixture User  ',
    )).kind).toBe('AUTHENTICATED');

    expect(api.googleEnrollment)
      .toHaveBeenCalledWith({
        token: ENROLLMENT.token,
        username: ACCOUNT.username,
        fullName: ACCOUNT.fullName,
      });
  });

  it.each([
    undefined,
    '',
    ' ',
    'A',
    'A'.repeat(101),
    'Invalid\u0000Name',
  ])('rejects invalid fallback name %#', async fullName => {
    await prepareEnrollment(null);

    expect(await complete(
      ACCOUNT.username,
      fullName,
    )).toEqual({
      kind: 'INVALID_REQUEST',
    });

    expect(api.googleEnrollment)
      .not.toHaveBeenCalled();

    expect(workflow.getPendingEnrollment())
      .not.toBeNull();
  });

  it.each([
    '',
    'ab',
    'a'.repeat(21),
    'invalid username',
    'invalid@username',
    'नाम',
    ' valid_user',
    'valid_user ',
  ])('rejects invalid username %#', async username => {
    await prepareEnrollment();

    expect(await complete(username)).toEqual({
      kind: 'INVALID_REQUEST',
    });

    expect(api.googleEnrollment)
      .not.toHaveBeenCalled();

    expect(workflow.getPendingEnrollment())
      .not.toBeNull();
  });

  it('rejects an expired enrollment', async () => {
    await prepareEnrollment();

    vi.mocked(Date.now).mockReturnValue(
      Date.parse(ENROLLMENT.expiresAt),
    );

    expect(await complete()).toEqual({
      kind: 'EXPIRED',
    });

    expect(api.googleEnrollment)
      .not.toHaveBeenCalled();

    expect(workflow.getPendingEnrollment()).toBeNull();
  });

  it('does not expose the private enrollment token', async () => {
    await prepareEnrollment();

    expect(workflow.getPendingEnrollment()).toEqual({
      fullName: ACCOUNT.fullName,
      expiresAt: ENROLLMENT.expiresAt,
    });

    expect(JSON.stringify(
      workflow.getPendingEnrollment(),
    )).not.toContain(ENROLLMENT.token);
  });

  it('allows explicit retry after a conflict', async () => {
    await prepareEnrollment();

    api.googleEnrollment.mockReturnValueOnce(
      throwError(() => new HttpErrorResponse({
        status: 409,
      })),
    );

    expect(await complete()).toEqual({
      kind: 'CONFLICT',
    });

    expect(workflow.getPendingEnrollment())
      .not.toBeNull();

    expect(api.googleEnrollment)
      .toHaveBeenCalledTimes(1);

    const username = 'another_user';

    api.googleEnrollment.mockReturnValue(
      of({
        ...COMPLETED,
        account: { ...ACCOUNT, username },
      }),
    );

    expect((await complete(username)).kind)
      .toBe('AUTHENTICATED');

    expect(api.googleEnrollment)
      .toHaveBeenCalledTimes(2);
  });

  it('retains unexpired enrollment after rate limiting', async () => {
    await prepareEnrollment();

    api.googleEnrollment.mockReturnValueOnce(
      throwError(() => new HttpErrorResponse({
        status: 429,
      })),
    );

    expect(await complete()).toEqual({
      kind: 'RATE_LIMITED',
    });

    expect(workflow.getPendingEnrollment())
      .not.toBeNull();

    expect(api.googleEnrollment)
      .toHaveBeenCalledTimes(1);
  });

  it.each([
    [400, 'INVALID_REQUEST'],
    [401, 'EXPIRED'],
    [403, 'FORBIDDEN'],
    [0, 'UNAVAILABLE'],
    [500, 'UNAVAILABLE'],
    [503, 'UNAVAILABLE'],
  ] as const)(
    'discards enrollment after HTTP %s',
    async (status, kind) => {
      await prepareEnrollment();

      api.googleEnrollment.mockReturnValue(
        throwError(() => new HttpErrorResponse({
          status,
          error: 'private server detail',
        })),
      );

      expect(await complete()).toEqual({ kind });

      expect(workflow.getPendingEnrollment()).toBeNull();

      expect(api.googleEnrollment)
        .toHaveBeenCalledTimes(1);

      expect(state.status()).toBe('ANONYMOUS');
      expect(api.logout).not.toHaveBeenCalled();
    },
  );

  it('rejects malformed enrollment responses', async () => {
    await prepareEnrollment();

    api.googleEnrollment.mockReturnValue(
      of({ status: 'AUTHENTICATED' }),
    );

    expect(await complete()).toEqual({
      kind: 'INVALID_RESPONSE',
    });

    expect(workflow.getPendingEnrollment()).toBeNull();
    expect(state.status()).toBe('ANONYMOUS');
  });

  it.each([
    {
      id: '22222222-2222-4222-8222-222222222222',
    },
    { username: 'different_user' },
    { fullName: 'Different Name' },
  ])('rejects inconsistent account details %#', async changes => {
    await prepareEnrollment();

    api.googleEnrollment.mockReturnValue(
      of({
        ...COMPLETED,
        account: { ...ACCOUNT, ...changes },
      }),
    );

    expect(await complete()).toEqual({
      kind: 'INVALID_RESPONSE',
    });

    expect(api.logout)
      .toHaveBeenCalledWith(CREDENTIALS.accessToken);

    expect(state.status()).toBe('ANONYMOUS');
    expect(workflow.getPendingEnrollment()).toBeNull();
  });

  it('reports unconfirmed session compensation', async () => {
    await prepareEnrollment();

    api.googleEnrollment.mockReturnValue(
      of({
        ...COMPLETED,
        account: {
          ...ACCOUNT,
          username: 'different_user',
        },
      }),
    );

    api.logout.mockReturnValue(
      throwError(() => new Error('private failure')),
    );

    expect(await complete()).toEqual({
      kind: 'SESSION_CLEANUP_UNCONFIRMED',
    });
    expect(TestBed.inject(AuthRecoveryService).required()).toBe(true);

    expect(state.status()).toBe('ANONYMOUS');
  });

  it('rejects duplicate enrollment submission', async () => {
    await prepareEnrollment();

    const response = new Subject<typeof COMPLETED>();

    api.googleEnrollment.mockReturnValue(response);

    const pending = complete();

    expect(await complete()).toEqual({
      kind: 'BUSY',
    });

    response.next(COMPLETED);
    response.complete();

    expect((await pending).kind).toBe('AUTHENTICATED');

    expect(api.googleEnrollment)
      .toHaveBeenCalledTimes(1);

    expect(session.isExclusiveOperationPending())
      .toBe(false);
  });

  it('compensates a successful response after cancellation', async () => {
    await prepareEnrollment();

    const response = new Subject<typeof COMPLETED>();

    api.googleEnrollment.mockReturnValue(response);

    const pending = complete();

    workflow.cancel();

    response.next(COMPLETED);
    response.complete();

    expect(await pending).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(api.logout)
      .toHaveBeenCalledWith(CREDENTIALS.accessToken);

    expect(state.status()).toBe('ANONYMOUS');
    expect(workflow.getPendingEnrollment()).toBeNull();
  });

  it('rejects completion after cancellation', async () => {
    await prepareEnrollment();

    workflow.cancel();

    expect(await complete()).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(api.googleEnrollment)
      .not.toHaveBeenCalled();
  });

  it('preserves a newer authenticated session', async () => {
    await prepareEnrollment();

    const response = new Subject<typeof COMPLETED>();

    api.googleEnrollment.mockReturnValue(response);

    const pending = complete();

    state.clearSession();

    const generation = state.beginAuthentication();

    const newerCredentials = {
      ...CREDENTIALS,
      accessToken: 'newer.header.signature',
    };

    expect(state.establishSession(
      generation,
      newerCredentials,
      ACCOUNT,
      NOW,
    )).toBe(true);

    response.next(COMPLETED);
    response.complete();

    expect(await pending).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(state.status()).toBe('AUTHENTICATED');

    expect(state.getAccessToken())
      .toBe(newerCredentials.accessToken);

    expect(api.logout)
      .toHaveBeenCalledWith(CREDENTIALS.accessToken);
  });

  describe('Scoped Google enrollment ownership', () => {
    async function prepareOwnedEnrollment(
      owner: symbol,
    ): Promise<void> {
      initializeAnonymous();

      expect((await workflow.requestChallenge(owner)).kind)
        .toBe('CHALLENGE_READY');

      api.googleLogin.mockReturnValue(of(ENROLLMENT));

      expect((await authenticate()).kind)
        .toBe('REGISTRATION_REQUIRED');

      api.googleEnrollment.mockReturnValue(of(COMPLETED));
    }

    it('protects enrollment from unrelated cancellation', async () => {
      const owner = Symbol('owner');
      const other = Symbol('other');

      await prepareOwnedEnrollment(owner);

      expect(workflow.cancelOwnedAttempt(other)).toBe(false);

      expect(workflow.getPendingEnrollment()).toEqual({
        fullName: ENROLLMENT.fullName,
        expiresAt: ENROLLMENT.expiresAt,
      });

      expect((await complete()).kind).toBe('AUTHENTICATED');
    });

    it('rejects replacement by another scoped challenge', async () => {
      const owner = Symbol('owner');
      const other = Symbol('other');

      await prepareOwnedEnrollment(owner);

      expect(await workflow.requestChallenge(other))
        .toEqual({ kind: 'CONFLICT' });

      expect(api.googleChallenge).toHaveBeenCalledTimes(1);
      expect(workflow.cancelOwnedAttempt(other)).toBe(false);
      expect(workflow.getPendingEnrollment()).not.toBeNull();

      expect((await complete()).kind).toBe('AUTHENTICATED');
    });

    it('releases button ownership after enrollment handoff', async () => {
      const owner = Symbol('owner');

      await prepareOwnedEnrollment(owner);

      expect(workflow.cancelOwnedAttempt(owner)).toBe(false);
      expect(workflow.getPendingEnrollment()).not.toBeNull();

      expect((await complete()).kind).toBe('AUTHENTICATED');
      expect(api.googleEnrollment).toHaveBeenCalledTimes(1);
      expect(api.logout).not.toHaveBeenCalled();
    });

    it('protects unowned enrollment from scoped callers', async () => {
      await prepareEnrollment();

      const other = Symbol('other');

      expect(await workflow.requestChallenge(other))
        .toEqual({ kind: 'CONFLICT' });

      expect(workflow.cancelOwnedAttempt(other)).toBe(false);
      expect(workflow.getPendingEnrollment()).not.toBeNull();
      expect(api.googleChallenge).toHaveBeenCalledTimes(1);

      expect((await complete()).kind).toBe('AUTHENTICATED');
    });

    it('allows a new scoped challenge after enrollment expiry', async () => {
      const owner = Symbol('owner');
      const nextOwner = Symbol('next');

      await prepareOwnedEnrollment(owner);

      const later = Date.parse(ENROLLMENT.expiresAt);

      vi.mocked(Date.now).mockReturnValue(later);

      api.googleChallenge.mockReturnValue(of({
        ...CHALLENGE,
        nonce: 'B'.repeat(42) + 'A',
        expiresAt: new Date(later + 120_000).toISOString(),
      }));

      expect((await workflow.requestChallenge(nextOwner)).kind)
        .toBe('CHALLENGE_READY');

      expect(workflow.getPendingEnrollment()).toBeNull();
      expect(workflow.cancelOwnedAttempt(owner)).toBe(false);
      expect(workflow.hasPendingChallenge()).toBe(true);
      expect(workflow.cancelOwnedAttempt(nextOwner)).toBe(true);
    });

    it('protects completion from an unrelated busy caller', async () => {
      const owner = Symbol('owner');
      const other = Symbol('other');

      await prepareOwnedEnrollment(owner);

      const response = new Subject<typeof COMPLETED>();
      api.googleEnrollment.mockReturnValue(response);

      const pending = complete();

      expect(api.googleEnrollment).toHaveBeenCalledTimes(1);

      expect(await workflow.requestChallenge(other))
        .toEqual({ kind: 'BUSY' });

      expect(workflow.cancelOwnedAttempt(other)).toBe(false);

      response.next(COMPLETED);
      response.complete();

      expect((await pending).kind).toBe('AUTHENTICATED');
      expect(state.status()).toBe('AUTHENTICATED');
      expect(api.logout).not.toHaveBeenCalled();
    });

    it('protects completion from obsolete button cancellation', async () => {
      const owner = Symbol('owner');

      await prepareOwnedEnrollment(owner);

      const response = new Subject<typeof COMPLETED>();
      api.googleEnrollment.mockReturnValue(response);

      const pending = complete();

      expect(api.googleEnrollment).toHaveBeenCalledTimes(1);
      expect(workflow.cancelOwnedAttempt(owner)).toBe(false);

      response.next(COMPLETED);
      response.complete();

      expect((await pending).kind).toBe('AUTHENTICATED');
      expect(state.status()).toBe('AUTHENTICATED');
      expect(api.logout).not.toHaveBeenCalled();
      expect(workflow.getPendingEnrollment()).toBeNull();
      expect(session.isExclusiveOperationPending()).toBe(false);
    });

    it('preserves detached enrollment after a retryable conflict', async () => {
      const owner = Symbol('owner');
      const other = Symbol('other');

      await prepareOwnedEnrollment(owner);

      api.googleEnrollment.mockReturnValueOnce(
        throwError(() => new HttpErrorResponse({
          status: 409,
        })),
      );

      expect(await complete()).toEqual({
        kind: 'CONFLICT',
      });

      expect(workflow.getPendingEnrollment()).not.toBeNull();

      expect(await workflow.requestChallenge(other))
        .toEqual({ kind: 'CONFLICT' });

      expect(workflow.cancelOwnedAttempt(other)).toBe(false);
      expect(workflow.cancelOwnedAttempt(owner)).toBe(false);

      expect(workflow.getPendingEnrollment()).not.toBeNull();

      expect((await complete()).kind).toBe('AUTHENTICATED');

      expect(api.googleEnrollment).toHaveBeenCalledTimes(2);
      expect(api.googleChallenge).toHaveBeenCalledTimes(1);
    });
  });


  describe('Enrollment attempt identity protection', () => {
    it('returns no identity without pending enrollment', () => {
      expect(workflow.getPendingEnrollmentIdentity())
        .toBeNull();

      initializeAnonymous();

      expect(workflow.getPendingEnrollmentIdentity())
        .toBeNull();
    });

    it('assigns a stable non-secret symbol to enrollment', async () => {
      await prepareEnrollment();

      const identity = workflow.getPendingEnrollmentIdentity();

      expect(typeof identity).toBe('symbol');

      expect(workflow.getPendingEnrollmentIdentity())
        .toBe(identity);

      expect(workflow.getPendingEnrollment()).toEqual({
        fullName: ENROLLMENT.fullName,
        expiresAt: ENROLLMENT.expiresAt,
      });

      expect(String(identity)).not.toContain(ENROLLMENT.token);
    });

    it('accepts completion with the matching identity', async () => {
      await prepareEnrollment();

      const identity = workflow.getPendingEnrollmentIdentity()!;

      expect((await workflow.completeEnrollment(
        ACCOUNT.username,
        undefined,
        identity,
      )).kind).toBe('AUTHENTICATED');

      expect(api.googleEnrollment).toHaveBeenCalledTimes(1);

      expect(workflow.getPendingEnrollmentIdentity())
        .toBeNull();
    });

    it('rejects an unrelated identity without consuming enrollment', async () => {
      await prepareEnrollment();

      const identity = workflow.getPendingEnrollmentIdentity();

      expect(await workflow.completeEnrollment(
        ACCOUNT.username,
        undefined,
        Symbol('google-enrollment'),
      )).toEqual({ kind: 'SUPERSEDED' });

      expect(api.googleEnrollment).not.toHaveBeenCalled();

      expect(workflow.getPendingEnrollmentIdentity())
        .toBe(identity);
    });

    it('rejects malformed expected identity values', async () => {
      await prepareEnrollment();

      const identity = workflow.getPendingEnrollmentIdentity();

      for (const value of [null, '', 123, {}, true]) {
        expect(await workflow.completeEnrollment(
          ACCOUNT.username,
          undefined,
          value as unknown as symbol,
        )).toEqual({ kind: 'SUPERSEDED' });
      }

      expect(api.googleEnrollment).not.toHaveBeenCalled();

      expect(workflow.getPendingEnrollmentIdentity())
        .toBe(identity);
    });

    it('distinguishes replacement enrollment with identical metadata', async () => {
      await prepareEnrollment();

      const oldIdentity = workflow.getPendingEnrollmentIdentity()!;
      const oldMetadata = workflow.getPendingEnrollment();

      workflow.cancel();

      expect((await workflow.requestChallenge()).kind)
        .toBe('CHALLENGE_READY');

      api.googleLogin.mockReturnValue(of(ENROLLMENT));

      expect((await authenticate()).kind)
        .toBe('REGISTRATION_REQUIRED');

      const newIdentity = workflow.getPendingEnrollmentIdentity()!;

      expect(newIdentity).not.toBe(oldIdentity);

      expect(workflow.getPendingEnrollment())
        .toEqual(oldMetadata);

      expect(await workflow.completeEnrollment(
        ACCOUNT.username,
        undefined,
        oldIdentity,
      )).toEqual({ kind: 'SUPERSEDED' });

      expect(api.googleEnrollment).not.toHaveBeenCalled();

      expect(workflow.getPendingEnrollmentIdentity())
        .toBe(newIdentity);

      expect((await workflow.completeEnrollment(
        ACCOUNT.username,
        undefined,
        newIdentity,
      )).kind).toBe('AUTHENTICATED');
    });

    it('preserves identity after retryable conflict', async () => {
      await prepareEnrollment();

      const identity = workflow.getPendingEnrollmentIdentity()!;

      api.googleEnrollment.mockReturnValueOnce(
        throwError(() => new HttpErrorResponse({ status: 409 })),
      );

      expect(await workflow.completeEnrollment(
        ACCOUNT.username,
        undefined,
        identity,
      )).toEqual({ kind: 'CONFLICT' });

      expect(workflow.getPendingEnrollmentIdentity())
        .toBe(identity);

      expect((await workflow.completeEnrollment(
        ACCOUNT.username,
        undefined,
        identity,
      )).kind).toBe('AUTHENTICATED');

      expect(api.googleEnrollment).toHaveBeenCalledTimes(2);
    });

    it('preserves identity after retryable rate limiting', async () => {
      await prepareEnrollment();

      const identity = workflow.getPendingEnrollmentIdentity()!;

      api.googleEnrollment.mockReturnValueOnce(
        throwError(() => new HttpErrorResponse({ status: 429 })),
      );

      expect(await workflow.completeEnrollment(
        ACCOUNT.username,
        undefined,
        identity,
      )).toEqual({ kind: 'RATE_LIMITED' });

      expect(workflow.getPendingEnrollmentIdentity())
        .toBe(identity);

      expect((await workflow.completeEnrollment(
        ACCOUNT.username,
        undefined,
        identity,
      )).kind).toBe('AUTHENTICATED');
    });

    it('removes identity when enrollment expires', async () => {
      await prepareEnrollment();

      const identity = workflow.getPendingEnrollmentIdentity()!;

      vi.spyOn(Date, 'now').mockReturnValue(
        Date.parse(ENROLLMENT.expiresAt),
      );

      expect(workflow.getPendingEnrollmentIdentity())
        .toBeNull();

      expect(await workflow.completeEnrollment(
        ACCOUNT.username,
        undefined,
        identity,
      )).toEqual({ kind: 'SUPERSEDED' });

      expect(api.googleEnrollment).not.toHaveBeenCalled();
    });

    it('invalidates identity after explicit cancellation', async () => {
      await prepareEnrollment();

      const identity = workflow.getPendingEnrollmentIdentity()!;

      workflow.cancel();

      expect(workflow.getPendingEnrollmentIdentity())
        .toBeNull();

      expect(await workflow.completeEnrollment(
        ACCOUNT.username,
        undefined,
        identity,
      )).toEqual({ kind: 'SUPERSEDED' });

      expect(api.googleEnrollment).not.toHaveBeenCalled();
    });
  });



  it('retains its original lifecycle ID after session clearing', async () => {
    await prepareEnrollment();

    const result = await complete();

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
    await prepareEnrollment();

    const result = await complete();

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
    await prepareEnrollment();

    const result = await complete();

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
