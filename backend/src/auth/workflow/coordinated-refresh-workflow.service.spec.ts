import {
  ConflictException,
  HttpException,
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
  CoordinatedRefreshWorkflowService,
} from './coordinated-refresh-workflow.service.js';

import type {
  CoordinatedRefreshService,
} from '../session/coordinated-refresh.service.js';

import type {
  AccessTokenService,
} from '../jwt/access-token.service.js';

import type {
  OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

const generator = new BrowserContextCredentialService();

function fixture() {
  const context = generator.generate();
  const operation = generator.generate();
  const previous = generator.generate();
  const rotated = generator.generate();

  const userId = 'd542ad29-0f5d-4a23-9504-187e56dd1450';
  const sessionId = 'e542ad29-0f5d-4a23-9504-187e56dd1450';

  const createdAt = new Date().toISOString();

  const expiresAt = new Date(
    Date.parse(createdAt) + 30 * 86400000,
  ).toISOString();

  const result = Object.freeze({
    session: Object.freeze({
      userId,
      sessionId,
      refreshToken: rotated.credential,
      refreshCookieSlot: rotated.cookieSlot,
      refreshGeneration: 3n,
      createdAt,
      expiresAt,
    }),
    contextRevision: 8n,
  });

  const rotations = {
    refresh: vi.fn().mockResolvedValue(result),
    restore: vi.fn().mockResolvedValue(result),
    restoreAcknowledgedLogin: vi.fn().mockResolvedValue(result),
  };

  const accessTokens = {
    verifyForRefresh: vi.fn().mockResolvedValue({
      userId,
      sessionId,
    }),
    issue: vi.fn().mockResolvedValue({
      accessToken: 'synthetic-access-token',
      tokenType: 'Bearer',
      expiresIn: 900,
    }),
  };

  const service = new CoordinatedRefreshWorkflowService(
    rotations as unknown as CoordinatedRefreshService,
    accessTokens as unknown as AccessTokenService,
  );

  function proof(
    expectedKind: OperationFenceProof['expectedKind'],
  ): OperationFenceProof {
    return {
      context: {
        cookieSlot: context.cookieSlot,
        credential: context.credential,
        expectedRevision: 7n,
      },
      recoveryCookieSlot: operation.cookieSlot,
      recoveryCredential: operation.credential,
      expectedKind,
    };
  }

  return {
    service,
    rotations,
    accessTokens,
    previous,
    result,
    proof,
    userId,
    sessionId,
  };
}

describe('Coordinated refresh workflow', () => {
  it('binds refresh to verified signed session identity', async () => {
    const f = fixture();
    const proof = f.proof('SESSION_REFRESH');

    const result = await f.service.refresh(
      f.previous.credential,
      f.previous.cookieSlot,
      proof,
      'signed-evidence',
    );

    expect(f.accessTokens.verifyForRefresh)
      .toHaveBeenCalledWith('signed-evidence');

    expect(f.rotations.refresh).toHaveBeenCalledWith(
      f.previous.credential,
      f.previous.cookieSlot,
      proof,
      {
        userId: f.userId,
        sessionId: f.sessionId,
      },
    );

    expect(f.rotations.restore).not.toHaveBeenCalled();

    expect(f.accessTokens.issue).toHaveBeenCalledWith({
      userId: f.userId,
      sessionId: f.sessionId,
    });

    expect(result).toEqual({
      userId: f.userId,
      sessionId: f.sessionId,
      accessToken: 'synthetic-access-token',
      tokenType: 'Bearer',
      expiresIn: 900,
      refreshToken: f.result.session.refreshToken,
      refreshCookieSlot: f.result.session.refreshCookieSlot,
      refreshGeneration: 3n,
      contextRevision: 8n,
      sessionCreatedAt: f.result.session.createdAt,
      sessionExpiresAt: f.result.session.expiresAt,
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('restores without signed access evidence', async () => {
    const f = fixture();
    const proof = f.proof('SESSION_RESTORE');

    const result = await f.service.restore(
      f.previous.credential,
      f.previous.cookieSlot,
      proof,
    );

    expect(f.rotations.restore).toHaveBeenCalledWith(
      f.previous.credential,
      f.previous.cookieSlot,
      proof,
    );

    expect(f.accessTokens.verifyForRefresh)
      .not.toHaveBeenCalled();

    expect(f.rotations.refresh).not.toHaveBeenCalled();

    expect(result.sessionExpiresAt)
      .toBe(f.result.session.expiresAt);

    expect(result.refreshGeneration).toBe(3n);
    expect(result.contextRevision).toBe(8n);
  });

  it.each([
    null,
    undefined,
    '',
    123,
    {},
    [],
  ])('rejects invalid signed evidence: %j', async (evidence) => {
    const f = fixture();

    await expect(f.service.refresh(
      f.previous.credential,
      f.previous.cookieSlot,
      f.proof('SESSION_REFRESH'),
      evidence,
    )).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.accessTokens.verifyForRefresh)
      .not.toHaveBeenCalled();

    expect(f.rotations.refresh).not.toHaveBeenCalled();
    expect(f.rotations.restore).not.toHaveBeenCalled();
    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
    'SESSION_RESTORE',
  ] as const)('rejects incorrect refresh kind %s', async (kind) => {
    const f = fixture();

    await expect(f.service.refresh(
      f.previous.credential,
      f.previous.cookieSlot,
      f.proof(kind),
      'signed-evidence',
    )).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.accessTokens.verifyForRefresh)
      .not.toHaveBeenCalled();

    expect(f.rotations.refresh).not.toHaveBeenCalled();
    expect(f.rotations.restore).not.toHaveBeenCalled();
  });

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
    'SESSION_REFRESH',
  ] as const)('rejects incorrect restore kind %s', async (kind) => {
    const f = fixture();

    await expect(f.service.restore(
      f.previous.credential,
      f.previous.cookieSlot,
      f.proof(kind),
    )).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.rotations.restore).not.toHaveBeenCalled();
    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it('never falls back after invalid signed evidence', async () => {
    const f = fixture();

    f.accessTokens.verifyForRefresh.mockRejectedValue(
      new UnauthorizedException('private verification detail'),
    );

    await expect(f.service.refresh(
      f.previous.credential,
      f.previous.cookieSlot,
      f.proof('SESSION_REFRESH'),
      'invalid-evidence',
    )).rejects.toThrow('Invalid authentication credentials.');

    expect(f.rotations.refresh).not.toHaveBeenCalled();
    expect(f.rotations.restore).not.toHaveBeenCalled();
    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it('sanitizes unexpected verification failures', async () => {
    const f = fixture();

    f.accessTokens.verifyForRefresh.mockRejectedValue(
      new Error('private verification failure'),
    );

    await expect(f.service.refresh(
      f.previous.credential,
      f.previous.cookieSlot,
      f.proof('SESSION_REFRESH'),
      'signed-evidence',
    )).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(f.rotations.refresh).not.toHaveBeenCalled();
    expect(f.rotations.restore).not.toHaveBeenCalled();
  });

  describe.each([
    'refresh',
    'restore',
  ] as const)('%s failure boundaries', (mode) => {
    function execute(f: ReturnType<typeof fixture>) {
      return mode === 'refresh'
        ? f.service.refresh(
            f.previous.credential,
            f.previous.cookieSlot,
            f.proof('SESSION_REFRESH'),
            'signed-evidence',
          )
        : f.service.restore(
            f.previous.credential,
            f.previous.cookieSlot,
            f.proof('SESSION_RESTORE'),
          );
    }

    it.each([
      [401, new UnauthorizedException('private replay detail')],
      [409, new ConflictException('private conflict detail')],
      [429, new HttpException('private rate detail', 429)],
      [503, new Error('private database detail')],
    ] as const)('preserves sanitized HTTP %s', async (status, error) => {
      const f = fixture();

      f.rotations[mode].mockRejectedValue(error);

      const failure = await execute(f).catch(
        (caught: unknown) => caught,
      );

      expect(failure).toBeInstanceOf(HttpException);

      expect((failure as HttpException).getStatus())
        .toBe(status);

      expect((failure as Error).message)
        .not.toContain('private');

      expect(f.accessTokens.issue).not.toHaveBeenCalled();
      expect(f.rotations[mode]).toHaveBeenCalledTimes(1);
    });

    it('preserves committed recovery after signing failure', async () => {
      const f = fixture();

      f.accessTokens.issue.mockRejectedValue(
        new Error('private signing failure'),
      );

      await expect(execute(f))
        .rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(f.rotations[mode]).toHaveBeenCalledTimes(1);
      expect(f.accessTokens.issue).toHaveBeenCalledTimes(1);

      expect(
        f.rotations[mode === 'refresh' ? 'restore' : 'refresh'],
      ).not.toHaveBeenCalled();
    });
  });
});


describe('Acknowledged login restoration workflow', () => {
  function predecessor(f: ReturnType<typeof fixture>) {
    return Object.freeze({
      operationId: '18000000-0000-4000-8000-000000000001',
      userId: f.userId,
      sessionId: f.sessionId,
    });
  }

  function execute(f: ReturnType<typeof fixture>) {
    return f.service.restoreAcknowledgedLogin(
      f.previous.credential,
      f.previous.cookieSlot,
      f.proof('SESSION_RESTORE'),
      predecessor(f),
    );
  }

  it('uses the dedicated predecessor-bound rotation', async () => {
    const f = fixture();

    const result = await execute(f);

    expect(f.rotations.restoreAcknowledgedLogin)
      .toHaveBeenCalledWith(
        f.previous.credential,
        f.previous.cookieSlot,
        expect.objectContaining({
          expectedKind: 'SESSION_RESTORE',
        }),
        predecessor(f),
      );

    expect(result.userId).toBe(f.userId);
    expect(result.sessionId).toBe(f.sessionId);

    expect(f.accessTokens.issue).toHaveBeenCalledWith({
      userId: f.userId,
      sessionId: f.sessionId,
    });

    expect(f.rotations.restore).not.toHaveBeenCalled();
    expect(f.rotations.refresh).not.toHaveBeenCalled();
    expect(f.accessTokens.verifyForRefresh)
      .not.toHaveBeenCalled();
  });

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
    'SESSION_REFRESH',
  ] as const)('rejects incorrect operation kind %s', async kind => {
    const f = fixture();

    await expect(f.service.restoreAcknowledgedLogin(
      f.previous.credential,
      f.previous.cookieSlot,
      f.proof(kind),
      predecessor(f),
    )).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.rotations.restoreAcknowledgedLogin)
      .not.toHaveBeenCalled();

    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it.each([
    [401, new UnauthorizedException('private detail')],
    [409, new ConflictException('private detail')],
    [429, new HttpException('private detail', 429)],
    [503, new Error('private detail')],
  ] as const)('fails closed on HTTP %s', async (status, error) => {
    const f = fixture();

    f.rotations.restoreAcknowledgedLogin
      .mockRejectedValue(error);

    const failure = await execute(f).catch(
      (caught: unknown) => caught,
    );

    expect(failure).toBeInstanceOf(HttpException);
    expect((failure as HttpException).getStatus())
      .toBe(status);

    expect((failure as Error).message)
      .not.toContain('private');

    expect(f.accessTokens.issue).not.toHaveBeenCalled();
    expect(f.rotations.restore).not.toHaveBeenCalled();
    expect(f.rotations.refresh).not.toHaveBeenCalled();
  });

  it('preserves recovery after access signing failure', async () => {
    const f = fixture();

    f.accessTokens.issue.mockRejectedValue(
      new Error('synthetic signing failure'),
    );

    await expect(execute(f))
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(f.rotations.restoreAcknowledgedLogin)
      .toHaveBeenCalledTimes(1);

    expect(f.rotations.restore).not.toHaveBeenCalled();
    expect(f.rotations.refresh).not.toHaveBeenCalled();
  });
});
