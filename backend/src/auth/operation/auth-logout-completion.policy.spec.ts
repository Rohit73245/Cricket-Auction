import { describe, expect, it, vi } from 'vitest';

import { ConflictException } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client.js';

import type { LockedOperationFence } from './auth-operation-fencing.policy.js';

import { commitLockedLogoutOutcome } from './auth-logout-completion.policy.js';

const contextId = '18000000-0000-4000-8000-000000000001';

const operationId = '18000000-0000-4000-8000-000000000002';

const userId = '18000000-0000-4000-8000-000000000003';

const sessionId = '18000000-0000-4000-8000-000000000004';

const unrelatedId = '18000000-0000-4000-8000-000000000005';

function fixture() {
  const fence: LockedOperationFence = {
    contextId,
    operationId,
    kind: 'SESSION_LOGOUT',
    revision: 1n,
    processingDeadlineAt: new Date('2026-12-19T00:01:00.000Z'),
  };

  const row = {
    operationId,
    contextId,
    userId,
    sessionId,
    originalRevision: 1n,
    currentRevision: 2n,
    kind: 'SESSION_LOGOUT',
    status: 'LOGOUT_COMMITTED',
    sessionContextId: contextId,
    sessionUserId: userId,
    sessionIsAuthoritative: false,
    revokedAt: new Date('2026-12-19T00:00:01.000Z'),
    committedAt: new Date('2026-12-19T00:00:02.000Z'),
    databaseNow: new Date('2026-12-19T00:00:02.000Z'),
  };

  const query = vi.fn().mockResolvedValue([row]);

  const tx = {
    $queryRaw: query,
  } as unknown as Prisma.TransactionClient;

  const execute = () =>
    commitLockedLogoutOutcome(tx, fence, userId, sessionId, 2n);

  return {
    fence,
    row,
    query,
    tx,
    execute,
  };
}

describe('commitLockedLogoutOutcome', () => {
  it('accepts exact durable completion evidence', async () => {
    const f = fixture();

    const result = await f.execute();

    expect(result).toEqual({
      contextRevision: 2n,
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(f.query).toHaveBeenCalledTimes(1);
  });

  it.each([0n, 1n, 3n, -1n])(
    'rejects invalid next revision %#',
    async (revision) => {
      const f = fixture();

      await expect(
        commitLockedLogoutOutcome(f.tx, f.fence, userId, sessionId, revision),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(f.query).not.toHaveBeenCalled();
    },
  );

  it('rejects another operation kind', async () => {
    const f = fixture();

    await expect(
      commitLockedLogoutOutcome(
        f.tx,
        {
          ...f.fence,
          kind: 'SESSION_REFRESH',
        },
        userId,
        sessionId,
        2n,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(f.query).not.toHaveBeenCalled();
  });

  it('rejects an invalid processing deadline', async () => {
    const f = fixture();

    await expect(
      commitLockedLogoutOutcome(
        f.tx,
        {
          ...f.fence,
          processingDeadlineAt: new Date(NaN),
        },
        userId,
        sessionId,
        2n,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(f.query).not.toHaveBeenCalled();
  });

  it('rejects revision overflow', async () => {
    const f = fixture();

    await expect(
      commitLockedLogoutOutcome(
        f.tx,
        {
          ...f.fence,
          revision: 9223372036854775807n,
        },
        userId,
        sessionId,
        9223372036854775808n,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(f.query).not.toHaveBeenCalled();
  });

  it('rejects a missing completion row', async () => {
    const f = fixture();

    f.query.mockResolvedValue([]);

    await expect(f.execute()).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects duplicate completion rows', async () => {
    const f = fixture();

    f.query.mockResolvedValue([f.row, f.row]);

    await expect(f.execute()).rejects.toBeInstanceOf(ConflictException);
  });

  const substitutions: Array<[string, Record<string, unknown>]> = [
    ['operation', { operationId: unrelatedId }],
    ['context', { contextId: unrelatedId }],
    ['user', { userId: unrelatedId }],
    ['session', { sessionId: unrelatedId }],
    ['original revision', { originalRevision: 0n }],
    ['current revision', { currentRevision: 3n }],
    ['kind', { kind: 'SESSION_REFRESH' }],
    ['status', { status: 'PROCESSING' }],
    ['session context', { sessionContextId: unrelatedId }],
    ['session user', { sessionUserId: unrelatedId }],
    ['authority', { sessionIsAuthoritative: true }],
    ['missing revocation', { revokedAt: null }],
    ['missing commitment', { committedAt: null }],
    ['invalid clock', { databaseNow: new Date(NaN) }],
    [
      'revocation after commitment',
      {
        revokedAt: new Date('2026-12-19T00:00:03.000Z'),
      },
    ],
    [
      'commitment after database clock',
      {
        committedAt: new Date('2026-12-19T00:00:03.000Z'),
      },
    ],
  ];

  it.each(substitutions)(
    'rejects substituted %s evidence',
    async (_name, patch) => {
      const f = fixture();

      f.query.mockResolvedValue([{ ...f.row, ...patch }]);

      await expect(f.execute()).rejects.toBeInstanceOf(ConflictException);
    },
  );

  it('propagates database failure for transaction rollback', async () => {
    const f = fixture();

    const failure = new Error('Database failure');

    f.query.mockRejectedValue(failure);

    await expect(f.execute()).rejects.toBe(failure);
  });

  it('requires the expected SQL security predicates', async () => {
    const f = fixture();

    await f.execute();

    const parts: unknown = f.query.mock.calls[0]?.[0];

    if (
      !Array.isArray(parts) ||
      !parts.every((part: unknown) => typeof part === 'string')
    ) {
      throw new Error('SQL template unavailable');
    }

    const sql: string = parts.join(' ');

    expect(sql).toContain("status = 'COMMITTED'");
    expect(sql).toContain("o.status = 'PROCESSING'");
    expect(sql).toContain("o.kind = 'SESSION_LOGOUT'");
    expect(sql).toContain('"processingDeadlineAt" > t.now');
    expect(sql).toContain('"isContextAuthoritative" = FALSE');
    expect(sql).toContain('"revokedAt" <= t.now');
    expect(sql).toContain('NOT EXISTS');
    expect(sql).toContain('"refreshOutcome" IS NULL');
  });
});
