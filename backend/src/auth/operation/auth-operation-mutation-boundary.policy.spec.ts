import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ConflictException,
} from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  LockedOperationFence,
} from './auth-operation-fencing.policy.js';

import {
  assertMutationBoundary,
  revalidateMutationBoundary,
} from './auth-operation-mutation-boundary.policy.js';

function fixture() {
  const createdAt =
    new Date('2026-12-14T00:00:00.000Z');

  const expiresAt =
    new Date(createdAt.getTime() + 86400000);

  const now =
    new Date(createdAt.getTime() + 3600000);

  const deadline =
    new Date(now.getTime() + 5000);

  const fence: LockedOperationFence = {
    contextId:
      '18000000-0000-4000-8000-000000000001',
    operationId:
      '18000000-0000-4000-8000-000000000002',
    kind: 'EMAIL_LOGIN',
    revision: 1n,
    processingDeadlineAt: deadline,
  };

  const snapshot = {
    contextId: fence.contextId,
    operationId: fence.operationId,
    contextStatus: 'ACTIVE',
    operationStatus: 'PROCESSING',
    kind: fence.kind as string,
    contextRevision: 1n,
    expectedContextRevision: 1n,
    contextCreatedAt: createdAt,
    contextExpiresAt: expiresAt,
    operationCreatedAt: createdAt,
    operationExpiresAt: expiresAt,
    credentialConfirmedAt: createdAt,
    processingDeadlineAt: deadline,
    now,
  };

  const query = vi.fn()
    .mockResolvedValue([snapshot]);

  const tx = {
    $queryRaw: query,
  } as unknown as Prisma.TransactionClient;

  return {
    fence,
    snapshot,
    createdAt,
    expiresAt,
    now,
    deadline,
    query,
    tx,
  };
}

describe('Authentication mutation boundary', () => {
  it('accepts a valid processing operation', () => {
    const f = fixture();

    expect(() => assertMutationBoundary(
      f.fence,
      f.snapshot,
    )).not.toThrow();
  });

  it.each([
    'PREPARED',
    'SUPERSEDED',
    'EXPIRED',
    'REVOKED',
  ])('rejects context status %s', (status) => {
    const f = fixture();

    expect(() => assertMutationBoundary(
      f.fence,
      { ...f.snapshot, contextStatus: status },
    )).toThrow(ConflictException);
  });

  it.each([
    'PREPARED',
    'ACCOUNT_COMMITTED',
    'COMMITTED',
    'ACKNOWLEDGED',
    'FAILED',
    'CANCELLED',
    'RECOVERY_REQUIRED',
    'RECOVERED',
  ])('rejects operation status %s', (status) => {
    const f = fixture();

    expect(() => assertMutationBoundary(
      f.fence,
      { ...f.snapshot, operationStatus: status },
    )).toThrow(ConflictException);
  });

  it.each([
    { contextId: 'unrelated-context' },
    { operationId: 'unrelated-operation' },
    { kind: 'SESSION_REFRESH' },
    { contextRevision: 0n },
    { contextRevision: 2n },
    { expectedContextRevision: 0n },
    { expectedContextRevision: 2n },
  ])('rejects changed operation binding', (override) => {
    const f = fixture();

    expect(() => assertMutationBoundary(
      f.fence,
      { ...f.snapshot, ...override },
    )).toThrow(ConflictException);
  });

  it('accepts one millisecond before deadline', () => {
    const f = fixture();

    expect(() => assertMutationBoundary(
      f.fence,
      {
        ...f.snapshot,
        now: new Date(f.deadline.getTime() - 1),
      },
    )).not.toThrow();
  });

  it.each([0, 1, 5000])(
    'rejects time at or after deadline: %s',
    (offset) => {
      const f = fixture();

      expect(() => assertMutationBoundary(
        f.fence,
        {
          ...f.snapshot,
          now: new Date(
            f.deadline.getTime() + offset,
          ),
        },
      )).toThrow(ConflictException);
    },
  );

  it('rejects context expiry after lock wait', () => {
    const f = fixture();

    expect(() => assertMutationBoundary(
      f.fence,
      {
        ...f.snapshot,
        contextExpiresAt: f.now,
      },
    )).toThrow(ConflictException);
  });

  it('rejects operation expiry after lock wait', () => {
    const f = fixture();

    expect(() => assertMutationBoundary(
      f.fence,
      {
        ...f.snapshot,
        operationCreatedAt: new Date(
          f.now.getTime() - 86400000,
        ),
        operationExpiresAt: f.now,
      },
    )).toThrow(ConflictException);
  });

  it.each([-1, 1])(
    'rejects changed stored deadline: %s',
    (offset) => {
      const f = fixture();

      expect(() => assertMutationBoundary(
        f.fence,
        {
          ...f.snapshot,
          processingDeadlineAt: new Date(
            f.deadline.getTime() + offset,
          ),
        },
      )).toThrow(ConflictException);
    },
  );

  it('rejects a deadline beyond context expiry', () => {
    const f = fixture();

    expect(() => assertMutationBoundary(
      f.fence,
      {
        ...f.snapshot,
        contextExpiresAt: new Date(
          f.deadline.getTime() - 1,
        ),
      },
    )).toThrow(ConflictException);
  });

  it('rejects a deadline beyond recovery expiry', () => {
    const f = fixture();

    const deadline =
      new Date(f.expiresAt.getTime() + 1);

    expect(() => assertMutationBoundary(
      {
        ...f.fence,
        processingDeadlineAt: deadline,
      },
      {
        ...f.snapshot,
        contextExpiresAt: new Date(
          deadline.getTime() + 1000,
        ),
        processingDeadlineAt: deadline,
      },
    )).toThrow(ConflictException);
  });

  it.each([
    'now',
    'contextCreatedAt',
    'contextExpiresAt',
    'operationCreatedAt',
    'operationExpiresAt',
    'credentialConfirmedAt',
    'processingDeadlineAt',
  ] as const)(
    'rejects invalid timestamp %s',
    (field) => {
      const f = fixture();

      expect(() => assertMutationBoundary(
        f.fence,
        {
          ...f.snapshot,
          [field]: new Date(NaN),
        },
      )).toThrow(ConflictException);
    },
  );

  it('rejects future context creation', () => {
    const f = fixture();

    expect(() => assertMutationBoundary(
      f.fence,
      {
        ...f.snapshot,
        contextCreatedAt: new Date(
          f.now.getTime() + 1,
        ),
      },
    )).toThrow(ConflictException);
  });

  it('rejects confirmation before operation creation', () => {
    const f = fixture();

    expect(() => assertMutationBoundary(
      f.fence,
      {
        ...f.snapshot,
        credentialConfirmedAt: new Date(
          f.createdAt.getTime() - 1,
        ),
      },
    )).toThrow(ConflictException);
  });

  it('rejects confirmation in the future', () => {
    const f = fixture();

    expect(() => assertMutationBoundary(
      f.fence,
      {
        ...f.snapshot,
        credentialConfirmedAt: new Date(
          f.now.getTime() + 1,
        ),
      },
    )).toThrow(ConflictException);
  });

  it.each([
    'PASSWORD_RESET',
    'SESSION_RECOVERY',
  ] as const)(
    'rejects separately authorized purpose %s',
    (kind) => {
      const f = fixture();

      expect(() => assertMutationBoundary(
        { ...f.fence, kind },
        { ...f.snapshot, kind },
      )).toThrow(ConflictException);
    },
  );

  it('revalidates using fresh database time', async () => {
    const f = fixture();

    await expect(
      revalidateMutationBoundary(f.tx, f.fence),
    ).resolves.toBeUndefined();

    expect(f.query).toHaveBeenCalledTimes(1);

    const sql = Array.from(
      f.query.mock.calls[0][0],
    ).join(' ');

    expect(sql).toContain('clock_timestamp()');
    expect(sql).toContain('JOIN "AuthOperation"');
    expect(sql).not.toContain('FOR UPDATE');

    expect(f.query.mock.calls[0].slice(1))
      .toEqual([
        f.fence.contextId,
        f.fence.operationId,
      ]);
  });

  it('rejects a missing database association', async () => {
    const f = fixture();

    f.query.mockResolvedValue([]);

    await expect(
      revalidateMutationBoundary(f.tx, f.fence),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects ambiguous database associations', async () => {
    const f = fixture();

    f.query.mockResolvedValue([
      f.snapshot,
      f.snapshot,
    ]);

    await expect(
      revalidateMutationBoundary(f.tx, f.fence),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects deadline expiry during transaction work', async () => {
    const f = fixture();

    f.query.mockResolvedValue([
      {
        ...f.snapshot,
        now: f.deadline,
      },
    ]);

    await expect(
      revalidateMutationBoundary(f.tx, f.fence),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('propagates database failures without retry', async () => {
    const f = fixture();

    f.query.mockRejectedValue(
      new Error('Synthetic database failure'),
    );

    await expect(
      revalidateMutationBoundary(f.tx, f.fence),
    ).rejects.toThrow('Synthetic database failure');

    expect(f.query).toHaveBeenCalledTimes(1);
  });
});
