import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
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
  RefreshWorkflowService,
} from './refresh-workflow.service.js';

import {
  SessionRotationService,
} from '../session/session-rotation.service.js';

import {
  SessionRevocationService,
} from '../session/session-revocation.service.js';

import {
  AccessTokenService,
} from '../jwt/access-token.service.js';

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const SESSION_ID =
  '22222222-2222-4222-8222-222222222222';

const OLD_TOKEN =
  Buffer.alloc(32, 1).toString('base64url');

const NEW_TOKEN =
  Buffer.alloc(32, 2).toString('base64url');

const EVIDENCE = 'synthetic.signed.evidence';

const INVALID =
  'Invalid authentication credentials.';

const UNAVAILABLE =
  'Authentication temporarily unavailable. Please try again.';

const SENSITIVE = 'private-infrastructure-error';

const IDENTITY = Object.freeze({
  userId: USER_ID,
  sessionId: SESSION_ID,
  expiresAt: 1796084100,
});

const SESSION = Object.freeze({
  userId: USER_ID,
  sessionId: SESSION_ID,
  refreshToken: NEW_TOKEN,
  createdAt: '2026-12-01T00:00:00.000Z',
  expiresAt: '2026-12-31T00:00:00.000Z',
});

const ISSUED = Object.freeze({
  accessToken: 'synthetic.access.token',
  tokenType: 'Bearer' as const,
  expiresIn: 900,
});

function fixture() {
  const events: string[] = [];

  const verifyForRefresh = vi.fn(
    async (_evidence: string) => {
      events.push('evidence-verified');
      return IDENTITY;
    },
  );

  const verify = vi.fn();
  const verifyForLogout = vi.fn();

  const rotateBound = vi.fn(
    async (
      _token: unknown,
      _userId: unknown,
      _sessionId: unknown,
    ) => {
      events.push('rotation-committed');
      return SESSION;
    },
  );

  const rotate = vi.fn(async (_token: unknown) => {
    events.push('unbound-rotation');
    return SESSION;
  });

  const issue = vi.fn(async (_identity: unknown) => {
    events.push('access-issued');
    return ISSUED;
  });

  const revokeSession = vi.fn(
    async (_userId: unknown, _sessionId: unknown) => {
      events.push('session-revoked');
    },
  );

  const revokeAllSessions = vi.fn();

  const service = new RefreshWorkflowService(
    {
      rotate,
      rotateBound,
    } as unknown as SessionRotationService,
    {
      revokeSession,
      revokeAllSessions,
    } as unknown as SessionRevocationService,
    {
      verify,
      verifyForLogout,
      verifyForRefresh,
      issue,
    } as unknown as AccessTokenService,
  );

  return {
    service,
    events,
    verify,
    verifyForLogout,
    verifyForRefresh,
    rotate,
    rotateBound,
    issue,
    revokeSession,
    revokeAllSessions,
  };
}

function expectNoRotation(
  f: ReturnType<typeof fixture>,
) {
  expect(f.rotate).not.toHaveBeenCalled();
  expect(f.rotateBound).not.toHaveBeenCalled();
  expect(f.issue).not.toHaveBeenCalled();
  expect(f.revokeSession).not.toHaveBeenCalled();
  expect(f.revokeAllSessions).not.toHaveBeenCalled();
}

describe('Bound refresh workflow security', () => {
  it('verifies signed evidence before bound rotation and issuance', async () => {
    const f = fixture();

    const result = await f.service.refreshBound(
      OLD_TOKEN,
      EVIDENCE,
    );

    expect(
      f.verifyForRefresh,
    ).toHaveBeenCalledExactlyOnceWith(EVIDENCE);

    expect(
      f.rotateBound,
    ).toHaveBeenCalledExactlyOnceWith(
      OLD_TOKEN,
      USER_ID,
      SESSION_ID,
    );

    expect(f.issue).toHaveBeenCalledExactlyOnceWith({
      userId: USER_ID,
      sessionId: SESSION_ID,
    });

    expect(f.events).toEqual([
      'evidence-verified',
      'rotation-committed',
      'access-issued',
    ]);

    expect(result).toEqual({
      userId: USER_ID,
      sessionId: SESSION_ID,
      accessToken: ISSUED.accessToken,
      tokenType: 'Bearer',
      expiresIn: 900,
      refreshToken: NEW_TOKEN,
      sessionCreatedAt: SESSION.createdAt,
      sessionExpiresAt: SESSION.expiresAt,
    });

    expect(Object.isFrozen(result)).toBe(true);

    expect(f.rotate).not.toHaveBeenCalled();
    expect(f.verify).not.toHaveBeenCalled();
    expect(f.verifyForLogout).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
    expect(f.revokeAllSessions).not.toHaveBeenCalled();
  });

  it('preserves independent cookie-only restoration', async () => {
    const f = fixture();

    await f.service.refresh(OLD_TOKEN);

    expect(f.rotate).toHaveBeenCalledExactlyOnceWith(
      OLD_TOKEN,
    );

    expect(f.verifyForRefresh).not.toHaveBeenCalled();
    expect(f.rotateBound).not.toHaveBeenCalled();
    expect(f.issue).toHaveBeenCalledTimes(1);
  });

  it.each([
    undefined,
    null,
    123,
    true,
    {},
    [],
    Buffer.from(EVIDENCE),
    Symbol('evidence'),
  ])('rejects non-string evidence %# before verification', async evidence => {
    const f = fixture();

    await expect(
      f.service.refreshBound(OLD_TOKEN, evidence),
    ).rejects.toMatchObject({
      status: 401,
      message: INVALID,
    });

    expect(f.verifyForRefresh).not.toHaveBeenCalled();
    expectNoRotation(f);
  });

  it.each([
    '',
    ' ',
    'malformed',
    'Bearer synthetic.signed.evidence',
    'invalid.signature.token',
  ])('never falls back after rejected signed evidence %#', async evidence => {
    const f = fixture();

    f.verifyForRefresh.mockRejectedValueOnce(
      new UnauthorizedException(SENSITIVE),
    );

    await expect(
      f.service.refreshBound(OLD_TOKEN, evidence),
    ).rejects.toMatchObject({
      status: 401,
      message: INVALID,
    });

    expect(
      f.verifyForRefresh,
    ).toHaveBeenCalledExactlyOnceWith(evidence);

    expectNoRotation(f);
  });

  it.each([
    new Error(SENSITIVE),
    new ServiceUnavailableException(SENSITIVE),
    new BadRequestException(SENSITIVE),
    new ConflictException(SENSITIVE),
    new HttpException(SENSITIVE, 429),
    SENSITIVE,
    null,
  ])('sanitizes unexpected verification failure %#', async error => {
    const f = fixture();

    f.verifyForRefresh.mockRejectedValueOnce(error);

    await expect(
      f.service.refreshBound(OLD_TOKEN, EVIDENCE),
    ).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expectNoRotation(f);
  });

  it.each([
    [
      new UnauthorizedException(SENSITIVE),
      401,
      INVALID,
    ],
    [
      new ConflictException(SENSITIVE),
      409,
      'Refresh request already processed.',
    ],
    [
      new HttpException(
        SENSITIVE,
        HttpStatus.TOO_MANY_REQUESTS,
      ),
      429,
      'Too many authentication requests. Please try again later.',
    ],
    [
      new ServiceUnavailableException(SENSITIVE),
      503,
      UNAVAILABLE,
    ],
    [
      new Error(SENSITIVE),
      503,
      UNAVAILABLE,
    ],
    [
      new BadRequestException(SENSITIVE),
      503,
      UNAVAILABLE,
    ],
    [
      SENSITIVE,
      503,
      UNAVAILABLE,
    ],
    [
      null,
      503,
      UNAVAILABLE,
    ],
  ] as const)(
    'sanitizes bound rotation failure %# without fallback',
    async (error, status, message) => {
      const f = fixture();

      f.rotateBound.mockRejectedValueOnce(error);

      await expect(
        f.service.refreshBound(OLD_TOKEN, EVIDENCE),
      ).rejects.toMatchObject({
        status,
        message,
      });

      expect(
        f.rotateBound,
      ).toHaveBeenCalledExactlyOnceWith(
        OLD_TOKEN,
        USER_ID,
        SESSION_ID,
      );

      expect(f.rotate).not.toHaveBeenCalled();
      expect(f.issue).not.toHaveBeenCalled();
      expect(f.revokeSession).not.toHaveBeenCalled();
      expect(f.revokeAllSessions).not.toHaveBeenCalled();
    },
  );

  it.each([
    undefined,
    null,
    '',
    123,
    {},
    [],
  ])('delegates cookie validation to bound rotation %#', async token => {
    const f = fixture();

    f.rotateBound.mockRejectedValueOnce(
      new UnauthorizedException(SENSITIVE),
    );

    await expect(
      f.service.refreshBound(token, EVIDENCE),
    ).rejects.toMatchObject({
      status: 401,
      message: INVALID,
    });

    expect(
      f.rotateBound,
    ).toHaveBeenCalledExactlyOnceWith(
      token,
      USER_ID,
      SESSION_ID,
    );

    expect(f.rotate).not.toHaveBeenCalled();
    expect(f.issue).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
    expect(f.revokeAllSessions).not.toHaveBeenCalled();
  });

  it.each([
    new Error(SENSITIVE),
    new UnauthorizedException(SENSITIVE),
    new ConflictException(SENSITIVE),
    null,
  ])('compensates only the rotated session after issuance failure %#', async error => {
    const f = fixture();

    f.issue.mockRejectedValueOnce(error);

    await expect(
      f.service.refreshBound(OLD_TOKEN, EVIDENCE),
    ).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(
      f.revokeSession,
    ).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      SESSION_ID,
    );

    expect(f.revokeAllSessions).not.toHaveBeenCalled();
    expect(f.rotate).not.toHaveBeenCalled();

    expect(f.events).toEqual([
      'evidence-verified',
      'rotation-committed',
      'session-revoked',
    ]);
  });

  it('sanitizes compensation failure without retrying rotation', async () => {
    const f = fixture();

    f.issue.mockRejectedValueOnce(
      new Error(SENSITIVE),
    );

    f.revokeSession.mockRejectedValueOnce(
      new Error('private-revocation-error'),
    );

    await expect(
      f.service.refreshBound(OLD_TOKEN, EVIDENCE),
    ).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.rotateBound).toHaveBeenCalledTimes(1);
    expect(f.issue).toHaveBeenCalledTimes(1);
    expect(f.revokeSession).toHaveBeenCalledTimes(1);
    expect(f.rotate).not.toHaveBeenCalled();
    expect(f.revokeAllSessions).not.toHaveBeenCalled();
  });

  it('waits for verification before starting rotation', async () => {
    const f = fixture();

    let resolveVerification!: (
      identity: typeof IDENTITY,
    ) => void;

    f.verifyForRefresh.mockImplementationOnce(
      () => new Promise(resolve => {
        resolveVerification = resolve;
      }),
    );

    const operation = f.service.refreshBound(
      OLD_TOKEN,
      EVIDENCE,
    );

    expect(f.verifyForRefresh).toHaveBeenCalledTimes(1);
    expectNoRotation(f);

    resolveVerification(IDENTITY);

    await operation;

    expect(f.rotateBound).toHaveBeenCalledTimes(1);
    expect(f.issue).toHaveBeenCalledTimes(1);
  });

  it('waits for committed rotation before issuing credentials', async () => {
    const f = fixture();

    let resolveRotation!: (
      session: typeof SESSION,
    ) => void;

    f.rotateBound.mockImplementationOnce(
      () => new Promise(resolve => {
        resolveRotation = resolve;
      }),
    );

    const operation = f.service.refreshBound(
      OLD_TOKEN,
      EVIDENCE,
    );

    await Promise.resolve();

    expect(f.rotateBound).toHaveBeenCalledTimes(1);
    expect(f.issue).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();

    resolveRotation(SESSION);

    await operation;

    expect(f.issue).toHaveBeenCalledTimes(1);
    expect(f.rotate).not.toHaveBeenCalled();
  });
});
