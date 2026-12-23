import {
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../../prisma.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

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
  executeLockedCoordinatedRevocation,
} from './coordinated-revocation-transaction.policy.js';

import {
  CoordinatedDurableLogoutService,
} from './coordinated-durable-logout.service.js';

import {
  lockSessionUser,
  lockAuthSession,
} from './session-transaction.policy.js';

vi.mock('./session-transaction.policy.js', async (load) => {
  const actual = await load<
    typeof import('./session-transaction.policy.js')
  >();

  return {
    ...actual,
    configureSessionTransaction: vi.fn(),
    lockSessionUser: vi.fn().mockResolvedValue(true),
    lockAuthSession: vi.fn().mockResolvedValue(true),
  };
});

vi.mock('../operation/auth-operation-fencing.policy.js', () => ({
  validateFenceProof: vi.fn(),
  beginLockedOperation: vi.fn(),
}));

vi.mock('../operation/auth-operation-mutation-boundary.policy.js', () => ({
  revalidateMutationBoundary: vi.fn(),
}));

vi.mock('../operation/auth-logout-completion.policy.js', () => ({
  commitLockedLogoutOutcome: vi.fn(),
}));

vi.mock('./coordinated-revocation-transaction.policy.js', () => ({
  executeLockedCoordinatedRevocation: vi.fn(),
}));

const identity = {
  userId: '10000000-0000-4000-8000-000000000001',
  sessionId: '20000000-0000-4000-8000-000000000002',
};

const context = {
  id: '30000000-0000-4000-8000-000000000003',
  status: 'ACTIVE',
  revision: 7n,
  expiresAt: new Date('2027-01-01T00:00:00.000Z'),
};

const fence = {
  kind: 'SESSION_LOGOUT',
  contextId: context.id,
  operationId: '40000000-0000-4000-8000-000000000004',
  revision: 7n,
};

const proof = {
  expectedKind: 'SESSION_LOGOUT',
  context: {
    cookieSlot: 'a'.repeat(64),
    credential: 'synthetic-context-proof',
    expectedRevision: 7n,
  },
  recoveryCookieSlot: 'd'.repeat(64),
  recoveryCredential: 'synthetic-recovery-proof',
} as unknown as OperationFenceProof;

const restricted = {
  kind: 'RESTRICTED_ACCESS' as const,
  refreshHash: 'c'.repeat(64),
  refreshCookieSlot: 'b'.repeat(64),
};

const revokedSession = {
  id: identity.sessionId,
  userId: identity.userId,
  browserContextId: context.id,
  isContextAuthoritative: true,
  revokedAt: new Date('2026-12-21T12:00:00.000Z'),
  refreshCookieSlot: restricted.refreshCookieSlot,
};

const deadline = new Date('2026-12-21T12:01:00.000Z');

const revoke = vi.mocked(executeLockedCoordinatedRevocation);
const commit = vi.mocked(commitLockedLogoutOutcome);
const boundary = vi.mocked(revalidateMutationBoundary);

beforeEach(() => {
  vi.resetAllMocks();

  // Restore lock outcomes after reset so every test
  // reaches its intended transaction boundary.
  vi.mocked(lockSessionUser).mockResolvedValue(true);
  vi.mocked(lockAuthSession).mockResolvedValue(true);

  vi.mocked(beginLockedOperation).mockResolvedValue(
    fence as unknown as Awaited<
      ReturnType<typeof beginLockedOperation>
    >,
  );

  revoke.mockResolvedValue({ contextRevision: 8n });

  commit.mockResolvedValue(
    { contextRevision: 8n } as Awaited<
      ReturnType<typeof commitLockedLogoutOutcome>
    >,
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

function fixture(
  session = revokedSession,
) {
  vi.spyOn(
    BrowserContextCredentialService.prototype,
    'isValidCookieSlot',
  ).mockReturnValue(true);

  const tx = {
    $queryRaw: vi.fn()
      .mockResolvedValueOnce([context])
      .mockResolvedValueOnce([session]),
  };

  const prisma = {
    $transaction: vi.fn().mockImplementation(
      async (callback: (value: typeof tx) => unknown) =>
        callback(tx),
    ),
  };

  const service = new CoordinatedDurableLogoutService(
    prisma as unknown as PrismaService,
  );

  return { service, tx, prisma };
}

describe('durable logout of an already revoked session', () => {
  it('selects retained revoked-only proof under the existing locks', async () => {
    const f = fixture();

    const result = await f.service.execute(
      identity,
      proof,
      restricted,
      deadline,
    );

    expect(revoke).toHaveBeenCalledExactlyOnceWith(
      f.tx,
      identity,
      context,
      revokedSession,
      7n,
      {
        kind: 'RESTRICTED_REVOKED_RECONCILIATION',
        refreshHash: restricted.refreshHash,
        refreshCookieSlot: restricted.refreshCookieSlot,
      },
    );

    expect(lockSessionUser).toHaveBeenCalledExactlyOnceWith(
      f.tx,
      identity.userId,
    );

    expect(lockAuthSession).toHaveBeenCalledExactlyOnceWith(
      f.tx,
      identity.userId,
      identity.sessionId,
    );

    expect(boundary).toHaveBeenCalledExactlyOnceWith(
      f.tx,
      fence,
    );

    expect(commit).toHaveBeenCalledExactlyOnceWith(
      f.tx,
      fence,
      identity.userId,
      identity.sessionId,
      8n,
    );

    expect(result).toEqual({
      operationId: fence.operationId,
      contextRevision: 8n,
      ownedRefreshCookieSlot: restricted.refreshCookieSlot,
    });
  });

  it('preserves active-session restricted logout authorization', async () => {
    const active = {
      ...revokedSession,
      revokedAt: null,
    };

    const f = fixture(active as unknown as typeof revokedSession);

    await f.service.execute(
      identity,
      proof,
      restricted,
      deadline,
    );

    expect(revoke).toHaveBeenCalledExactlyOnceWith(
      f.tx,
      identity,
      context,
      active,
      7n,
      restricted,
    );
  });

  it('preserves independently verified access authorization', async () => {
    const f = fixture();

    await f.service.execute(
      identity,
      proof,
      { kind: 'VERIFIED_ACCESS' },
      deadline,
    );

    expect(revoke).toHaveBeenCalledExactlyOnceWith(
      f.tx,
      identity,
      context,
      revokedSession,
      7n,
      { kind: 'VERIFIED_ACCESS' },
    );
  });

  it('rejects direct revoked-only authorization at the public boundary', async () => {
    const f = fixture();

    await expect(
      f.service.execute(
        identity,
        proof,
        {
          ...restricted,
          kind: 'RESTRICTED_REVOKED_RECONCILIATION',
        },
        deadline,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('does not commit when retained credential verification fails', async () => {
    const f = fixture();

    revoke.mockRejectedValueOnce(
      new UnauthorizedException(),
    );

    await expect(
      f.service.execute(identity, proof, restricted, deadline),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(revoke).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
  });

  it('preserves mutation-boundary conflicts before reconciliation', async () => {
    const f = fixture();

    boundary.mockRejectedValueOnce(new ConflictException());

    await expect(
      f.service.execute(identity, proof, restricted, deadline),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(boundary).toHaveBeenCalledTimes(1);
    expect(revoke).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
  });

  it('rejects a non-authoritative session', async () => {
    const f = fixture({
      ...revokedSession,
      isContextAuthoritative: false,
    });

    await expect(
      f.service.execute(identity, proof, restricted, deadline),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(revoke).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
  });

  it('rejects a mismatched context', async () => {
    const f = fixture({
      ...revokedSession,
      browserContextId: identity.sessionId,
    });

    await expect(
      f.service.execute(identity, proof, restricted, deadline),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(revoke).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
  });

  it('rejects an unexpected resulting revision before commitment', async () => {
    const f = fixture();

    revoke.mockResolvedValueOnce({ contextRevision: 9n });

    await expect(
      f.service.execute(identity, proof, restricted, deadline),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(revoke).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
  });
});
