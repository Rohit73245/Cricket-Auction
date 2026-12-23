import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { describe, expect, it, vi } from 'vitest';

import {
  CoordinatedGoogleAuthenticationWorkflowService,
  CoordinatedGoogleEnrollmentWorkflowService,
} from './coordinated-google-authentication-workflow.service.js';

import {
  verifySyntheticGoogleIdentity,
} from '../google/verified-google-identity.test-helper.js';

import type {
  OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

const USER = '11111111-1111-4111-8111-111111111111';
const SESSION = '22222222-2222-4222-8222-222222222222';

const NONCE = Buffer.alloc(32, 1).toString('base64url');
const BINDING = Buffer.alloc(32, 2).toString('base64url');
const TOKEN = Buffer.alloc(32, 3).toString('base64url');
const SLOT = 'ab'.repeat(32);
const SUBJECT = 'synthetic-google-subject';
const CREDENTIAL = 'YQ.Yg.Yw';

const LOGIN_PROOF = Object.freeze({
  expectedKind: 'GOOGLE_LOGIN',
  context: Object.freeze({
    cookieSlot: 'cd'.repeat(32),
    credential: Buffer.alloc(32, 4).toString('base64url'),
    expectedRevision: 1n,
  }),
  recoveryCookieSlot: 'ef'.repeat(32),
  recoveryCredential:
    Buffer.alloc(32, 5).toString('base64url'),
}) as OperationFenceProof;

const ENROLLMENT_PROOF = Object.freeze({
  ...LOGIN_PROOF,
  expectedKind: 'GOOGLE_ENROLLMENT',
}) as OperationFenceProof;

const SESSION_RESULT = Object.freeze({
  userId: USER,
  sessionId: SESSION,
  refreshToken: TOKEN,
  refreshCookieSlot: SLOT,
  refreshGeneration: 0n,
  contextRevision: 2n,
  createdAt: '2026-12-14T00:00:00.000Z',
  expiresAt: '2027-01-13T00:00:00.000Z',
});

const ACCESS = Object.freeze({
  accessToken: 'synthetic-access-token',
  tokenType: 'Bearer',
  expiresIn: 900,
});

async function fixture(enabled = true) {
  const order: string[] = [];

  const identity = await verifySyntheticGoogleIdentity(
    NONCE,
    SUBJECT,
  );

  const config = {
    google: enabled
      ? { clientId: 'synthetic-client-id' }
      : null,
  };

  const credentials = {
    verify: vi.fn(async (..._args: unknown[]) => {
      order.push('verify');
      return identity;
    }),
  };

  const preflight = {
    validate: vi.fn(async (..._args: unknown[]) => {
      order.push('preflight');
      return { valid: true };
    }),
  };

  const consumption = {
    consume: vi.fn(async (..._args: unknown[]) => {
      order.push('consume');
      return { consumed: true };
    }),
  };

  const identities = {
    resolve: vi.fn(async (..._args: unknown[]): Promise<unknown> => {
      order.push('resolve');
      return {
        status: 'EXISTING_IDENTITY',
        userId: USER,
      };
    }),
  };

  const handoffResult = Object.freeze({
    operationId: '33333333-3333-4333-8333-333333333333',
    token: TOKEN,
    browserBinding: BINDING,
    fullName: null,
  });

  const handoffs = {
    handoff: vi.fn(async (..._args: unknown[]) => {
      order.push('handoff');
      return handoffResult;
    }),
  };

  const completion = {
    complete: vi.fn(async (..._args: unknown[]) => {
      order.push('account');
      return { userId: USER };
    }),
  };

  const sessions = {
    createCoordinatedGoogleSession:
      vi.fn(async (..._args: unknown[]) => {
        order.push('session');
        return SESSION_RESULT;
      }),

    createCoordinatedGoogleEnrollmentSession:
      vi.fn(async (..._args: unknown[]) => {
        order.push('continuation');
        return SESSION_RESULT;
      }),
  };

  const accessTokens = {
    issue: vi.fn(async (..._args: unknown[]) => {
      order.push('access');
      return ACCESS;
    }),
  };

  const authentication =
    new CoordinatedGoogleAuthenticationWorkflowService(
      ...([
        config,
        credentials,
        consumption,
        preflight,
        identities,
        handoffs,
        sessions,
        accessTokens,
      ] as unknown as ConstructorParameters<
        typeof CoordinatedGoogleAuthenticationWorkflowService
      >),
    );

  const enrollment =
    new CoordinatedGoogleEnrollmentWorkflowService(
      ...([
        config,
        completion,
        sessions,
        accessTokens,
      ] as unknown as ConstructorParameters<
        typeof CoordinatedGoogleEnrollmentWorkflowService
      >),
    );

  return {
    order,
    identity,
    credentials,
    preflight,
    consumption,
    identities,
    handoffs,
    handoffResult,
    completion,
    sessions,
    accessTokens,
    authentication,
    enrollment,

    authenticate: () => authentication.authenticate(
      CREDENTIAL,
      NONCE,
      BINDING,
      SLOT,
      LOGIN_PROOF,
    ),

    complete: () => enrollment.complete(
      TOKEN,
      BINDING,
      'Synthetic User',
      'synthetic_user',
      SLOT,
      ENROLLMENT_PROOF,
    ),

    continueSession: () =>
      enrollment.continueSession(ENROLLMENT_PROOF),
  };
}

describe('Coordinated Google authentication workflow', () => {
  it('authenticates in the required transaction order', async () => {
    const f = await fixture();

    const result = await f.authenticate();

    expect(f.order).toEqual([
      'preflight', 'verify', 'consume', 'resolve', 'session', 'access',
    ]);

    expect(result).toEqual({
      status: 'AUTHENTICATED',
      session: {
        userId: USER,
        sessionId: SESSION,
        accessToken: ACCESS.accessToken,
        tokenType: 'Bearer',
        expiresIn: 900,
        refreshToken: TOKEN,
        sessionCreatedAt: SESSION_RESULT.createdAt,
        sessionExpiresAt: SESSION_RESULT.expiresAt,
        refreshCookieSlot: SLOT,
        refreshGeneration: 0n,
        contextRevision: 2n,
      },
    });

    expect(f.consumption.consume).toHaveBeenCalledWith(
      NONCE, BINDING, SLOT, LOGIN_PROOF, f.identity,
    );

    expect(f.sessions.createCoordinatedGoogleSession)
      .toHaveBeenCalledWith(USER, SUBJECT, LOGIN_PROOF);

    expect(f.accessTokens.issue).toHaveBeenCalledWith({
      userId: USER,
      sessionId: SESSION,
    });

    expect(f.handoffs.handoff).not.toHaveBeenCalled();
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('validates the exact challenge before external verification', async () => {
    const f = await fixture();

    await f.authenticate();

    expect(f.preflight.validate).toHaveBeenCalledExactlyOnceWith(
      NONCE, BINDING, SLOT, LOGIN_PROOF,
    );

    expect(f.order[0]).toBe('preflight');
  });

  it.each([
    [new UnauthorizedException('private challenge error'), 401],
    [new Error('private database error'), 503],
  ] as const)('stops after preflight rejection %#', async (error, status) => {
    const f = await fixture();

    f.preflight.validate.mockRejectedValueOnce(error);

    await expect(f.authenticate()).rejects.toMatchObject({ status });

    expect(f.credentials.verify).not.toHaveBeenCalled();
    expect(f.consumption.consume).not.toHaveBeenCalled();
    expect(f.identities.resolve).not.toHaveBeenCalled();
    expect(f.handoffs.handoff).not.toHaveBeenCalled();
    expect(f.sessions.createCoordinatedGoogleSession)
      .not.toHaveBeenCalled();
    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it('fails closed on unsuccessful preflight', async () => {
    const f = await fixture();

    f.preflight.validate.mockResolvedValueOnce({ valid: false });

    await expect(f.authenticate()).rejects.toMatchObject({
      status: 503,
    });

    expect(f.credentials.verify).not.toHaveBeenCalled();
    expect(f.consumption.consume).not.toHaveBeenCalled();
  });

  it('rejects disabled Google authentication', async () => {
    const f = await fixture(false);

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(f.order).toEqual([]);
  });

  it.each([
    [null, NONCE, BINDING, SLOT, LOGIN_PROOF],
    ['', NONCE, BINDING, SLOT, LOGIN_PROOF],
    ['x'.repeat(8193), NONCE, BINDING, SLOT, LOGIN_PROOF],
    [CREDENTIAL, 'invalid', BINDING, SLOT, LOGIN_PROOF],
    [CREDENTIAL, NONCE, 'invalid', SLOT, LOGIN_PROOF],
    [CREDENTIAL, NONCE, NONCE, SLOT, LOGIN_PROOF],
    [CREDENTIAL, NONCE, BINDING, 'invalid', LOGIN_PROOF],
    [CREDENTIAL, NONCE, BINDING, SLOT, ENROLLMENT_PROOF],
  ])('rejects malformed input %#', async (
    credential, nonce, binding, slot, proof,
  ) => {
    const f = await fixture();

    await expect(f.authentication.authenticate(
      credential,
      nonce,
      binding,
      slot,
      proof as OperationFenceProof,
    )).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.order).toEqual([]);
  });

  it('rejects caller-constructed identity evidence', async () => {
    const f = await fixture();

    f.credentials.verify.mockResolvedValueOnce({
      ...f.identity,
    });

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(f.consumption.consume).not.toHaveBeenCalled();
  });

  it('rejects verified evidence belonging to another nonce', async () => {
    const f = await fixture();

    f.credentials.verify.mockResolvedValueOnce(
      await verifySyntheticGoogleIdentity(BINDING, SUBJECT),
    );

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(f.consumption.consume).not.toHaveBeenCalled();
  });

  it('does not consume an invalid Google credential', async () => {
    const f = await fixture();

    f.credentials.verify.mockRejectedValueOnce(
      new UnauthorizedException('private verifier error'),
    );

    await expect(f.authenticate()).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });

    expect(f.consumption.consume).not.toHaveBeenCalled();
  });

  it('rejects replay before resolving the account', async () => {
    const f = await fixture();

    f.consumption.consume.mockRejectedValueOnce(
      new UnauthorizedException('already consumed'),
    );

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(f.identities.resolve).not.toHaveBeenCalled();
  });

  it('rejects an unsuccessful consumption result', async () => {
    const f = await fixture();

    f.consumption.consume.mockResolvedValueOnce({
      consumed: false,
    });

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(f.identities.resolve).not.toHaveBeenCalled();
  });

  it('rejects email conflicts without linking accounts', async () => {
    const f = await fixture();

    f.identities.resolve.mockResolvedValueOnce({
      status: 'EMAIL_CONFLICT',
    });

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(f.handoffs.handoff).not.toHaveBeenCalled();
    expect(f.sessions.createCoordinatedGoogleSession)
      .not.toHaveBeenCalled();
  });

  it('hands off enrollment only after permanent consumption', async () => {
    const f = await fixture();

    f.identities.resolve.mockImplementationOnce(async () => {
      f.order.push('resolve');
      return { status: 'REGISTRATION_REQUIRED' };
    });

    expect(await f.authenticate()).toEqual({
      status: 'REGISTRATION_REQUIRED',
      enrollment: f.handoffResult,
    });

    expect(f.order).toEqual([
      'preflight', 'verify', 'consume', 'resolve', 'handoff',
    ]);

    expect(f.handoffs.handoff).toHaveBeenCalledWith(
      NONCE, f.identity, LOGIN_PROOF,
    );

    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    {},
    { status: 'UNKNOWN' },
    { status: 'EXISTING_IDENTITY' },
    { status: 'EXISTING_IDENTITY', userId: 'invalid' },
  ])('rejects malformed resolution %#', async resolution => {
    const f = await fixture();

    f.identities.resolve.mockResolvedValueOnce(resolution);

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(f.handoffs.handoff).not.toHaveBeenCalled();
    expect(f.sessions.createCoordinatedGoogleSession)
      .not.toHaveBeenCalled();
  });

  it.each([
    'credentials',
    'consumption',
    'identities',
  ] as const)('sanitizes failure at %s', async stage => {
    const f = await fixture();

    const mock = stage === 'credentials'
      ? f.credentials.verify
      : stage === 'consumption'
        ? f.consumption.consume
        : f.identities.resolve;

    mock.mockRejectedValueOnce(new Error('PRIVATE_ERROR'));

    await expect(f.authenticate()).rejects.toMatchObject({
      status: 503,
      message: 'Google authentication is temporarily unavailable.',
    });

    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it('never retries a failed handoff', async () => {
    const f = await fixture();

    f.identities.resolve.mockResolvedValueOnce({
      status: 'REGISTRATION_REQUIRED',
    });

    f.handoffs.handoff.mockRejectedValueOnce(
      new Error('private handoff failure'),
    );

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(f.consumption.consume).toHaveBeenCalledTimes(1);
    expect(f.handoffs.handoff).toHaveBeenCalledTimes(1);
    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it('preserves the committed boundary after signing failure', async () => {
    const f = await fixture();

    f.accessTokens.issue.mockRejectedValueOnce(
      new Error('private signing failure'),
    );

    await expect(f.authenticate()).rejects.toMatchObject({
      status: 503,
      message: 'Google authentication is temporarily unavailable.',
    });

    expect(f.sessions.createCoordinatedGoogleSession)
      .toHaveBeenCalledTimes(1);

    expect(f.consumption.consume).toHaveBeenCalledTimes(1);
    expect(f.handoffs.handoff).not.toHaveBeenCalled();
  });

  it('does not sign credentials after session creation fails', async () => {
    const f = await fixture();

    f.sessions.createCoordinatedGoogleSession
      .mockRejectedValueOnce(new UnauthorizedException());

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it('allows only one successful concurrent consumer', async () => {
    const f = await fixture();

    let consumed = false;

    f.consumption.consume.mockImplementation(async () => {
      if (consumed) {
        throw new UnauthorizedException();
      }

      consumed = true;
      return { consumed: true };
    });

    const results = await Promise.allSettled([
      f.authenticate(),
      f.authenticate(),
    ]);

    expect(results.filter(r => r.status === 'fulfilled'))
      .toHaveLength(1);

    expect(results.filter(r => r.status === 'rejected'))
      .toHaveLength(1);

    expect(f.sessions.createCoordinatedGoogleSession)
      .toHaveBeenCalledTimes(1);

    expect(f.accessTokens.issue).toHaveBeenCalledTimes(1);
  });
});

describe('Coordinated Google enrollment workflow', () => {
  it('commits the account before creating its session', async () => {
    const f = await fixture();

    const result = await f.complete();

    expect(f.order).toEqual([
      'account', 'continuation', 'access',
    ]);

    expect(f.completion.complete).toHaveBeenCalledWith(
      TOKEN,
      BINDING,
      'Synthetic User',
      'synthetic_user',
      SLOT,
      ENROLLMENT_PROOF,
    );

    expect(f.sessions.createCoordinatedGoogleEnrollmentSession)
      .toHaveBeenCalledWith(ENROLLMENT_PROOF);

    expect(result.userId).toBe(USER);
    expect(result.contextRevision).toBe(2n);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('continues an existing account without recreating it', async () => {
    const f = await fixture();

    await f.continueSession();

    expect(f.order).toEqual(['continuation', 'access']);
    expect(f.completion.complete).not.toHaveBeenCalled();
  });

  it('rejects disabled Google enrollment', async () => {
    const f = await fixture(false);

    await expect(f.complete()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    await expect(f.continueSession()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(f.order).toEqual([]);
  });

  it('rejects a login proof for enrollment continuation', async () => {
    const f = await fixture();

    await expect(
      f.enrollment.continueSession(LOGIN_PROOF),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.order).toEqual([]);
  });

  it('rejects a login proof for account completion', async () => {
    const f = await fixture();

    await expect(f.enrollment.complete(
      TOKEN, BINDING, 'Synthetic User',
      'synthetic_user', SLOT, LOGIN_PROOF,
    )).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.order).toEqual([]);
  });

  it.each([
    [new BadRequestException('private'), 400],
    [new UnauthorizedException('private'), 401],
    [new ConflictException('private'), 409],
    [new Error('private'), 503],
  ] as const)('stops after account failure %#', async (
    error, status,
  ) => {
    const f = await fixture();

    f.completion.complete.mockRejectedValueOnce(error);

    await expect(f.complete()).rejects.toMatchObject({
      status,
    });

    expect(f.sessions.createCoordinatedGoogleEnrollmentSession)
      .not.toHaveBeenCalled();

    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it('preserves account completion when session creation fails', async () => {
    const f = await fixture();

    f.sessions.createCoordinatedGoogleEnrollmentSession
      .mockRejectedValueOnce(new Error('private session failure'));

    await expect(f.complete()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(f.completion.complete).toHaveBeenCalledTimes(1);
    expect(f.accessTokens.issue).not.toHaveBeenCalled();

    await f.continueSession();

    expect(f.completion.complete).toHaveBeenCalledTimes(1);

    expect(f.sessions.createCoordinatedGoogleEnrollmentSession)
      .toHaveBeenCalledTimes(2);
  });

  it('does not recreate the account or session after signing failure', async () => {
    const f = await fixture();

    f.accessTokens.issue.mockRejectedValueOnce(
      new Error('private signing failure'),
    );

    await expect(f.complete()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(f.completion.complete).toHaveBeenCalledTimes(1);

    expect(f.sessions.createCoordinatedGoogleEnrollmentSession)
      .toHaveBeenCalledTimes(1);

    expect(f.accessTokens.issue).toHaveBeenCalledTimes(1);
  });

  it('rejects continuation replay without issuing credentials', async () => {
    const f = await fixture();

    f.sessions.createCoordinatedGoogleEnrollmentSession
      .mockRejectedValueOnce(new ConflictException());

    await expect(f.continueSession()).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(f.completion.complete).not.toHaveBeenCalled();
    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });
});
