import { ConflictException, UnauthorizedException } from '@nestjs/common';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Prisma } from '../../../generated/prisma/client.js';

import { executeLockedCoordinatedRevocation } from './coordinated-revocation-transaction.policy.js';

import { revokeLockedSession } from './session-revocation.policy.js';

import { verifyLockedRevocationCredential } from './coordinated-revocation-credential.policy.js';

import { releaseLockedRevokedAuthority } from './coordinated-revocation-mutation.policy.js';

vi.mock('./session-revocation.policy.js', () => ({
  revokeLockedSession: vi.fn(),
}));

vi.mock('./coordinated-revocation-credential.policy.js', () => ({
  verifyLockedRevocationCredential: vi.fn(),
}));

vi.mock('./coordinated-revocation-mutation.policy.js', () => ({
  releaseLockedRevokedAuthority: vi.fn(),
}));

const identity = {
  userId: '10000000-0000-4000-8000-000000000001',
  sessionId: '20000000-0000-4000-8000-000000000002',
};

const now = new Date('2026-12-19T00:00:00.000Z');
const revokedAt = new Date(now.getTime() - 1000);

const context = {
  id: '30000000-0000-4000-8000-000000000003',
  revision: 7n,
  status: 'ACTIVE',
  expiresAt: new Date(now.getTime() + 60000),
};

const session = {
  id: identity.sessionId,
  userId: identity.userId,
  browserContextId: context.id,
  isContextAuthoritative: true,
  revokedAt: null as Date | null,
};

const ordinary = { kind: 'VERIFIED_ACCESS' } as const;

const restricted = {
  kind: 'RESTRICTED_ACCESS',
  refreshHash: 'a'.repeat(64),
  refreshCookieSlot: 'b'.repeat(64),
} as const;

const reconciliation = {
  kind: 'VERIFIED_RECONCILIATION',
} as const;

function fixture(rows: unknown = [{ revokedAt, databaseNow: now }]) {
  const query = vi.fn().mockResolvedValue(rows);

  const tx = {
    $queryRaw: query,
  } as unknown as Prisma.TransactionClient;

  return { tx, query };
}

beforeEach(() => {
  vi.resetAllMocks();

  // The existing revocation helper validates its own
  // outcome. This orchestration mock only represents
  // its successful non-null return.
  vi.mocked(revokeLockedSession).mockResolvedValue(
    Object.freeze({}) as Awaited<ReturnType<typeof revokeLockedSession>>,
  );

  vi.mocked(releaseLockedRevokedAuthority).mockResolvedValue(8n);
});

describe('locked coordinated revocation', () => {
  it('revokes and releases exact ordinary session', async () => {
    const { tx, query } = fixture();

    const result = await executeLockedCoordinatedRevocation(
      tx,
      identity,
      context,
      session,
      7n,
      ordinary,
    );

    expect(result).toEqual({ contextRevision: 8n });
    expect(Object.isFrozen(result)).toBe(true);

    expect(revokeLockedSession).toHaveBeenCalledWith(
      tx,
      identity.userId,
      identity.sessionId,
    );

    expect(verifyLockedRevocationCredential).not.toHaveBeenCalled();

    expect(query).toHaveBeenCalledTimes(1);

    expect(releaseLockedRevokedAuthority).toHaveBeenCalledWith(
      tx,
      identity,
      context,
      { ...session, revokedAt },
      7n,
      now,
    );
  });

  it('verifies current credential before restricted revocation', async () => {
    const { tx } = fixture();

    await executeLockedCoordinatedRevocation(
      tx,
      identity,
      context,
      session,
      7n,
      restricted,
    );

    expect(verifyLockedRevocationCredential).toHaveBeenCalledWith(
      tx,
      identity,
      context,
      session,
      7n,
      restricted.refreshHash,
      restricted.refreshCookieSlot,
    );

    expect(revokeLockedSession).toHaveBeenCalledWith(
      tx,
      identity.userId,
      identity.sessionId,
      true,
    );

    expect(
      vi.mocked(verifyLockedRevocationCredential).mock.invocationCallOrder[0]!,
    ).toBeLessThan(vi.mocked(revokeLockedSession).mock.invocationCallOrder[0]!);
  });

  it('reconciles an already revoked session without revoking again', async () => {
    const { tx } = fixture();

    await expect(
      executeLockedCoordinatedRevocation(
        tx,
        identity,
        context,
        { ...session, revokedAt },
        7n,
        reconciliation,
      ),
    ).resolves.toEqual({ contextRevision: 8n });

    expect(revokeLockedSession).not.toHaveBeenCalled();
    expect(verifyLockedRevocationCredential).not.toHaveBeenCalled();
  });

  it('rejects reconciliation of an active session', async () => {
    const { tx, query } = fixture();

    await expect(
      executeLockedCoordinatedRevocation(
        tx,
        identity,
        context,
        session,
        7n,
        reconciliation,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(query).not.toHaveBeenCalled();
    expect(revokeLockedSession).not.toHaveBeenCalled();
  });

  it('rejects restricted logout of revoked session', async () => {
    const { tx, query } = fixture();

    await expect(
      executeLockedCoordinatedRevocation(
        tx,
        identity,
        context,
        { ...session, revokedAt },
        7n,
        restricted,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(query).not.toHaveBeenCalled();
    expect(revokeLockedSession).not.toHaveBeenCalled();
  });

  it('stops after credential verification failure', async () => {
    const { tx, query } = fixture();

    const failure = new UnauthorizedException();

    vi.mocked(verifyLockedRevocationCredential).mockRejectedValueOnce(failure);

    await expect(
      executeLockedCoordinatedRevocation(
        tx,
        identity,
        context,
        session,
        7n,
        restricted,
      ),
    ).rejects.toBe(failure);

    expect(query).not.toHaveBeenCalled();
    expect(revokeLockedSession).not.toHaveBeenCalled();
    expect(releaseLockedRevokedAuthority).not.toHaveBeenCalled();
  });

  it('stops when restricted revocation cannot complete', async () => {
    const { tx, query } = fixture();

    vi.mocked(revokeLockedSession).mockResolvedValueOnce(null);

    await expect(
      executeLockedCoordinatedRevocation(
        tx,
        identity,
        context,
        session,
        7n,
        restricted,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(query).not.toHaveBeenCalled();
    expect(releaseLockedRevokedAuthority).not.toHaveBeenCalled();
  });

  it('rejects stale revision before mutation', async () => {
    const { tx, query } = fixture();

    await expect(
      executeLockedCoordinatedRevocation(
        tx,
        identity,
        context,
        session,
        6n,
        ordinary,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(query).not.toHaveBeenCalled();
    expect(revokeLockedSession).not.toHaveBeenCalled();
  });

  it.each([
    { rows: [] },
    {
      rows: [
        { revokedAt, databaseNow: now },
        { revokedAt, databaseNow: now },
      ],
    },
    { rows: [{ revokedAt: null, databaseNow: now }] },
    {
      rows: [
        {
          revokedAt,
          databaseNow: new Date(NaN),
        },
      ],
    },
  ])('rejects inconsistent revocation evidence', async ({ rows }) => {
    const { tx } = fixture(rows);

    await expect(
      executeLockedCoordinatedRevocation(
        tx,
        identity,
        context,
        session,
        7n,
        ordinary,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(releaseLockedRevokedAuthority).not.toHaveBeenCalled();
  });

  it('preserves existing revocation timestamp', async () => {
    const { tx } = fixture();

    await expect(
      executeLockedCoordinatedRevocation(
        tx,
        identity,
        context,
        {
          ...session,
          revokedAt: new Date(revokedAt.getTime() - 1),
        },
        7n,
        reconciliation,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(releaseLockedRevokedAuthority).not.toHaveBeenCalled();
  });

  it('propagates authority release failure for rollback', async () => {
    const { tx } = fixture();

    const failure = new Error('Mutation failed');

    vi.mocked(releaseLockedRevokedAuthority).mockRejectedValueOnce(failure);

    await expect(
      executeLockedCoordinatedRevocation(
        tx,
        identity,
        context,
        session,
        7n,
        ordinary,
      ),
    ).rejects.toBe(failure);
  });
});
