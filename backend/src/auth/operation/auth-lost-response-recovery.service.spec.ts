import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../prisma.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  RefreshTokenService,
} from '../session/refresh-token.service.js';

import {
  AuthLostResponseRecoveryService,
} from './auth-lost-response-recovery.service.js';

import type {
  OperationFenceProof,
} from './auth-operation-fencing.policy.js';

const contextId =
  '10000000-0000-4000-8000-000000000001';

const operationId =
  '10000000-0000-4000-8000-000000000002';

const userId =
  '10000000-0000-4000-8000-000000000003';

const sessionId =
  '10000000-0000-4000-8000-000000000004';

function fixture() {
  const credentials =
    new BrowserContextCredentialService();

  const contextCredential = credentials.generate();
  const recoveryCredential = credentials.generate();
  const refreshCredential = credentials.generate();

  const now = new Date();

  const at = (offset: number) =>
    new Date(now.getTime() + offset);

  const context = {
    id: contextId,
    status: 'ACTIVE',
    revision: 2n,
    cookieSlot: contextCredential.cookieSlot,
    credentialHash: contextCredential.credentialHash,
    createdAt: at(-10000),
    expiresAt: at(86400000),
  };

  const operation = {
    id: operationId,
    contextId,
    userId,
    sessionId: sessionId as string | null,
    kind: 'EMAIL_LOGIN',
    status: 'COMMITTED',
    refreshOutcome: null as string | null,
    expectedContextRevision: 1n,
    recoveryCookieSlot: recoveryCredential.cookieSlot,
    recoveryTokenHash: recoveryCredential.credentialHash,
    createdAt: at(-5000),
    expiresAt: at(86395000),
    credentialConfirmedAt: at(-4000),
    committedAt: at(-3000) as Date | null,
    accountCommittedAt: null as Date | null,
    acknowledgedAt: null as Date | null,
    resolvedAt: null as Date | null,
    successorOperationId: null as string | null,
  };

  const session = {
    id: sessionId,
    userId,
    browserContextId: contextId,
    isContextAuthoritative: true,
    revokedAt: null as Date | null,
    expiresAt: at(86400000),
    refreshTokenHash: refreshCredential.credentialHash,
    refreshCookieSlot: refreshCredential.cookieSlot,
  };

  const proof: OperationFenceProof = {
    context: {
      cookieSlot: contextCredential.cookieSlot,
      credential: contextCredential.credential,
      expectedRevision: 2n,
    },
    recoveryCookieSlot: recoveryCredential.cookieSlot,
    recoveryCredential: recoveryCredential.credential,
    expectedKind: 'EMAIL_LOGIN',
  };

  const mutations: string[] = [];

  const query = vi.fn(async (
    strings: TemplateStringsArray,
    ..._values: unknown[]
  ) => {
    const sql = strings.join('?');

    if (sql.includes('UPDATE "AuthOperation"')) {
      mutations.push(sql);
      return [{ id: operationId }];
    }

    if (sql.includes('UPDATE "AuthSession"')) {
      mutations.push(sql);
      return [{ id: sessionId }];
    }

    if (sql.includes('UPDATE "AuthBrowserContext"')) {
      mutations.push(sql);
      return [{ revision: 3n }];
    }

    if (sql.includes('AS now')) {
      return [{ now }];
    }

    if (sql.includes('FROM "AuthBrowserContext"')) {
      return [{ id: contextId }];
    }

    if (sql.includes('FROM "AuthOperation"')) {
      return [{ id: operationId }];
    }

    if (sql.includes('FROM "User"')) {
      return [{ id: userId }];
    }

    if (sql.includes('FROM "AuthSession"')) {
      return [{ id: sessionId }];
    }

    throw new Error('Unexpected recovery query');
  });

  const tx = {
    $queryRaw: query,
    $executeRaw: vi.fn().mockResolvedValue(0),
    authBrowserContext: {
      findUniqueOrThrow:
        vi.fn().mockImplementation(async () => context),
    },
    authOperation: {
      findUniqueOrThrow:
        vi.fn().mockImplementation(async () => operation),
    },
    authSession: {
      findUniqueOrThrow:
        vi.fn().mockImplementation(async () => session),
    },
  };

  const transaction = vi.fn(
    async (callback: (value: typeof tx) => unknown) =>
      callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  const service = new AuthLostResponseRecoveryService(
    prisma,
    new RefreshTokenService(),
  );

  return {
    service,
    proof,
    context,
    operation,
    session,
    refreshCredential,
    credentials,
    mutations,
    transaction,
    query,
    now,
    at,
  };
}

describe('lost-response recovery service', () => {
  it('recovers the exact committed session', async () => {
    const f = fixture();

    await expect(
      f.service.recover(f.proof, null, null),
    ).resolves.toEqual({
      outcome: 'RECOVERED',
      contextRevision: 3n,
    });

    expect(f.mutations).toHaveLength(4);
  });

  it('requires acknowledgement when credentials exist',
    async () => {
      const f = fixture();

      await expect(
        f.service.recover(
          f.proof,
          f.refreshCredential.credential,
          f.refreshCredential.cookieSlot,
        ),
      ).resolves.toEqual({
        outcome: 'ACKNOWLEDGEMENT_REQUIRED',
        contextRevision: 2n,
      });

      expect(f.mutations).toHaveLength(0);
    },
  );

  it('rejects incorrect context credentials', async () => {
    const f = fixture();

    await expect(
      f.service.recover({
        ...f.proof,
        context: {
          ...f.proof.context,
          credential: f.credentials.generate().credential,
        },
      }, null, null),
    ).rejects.toMatchObject({ status: 401 });

    expect(f.mutations).toHaveLength(0);
  });

  it('rejects incorrect recovery credentials', async () => {
    const f = fixture();

    await expect(
      f.service.recover({
        ...f.proof,
        recoveryCredential:
          f.credentials.generate().credential,
      }, null, null),
    ).rejects.toMatchObject({ status: 401 });

    expect(f.mutations).toHaveLength(0);
  });

  it('rejects incorrect operation kind', async () => {
    const f = fixture();

    await expect(
      f.service.recover({
        ...f.proof,
        expectedKind: 'GOOGLE_LOGIN',
      }, null, null),
    ).rejects.toMatchObject({ status: 401 });

    expect(f.mutations).toHaveLength(0);
  });

  it('rejects stale context revisions', async () => {
    const f = fixture();

    await expect(
      f.service.recover({
        ...f.proof,
        context: {
          ...f.proof.context,
          expectedRevision: 1n,
        },
      }, null, null),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.mutations).toHaveLength(0);
  });

  it('preserves a newer context revision', async () => {
    const f = fixture();

    f.context.revision = 3n;

    await expect(
      f.service.recover(f.proof, null, null),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.mutations).toHaveLength(0);
  });

  it('rejects an unrelated session', async () => {
    const f = fixture();

    f.session.browserContextId =
      '20000000-0000-4000-8000-000000000001';

    await expect(
      f.service.recover(f.proof, null, null),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.mutations).toHaveLength(0);
  });

  it('rejects an incorrect session owner', async () => {
    const f = fixture();

    f.session.userId =
      '20000000-0000-4000-8000-000000000002';

    await expect(
      f.service.recover(f.proof, null, null),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.mutations).toHaveLength(0);
  });

  it('rejects an incorrect refresh token', async () => {
    const f = fixture();

    await expect(
      f.service.recover(
        f.proof,
        f.credentials.generate().credential,
        f.refreshCredential.cookieSlot,
      ),
    ).rejects.toMatchObject({ status: 401 });

    expect(f.mutations).toHaveLength(0);
  });

  it('rejects an incorrect refresh slot', async () => {
    const f = fixture();

    await expect(
      f.service.recover(
        f.proof,
        f.refreshCredential.credential,
        f.credentials.generate().cookieSlot,
      ),
    ).rejects.toMatchObject({ status: 401 });

    expect(f.mutations).toHaveLength(0);
  });

  it.each([
    ['token only', true, false],
    ['slot only', false, true],
  ])('rejects partial credentials: %s',
    async (_name, token, slot) => {
      const f = fixture();

      await expect(
        f.service.recover(
          f.proof,
          token ? f.refreshCredential.credential : null,
          slot ? f.refreshCredential.cookieSlot : null,
        ),
      ).rejects.toMatchObject({ status: 401 });

      expect(f.mutations).toHaveLength(0);
    },
  );

  it('rejects undefined credentials rather than revoking',
    async () => {
      const f = fixture();

      await expect(
        f.service.recover(
          f.proof,
          undefined,
          undefined,
        ),
      ).rejects.toMatchObject({ status: 401 });

      expect(f.mutations).toHaveLength(0);
    },
  );

  it.each([
    'ACKNOWLEDGED',
    'PREPARED',
    'PROCESSING',
    'HANDED_OFF',
    'RECOVERY_REQUIRED',
  ])('rejects operation status %s', async status => {
    const f = fixture();

    f.operation.status = status;

    await expect(
      f.service.recover(f.proof, null, null),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.mutations).toHaveLength(0);
  });

  it('rejects expired recovery operations', async () => {
    const f = fixture();

    f.operation.expiresAt = f.now;

    await expect(
      f.service.recover(f.proof, null, null),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.mutations).toHaveLength(0);
  });

  it('rejects expired browser contexts', async () => {
    const f = fixture();

    f.context.expiresAt = f.now;

    await expect(
      f.service.recover(f.proof, null, null),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.mutations).toHaveLength(0);
  });

  it('rejects expired sessions', async () => {
    const f = fixture();

    f.session.expiresAt = f.now;

    await expect(
      f.service.recover(f.proof, null, null),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.mutations).toHaveLength(0);
  });

  it('rejects sessions without context authority',
    async () => {
      const f = fixture();

      f.session.isContextAuthoritative = false;

      await expect(
        f.service.recover(f.proof, null, null),
      ).rejects.toMatchObject({ status: 409 });

      expect(f.mutations).toHaveLength(0);
    },
  );

  it('returns committed enrollment continuation',
    async () => {
      const f = fixture();

      f.operation.kind = 'GOOGLE_ENROLLMENT';
      f.operation.status = 'ACCOUNT_COMMITTED';
      f.operation.accountCommittedAt = f.at(-3500);
      f.operation.sessionId = null;
      f.operation.committedAt = null;
      f.context.revision = 1n;

      await expect(
        f.service.recover({
          ...f.proof,
          expectedKind: 'GOOGLE_ENROLLMENT',
          context: {
            ...f.proof.context,
            expectedRevision: 1n,
          },
        }, null, null),
      ).resolves.toEqual({
        outcome: 'CONTINUE_ENROLLMENT',
        contextRevision: 1n,
      });

      expect(f.mutations).toHaveLength(0);
    },
  );

  it.each([
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ] as const)('confirms replay revocation for %s',
    async kind => {
      const f = fixture();

      f.operation.kind = kind;
      f.operation.refreshOutcome =
        'REFRESH_REPLAY_REVOKED';

      f.session.isContextAuthoritative = false;
      f.session.revokedAt = f.at(-3000);

      await expect(
        f.service.recover({
          ...f.proof,
          expectedKind: kind,
        }, null, null),
      ).resolves.toEqual({
        outcome: 'RECOVERED',
        contextRevision: 2n,
      });

      expect(f.mutations).toHaveLength(2);
    },
  );

  it('returns an already recovered outcome idempotently',
    async () => {
      const f = fixture();

      f.operation.status = 'RECOVERED';
      f.operation.resolvedAt = f.at(-1000);
      f.session.revokedAt = f.at(-2000);
      f.session.isContextAuthoritative = false;
      f.context.revision = 3n;

      await expect(
        f.service.recover({
          ...f.proof,
          context: {
            ...f.proof.context,
            expectedRevision: 3n,
          },
        }, null, null),
      ).resolves.toEqual({
        outcome: 'RECOVERED',
        contextRevision: 3n,
      });

      expect(f.mutations).toHaveLength(0);
    },
  );

  it('sanitizes unexpected database failures', async () => {
    const f = fixture();

    f.transaction.mockRejectedValueOnce(
      new Error('Private database failure'),
    );

    await expect(
      f.service.recover(f.proof, null, null),
    ).rejects.toMatchObject({
      status: 503,
      message: 'Authentication recovery unavailable.',
    });

    expect(f.mutations).toHaveLength(0);
  });
});

describe('authoritative recovery cookie resolution', () => {
  it('uses the locked session slot and preserves received credentials',
    async () => {
      const f = fixture();

      const reader = vi.fn(
        () => f.refreshCredential.credential,
      );

      await expect(
        f.service.recoverWithAuthoritativeCookie(
          f.proof, reader,
        ),
      ).resolves.toEqual({
        outcome: 'ACKNOWLEDGEMENT_REQUIRED',
        contextRevision: 2n,
      });

      expect(reader).toHaveBeenCalledExactlyOnceWith(
        f.session.refreshCookieSlot,
      );

      expect(f.mutations).toHaveLength(0);
    },
  );

  it('recovers when the authoritative cookie is absent',
    async () => {
      const f = fixture();
      const reader = vi.fn(() => null);

      await expect(
        f.service.recoverWithAuthoritativeCookie(
          f.proof, reader,
        ),
      ).resolves.toEqual({
        outcome: 'RECOVERED',
        contextRevision: 3n,
      });

      expect(reader).toHaveBeenCalledExactlyOnceWith(
        f.session.refreshCookieSlot,
      );

      expect(f.mutations).toHaveLength(4);
    },
  );

  it('rejects invalid present credentials without revocation',
    async () => {
      const f = fixture();

      await expect(
        f.service.recoverWithAuthoritativeCookie(
          f.proof,
          () => f.credentials.generate().credential,
        ),
      ).rejects.toMatchObject({ status: 401 });

      expect(f.mutations).toHaveLength(0);
    },
  );

  it('never reads cookies for a stale context revision',
    async () => {
      const f = fixture();
      const reader = vi.fn(() => null);

      f.context.revision = 3n;

      await expect(
        f.service.recoverWithAuthoritativeCookie(
          f.proof, reader,
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(reader).not.toHaveBeenCalled();
      expect(f.mutations).toHaveLength(0);
    },
  );

  it('never reads cookies for an unrelated session',
    async () => {
      const f = fixture();
      const reader = vi.fn(() => null);

      f.session.browserContextId =
        '20000000-0000-4000-8000-000000000001';

      await expect(
        f.service.recoverWithAuthoritativeCookie(
          f.proof, reader,
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(reader).not.toHaveBeenCalled();
      expect(f.mutations).toHaveLength(0);
    },
  );

  it('fails closed when cookie resolution throws',
    async () => {
      const f = fixture();

      await expect(
        f.service.recoverWithAuthoritativeCookie(
          f.proof,
          () => { throw new Error('Cookie read failure'); },
        ),
      ).rejects.toMatchObject({ status: 503 });

      expect(f.mutations).toHaveLength(0);
    },
  );
});
