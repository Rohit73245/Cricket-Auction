import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../prisma.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  AuthOperationStatusService,
} from './auth-operation-status.service.js';

import type {
  OperationFenceProof,
} from './auth-operation-fencing.policy.js';

function fixture() {
  const credentials = new BrowserContextCredentialService();
  const c = credentials.generate();
  const o = credentials.generate();
  const r = credentials.generate();

  const now = new Date();
  const at = (offset: number) =>
    new Date(now.getTime() + offset);

  const context = {
    id: '10000000-0000-4000-8000-000000000001',
    status: 'ACTIVE',
    revision: 2n,
    cookieSlot: c.cookieSlot,
    credentialHash: c.credentialHash,
    createdAt: at(-10000),
    expiresAt: at(2591997000),
  };

  const operation = {
    id: '10000000-0000-4000-8000-000000000002',
    contextId: context.id,
    userId: '10000000-0000-4000-8000-000000000003',
    sessionId: '10000000-0000-4000-8000-000000000004',
    kind: 'EMAIL_LOGIN',
    status: 'COMMITTED',
    refreshOutcome: null as string | null,
    expectedContextRevision: 1n,
    recoveryCookieSlot: o.cookieSlot,
    recoveryTokenHash: o.credentialHash,
    createdAt: at(-5000),
    expiresAt: at(86395000),
    credentialConfirmedAt: at(-4000),
    committedAt: at(-3000),
    accountCommittedAt: null,
    acknowledgedAt: null as Date | null,
    resolvedAt: null as Date | null,
    successorOperationId: null,
  };

  const session = {
    id: operation.sessionId,
    userId: operation.userId,
    browserContextId: context.id,
    creationOperationId: operation.id,
    refreshCookieSlot: r.cookieSlot,
    refreshGeneration: 0n,
    isContextAuthoritative: true,
    revokedAt: null as Date | null,
    createdAt: at(-3000),
    expiresAt: at(2591997000),
  };

  const proof: OperationFenceProof = {
    context: {
      cookieSlot: c.cookieSlot,
      credential: c.credential,
      expectedRevision: 1n,
    },
    recoveryCookieSlot: o.cookieSlot,
    recoveryCredential: o.credential,
    expectedKind: 'EMAIL_LOGIN',
  };

  const query = vi.fn(async (
    strings: TemplateStringsArray,
    ..._values: unknown[]
  ) => {
    const sql = strings.join('?');

    if (/\b(UPDATE|INSERT|DELETE)\b/i.test(
      sql.replace(/FOR UPDATE/g, ''),
    )) {
      throw new Error('Unexpected persistent mutation');
    }

    if (sql.includes('AS now')) {
      return [{ now }];
    }

    if (sql.includes('FROM "AuthBrowserContext"')) {
      return [{ id: context.id }];
    }

    if (sql.includes('FROM "AuthOperation"')) {
      return [{ id: operation.id }];
    }

    if (sql.includes('FROM "User"')) {
      return [{ id: operation.userId }];
    }

    if (sql.includes('FROM "AuthSession"')) {
      return [{ id: session.id }];
    }

    throw new Error('Unexpected status query');
  });

  const tx = {
    $queryRaw: query,
    $executeRaw: vi.fn().mockResolvedValue(0),
    authBrowserContext: {
      findUniqueOrThrow: vi.fn(async () => context),
    },
    authOperation: {
      findUniqueOrThrow: vi.fn(async () => operation),
    },
    authSession: {
      findUniqueOrThrow: vi.fn(async () => session),
    },
  };

  const transaction = vi.fn(
    async (callback: (value: typeof tx) => unknown) =>
      callback(tx),
  );

  const service = new AuthOperationStatusService({
    $transaction: transaction,
  } as unknown as PrismaService);

  return {
    service, proof, context, operation, session,
    credentials, transaction, query, tx, now, at,
  };
}

describe('read-only operation status service', () => {
  it('reconciles an authenticated stale revision', async () => {
    const f = fixture();

    const before = structuredClone({
      context: f.context,
      operation: f.operation,
      session: f.session,
    });

    const result = await f.service.status(f.proof);

    expect(result).toEqual({
      outcome: 'SESSION_COMMITTED',
      contextRevision: 2n,
      originalRevision: 1n,
    });

    expect(Object.isFrozen(result)).toBe(true);

    expect({
      context: f.context,
      operation: f.operation,
      session: f.session,
    }).toEqual(before);
  });

  it('rejects incorrect context credentials', async () => {
    const f = fixture();

    await expect(f.service.status({
      ...f.proof,
      context: {
        ...f.proof.context,
        credential: f.credentials.generate().credential,
      },
    })).rejects.toMatchObject({ status: 401 });

    expect(f.query).toHaveBeenCalledTimes(1);
  });

  it('rejects incorrect operation credentials', async () => {
    const f = fixture();

    await expect(f.service.status({
      ...f.proof,
      recoveryCredential:
        f.credentials.generate().credential,
    })).rejects.toMatchObject({ status: 401 });
  });

  it('rejects incorrect operation kind', async () => {
    const f = fixture();

    await expect(f.service.status({
      ...f.proof,
      expectedKind: 'GOOGLE_LOGIN',
    })).rejects.toMatchObject({ status: 401 });
  });

  it.each([0n, 3n])(
    'rejects invalid requested revision %#',
    async revision => {
      const f = fixture();

      await expect(f.service.status({
        ...f.proof,
        context: {
          ...f.proof.context,
          expectedRevision: revision,
        },
      })).rejects.toMatchObject({ status: 409 });
    },
  );

  it('preserves newer context state', async () => {
    const f = fixture();
    f.context.revision = 3n;

    await expect(f.service.status(f.proof))
      .resolves.toEqual({
        outcome: 'SUPERSEDED',
        contextRevision: 3n,
        originalRevision: 1n,
      });

    expect(f.tx.authSession.findUniqueOrThrow)
      .not.toHaveBeenCalled();
  });

  it('rejects expired context', async () => {
    const f = fixture();
    f.context.expiresAt = f.now;

    await expect(f.service.status(f.proof))
      .rejects.toMatchObject({ status: 409 });
  });

  it('rejects expired operation', async () => {
    const f = fixture();
    f.operation.expiresAt = f.now;

    await expect(f.service.status(f.proof))
      .rejects.toMatchObject({ status: 409 });
  });

  it.each([
    'owner',
    'context',
    'authority',
    'revoked',
    'creation',
    'generation',
    'lifetime',
    'slot',
  ])('rejects inconsistent session %s', async field => {
    const f = fixture();

    switch (field) {
      case 'owner':
        f.session.userId = f.context.id;
        break;
      case 'context':
        f.session.browserContextId = f.operation.id;
        break;
      case 'authority':
        f.session.isContextAuthoritative = false;
        break;
      case 'revoked':
        f.session.revokedAt = f.now;
        break;
      case 'creation':
        f.session.creationOperationId = f.context.id;
        break;
      case 'generation':
        f.session.refreshGeneration = 1n;
        break;
      case 'lifetime':
        f.session.expiresAt = f.at(86400000);
        break;
      case 'slot':
        f.session.refreshCookieSlot = 'invalid';
        break;
    }

    await expect(f.service.status(f.proof))
      .rejects.toMatchObject({ status: 409 });
  });

  it('verifies an acknowledged session', async () => {
    const f = fixture();
    f.operation.status = 'ACKNOWLEDGED';
    f.operation.acknowledgedAt = f.at(-2000);

    await expect(f.service.status(f.proof))
      .resolves.toEqual({
        outcome: 'ACKNOWLEDGED',
        contextRevision: 2n,
        originalRevision: 1n,
      });
  });

  it('verifies a recovered session', async () => {
    const f = fixture();
    f.operation.status = 'RECOVERED';
    f.operation.resolvedAt = f.at(-1000);
    f.session.revokedAt = f.at(-2000);
    f.session.isContextAuthoritative = false;
    f.context.revision = 3n;

    await expect(f.service.status(f.proof))
      .resolves.toEqual({
        outcome: 'RECOVERED',
        contextRevision: 3n,
        originalRevision: 1n,
      });
  });

  it('rejects recovery without durable revocation', async () => {
    const f = fixture();
    f.operation.status = 'RECOVERED';
    f.operation.resolvedAt = f.at(-1000);
    f.context.revision = 3n;

    await expect(f.service.status(f.proof))
      .rejects.toMatchObject({ status: 409 });
  });

  it('verifies durable replay revocation', async () => {
    const f = fixture();
    f.operation.kind = 'SESSION_REFRESH';
    f.operation.refreshOutcome = 'REFRESH_REPLAY_REVOKED';
    f.session.isContextAuthoritative = false;
    f.session.revokedAt = f.at(-3000);

    await expect(f.service.status({
      ...f.proof,
      expectedKind: 'SESSION_REFRESH',
    })).resolves.toEqual({
      outcome: 'REPLAY_REVOKED',
      contextRevision: 2n,
      originalRevision: 1n,
    });
  });

  it('sanitizes database failures', async () => {
    const f = fixture();

    f.transaction.mockRejectedValueOnce(
      new Error('Private database failure'),
    );

    await expect(f.service.status(f.proof))
      .rejects.toMatchObject({
        status: 503,
        message: 'Authentication operation status unavailable.',
      });
  });
});

describe('Authenticated email login failure finalization', () => {
  function failureFixture() {
    const f = fixture();

    const operation = {
      ...f.operation,
      status: 'PREPARED',
      userId: null,
      sessionId: null,
      committedAt: null,
      processingDeadlineAt: null as Date | null,
      resolvedAt: null as Date | null,
    };

    f.context.revision = 1n;

    const read = f.tx.authOperation.findUniqueOrThrow;

    read.mockImplementation(async () =>
      operation as unknown as typeof f.operation,
    );

    const update = vi.fn(async () => {
      operation.status = 'FAILED';
      operation.resolvedAt = f.now;
      operation.processingDeadlineAt = null;

      return { count: 1 };
    });

    const count = vi.fn(async () => 1);

    Object.assign(f.tx.authOperation, {
      updateMany: update,
      count,
    });

    return { ...f, operation, update, count };
  }

  it('finalizes a confirmed prepared email login', async () => {
    const f = failureFixture();

    const before = structuredClone({
      context: f.context,
      session: f.session,
    });

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).resolves.toEqual({
      outcome: 'FAILED',
      contextRevision: 1n,
    });

    expect(f.update).toHaveBeenCalledTimes(1);
    expect(f.operation.status).toBe('FAILED');
    expect(f.operation.resolvedAt).toEqual(f.now);

    expect({
      context: f.context,
      session: f.session,
    }).toEqual(before);

    expect(f.tx.authSession.findUniqueOrThrow)
      .not.toHaveBeenCalled();
  });

  it('confirms repeated finalization without another write', async () => {
    const f = failureFixture();

    const first =
      await f.service.finalizeEmailLoginFailure(f.proof);

    const second =
      await f.service.finalizeEmailLoginFailure(f.proof);

    expect(second).toEqual(first);
    expect(second.outcome).toBe('FAILED');
    expect(f.update).toHaveBeenCalledTimes(1);
  });

  it('preserves read-only pending status inspection', async () => {
    const f = failureFixture();

    await expect(f.service.status(f.proof))
      .resolves.toEqual({
        outcome: 'PENDING',
        contextRevision: 1n,
        originalRevision: 1n,
      });

    expect(f.update).not.toHaveBeenCalled();
  });


  it('rejects linked evidence during read-only failed inspection', async () => {
    const f = failureFixture();

    await f.service.finalizeEmailLoginFailure(f.proof);

    f.update.mockClear();
    f.count.mockResolvedValueOnce(0);

    await expect(
      f.service.status(f.proof),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.update).not.toHaveBeenCalled();
  });

  it('rejects ambiguous relation counts during failed inspection', async () => {
    const f = failureFixture();

    await f.service.finalizeEmailLoginFailure(f.proof);

    f.update.mockClear();
    f.count.mockResolvedValueOnce(2);

    await expect(
      f.service.status(f.proof),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.update).not.toHaveBeenCalled();
  });

  it('rejects a failed operation retaining a processing deadline', async () => {
    const f = failureFixture();

    await f.service.finalizeEmailLoginFailure(f.proof);

    f.operation.processingDeadlineAt = f.at(1000);
    f.update.mockClear();

    await expect(
      f.service.status(f.proof),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.update).not.toHaveBeenCalled();
  });

  it('rejects repeated finalization with a remaining deadline', async () => {
    const f = failureFixture();

    await f.service.finalizeEmailLoginFailure(f.proof);

    f.operation.processingDeadlineAt = f.at(-1000);
    f.update.mockClear();

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.update).not.toHaveBeenCalled();
  });

  it('fails closed when read-only relation verification fails', async () => {
    const f = failureFixture();

    await f.service.finalizeEmailLoginFailure(f.proof);

    f.update.mockClear();

    f.count.mockRejectedValueOnce(
      new Error('Synthetic relation verification failure'),
    );

    await expect(
      f.service.status(f.proof),
    ).rejects.toMatchObject({ status: 503 });

    expect(f.update).not.toHaveBeenCalled();
  });

  it('verifies linked evidence without rewriting failed status', async () => {
    const f = failureFixture();

    await f.service.finalizeEmailLoginFailure(f.proof);

    f.update.mockClear();
    f.count.mockClear();

    const before = structuredClone(f.operation);

    await expect(
      f.service.status(f.proof),
    ).resolves.toEqual({
      outcome: 'FAILED',
      contextRevision: 1n,
      originalRevision: 1n,
    });

    expect(f.count).toHaveBeenCalledTimes(1);
    expect(f.update).not.toHaveBeenCalled();
    expect(f.operation).toEqual(before);
  });

  it('does not inspect mutation relations for ordinary pending status', async () => {
    const f = failureFixture();

    await expect(
      f.service.status(f.proof),
    ).resolves.toEqual({
      outcome: 'PENDING',
      contextRevision: 1n,
      originalRevision: 1n,
    });

    expect(f.count).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
  });

  it('preserves read-only failed status inspection', async () => {
    const f = failureFixture();

    await f.service.finalizeEmailLoginFailure(f.proof);
    f.update.mockClear();

    await expect(f.service.status(f.proof))
      .resolves.toEqual({
        outcome: 'FAILED',
        contextRevision: 1n,
        originalRevision: 1n,
      });

    expect(f.update).not.toHaveBeenCalled();
  });

  it('rejects incorrect context credentials', async () => {
    const f = failureFixture();

    await expect(
      f.service.finalizeEmailLoginFailure({
        ...f.proof,
        context: {
          ...f.proof.context,
          credential:
            f.credentials.generate().credential,
        },
      }),
    ).rejects.toMatchObject({ status: 401 });

    expect(f.update).not.toHaveBeenCalled();
  });

  it('rejects incorrect recovery credentials', async () => {
    const f = failureFixture();

    await expect(
      f.service.finalizeEmailLoginFailure({
        ...f.proof,
        recoveryCredential:
          f.credentials.generate().credential,
      }),
    ).rejects.toMatchObject({ status: 401 });

    expect(f.update).not.toHaveBeenCalled();
  });

  it('rejects a non-email operation proof', async () => {
    const f = failureFixture();

    await expect(
      f.service.finalizeEmailLoginFailure({
        ...f.proof,
        expectedKind: 'GOOGLE_LOGIN',
      }),
    ).rejects.toMatchObject({ status: 401 });

    expect(f.transaction).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
  });

  it('rejects a superseded context revision', async () => {
    const f = failureFixture();
    f.context.revision = 2n;

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.update).not.toHaveBeenCalled();
  });

  it('rejects an expired context', async () => {
    const f = failureFixture();
    f.context.expiresAt = f.now;

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.update).not.toHaveBeenCalled();
  });

  it('rejects an expired operation', async () => {
    const f = failureFixture();
    f.operation.expiresAt = f.now;

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.update).not.toHaveBeenCalled();
  });

  it('rejects active processing', async () => {
    const f = failureFixture();

    f.operation.status = 'PROCESSING';
    f.operation.processingDeadlineAt = f.at(1000);

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.update).not.toHaveBeenCalled();
  });

  it('finalizes expired processing', async () => {
    const f = failureFixture();

    f.operation.status = 'PROCESSING';
    f.operation.processingDeadlineAt = f.at(-1000);

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).resolves.toEqual({
      outcome: 'FAILED',
      contextRevision: 1n,
    });

    expect(f.update).toHaveBeenCalledTimes(1);
  });

  it('rejects a committed session without mutation', async () => {
    const f = fixture();

    const before = structuredClone({
      context: f.context,
      operation: f.operation,
      session: f.session,
    });

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({ status: 409 });

    expect({
      context: f.context,
      operation: f.operation,
      session: f.session,
    }).toEqual(before);
  });

  it('independently checks all linked mutation relations', async () => {
    const f = failureFixture();

    await f.service.finalizeEmailLoginFailure(f.proof);

    expect(f.count).toHaveBeenCalledWith({
      where: {
        id: f.operation.id,
        contextId: f.context.id,
        createdSession: { is: null },
        rotatedRefreshHistory: { is: null },
        googleChallenge: { is: null },
        consumedGoogleChallenge: { is: null },
        googleEnrollment: { is: null },
        predecessorOperation: { is: null },
      },
    });
  });

  it('rejects linked mutation evidence before writing', async () => {
    const f = failureFixture();
    f.count.mockResolvedValueOnce(0);

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.update).not.toHaveBeenCalled();
  });

  it('rejects an unexpected relation count', async () => {
    const f = failureFixture();
    f.count.mockResolvedValueOnce(2);

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.update).not.toHaveBeenCalled();
  });

  it('rechecks linked evidence on repeated confirmation', async () => {
    const f = failureFixture();

    await f.service.finalizeEmailLoginFailure(f.proof);

    f.count.mockResolvedValueOnce(0);

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.update).toHaveBeenCalledTimes(1);
  });

  it('rejects future post-mutation resolution timestamps', async () => {
    const f = failureFixture();

    f.update.mockImplementationOnce(async () => {
      f.operation.status = 'FAILED';
      f.operation.resolvedAt = f.at(1000);

      return { count: 1 };
    });

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('rejects resolution timestamps before transaction evidence', async () => {
    const f = failureFixture();

    f.update.mockImplementationOnce(async () => {
      f.operation.status = 'FAILED';
      f.operation.resolvedAt = f.at(-1000);

      return { count: 1 };
    });

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('rejects a remaining processing deadline', async () => {
    const f = failureFixture();

    f.update.mockImplementationOnce(async () => {
      f.operation.status = 'FAILED';
      f.operation.resolvedAt = f.now;
      f.operation.processingDeadlineAt = f.at(-1000);

      return { count: 1 };
    });

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('rejects an unexpected finalized operation identity', async () => {
    const f = failureFixture();

    f.update.mockImplementationOnce(async () => {
      f.operation.status = 'FAILED';
      f.operation.resolvedAt = f.now;
      f.operation.id = f.context.id;

      return { count: 1 };
    });

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('sanitizes linked evidence query failures', async () => {
    const f = failureFixture();

    f.count.mockRejectedValueOnce(
      new Error('Private relation query failure'),
    );

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({ status: 503 });

    expect(f.update).not.toHaveBeenCalled();
  });

  it('rejects a failed atomic relation fence', async () => {
    const f = failureFixture();

    f.update.mockResolvedValueOnce({ count: 0 });

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({ status: 409 });

    expect(f.operation.status).toBe('PREPARED');
  });

  it('rejects an unconfirmed post-mutation result', async () => {
    const f = failureFixture();

    f.update.mockResolvedValueOnce({ count: 1 });

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('sanitizes database mutation failures', async () => {
    const f = failureFixture();

    f.update.mockRejectedValueOnce(
      new Error('Private database mutation failure'),
    );

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({
      status: 503,
      message:
        'Authentication operation status unavailable.',
    });

    expect(f.operation.status).toBe('PREPARED');
  });

  it('sanitizes transaction failures', async () => {
    const f = failureFixture();

    f.transaction.mockRejectedValueOnce(
      new Error('Private transaction failure'),
    );

    await expect(
      f.service.finalizeEmailLoginFailure(f.proof),
    ).rejects.toMatchObject({ status: 503 });

    expect(f.update).not.toHaveBeenCalled();
  });
});
