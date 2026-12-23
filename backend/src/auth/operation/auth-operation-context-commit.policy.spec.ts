import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  LockedOperationFence,
} from './auth-operation-fencing.policy.js';

import {
  assertContextCommitEligibility,
  advanceCommittedContextRevision,
} from './auth-operation-context-commit.policy.js';

const CONTEXT = '10000000-0000-4000-8000-000000000001';
const OPERATION = '10000000-0000-4000-8000-000000000002';
const USER = '10000000-0000-4000-8000-000000000003';
const SESSION = '10000000-0000-4000-8000-000000000004';

const NOW = new Date('2026-12-14T10:00:00.000Z');
const DEADLINE = new Date(NOW.getTime() + 5000);
const EXPIRY = new Date(NOW.getTime() + 60000);

const SESSION_EXPIRY = new Date(
  NOW.getTime() + 30 * 24 * 60 * 60 * 1000,
);

function fence(): LockedOperationFence {
  return {
    contextId: CONTEXT,
    operationId: OPERATION,
    kind: 'EMAIL_LOGIN',
    revision: 1n,
    processingDeadlineAt: new Date(DEADLINE),
  };
}

function snapshot() {
  return {
    contextId: CONTEXT,
    operationId: OPERATION,
    contextStatus: 'ACTIVE',
    operationStatus: 'COMMITTED',
    kind: 'EMAIL_LOGIN',
    revision: 1n,
    expectedContextRevision: 1n,
    userId: USER,
    sessionId: SESSION,
    committedAt: new Date(NOW),
    processingDeadlineAt: new Date(DEADLINE),
    contextExpiresAt: new Date(EXPIRY),
    operationExpiresAt: new Date(EXPIRY),
    sessionExpiresAt: new Date(SESSION_EXPIRY),
    now: new Date(NOW),
  };
}

function transaction(
  rows: unknown[] = [snapshot()],
  count = 1,
) {
  const query = vi.fn().mockResolvedValue(rows);
  const update = vi.fn().mockResolvedValue({ count });

  const tx = {
    $queryRaw: query,
    authBrowserContext: {
      updateMany: update,
    },
  } as unknown as Prisma.TransactionClient;

  return { tx, query, update };
}

describe('context commit eligibility', () => {
  it('advances a valid email login revision', () => {
    expect(
      assertContextCommitEligibility(fence(), snapshot()),
    ).toBe(2n);
  });

  it('accepts a valid Google login outcome', () => {
    expect(
      assertContextCommitEligibility(
        { ...fence(), kind: 'GOOGLE_LOGIN' },
        { ...snapshot(), kind: 'GOOGLE_LOGIN' },
      ),
    ).toBe(2n);
  });

  it.each([
    { contextId: USER },
    { operationId: USER },
    { contextStatus: 'PREPARED' },
    { contextStatus: 'SUPERSEDED' },
    { contextStatus: 'REVOKED' },
    { operationStatus: 'PREPARED' },
    { operationStatus: 'PROCESSING' },
    { operationStatus: 'ACKNOWLEDGED' },
    { operationStatus: 'RECOVERED' },
    { kind: 'GOOGLE_LOGIN' },
    { revision: 0n },
    { revision: 2n },
    { expectedContextRevision: 0n },
    { expectedContextRevision: 2n },
    { userId: '' },
    { sessionId: '' },
    { committedAt: new Date(NaN) },
    { committedAt: new Date(NOW.getTime() + 1) },
    { processingDeadlineAt: new Date(NaN) },
    {
      processingDeadlineAt:
        new Date(DEADLINE.getTime() + 1),
    },
    { now: new Date(DEADLINE) },
    { now: new Date(NaN) },
    { contextExpiresAt: new Date(NOW) },
    { operationExpiresAt: new Date(NOW) },
    { sessionExpiresAt: new Date(NaN) },
    { sessionExpiresAt: new Date(NOW) },
    { sessionExpiresAt: new Date(NOW.getTime() - 1) },
    { contextExpiresAt: new Date(NOW.getTime() + 1) },
    { operationExpiresAt: new Date(NOW.getTime() + 1) },
  ])('rejects invalid snapshot %#', (change) => {
    expect(() =>
      assertContextCommitEligibility(
        fence(),
        { ...snapshot(), ...change },
      ),
    ).toThrow();
  });

  it.each([
    'GOOGLE_ENROLLMENT',
    'GOOGLE_CHALLENGE',
    'SESSION_RESTORE',
    'SESSION_REFRESH',
    'SESSION_LOGOUT',
    'PASSWORD_RESET',
    'SESSION_RECOVERY',
  ] as const)('rejects unsupported purpose %s', (kind) => {
    expect(() =>
      assertContextCommitEligibility(
        { ...fence(), kind },
        { ...snapshot(), kind },
      ),
    ).toThrow();
  });

  it('rejects revision overflow', () => {
    const revision = 9223372036854775807n;

    expect(() =>
      assertContextCommitEligibility(
        { ...fence(), revision },
        {
          ...snapshot(),
          revision,
          expectedContextRevision: revision,
        },
      ),
    ).toThrow();
  });

  it('rejects negative revisions', () => {
    expect(() =>
      assertContextCommitEligibility(
        { ...fence(), revision: -1n },
        {
          ...snapshot(),
          revision: -1n,
          expectedContextRevision: -1n,
        },
      ),
    ).toThrow();
  });
});

describe('transaction-scoped context commit', () => {
  it('advances exactly one matching context', async () => {
    const { tx, query, update } = transaction();

    await expect(
      advanceCommittedContextRevision(tx, fence()),
    ).resolves.toBe(2n);

    expect(query).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);

    expect(update).toHaveBeenCalledWith({
      where: {
        id: CONTEXT,
        status: 'ACTIVE',
        revision: 1n,
        expiresAt: {
          gt: NOW,
        },
      },
      data: {
        expiresAt: SESSION_EXPIRY,
        revision: {
          increment: 1n,
        },
      },
    });

    expect(
      query.mock.invocationCallOrder[0],
    ).toBeLessThan(
      update.mock.invocationCallOrder[0],
    );
  });

  it('bounds context lifetime to a shorter session expiry', async () => {
    const shorterExpiry = new Date(NOW.getTime() + 30000);

    const { tx, update } = transaction([
      { ...snapshot(), sessionExpiresAt: shorterExpiry },
    ]);

    await expect(
      advanceCommittedContextRevision(tx, fence()),
    ).resolves.toBe(2n);

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          expiresAt: shorterExpiry,
          revision: { increment: 1n },
        },
      }),
    );
  });

  it('requires the matching authoritative session', async () => {
    const { tx, query } = transaction();

    await advanceCommittedContextRevision(tx, fence());

    const sql = Array.from(
      query.mock.calls[0][0] as string[],
    ).join(' ');

    expect(sql).toContain('JOIN "AuthSession"');
    expect(sql).toContain('"creationOperationId"');
    expect(sql).toContain('"isContextAuthoritative" = TRUE');
    expect(sql).toContain('"revokedAt" IS NULL');
    expect(sql).toContain('"refreshGeneration" = 0');
  });

  it.each([
    { rows: [] },
    { rows: [snapshot(), snapshot()] },
    { rows: [{ ...snapshot(), revision: 2n }] },
    {
      rows: [
        { ...snapshot(), operationStatus: 'PROCESSING' },
      ],
    },
  ])('rejects missing or ineligible rows %#', async ({ rows }) => {
    const { tx, update } = transaction(rows);

    await expect(
      advanceCommittedContextRevision(tx, fence()),
    ).rejects.toThrow();

    expect(update).not.toHaveBeenCalled();
  });

  it.each([0, 2])(
    'rejects unexpected update count %s',
    async (count) => {
      const { tx } = transaction([snapshot()], count);

      await expect(
        advanceCommittedContextRevision(tx, fence()),
      ).rejects.toThrow();
    },
  );

  it('propagates query failure to abort transaction', async () => {
    const { tx, query, update } = transaction();

    query.mockRejectedValueOnce(new Error('query failed'));

    await expect(
      advanceCommittedContextRevision(tx, fence()),
    ).rejects.toThrow('query failed');

    expect(update).not.toHaveBeenCalled();
  });

  it('propagates update failure to abort transaction', async () => {
    const { tx, update } = transaction();

    update.mockRejectedValueOnce(new Error('update failed'));

    await expect(
      advanceCommittedContextRevision(tx, fence()),
    ).rejects.toThrow('update failed');
  });

  it('rejects invalid fence before database access', async () => {
    const { tx, query, update } = transaction();

    await expect(
      advanceCommittedContextRevision(
        tx,
        { ...fence(), contextId: '' },
      ),
    ).rejects.toThrow();

    expect(query).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});
