import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { Test } from '@nestjs/testing';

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
  AuthWorkflowModule,
} from './auth-workflow.module.js';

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

const UNAVAILABLE =
  'Authentication temporarily unavailable. Please try again.';

const SENSITIVE = 'private-infrastructure-error';

function fixture() {
  const events: string[] = [];

  const rotate = vi.fn(async (_token: unknown) => {
    events.push('rotation-committed');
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

  const rotations = {
    rotate,
  } as unknown as SessionRotationService;

  const revocations = {
    revokeSession,
    revokeAllSessions,
  } as unknown as SessionRevocationService;

  const accessTokens = {
    issue,
  } as unknown as AccessTokenService;

  const service = new RefreshWorkflowService(
    rotations,
    revocations,
    accessTokens,
  );

  return {
    service,
    rotate,
    issue,
    revokeSession,
    revokeAllSessions,
    rotations,
    revocations,
    accessTokens,
    events,
  };
}

describe('RefreshWorkflowService', () => {
  it('returns only the approved internal credential fields', async () => {
    const f = fixture();

    const result = await f.service.refresh(OLD_TOKEN);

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
    expect(Object.keys(result)).toHaveLength(8);
    expect(result.refreshToken).not.toBe(OLD_TOKEN);
  });

  it('passes the presented token unchanged to rotation', async () => {
    const f = fixture();

    await f.service.refresh(OLD_TOKEN);

    expect(f.rotate).toHaveBeenCalledExactlyOnceWith(
      OLD_TOKEN,
    );
  });

  it('issues access credentials for the rotated session only', async () => {
    const f = fixture();

    await f.service.refresh(OLD_TOKEN);

    expect(f.issue).toHaveBeenCalledExactlyOnceWith({
      userId: USER_ID,
      sessionId: SESSION_ID,
    });

    expect(f.revokeSession).not.toHaveBeenCalled();
    expect(f.revokeAllSessions).not.toHaveBeenCalled();
  });

  it('issues access credentials after rotation completes', async () => {
    const f = fixture();

    await f.service.refresh(OLD_TOKEN);

    expect(f.events).toEqual([
      'rotation-committed',
      'access-issued',
    ]);
  });

  it('preserves the original absolute session expiry', async () => {
    const f = fixture();

    const result = await f.service.refresh(OLD_TOKEN);

    expect(result.sessionCreatedAt).toBe(
      SESSION.createdAt,
    );

    expect(result.sessionExpiresAt).toBe(
      SESSION.expiresAt,
    );
  });

  it.each([
    [
      new UnauthorizedException(SENSITIVE),
      401,
      'Invalid authentication credentials.',
    ],
    [
      new ConflictException(SENSITIVE),
      409,
      'Refresh request already processed.',
    ],
    [
      new HttpException(SENSITIVE, 429),
      429,
      'Too many authentication requests. Please try again later.',
    ],
    [
      new ServiceUnavailableException(SENSITIVE),
      503,
      UNAVAILABLE,
    ],
    [
      new BadRequestException(SENSITIVE),
      503,
      UNAVAILABLE,
    ],
    [
      new Error(SENSITIVE),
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
    'sanitizes rotation failure %# without issuing credentials',
    async (error, status, message) => {
      const f = fixture();

      f.rotate.mockRejectedValueOnce(error);

      await expect(
        f.service.refresh(OLD_TOKEN),
      ).rejects.toMatchObject({
        status,
        message,
      });

      expect(f.issue).not.toHaveBeenCalled();
      expect(f.revokeSession).not.toHaveBeenCalled();
      expect(f.revokeAllSessions).not.toHaveBeenCalled();
    },
  );

  it.each([
    null,
    undefined,
    '',
    123,
    {},
    [],
  ])(
    'delegates invalid token validation %# to rotation',
    async token => {
      const f = fixture();

      f.rotate.mockRejectedValueOnce(
        new UnauthorizedException(),
      );

      await expect(
        f.service.refresh(token),
      ).rejects.toMatchObject({
        status: 401,
      });

      expect(f.rotate).toHaveBeenCalledExactlyOnceWith(
        token,
      );

      expect(f.issue).not.toHaveBeenCalled();
      expect(f.revokeSession).not.toHaveBeenCalled();
    },
  );

  it('revokes only the affected session if access issuance fails', async () => {
    const f = fixture();

    f.issue.mockRejectedValueOnce(
      new Error(SENSITIVE),
    );

    await expect(
      f.service.refresh(OLD_TOKEN),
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

    expect(f.events).toEqual([
      'rotation-committed',
      'session-revoked',
    ]);
  });

  it('sanitizes compensation failures', async () => {
    const f = fixture();

    f.issue.mockRejectedValueOnce(
      new Error(SENSITIVE),
    );

    f.revokeSession.mockRejectedValueOnce(
      new Error('private-revocation-error'),
    );

    await expect(
      f.service.refresh(OLD_TOKEN),
    ).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.revokeSession).toHaveBeenCalledTimes(1);
    expect(f.revokeAllSessions).not.toHaveBeenCalled();
  });

  it('does not treat access issuance failure as invalid refresh credentials', async () => {
    const f = fixture();

    f.issue.mockRejectedValueOnce(
      new UnauthorizedException(SENSITIVE),
    );

    await expect(
      f.service.refresh(OLD_TOKEN),
    ).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.revokeSession).toHaveBeenCalledTimes(1);
  });

  it('resolves through Nest dependency injection', async () => {
    const f = fixture();

    const module = await Test.createTestingModule({
      providers: [
        RefreshWorkflowService,
        {
          provide: SessionRotationService,
          useValue: f.rotations,
        },
        {
          provide: SessionRevocationService,
          useValue: f.revocations,
        },
        {
          provide: AccessTokenService,
          useValue: f.accessTokens,
        },
      ],
    }).compile();

    try {
      const workflow = module.get(
        RefreshWorkflowService,
      );

      await expect(
        workflow.refresh(OLD_TOKEN),
      ).resolves.toMatchObject({
        userId: USER_ID,
        refreshToken: NEW_TOKEN,
      });
    } finally {
      await module.close();
    }
  });

  it('registers and exports the workflow from AuthWorkflowModule', () => {
    expect(
      Reflect.getMetadata(
        'providers',
        AuthWorkflowModule,
      ),
    ).toContain(RefreshWorkflowService);

    expect(
      Reflect.getMetadata(
        'exports',
        AuthWorkflowModule,
      ),
    ).toContain(RefreshWorkflowService);
  });
});
