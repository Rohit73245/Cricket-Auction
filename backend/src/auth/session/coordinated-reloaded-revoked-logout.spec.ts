import {
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../prisma.service.js';

import {
  beginLockedOperation,
  type OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import {
  revalidateMutationBoundary,
} from '../operation/auth-operation-mutation-boundary.policy.js';

import {
  commitLockedLogoutOutcome,
} from '../operation/auth-logout-completion.policy.js';

import {
  lockSessionUser,
  lockAuthSession,
} from './session-transaction.policy.js';

import {
  executeLockedCoordinatedRevocation,
} from './coordinated-revocation-transaction.policy.js';

import {
  CoordinatedDurableLogoutService,
} from './coordinated-durable-logout.service.js';

vi.mock('../operation/auth-operation-fencing.policy.js', () => ({
  beginLockedOperation: vi.fn(),
  validateFenceProof: vi.fn(),
}));

vi.mock('../operation/auth-operation-mutation-boundary.policy.js', () => ({
  revalidateMutationBoundary: vi.fn(),
}));

vi.mock('../operation/auth-logout-completion.policy.js', () => ({
  commitLockedLogoutOutcome: vi.fn(),
}));

vi.mock('./session-transaction.policy.js', () => ({
  configureSessionTransaction: vi.fn(),
  lockSessionUser: vi.fn(),
  lockAuthSession: vi.fn(),
  SESSION_TRANSACTION_OPTIONS: {},
}));

vi.mock('./coordinated-revocation-transaction.policy.js', () => ({
  executeLockedCoordinatedRevocation: vi.fn(),
}));

const contextId = '10000000-0000-4000-8000-000000000001';
const operationId = '10000000-0000-4000-8000-000000000002';
const userId = '10000000-0000-4000-8000-000000000003';
const sessionId = '10000000-0000-4000-8000-000000000004';
const otherId = '10000000-0000-4000-8000-000000000005';

const refreshHash = 'a'.repeat(64);
const refreshSlot = 'b'.repeat(64);

const deadline = new Date('2030-01-01T00:00:30.000Z');

const proof = {
  expectedKind: 'SESSION_LOGOUT',
  context: {
    expectedRevision: 4n,
    cookieSlot: 'c'.repeat(64),
    credential: 'd'.repeat(43),
  },
  recoveryCookieSlot: 'e'.repeat(64),
  recoveryCredential: 'f'.repeat(43),
} as OperationFenceProof;

const fence = {
  contextId,
  operationId,
  kind: 'SESSION_LOGOUT',
  revision: 4n,
  processingDeadlineAt: deadline,
} as Awaited<ReturnType<typeof beginLockedOperation>>;

const context = {
  id: contextId,
  status: 'ACTIVE',
  revision: 4n,
  expiresAt: new Date('2030-02-01T00:00:00.000Z'),
};

const session = {
  id: sessionId,
  userId,
  browserContextId: contextId,
  isContextAuthoritative: true,
  revokedAt: new Date('2029-12-31T23:00:00.000Z'),
  refreshCookieSlot: refreshSlot,
};

function fixture(
  candidates: unknown[] = [{ userId, sessionId }],
  observedSession: unknown = session,
) {
  const tx = {
    $queryRaw: vi.fn()
      .mockResolvedValueOnce(candidates)
      .mockResolvedValueOnce([context])
      .mockResolvedValueOnce([observedSession]),
  };

  const transaction = vi.fn(
    async (callback: (value: typeof tx) => Promise<unknown>) =>
      callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  const service = new CoordinatedDurableLogoutService(prisma);

  return {
    tx,
    transaction,
    service,
    recover: () =>
      service.recoverReloadedRevokedLogout(
        proof,
        operationId,
        refreshHash,
        refreshSlot,
        deadline,
      ),
  };
}

describe('reloaded revoked-only durable logout recovery', () => {
  beforeEach(() => {
    vi.resetAllMocks();

    vi.mocked(beginLockedOperation).mockResolvedValue(fence);
    vi.mocked(lockSessionUser).mockResolvedValue(true);
    vi.mocked(lockAuthSession).mockResolvedValue(true);

    vi.mocked(executeLockedCoordinatedRevocation)
      .mockResolvedValue({ contextRevision: 5n });

    vi.mocked(commitLockedLogoutOutcome).mockResolvedValue(
      { contextRevision: 5n } as Awaited<
        ReturnType<typeof commitLockedLogoutOutcome>
      >,
    );
  });

  it('derives identity from the exact operation and refresh proof', async () => {
    const f = fixture();

    await expect(f.recover()).resolves.toEqual({
      operationId,
      contextRevision: 5n,
      ownedRefreshCookieSlot: refreshSlot,
    });

    expect(lockSessionUser).toHaveBeenCalledWith(f.tx, userId);

    expect(lockAuthSession).toHaveBeenCalledWith(
      f.tx,
      userId,
      sessionId,
    );

    expect(revalidateMutationBoundary)
      .toHaveBeenCalledWith(f.tx, fence);

    expect(executeLockedCoordinatedRevocation)
      .toHaveBeenCalledWith(
        f.tx,
        { userId, sessionId },
        context,
        session,
        4n,
        {
          kind: 'RESTRICTED_REVOKED_RECONCILIATION',
          refreshHash,
          refreshCookieSlot: refreshSlot,
        },
      );

    expect(commitLockedLogoutOutcome).toHaveBeenCalledWith(
      f.tx,
      fence,
      userId,
      sessionId,
      5n,
    );
  });

  it('parameterizes operation and exact retained credential evidence', async () => {
    const f = fixture();
    await f.recover();

    const first = f.tx.$queryRaw.mock.calls[0];

    expect(first).toEqual(
      expect.arrayContaining([
        operationId,
        contextId,
        4n,
        refreshHash,
        refreshSlot,
      ]),
    );
  });

  it('rejects a different locked operation', async () => {
    const f = fixture();

    vi.mocked(beginLockedOperation).mockResolvedValue({
      ...fence,
      operationId: otherId,
    });

    await expect(f.recover())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.tx.$queryRaw).not.toHaveBeenCalled();
    expect(commitLockedLogoutOutcome).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'missing proof', candidates: [] },
    {
      name: 'ambiguous proof',
      candidates: [
        { userId, sessionId },
        { userId, sessionId: otherId },
      ],
    },
    {
      name: 'invalid identity',
      candidates: [{ userId: 'invalid', sessionId }],
    },
  ])('rejects $name before mutation', async ({ candidates }) => {
    const f = fixture(candidates);

    await expect(f.recover())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(lockSessionUser).not.toHaveBeenCalled();
    expect(executeLockedCoordinatedRevocation)
      .not.toHaveBeenCalled();
    expect(commitLockedLogoutOutcome).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'active session',
      observed: { ...session, revokedAt: null },
    },
    {
      name: 'non-authoritative session',
      observed: { ...session, isContextAuthoritative: false },
    },
    {
      name: 'different refresh slot',
      observed: { ...session, refreshCookieSlot: '9'.repeat(64) },
    },
    {
      name: 'different context',
      observed: { ...session, browserContextId: otherId },
    },
    {
      name: 'different session',
      observed: { ...session, id: otherId },
    },
  ])('rejects $name after locking', async ({ observed }) => {
    const f = fixture(undefined, observed);

    await expect(f.recover())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(lockAuthSession).toHaveBeenCalledTimes(1);
    expect(executeLockedCoordinatedRevocation)
      .not.toHaveBeenCalled();
    expect(commitLockedLogoutOutcome).not.toHaveBeenCalled();
  });

  it('rejects invalid refresh evidence before a transaction', async () => {
    const f = fixture();

    await expect(
      f.service.recoverReloadedRevokedLogout(
        proof,
        operationId,
        'invalid',
        refreshSlot,
        deadline,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('preserves mutation-boundary failure', async () => {
    const f = fixture();

    vi.mocked(revalidateMutationBoundary)
      .mockRejectedValueOnce(new ConflictException());

    await expect(f.recover())
      .rejects.toBeInstanceOf(ConflictException);

    expect(executeLockedCoordinatedRevocation)
      .not.toHaveBeenCalled();

    expect(commitLockedLogoutOutcome).not.toHaveBeenCalled();
  });

  it('preserves exact refresh-proof rejection', async () => {
    const f = fixture();

    vi.mocked(executeLockedCoordinatedRevocation)
      .mockRejectedValueOnce(new UnauthorizedException());

    await expect(f.recover())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(commitLockedLogoutOutcome).not.toHaveBeenCalled();
  });

  it('rejects an unexpected resulting revision', async () => {
    const f = fixture();

    vi.mocked(executeLockedCoordinatedRevocation)
      .mockResolvedValueOnce({ contextRevision: 6n });

    await expect(f.recover())
      .rejects.toBeInstanceOf(ConflictException);

    expect(commitLockedLogoutOutcome).not.toHaveBeenCalled();
  });
});
