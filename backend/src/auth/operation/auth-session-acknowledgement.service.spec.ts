import {
  ConflictException,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { describe, expect, it, vi } from 'vitest';

import type {
  PrismaService,
} from '../../prisma.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  RefreshTokenService,
} from '../session/refresh-token.service.js';

import {
  AuthSessionAcknowledgementService,
} from './auth-session-acknowledgement.service.js';

import type {
  OperationFenceProof,
} from './auth-operation-fencing.policy.js';

const contextId = '10000000-0000-4000-8000-000000000001';
const operationId = '10000000-0000-4000-8000-000000000002';
const userId = '10000000-0000-4000-8000-000000000003';
const sessionId = '10000000-0000-4000-8000-000000000004';

const credentials = new BrowserContextCredentialService();
const refreshTokens = new RefreshTokenService();

const createdAt = new Date('2026-12-14T00:00:00.000Z');
const expiresAt = new Date(createdAt.getTime() + 86400000);
const sessionExpiry = new Date(
  createdAt.getTime() + 2592000000,
);
const confirmedAt = new Date(createdAt.getTime() + 1000);
const committedAt = new Date(createdAt.getTime() + 2000);
const now = new Date(createdAt.getTime() + 3000);

function fixture(kind = 'EMAIL_LOGIN') {
  const browser = credentials.generate();
  const recovery = credentials.generate();
  const refresh = refreshTokens.generate();
  const slot = credentials.generate().cookieSlot;

  const proof: OperationFenceProof = {
    context: {
      cookieSlot: browser.cookieSlot,
      credential: browser.credential,
      expectedRevision: 2n,
    },
    recoveryCookieSlot: recovery.cookieSlot,
    recoveryCredential: recovery.credential,
    expectedKind: kind,
  };

  const context = {
    id: contextId,
    cookieSlot: browser.cookieSlot,
    credentialHash: browser.credentialHash,
    status: 'ACTIVE',
    revision: 2n,
    createdAt,
    expiresAt: sessionExpiry,
  };

  const operation = {
    id: operationId,
    contextId,
    kind,
    status: 'COMMITTED',
    recoveryCookieSlot: recovery.cookieSlot,
    recoveryTokenHash: recovery.credentialHash,
    expectedContextRevision: 1n,
    userId: userId as string | null,
    sessionId: sessionId as string | null,
    createdAt,
    expiresAt,
    credentialConfirmedAt: confirmedAt,
    committedAt,
    acknowledgedAt: null as Date | null,
    resolvedAt: null as Date | null,
    successorOperationId: null as string | null,
    refreshOutcome:
      kind === 'SESSION_REFRESH' ||
      kind === 'SESSION_RESTORE'
        ? 'REFRESH_ROTATED'
        : null as string | null,
  };

  const session = {
    id: sessionId,
    userId,
    browserContextId: contextId,
    refreshCookieSlot: slot,
    refreshTokenHash: refresh.tokenHash,
    isContextAuthoritative: true,
    revokedAt: null as Date | null,
    expiresAt: sessionExpiry,
  };

  const query = vi.fn()
    .mockResolvedValueOnce([{ id: contextId }])
    .mockResolvedValueOnce([{ id: operationId }])
    .mockResolvedValueOnce([{ id: userId }])
    .mockResolvedValueOnce([{ id: sessionId }])
    .mockResolvedValueOnce([{ now }])
    .mockResolvedValueOnce([{ id: operationId }]);

  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: query,
    authBrowserContext: {
      findUniqueOrThrow: vi.fn().mockResolvedValue(context),
    },
    authOperation: {
      findUniqueOrThrow: vi.fn().mockResolvedValue(operation),
    },
    authSession: {
      findUniqueOrThrow: vi.fn().mockResolvedValue(session),
    },
  };

  const transaction = vi.fn(
    async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  const service = new AuthSessionAcknowledgementService(
    prisma,
    refreshTokens,
  );

  const execute = (
    suppliedProof: OperationFenceProof = proof,
    token: unknown = refresh.token,
    cookieSlot: unknown = slot,
  ) => service.acknowledge(
    suppliedProof,
    token,
    cookieSlot,
  );

  return {
    proof,
    context,
    operation,
    session,
    query,
    tx,
    transaction,
    execute,
  };
}

describe('transactional session acknowledgement', () => {
  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('acknowledges eligible %s', async (kind) => {
    const f = fixture(kind);

    await expect(f.execute()).resolves.toEqual({
      acknowledged: true,
      outcome: 'SESSION',
    });

    expect(f.query).toHaveBeenCalledTimes(6);
    expect(f.transaction).toHaveBeenCalledTimes(1);
    expect(f.tx.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('preserves global lock order', async () => {
    const f = fixture();

    await f.execute();

    const sql = f.query.mock.calls.map(
      (args) => Array.from(
        args[0] as TemplateStringsArray,
      ).join('?'),
    );

    expect(sql[0]).toContain('FROM "AuthBrowserContext"');
    expect(sql[1]).toContain('FROM "AuthOperation"');
    expect(sql[2]).toContain('FROM "User"');
    expect(sql[3]).toContain('FROM "AuthSession"');

    for (const statement of sql.slice(0, 4)) {
      expect(statement).toContain('FOR UPDATE');
    }

    expect(sql[4]).toContain("AT TIME ZONE 'UTC'");
    expect(sql[5]).toContain('UPDATE "AuthOperation"');
  });

  it.each([
    'GOOGLE_CHALLENGE',
    'SESSION_LOGOUT',
    'PASSWORD_RESET',
    'SESSION_RECOVERY',
  ])('rejects unsupported operation %s', async (kind) => {
    const f = fixture(kind);

    await expect(f.execute()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('rejects incorrect browser credential', async () => {
    const f = fixture();

    await expect(f.execute({
      ...f.proof,
      context: {
        ...f.proof.context,
        credential: credentials.generate().credential,
      },
    })).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.query).toHaveBeenCalledTimes(1);
  });

  it('rejects incorrect recovery credential', async () => {
    const f = fixture();

    await expect(f.execute({
      ...f.proof,
      recoveryCredential: credentials.generate().credential,
    })).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.query).toHaveBeenCalledTimes(2);
  });

  it('rejects stale context revision', async () => {
    const f = fixture();

    await expect(f.execute({
      ...f.proof,
      context: {
        ...f.proof.context,
        expectedRevision: 1n,
      },
    })).rejects.toBeInstanceOf(ConflictException);

    expect(f.query).toHaveBeenCalledTimes(2);
  });

  it('rejects incorrect operation kind', async () => {
    const f = fixture();

    await expect(f.execute({
      ...f.proof,
      expectedKind: 'GOOGLE_LOGIN',
    })).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects incorrect recovery slot', async () => {
    const f = fixture();

    await expect(f.execute({
      ...f.proof,
      recoveryCookieSlot: credentials.generate().cookieSlot,
    })).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects incorrect refresh token', async () => {
    const f = fixture();

    await expect(f.execute(
      f.proof,
      refreshTokens.generate().token,
    )).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.query).toHaveBeenCalledTimes(5);
  });

  it('rejects incorrect refresh slot', async () => {
    const f = fixture();

    await expect(f.execute(
      f.proof,
      undefined,
      credentials.generate().cookieSlot,
    )).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.query).toHaveBeenCalledTimes(5);
  });

  it('rejects malformed refresh token', async () => {
    const f = fixture();

    await expect(f.execute(
      f.proof,
      'invalid',
    )).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects missing refresh credential', async () => {
    const f = fixture();

    await expect(f.execute(
      f.proof,
      null,
      null,
    )).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects unrelated session context', async () => {
    const f = fixture();

    f.session.browserContextId = operationId;

    await expect(f.execute()).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects unrelated session user', async () => {
    const f = fixture();

    f.session.userId = operationId;

    await expect(f.execute()).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects non-authoritative session', async () => {
    const f = fixture();

    f.session.isContextAuthoritative = false;

    await expect(f.execute()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects revoked session for successful outcome', async () => {
    const f = fixture();

    f.session.revokedAt = now;

    await expect(f.execute()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects expired session', async () => {
    const f = fixture();

    f.session.expiresAt = now;

    await expect(f.execute()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects expired operation', async () => {
    const f = fixture();

    f.operation.expiresAt = now;

    await expect(f.execute()).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects inactive context', async () => {
    const f = fixture();

    f.context.status = 'REVOKED';

    await expect(f.execute()).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects operation without committed session', async () => {
    const f = fixture();

    f.operation.sessionId = null;

    await expect(f.execute()).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects unresolved account completion', async () => {
    const f = fixture('GOOGLE_ENROLLMENT');

    f.operation.status = 'ACCOUNT_COMMITTED';

    await expect(f.execute()).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('allows eligible duplicate acknowledgement', async () => {
    const f = fixture();

    f.operation.status = 'ACKNOWLEDGED';
    f.operation.acknowledgedAt = committedAt;

    await expect(f.execute()).resolves.toEqual({
      acknowledged: true,
      outcome: 'SESSION',
    });
  });

  it.each([
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('acknowledges durable revocation for %s', async (kind) => {
    const f = fixture(kind);

    f.operation.refreshOutcome = 'REFRESH_REPLAY_REVOKED';
    f.session.isContextAuthoritative = false;
    f.session.revokedAt = committedAt;

    await expect(f.execute(
      f.proof,
      null,
      null,
    )).resolves.toEqual({
      acknowledged: true,
      outcome: 'REVOKED',
    });
  });

  it('rejects credentials on revoked outcome', async () => {
    const f = fixture('SESSION_REFRESH');

    f.operation.refreshOutcome = 'REFRESH_REPLAY_REVOKED';
    f.session.isContextAuthoritative = false;
    f.session.revokedAt = committedAt;

    await expect(f.execute()).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects revoked outcome with active authority', async () => {
    const f = fixture('SESSION_REFRESH');

    f.operation.refreshOutcome = 'REFRESH_REPLAY_REVOKED';
    f.session.revokedAt = committedAt;

    await expect(f.execute(
      f.proof,
      null,
      null,
    )).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects revoked outcome without revocation', async () => {
    const f = fixture('SESSION_REFRESH');

    f.operation.refreshOutcome = 'REFRESH_REPLAY_REVOKED';
    f.session.isContextAuthoritative = false;

    await expect(f.execute(
      f.proof,
      null,
      null,
    )).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects missing refresh outcome', async () => {
    const f = fixture('SESSION_REFRESH');

    f.operation.refreshOutcome = null;

    await expect(f.execute()).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('sanitizes unexpected transaction failure', async () => {
    const f = fixture();

    f.transaction.mockRejectedValueOnce(
      new Error('Private database diagnostic'),
    );

    await expect(f.execute()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
