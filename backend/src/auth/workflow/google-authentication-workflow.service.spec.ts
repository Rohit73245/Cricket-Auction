import {
  ConflictException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  GoogleAuthenticationWorkflowService,
} from './google-authentication-workflow.service.js';

import type {
  VerifiedGoogleIdentity,
} from '../google/google-credential.policy.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';

const NONCE = Buffer.alloc(32, 1).toString('base64url');
const BINDING = Buffer.alloc(32, 2).toString('base64url');

const CREDENTIAL = 'synthetic.google.credential';

const IDENTITY: VerifiedGoogleIdentity = Object.freeze({
  subject: 'google-test-subject',
  email: 'google-test@gmail.com',
  emailOwnership: 'GOOGLE_AUTHORITATIVE',
  fullName: null,
});

const SESSION = Object.freeze({
  userId: USER_ID,
  sessionId: SESSION_ID,
  refreshToken: Buffer.alloc(32, 3).toString('base64url'),
  createdAt: '2026-12-11T00:00:00.000Z',
  expiresAt: '2027-01-10T00:00:00.000Z',
});

const ACCESS = Object.freeze({
  accessToken: 'synthetic-access-token',
  tokenType: 'Bearer',
  expiresIn: 900,
});

const ENROLLMENT = Object.freeze({
  fullName: null,
  token: Buffer.alloc(32, 4).toString('base64url'),
  browserBinding: Buffer.alloc(32, 5).toString('base64url'),
  expiresAt: '2026-12-11T00:05:00.000Z',
  timing: Object.freeze({
    remainingMs: 300000,
    observedAtMs: 100,
  }),
});

function fixture(enabled = true) {
  const order: string[] = [];

  const config = {
    google: enabled
      ? { clientId: 'synthetic-client-id' }
      : null,
  };

  const preflight = {
    validate: vi.fn(async (..._args: unknown[]) => {
      order.push('preflight');
      return { valid: true };
    }),
  };

  const credentials = {
    verify: vi.fn(async (..._args: unknown[]) => {
      order.push('verify');
      return IDENTITY;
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
        userId: USER_ID,
      };
    }),
  };

  const enrollments = {
    issue: vi.fn(async (..._args: unknown[]) => {
      order.push('enroll');
      return ENROLLMENT;
    }),
  };

  const sessions = {
    createForVerifiedGoogle: vi.fn(async (..._args: unknown[]) => {
      order.push('session');
      return SESSION;
    }),
  };

  const revocations = {
    revokeSession: vi.fn(async (..._args: unknown[]) => {
      order.push('revoke');
    }),
  };

  const accessTokens = {
    issue: vi.fn(async (..._args: unknown[]) => {
      order.push('access');
      return ACCESS;
    }),
  };

  // Structural mocks are restricted to this unit-test fixture.
  const dependencies = [
    config,
    preflight,
    credentials,
    consumption,
    identities,
    enrollments,
    sessions,
    revocations,
    accessTokens,
  ] as unknown as ConstructorParameters<
    typeof GoogleAuthenticationWorkflowService
  >;

  const service = new GoogleAuthenticationWorkflowService(
    ...dependencies,
  );

  return {
    service,
    order,
    preflight,
    credentials,
    consumption,
    identities,
    enrollments,
    sessions,
    revocations,
    accessTokens,
    authenticate: () => service.authenticate(
      CREDENTIAL,
      NONCE,
      BINDING,
    ),
  };
}

describe('GoogleAuthenticationWorkflowService', () => {
  it('authenticates an existing Google identity in strict order', async () => {
    const f = fixture();

    const result = await f.authenticate();

    expect(f.order).toEqual([
      'preflight',
      'verify',
      'consume',
      'resolve',
      'session',
      'access',
    ]);

    expect(result).toEqual({
      status: 'AUTHENTICATED',
      session: {
        userId: USER_ID,
        sessionId: SESSION_ID,
        accessToken: ACCESS.accessToken,
        tokenType: ACCESS.tokenType,
        expiresIn: ACCESS.expiresIn,
        refreshToken: SESSION.refreshToken,
        sessionCreatedAt: SESSION.createdAt,
        sessionExpiresAt: SESSION.expiresAt,
      },
    });

    expect(f.preflight.validate).toHaveBeenCalledWith(
      NONCE, BINDING,
    );

    expect(f.credentials.verify).toHaveBeenCalledWith(
      CREDENTIAL, NONCE,
    );

    expect(f.consumption.consume).toHaveBeenCalledWith(
      NONCE, BINDING,
    );

    expect(f.identities.resolve).toHaveBeenCalledWith(
      IDENTITY.subject, IDENTITY.email,
    );

    expect(f.sessions.createForVerifiedGoogle)
      .toHaveBeenCalledWith(USER_ID, IDENTITY.subject);

    expect(f.accessTokens.issue).toHaveBeenCalledWith({
      userId: USER_ID,
      sessionId: SESSION_ID,
    });

    expect(f.enrollments.issue).not.toHaveBeenCalled();
    expect(f.revocations.revokeSession).not.toHaveBeenCalled();

    expect(Object.isFrozen(result)).toBe(true);

    if (result.status === 'AUTHENTICATED') {
      expect(Object.isFrozen(result.session)).toBe(true);
    }
  });

  it('rejects authentication when Google is disabled', async () => {
    const f = fixture(false);

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(f.order).toEqual([]);
  });

  it.each([
    [null, NONCE, BINDING],
    [undefined, NONCE, BINDING],
    [123, NONCE, BINDING],
    ['', NONCE, BINDING],
    ['x'.repeat(8193), NONCE, BINDING],
    [CREDENTIAL, null, BINDING],
    [CREDENTIAL, 'invalid', BINDING],
    [CREDENTIAL, NONCE, null],
    [CREDENTIAL, NONCE, 'invalid'],
    [CREDENTIAL, NONCE, NONCE],
  ])('rejects malformed authentication input %#', async (
    credential,
    nonce,
    binding,
  ) => {
    const f = fixture();

    await expect(
      f.service.authenticate(credential, nonce, binding),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.order).toEqual([]);
  });

  it('rejects an invalid challenge before Google verification', async () => {
    const f = fixture();

    f.preflight.validate.mockRejectedValueOnce(
      new UnauthorizedException('Private challenge error'),
    );

    await expect(f.authenticate()).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });

    expect(f.credentials.verify).not.toHaveBeenCalled();
    expect(f.consumption.consume).not.toHaveBeenCalled();
    expect(f.identities.resolve).not.toHaveBeenCalled();
  });

  it('fails closed on an invalid preflight result', async () => {
    const f = fixture();

    f.preflight.validate.mockResolvedValueOnce({
      valid: false,
    });

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(f.credentials.verify).not.toHaveBeenCalled();
  });

  it('does not consume the challenge for an invalid credential', async () => {
    const f = fixture();

    f.credentials.verify.mockRejectedValueOnce(
      new UnauthorizedException('Private Google error'),
    );

    await expect(f.authenticate()).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });

    expect(f.consumption.consume).not.toHaveBeenCalled();
    expect(f.identities.resolve).not.toHaveBeenCalled();
  });

  it('fails closed on an invalid verified subject', async () => {
    const f = fixture();

    f.credentials.verify.mockResolvedValueOnce({
      ...IDENTITY,
      subject: '',
    });

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(f.consumption.consume).not.toHaveBeenCalled();
  });

  it('rejects challenge replay before account resolution', async () => {
    const f = fixture();

    f.consumption.consume.mockRejectedValueOnce(
      new UnauthorizedException('Already consumed'),
    );

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(f.identities.resolve).not.toHaveBeenCalled();
    expect(f.sessions.createForVerifiedGoogle)
      .not.toHaveBeenCalled();
    expect(f.enrollments.issue).not.toHaveBeenCalled();
  });

  it('fails closed on an invalid consumption result', async () => {
    const f = fixture();

    f.consumption.consume.mockResolvedValueOnce({
      consumed: false,
    });

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(f.identities.resolve).not.toHaveBeenCalled();
  });

  it.each([
    'preflight',
    'credentials',
    'consumption',
    'identities',
  ] as const)('sanitizes infrastructure failure at %s', async stage => {
    const f = fixture();
    const error = new Error('PRIVATE_INTERNAL_ERROR');

    switch (stage) {
      case 'preflight':
        f.preflight.validate.mockRejectedValueOnce(error);
        break;
      case 'credentials':
        f.credentials.verify.mockRejectedValueOnce(error);
        break;
      case 'consumption':
        f.consumption.consume.mockRejectedValueOnce(error);
        break;
      case 'identities':
        f.identities.resolve.mockRejectedValueOnce(error);
        break;
    }

    await expect(f.authenticate()).rejects.toMatchObject({
      status: 503,
      message: 'Google authentication is temporarily unavailable.',
    });

    expect(f.sessions.createForVerifiedGoogle)
      .not.toHaveBeenCalled();

    expect(f.enrollments.issue).not.toHaveBeenCalled();
    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it('rejects email conflicts without linking or creating sessions', async () => {
    const f = fixture();

    f.identities.resolve.mockResolvedValueOnce({
      status: 'EMAIL_CONFLICT',
    });

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(f.consumption.consume).toHaveBeenCalledTimes(1);
    expect(f.sessions.createForVerifiedGoogle)
      .not.toHaveBeenCalled();
    expect(f.enrollments.issue).not.toHaveBeenCalled();
    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it('issues enrollment only after consuming the challenge', async () => {
    const f = fixture();

    f.identities.resolve.mockImplementationOnce(async () => {
      f.order.push('resolve');
      return { status: 'REGISTRATION_REQUIRED' };
    });

    const result = await f.authenticate();

    expect(result).toEqual({
      status: 'REGISTRATION_REQUIRED',
      enrollment: ENROLLMENT,
    });

    expect(f.order).toEqual([
      'preflight',
      'verify',
      'consume',
      'resolve',
      'enroll',
    ]);

    expect(f.enrollments.issue).toHaveBeenCalledWith(
      IDENTITY,
    );

    expect(f.sessions.createForVerifiedGoogle)
      .not.toHaveBeenCalled();
    expect(f.accessTokens.issue).not.toHaveBeenCalled();
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('preserves local email verification requirements for enrollment', async () => {
    const f = fixture();

    const identity: VerifiedGoogleIdentity = {
      ...IDENTITY,
      email: 'user@example.com',
      emailOwnership: 'LOCAL_VERIFICATION_REQUIRED',
      fullName: null,
    };

    f.credentials.verify.mockResolvedValueOnce(
      identity,
    );

    f.identities.resolve.mockResolvedValueOnce({
      status: 'REGISTRATION_REQUIRED',
    });

    await f.authenticate();

    expect(f.enrollments.issue).toHaveBeenCalledWith(
      identity,
    );
  });

  it('does not retry enrollment after issuance failure', async () => {
    const f = fixture();

    f.identities.resolve.mockResolvedValueOnce({
      status: 'REGISTRATION_REQUIRED',
    });

    f.enrollments.issue.mockRejectedValueOnce(
      new Error('Private enrollment failure'),
    );

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(f.consumption.consume).toHaveBeenCalledTimes(1);
    expect(f.enrollments.issue).toHaveBeenCalledTimes(1);
    expect(f.sessions.createForVerifiedGoogle)
      .not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    {},
    { status: 'UNKNOWN' },
    { status: 'EXISTING_IDENTITY' },
    { status: 'EXISTING_IDENTITY', userId: 'invalid' },
  ])('rejects malformed identity resolution %#', async resolution => {
    const f = fixture();

    f.identities.resolve.mockResolvedValueOnce(resolution);

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(f.sessions.createForVerifiedGoogle)
      .not.toHaveBeenCalled();

    expect(f.enrollments.issue).not.toHaveBeenCalled();
    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it('rejects identity removal during session creation', async () => {
    const f = fixture();

    f.sessions.createForVerifiedGoogle.mockRejectedValueOnce(
      new UnauthorizedException('Identity removed'),
    );

    await expect(f.authenticate()).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });

    expect(f.accessTokens.issue).not.toHaveBeenCalled();
    expect(f.revocations.revokeSession).not.toHaveBeenCalled();
  });

  it('sanitizes session creation failures without retrying', async () => {
    const f = fixture();

    f.sessions.createForVerifiedGoogle.mockRejectedValueOnce(
      new Error('Private session failure'),
    );

    await expect(f.authenticate()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(f.sessions.createForVerifiedGoogle)
      .toHaveBeenCalledTimes(1);

    expect(f.accessTokens.issue).not.toHaveBeenCalled();
    expect(f.revocations.revokeSession).not.toHaveBeenCalled();
  });

  it('revokes only the newly created session after access-token failure', async () => {
    const f = fixture();

    f.accessTokens.issue.mockRejectedValueOnce(
      new Error('Private signing failure'),
    );

    await expect(f.authenticate()).rejects.toMatchObject({
      status: 503,
      message: 'Google authentication is temporarily unavailable.',
    });

    expect(f.revocations.revokeSession)
      .toHaveBeenCalledExactlyOnceWith(USER_ID, SESSION_ID);

    expect(f.sessions.createForVerifiedGoogle)
      .toHaveBeenCalledTimes(1);

    expect(f.consumption.consume).toHaveBeenCalledTimes(1);
  });

  it('sanitizes a failed compensation without returning credentials', async () => {
    const f = fixture();

    f.accessTokens.issue.mockRejectedValueOnce(
      new Error('Private signing failure'),
    );

    f.revocations.revokeSession.mockRejectedValueOnce(
      new Error('Private revocation failure'),
    );

    await expect(f.authenticate()).rejects.toMatchObject({
      status: 503,
      message: 'Google authentication is temporarily unavailable.',
    });

    expect(f.revocations.revokeSession)
      .toHaveBeenCalledExactlyOnceWith(USER_ID, SESSION_ID);
  });

  it('allows only the successful challenge consumer to create a session', async () => {
    const f = fixture();

    let consumed = false;

    f.consumption.consume.mockImplementation(async () => {
      if (consumed) {
        throw new UnauthorizedException('Challenge replay');
      }

      consumed = true;
      return { consumed: true };
    });

    const results = await Promise.allSettled([
      f.authenticate(),
      f.authenticate(),
    ]);

    expect(results.filter(
      result => result.status === 'fulfilled',
    )).toHaveLength(1);

    expect(results.filter(
      result => result.status === 'rejected',
    )).toHaveLength(1);

    expect(f.identities.resolve).toHaveBeenCalledTimes(1);

    expect(f.sessions.createForVerifiedGoogle)
      .toHaveBeenCalledTimes(1);

    expect(f.accessTokens.issue).toHaveBeenCalledTimes(1);
  });
});
