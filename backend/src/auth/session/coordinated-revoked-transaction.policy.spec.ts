import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client.js';

import {
  executeLockedCoordinatedRevocation,
  type LockedRevocationAuthorization,
} from './coordinated-revocation-transaction.policy.js';

import {
  verifyLockedRevokedRefreshProof,
} from './coordinated-revoked-refresh-proof.policy.js';

import {
  releaseLockedRevokedAuthority,
} from './coordinated-revocation-mutation.policy.js';

import {
  revokeLockedSession,
} from './session-revocation.policy.js';

vi.mock('./coordinated-revoked-refresh-proof.policy.js', () => ({
  verifyLockedRevokedRefreshProof: vi.fn(),
}));

vi.mock('./coordinated-revocation-mutation.policy.js', () => ({
  releaseLockedRevokedAuthority: vi.fn(),
}));

vi.mock('./session-revocation.policy.js', () => ({
  revokeLockedSession: vi.fn(),
}));

const userId = '11111111-1111-4111-8111-111111111111';

const sessionId = '22222222-2222-4222-8222-222222222222';

const contextId = '33333333-3333-4333-8333-333333333333';

const identity = {
  userId,
  sessionId,
};

const context = {
  id: contextId,
  revision: 4n,
  status: 'ACTIVE',
  expiresAt: new Date('2026-12-28T12:00:00Z'),
};

const revokedAt = new Date('2026-12-21T12:07:33.907Z');

const databaseNow = new Date('2026-12-21T12:10:00Z');

const session = {
  id: sessionId,
  userId,
  browserContextId: contextId,
  isContextAuthoritative: true,
  revokedAt,
};

const authorization: LockedRevocationAuthorization = {
  kind: 'RESTRICTED_REVOKED_RECONCILIATION',
  refreshHash: 'a'.repeat(64),
  refreshCookieSlot: 'b'.repeat(64),
};

function setup(rows: unknown[] = [{ revokedAt, databaseNow }]) {
  const query = vi.fn().mockResolvedValue(rows);

  const tx = {
    $queryRaw: query,
  } as unknown as Prisma.TransactionClient;

  return { tx, query };
}

describe('restricted revoked-only reconciliation transaction', () => {
  beforeEach(() => {
    vi.resetAllMocks();

    vi.mocked(verifyLockedRevokedRefreshProof)
      .mockResolvedValue(undefined);

    vi.mocked(releaseLockedRevokedAuthority)
      .mockResolvedValue(5n);
  });

  it('reconciles only the exact revoked session', async () => {
    const { tx } = setup();

    await expect(
      executeLockedCoordinatedRevocation(
        tx, identity, context, session, 4n, authorization,
      ),
    ).resolves.toEqual({
      contextRevision: 5n,
    });

    expect(verifyLockedRevokedRefreshProof)
      .toHaveBeenCalledTimes(1);

    expect(releaseLockedRevokedAuthority)
      .toHaveBeenCalledTimes(1);

    expect(revokeLockedSession).not.toHaveBeenCalled();
  });

  it('never revokes an active session', async () => {
    const { tx, query } = setup();

    await expect(
      executeLockedCoordinatedRevocation(
        tx,
        identity,
        context,
        { ...session, revokedAt: null },
        4n,
        authorization,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(query).not.toHaveBeenCalled();

    expect(verifyLockedRevokedRefreshProof)
      .not.toHaveBeenCalled();

    expect(revokeLockedSession).not.toHaveBeenCalled();

    expect(releaseLockedRevokedAuthority)
      .not.toHaveBeenCalled();
  });

  it('does not release authority after credential rejection', async () => {
    const { tx, query } = setup();

    vi.mocked(verifyLockedRevokedRefreshProof)
      .mockRejectedValue(new UnauthorizedException());

    await expect(
      executeLockedCoordinatedRevocation(
        tx, identity, context, session, 4n, authorization,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(query).not.toHaveBeenCalled();

    expect(releaseLockedRevokedAuthority)
      .not.toHaveBeenCalled();

    expect(revokeLockedSession).not.toHaveBeenCalled();
  });

  it('rejects a mismatched context revision', async () => {
    const { tx } = setup();

    await expect(
      executeLockedCoordinatedRevocation(
        tx, identity, context, session, 5n, authorization,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(verifyLockedRevokedRefreshProof)
      .not.toHaveBeenCalled();

    expect(releaseLockedRevokedAuthority)
      .not.toHaveBeenCalled();
  });

  it('rejects a different authenticated user', async () => {
    const { tx } = setup();

    await expect(
      executeLockedCoordinatedRevocation(
        tx,
        { ...identity, userId: contextId },
        context,
        session,
        4n,
        authorization,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(releaseLockedRevokedAuthority)
      .not.toHaveBeenCalled();
  });

  it('rejects a non-authoritative session', async () => {
    const { tx } = setup();

    await expect(
      executeLockedCoordinatedRevocation(
        tx,
        identity,
        context,
        { ...session, isContextAuthoritative: false },
        4n,
        authorization,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(releaseLockedRevokedAuthority)
      .not.toHaveBeenCalled();
  });

  it('rejects missing authoritative database evidence', async () => {
    const { tx } = setup([]);

    await expect(
      executeLockedCoordinatedRevocation(
        tx, identity, context, session, 4n, authorization,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(releaseLockedRevokedAuthority)
      .not.toHaveBeenCalled();
  });

  it('rejects a changed revocation timestamp', async () => {
    const { tx } = setup([{
      revokedAt: new Date(revokedAt.getTime() + 1),
      databaseNow,
    }]);

    await expect(
      executeLockedCoordinatedRevocation(
        tx, identity, context, session, 4n, authorization,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(releaseLockedRevokedAuthority)
      .not.toHaveBeenCalled();
  });

  it('preserves the exact original revocation timestamp', async () => {
    const { tx } = setup();

    await executeLockedCoordinatedRevocation(
      tx, identity, context, session, 4n, authorization,
    );

    expect(releaseLockedRevokedAuthority)
      .toHaveBeenCalledWith(
        tx,
        identity,
        context,
        session,
        4n,
        databaseNow,
      );

    expect(revokeLockedSession).not.toHaveBeenCalled();
  });
});
