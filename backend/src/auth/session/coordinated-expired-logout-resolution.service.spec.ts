import {
  ConflictException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../../prisma.service.js';

import {
  lockExpiredLogoutEvidence,
} from './coordinated-expired-logout-lock.policy.js';

import {
  executeLockedCoordinatedRevocation,
} from './coordinated-revocation-transaction.policy.js';

import {
  CoordinatedExpiredLogoutResolutionService,
} from './coordinated-expired-logout-resolution.service.js';

vi.mock(
  '../browser-context/browser-context-credential.service.js',
  () => ({
    BrowserContextCredentialService: class {
      isValidCookieSlot(value: unknown) {
        return typeof value === 'string' &&
          /^[a-f0-9]{64}$/.test(value);
      }

      isValidCredential(value: unknown) {
        return typeof value === 'string' &&
          value.length === 43;
      }

      matchesCredential(value: unknown) {
        return value === 'e'.repeat(43);
      }
    },
  }),
);

vi.mock('./session-transaction.policy.js', () => ({
  configureSessionTransaction: vi.fn(),
  SESSION_TRANSACTION_OPTIONS: {},
}));

vi.mock('./coordinated-expired-logout-lock.policy.js', () => ({
  lockExpiredLogoutEvidence: vi.fn(),
}));

vi.mock('./coordinated-revocation-transaction.policy.js', () => ({
  executeLockedCoordinatedRevocation: vi.fn(),
}));

const contextId = '10000000-0000-4000-8000-000000000001';
const operationId = '10000000-0000-4000-8000-000000000002';
const userId = '10000000-0000-4000-8000-000000000003';
const sessionId = '10000000-0000-4000-8000-000000000004';
const otherId = '10000000-0000-4000-8000-000000000005';

const contextSlot = 'a'.repeat(64);
const operationSlot = 'b'.repeat(64);
const refreshHash = 'c'.repeat(64);
const refreshSlot = 'd'.repeat(64);

const proof = {
  cookieSlot: contextSlot,
  credential: 'e'.repeat(43),
  expectedRevision: 4n,
};

const context = {
  id: contextId,
  cookieSlot: contextSlot,
  credentialHash: 'f'.repeat(64),
  status: 'ACTIVE',
  revision: 4n,
  createdAt: new Date('2030-01-01T00:00:00Z'),
  expiresAt: new Date('2030-01-30T00:00:00Z'),
  now: new Date('2030-01-03T00:00:00Z'),
};

const evidence = {
  operationId,
  context: {
    id: contextId,
    status: 'ACTIVE',
    revision: 4n,
    expiresAt: context.expiresAt,
  },
  identity: {
    userId,
    sessionId,
  },
  session: {
    id: sessionId,
    userId,
    browserContextId: contextId,
    isContextAuthoritative: true,
    revokedAt: new Date('2030-01-01T00:30:00Z'),
  },
  ownedRefreshCookieSlot: refreshSlot,
};

const terminal = {
  operationId,
  contextRevision: 5n,
};

const receipt = {
  ...terminal,
  ownedRefreshCookieSlot: refreshSlot,
};

function fixture(
  lockedContext: unknown = context,
  replies: unknown[][] = [
    [{ id: operationId }],
    [terminal],
    [receipt],
  ],
) {
  const query = vi.fn()
    .mockResolvedValueOnce([lockedContext]);

  for (const value of replies) {
    query.mockResolvedValueOnce(value);
  }

  const tx = {
    $queryRaw: query,
    $executeRaw: vi.fn(),
  };

  const transaction = vi.fn(
    async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  const service =
    new CoordinatedExpiredLogoutResolutionService(prisma);

  const run = (
    hash: string | null = refreshHash,
    suppliedProof = proof,
    id = operationId,
    slot = operationSlot,
    suppliedRefreshSlot = refreshSlot,
  ) => service.resolve(
    suppliedProof,
    id,
    slot,
    hash,
    suppliedRefreshSlot,
  );

  return { tx, query, transaction, run };
}

function usableSql(
  calls: unknown[][],
): string {
  return calls.map((call) =>
    Array.isArray(call[0])
      ? call[0].join('?')
      : String(call[0]),
  ).join('\n');
}

describe('atomic expired logout resolution', () => {
  beforeEach(() => {
    vi.resetAllMocks();

    vi.mocked(lockExpiredLogoutEvidence)
      .mockResolvedValue(evidence);

    vi.mocked(executeLockedCoordinatedRevocation)
      .mockResolvedValue({
        contextRevision: 5n,
      });
  });

  it('resolves the exact operation inside one transaction', async () => {
    const f = fixture();

    await expect(f.run()).resolves.toEqual(receipt);

    expect(f.transaction).toHaveBeenCalledTimes(1);

    expect(lockExpiredLogoutEvidence)
      .toHaveBeenCalledExactlyOnceWith(
        f.tx,
        expect.anything(),
        proof,
        operationId,
        operationSlot,
        refreshHash,
        refreshSlot,
      );

    expect(executeLockedCoordinatedRevocation)
      .toHaveBeenCalledExactlyOnceWith(
        f.tx,
        evidence.identity,
        evidence.context,
        evidence.session,
        4n,
        {
          kind: 'RESTRICTED_REVOKED_RECONCILIATION',
          refreshHash,
          refreshCookieSlot: refreshSlot,
        },
      );

    expect(f.query).toHaveBeenCalledTimes(4);

    const markerOrder =
      f.query.mock.invocationCallOrder[1];

    const releaseOrder =
      vi.mocked(executeLockedCoordinatedRevocation)
        .mock.invocationCallOrder[0];

    const terminalOrder =
      f.query.mock.invocationCallOrder[2];

    expect(markerOrder).toBeLessThan(releaseOrder);
    expect(releaseOrder).toBeLessThan(terminalOrder);
  });

  it('does not fabricate a normal commit or acknowledgement', async () => {
    const f = fixture();

    await f.run();

    const sql = usableSql(
      f.query.mock.calls as unknown[][],
    );

    expect(sql).toContain(
      "status = 'RECOVERY_REQUIRED'",
    );

    expect(sql).toContain(
      "status = 'RECOVERED'",
    );

    expect(sql).toContain(
      '"resolvedAt" = timing.now',
    );

    expect(sql).not.toContain(
      "status = 'COMMITTED'",
    );

    expect(sql).not.toContain(
      "status = 'ACKNOWLEDGED'",
    );

    expect(sql).not.toContain(
      '"committedAt" = timing.now',
    );

    expect(sql).not.toContain(
      '"acknowledgedAt" = timing.now',
    );

    expect(sql).toContain(
      's."authorityReleasedAtRevision" =',
    );
  });

  it('returns the exact durable receipt after a lost response', async () => {
    const f = fixture(
      { ...context, revision: 5n },
      [[receipt]],
    );

    await expect(f.run()).resolves.toEqual(receipt);

    expect(f.query).toHaveBeenCalledTimes(2);

    expect(lockExpiredLogoutEvidence)
      .not.toHaveBeenCalled();

    expect(executeLockedCoordinatedRevocation)
      .not.toHaveBeenCalled();

    expect(
      usableSql(f.query.mock.calls as unknown[][]),
    ).not.toMatch(/\bUPDATE\s+"AuthOperation"/);
  });

  it('permits exact read-only receipt replay after refresh cookie removal', async () => {
    const f = fixture(
      { ...context, revision: 5n },
      [[receipt]],
    );

    await expect(f.run(null))
      .resolves.toEqual(receipt);

    expect(executeLockedCoordinatedRevocation)
      .not.toHaveBeenCalled();

    expect(f.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('rejects missing refresh proof for a first-time resolution', async () => {
    const f = fixture();

    await expect(f.run(null))
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(lockExpiredLogoutEvidence)
      .not.toHaveBeenCalled();

    expect(f.query).toHaveBeenCalledTimes(1);
  });

  it('rejects an invalid context credential before mutation', async () => {
    const f = fixture();

    await expect(
      f.run(refreshHash, {
        ...proof,
        credential: 'z'.repeat(43),
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(lockExpiredLogoutEvidence)
      .not.toHaveBeenCalled();
  });

  it.each([
    { ...context, revision: 3n },
    { ...context, revision: 6n },
    { ...context, revision: 99n },
  ])('rejects unrelated context revision %#', async (row) => {
    const f = fixture(row);

    await expect(f.run())
      .rejects.toBeInstanceOf(ConflictException);

    expect(lockExpiredLogoutEvidence)
      .not.toHaveBeenCalled();

    expect(executeLockedCoordinatedRevocation)
      .not.toHaveBeenCalled();
  });

  it('rejects an expired browser context', async () => {
    const f = fixture({
      ...context,
      expiresAt: context.now,
    });

    await expect(f.run())
      .rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a revoked browser context', async () => {
    const f = fixture({
      ...context,
      status: 'REVOKED',
    });

    await expect(f.run())
      .rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('preserves rejection by locked credential verification', async () => {
    const f = fixture();

    vi.mocked(lockExpiredLogoutEvidence)
      .mockRejectedValue(new UnauthorizedException());

    await expect(f.run())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(executeLockedCoordinatedRevocation)
      .not.toHaveBeenCalled();
  });

  it('rejects evidence for a different operation', async () => {
    const f = fixture();

    vi.mocked(lockExpiredLogoutEvidence)
      .mockResolvedValue({
        ...evidence,
        operationId: otherId,
      });

    await expect(f.run())
      .rejects.toBeInstanceOf(ConflictException);

    expect(f.query).toHaveBeenCalledTimes(1);
  });

  it('rejects evidence containing an active session', async () => {
    const f = fixture();

    vi.mocked(lockExpiredLogoutEvidence)
      .mockResolvedValue({
        ...evidence,
        session: {
          ...evidence.session,
          revokedAt: null,
        },
      });

    await expect(f.run())
      .rejects.toBeInstanceOf(ConflictException);

    expect(executeLockedCoordinatedRevocation)
      .not.toHaveBeenCalled();
  });

  it('aborts before authority release when operation marking fails', async () => {
    const f = fixture(context, [[]]);

    await expect(f.run())
      .rejects.toBeInstanceOf(ConflictException);

    expect(executeLockedCoordinatedRevocation)
      .not.toHaveBeenCalled();
  });

  it('propagates authority release failure out of the transaction', async () => {
    const f = fixture();

    vi.mocked(executeLockedCoordinatedRevocation)
      .mockRejectedValue(new UnauthorizedException());

    await expect(f.run())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.query).toHaveBeenCalledTimes(2);
  });

  it('rejects incorrect revision advancement', async () => {
    const f = fixture();

    vi.mocked(executeLockedCoordinatedRevocation)
      .mockResolvedValue({
        contextRevision: 6n,
      });

    await expect(f.run())
      .rejects.toBeInstanceOf(ConflictException);

    expect(f.query).toHaveBeenCalledTimes(2);
  });

  it('aborts the transaction when terminal resolution fails', async () => {
    const f = fixture(
      context,
      [[{ id: operationId }], []],
    );

    await expect(f.run())
      .rejects.toBeInstanceOf(ConflictException);

    expect(f.query).toHaveBeenCalledTimes(3);
  });

  it('aborts the transaction when durable receipt cannot be verified', async () => {
    const f = fixture(
      context,
      [[{ id: operationId }], [terminal], []],
    );

    await expect(f.run())
      .rejects.toBeInstanceOf(ConflictException);

    expect(f.query).toHaveBeenCalledTimes(4);
  });

  it.each([
    { name: 'missing receipt', rows: [] },
    { name: 'ambiguous receipt', rows: [receipt, receipt] },
    {
      name: 'wrong operation',
      rows: [{ ...receipt, operationId: otherId }],
    },
    {
      name: 'wrong revision',
      rows: [{ ...receipt, contextRevision: 6n }],
    },
    {
      name: 'wrong refresh slot',
      rows: [{ ...receipt, ownedRefreshCookieSlot: contextSlot }],
    },
  ])('rejects $name during receipt replay', async ({ rows }) => {
    const f = fixture(
      { ...context, revision: 5n },
      [rows],
    );

    await expect(f.run())
      .rejects.toBeInstanceOf(ConflictException);

    expect(lockExpiredLogoutEvidence)
      .not.toHaveBeenCalled();

    expect(executeLockedCoordinatedRevocation)
      .not.toHaveBeenCalled();
  });

  it('rejects malformed refresh evidence before database access', async () => {
    const f = fixture();

    await expect(f.run('invalid'))
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('uses exact operation and context-bound receipt arguments', async () => {
    const f = fixture(
      { ...context, revision: 5n },
      [[receipt]],
    );

    await f.run();

    expect(f.query.mock.calls[1])
      .toEqual(expect.arrayContaining([
        operationId,
        operationSlot,
        contextId,
        4n,
        5n,
        refreshSlot,
        refreshHash,
      ]));
  });

  it('maps unexpected transactional failures to service unavailable', async () => {
    const f = fixture();

    vi.mocked(executeLockedCoordinatedRevocation)
      .mockRejectedValue(new Error('database failure'));

    await expect(f.run())
      .rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
