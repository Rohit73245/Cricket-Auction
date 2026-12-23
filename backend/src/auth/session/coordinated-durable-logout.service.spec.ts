import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ConflictException,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';

import type { PrismaService } from '../../prisma.service.js';

import type { OperationFenceProof } from '../operation/auth-operation-fencing.policy.js';

import type { LockedRevocationAuthorization } from './coordinated-revocation-transaction.policy.js';

import { CoordinatedDurableLogoutService } from './coordinated-durable-logout.service.js';

const mocks = vi.hoisted(() => ({
  configure: vi.fn(),
  begin: vi.fn(),
  validate: vi.fn(),
  lockUser: vi.fn(),
  lockSession: vi.fn(),
  revalidate: vi.fn(),
  revoke: vi.fn(),
  complete: vi.fn(),
}));

vi.mock('../operation/auth-operation-fencing.policy.js', () => ({
  beginLockedOperation: mocks.begin,
  validateFenceProof: mocks.validate,
}));

vi.mock('../operation/auth-operation-mutation-boundary.policy.js', () => ({
  revalidateMutationBoundary: mocks.revalidate,
}));

vi.mock('../operation/auth-logout-completion.policy.js', () => ({
  commitLockedLogoutOutcome: mocks.complete,
}));

vi.mock('./coordinated-revocation-transaction.policy.js', () => ({
  executeLockedCoordinatedRevocation: mocks.revoke,
}));

vi.mock('./session-transaction.policy.js', () => ({
  configureSessionTransaction: mocks.configure,
  lockSessionUser: mocks.lockUser,
  lockAuthSession: mocks.lockSession,
  SESSION_TRANSACTION_OPTIONS: {
    isolationLevel: 'ReadCommitted',
    maxWait: 5000,
    timeout: 10000,
  },
}));

const contextId = '18000000-0000-4000-8000-000000000001';

const operationId = '18000000-0000-4000-8000-000000000002';

const userId = '18000000-0000-4000-8000-000000000003';

const sessionId = '18000000-0000-4000-8000-000000000004';

const unrelatedId = '18000000-0000-4000-8000-000000000005';

const deadline = new Date('2026-12-19T00:01:00.000Z');

function fixture() {
  const identity = { userId, sessionId };

  const proof: OperationFenceProof = {
    context: {
      cookieSlot: 'a'.repeat(64),
      credential: 'A'.repeat(43),
      expectedRevision: 1n,
    },
    recoveryCookieSlot: 'b'.repeat(64),
    recoveryCredential: 'B'.repeat(43),
    expectedKind: 'SESSION_LOGOUT',
  };

  const authorization: LockedRevocationAuthorization = {
    kind: 'VERIFIED_ACCESS',
  };

  const context = {
    id: contextId,
    status: 'ACTIVE',
    revision: 1n,
    expiresAt: new Date('2026-12-20T00:00:00.000Z'),
  };

  const session = {
    id: sessionId,
    userId,
    browserContextId: contextId,
    isContextAuthoritative: true,
    revokedAt: null,
    refreshCookieSlot: 'd'.repeat(64),
  };

  const fence = {
    contextId,
    operationId,
    kind: 'SESSION_LOGOUT',
    revision: 1n,
    processingDeadlineAt: deadline,
  };

  const query = vi
    .fn()
    .mockResolvedValueOnce([context])
    .mockResolvedValueOnce([session]);

  const tx = {
    $queryRaw: query,
  };

  const transaction = vi.fn(
    async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  const service = new CoordinatedDurableLogoutService(prisma);

  mocks.begin.mockResolvedValue(fence);

  const execute = () =>
    service.execute(identity, proof, authorization, deadline);

  return {
    identity,
    proof,
    authorization,
    context,
    session,
    fence,
    query,
    tx,
    transaction,
    service,
    execute,
  };
}

beforeEach(() => {
  vi.resetAllMocks();

  mocks.configure.mockResolvedValue(undefined);
  mocks.validate.mockReturnValue(undefined);
  mocks.lockUser.mockResolvedValue(true);
  mocks.lockSession.mockResolvedValue(true);
  mocks.revalidate.mockResolvedValue(undefined);
  mocks.revoke.mockResolvedValue({
    contextRevision: 2n,
  });
  mocks.complete.mockResolvedValue({
    contextRevision: 2n,
  });
});

describe('CoordinatedDurableLogoutService', () => {
  it('returns exact completion evidence after transaction success', async () => {
    const f = fixture();

    const result = await f.execute();

    expect(result).toEqual({
      operationId,
      contextRevision: 2n,
      ownedRefreshCookieSlot: f.session.refreshCookieSlot,
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(f.transaction).toHaveBeenCalledTimes(1);

    expect(mocks.complete).toHaveBeenCalledWith(
      f.tx,
      f.fence,
      userId,
      sessionId,
      2n,
    );
  });

  it.each([null, undefined, '', 'invalid', 'D'.repeat(64)])(
    'rejects invalid locked refresh slot %# before revocation',
    async (refreshCookieSlot) => {
      const f = fixture();
      f.query
        .mockReset()
        .mockResolvedValueOnce([f.context])
        .mockResolvedValueOnce([{ ...f.session, refreshCookieSlot }]);

      await expect(f.execute()).rejects.toBeInstanceOf(ConflictException);
      expect(mocks.revoke).not.toHaveBeenCalled();
      expect(mocks.complete).not.toHaveBeenCalled();
    },
  );

  it('preserves the global lock and mutation order', async () => {
    const f = fixture();

    await f.execute();

    const order = [
      mocks.configure,
      mocks.begin,
      mocks.lockUser,
      mocks.lockSession,
      mocks.revalidate,
      mocks.revoke,
      mocks.complete,
    ].map((mock) => mock.mock.invocationCallOrder[0]);

    expect(order).toEqual([...order].sort((a, b) => a - b));

    expect(new Set(order).size).toBe(order.length);

    expect(mocks.lockUser).toHaveBeenCalledWith(f.tx, userId);

    expect(mocks.lockSession).toHaveBeenCalledWith(f.tx, userId, sessionId);
  });

  it('rejects another operation kind before opening a transaction', async () => {
    const f = fixture();

    await expect(
      f.service.execute(
        f.identity,
        {
          ...f.proof,
          expectedKind: 'SESSION_REFRESH',
        },
        f.authorization,
        deadline,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('rejects reconciliation-only authorization', async () => {
    const f = fixture();

    await expect(
      f.service.execute(
        f.identity,
        f.proof,
        { kind: 'VERIFIED_RECONCILIATION' },
        deadline,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('preserves restricted-access authorization for exact credential validation', async () => {
    const f = fixture();

    const authorization = {
      kind: 'RESTRICTED_ACCESS' as const,
      refreshHash: 'c'.repeat(64),
      refreshCookieSlot: 'd'.repeat(64),
    };

    await f.service.execute(f.identity, f.proof, authorization, deadline);

    expect(mocks.revoke).toHaveBeenCalledWith(
      f.tx,
      f.identity,
      f.context,
      f.session,
      1n,
      authorization,
    );
  });

  it('rejects malformed identity before transaction execution', async () => {
    const f = fixture();

    await expect(
      f.service.execute(
        { userId, sessionId: 'invalid' },
        f.proof,
        f.authorization,
        deadline,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('rejects invalid processing deadline', async () => {
    const f = fixture();

    await expect(
      f.service.execute(f.identity, f.proof, f.authorization, new Date(NaN)),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('rejects substituted operation fence kind', async () => {
    const f = fixture();

    mocks.begin.mockResolvedValue({
      ...f.fence,
      kind: 'SESSION_REFRESH',
    });

    await expect(f.execute()).rejects.toBeInstanceOf(ConflictException);

    expect(mocks.lockUser).not.toHaveBeenCalled();
  });

  it('rejects substituted fence revision', async () => {
    const f = fixture();

    mocks.begin.mockResolvedValue({
      ...f.fence,
      revision: 2n,
    });

    await expect(f.execute()).rejects.toBeInstanceOf(ConflictException);

    expect(mocks.lockUser).not.toHaveBeenCalled();
  });

  it('rejects a missing user lock', async () => {
    const f = fixture();

    mocks.lockUser.mockResolvedValue(false);

    await expect(f.execute()).rejects.toBeInstanceOf(UnauthorizedException);

    expect(mocks.lockSession).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it('rejects a missing session lock', async () => {
    const f = fixture();

    mocks.lockSession.mockResolvedValue(false);

    await expect(f.execute()).rejects.toBeInstanceOf(UnauthorizedException);

    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  const substitutions: Array<[string, Record<string, unknown>]> = [
    ['session identity', { id: unrelatedId }],
    ['account identity', { userId: unrelatedId }],
    ['context identity', { browserContextId: unrelatedId }],
    ['session authority', { isContextAuthoritative: false }],
  ];

  it.each(substitutions)(
    'rejects substituted %s before revocation',
    async (_name, patch) => {
      const f = fixture();

      f.query
        .mockReset()
        .mockResolvedValueOnce([f.context])
        .mockResolvedValueOnce([{ ...f.session, ...patch }]);

      await expect(f.execute()).rejects.toBeInstanceOf(UnauthorizedException);

      expect(mocks.revoke).not.toHaveBeenCalled();
      expect(mocks.complete).not.toHaveBeenCalled();
    },
  );

  it('rejects a stale mutation boundary', async () => {
    const f = fixture();

    mocks.revalidate.mockRejectedValue(new ConflictException('stale'));

    await expect(f.execute()).rejects.toBeInstanceOf(ConflictException);

    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it('does not complete after revocation failure', async () => {
    const f = fixture();

    mocks.revoke.mockRejectedValue(new UnauthorizedException('invalid'));

    await expect(f.execute()).rejects.toBeInstanceOf(UnauthorizedException);

    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it('rejects incorrect revision advancement', async () => {
    const f = fixture();

    mocks.revoke.mockResolvedValue({
      contextRevision: 3n,
    });

    await expect(f.execute()).rejects.toBeInstanceOf(ConflictException);

    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it('propagates completion failure out of the transaction callback', async () => {
    const f = fixture();

    const failure = new ConflictException('completion unavailable');

    mocks.complete.mockRejectedValue(failure);

    f.transaction.mockImplementationOnce(async (callback) => {
      try {
        return await callback(f.tx);
      } catch (error) {
        expect(error).toBe(failure);
        throw error;
      }
    });

    await expect(f.execute()).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects incorrect completion revision', async () => {
    const f = fixture();

    mocks.complete.mockResolvedValue({
      contextRevision: 3n,
    });

    await expect(f.execute()).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not return success when transaction commit fails', async () => {
    const f = fixture();

    f.transaction.mockImplementationOnce(async (callback) => {
      await callback(f.tx);
      throw new Error('Synthetic commit failure');
    });

    await expect(f.execute()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(mocks.complete).toHaveBeenCalledTimes(1);
  });

  it('sanitizes unexpected database failures', async () => {
    const f = fixture();

    mocks.begin.mockRejectedValue(new Error('private database details'));

    await expect(f.execute()).rejects.toThrow(
      'Authentication logout temporarily unavailable.',
    );

    expect(mocks.revoke).not.toHaveBeenCalled();
  });
});
