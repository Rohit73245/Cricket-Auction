import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  validateRestorationPredecessor,
  verifyLockedRestorationPredecessor,
} from './coordinated-restoration-predecessor.policy.js';

import type {
  LockedOperationFence,
} from '../operation/auth-operation-fencing.policy.js';

const IDENTITY = Object.freeze({
  operationId: '18000000-0000-4000-8000-000000000001',
  userId: '18000000-0000-4000-8000-000000000002',
  sessionId: '18000000-0000-4000-8000-000000000003',
});

const FENCE: LockedOperationFence = {
  operationId: '18000000-0000-4000-8000-000000000004',
  contextId: '18000000-0000-4000-8000-000000000005',
  kind: 'SESSION_RESTORE',
  revision: 2n,
  processingDeadlineAt: new Date(),
};

function fixture(rows: unknown[] = [
  { id: IDENTITY.operationId },
]) {
  const query = vi.fn().mockResolvedValue(rows);

  const tx = {
    $queryRaw: query,
  } as unknown as Prisma.TransactionClient;

  return { query, tx };
}

describe('restoration predecessor binding', () => {
  it('returns immutable validated identities', () => {
    const result =
      validateRestorationPredecessor(IDENTITY);

    expect(result).toEqual(IDENTITY);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each([
    'operationId', 'userId', 'sessionId',
  ] as const)('rejects malformed %s', field => {
    expect(() => validateRestorationPredecessor({
      ...IDENTITY,
      [field]: 'invalid',
    })).toThrow();
  });

  it('accepts one exact database predecessor', async () => {
    const f = fixture();

    await expect(
      verifyLockedRestorationPredecessor(
        f.tx, FENCE, IDENTITY,
      ),
    ).resolves.toBeUndefined();

    expect(f.query).toHaveBeenCalledTimes(1);
  });

  it.each([
    [[]],
    [[{ id: FENCE.operationId }]],
    [[
      { id: IDENTITY.operationId },
      { id: IDENTITY.operationId },
    ]],
  ])('rejects invalid database evidence', async rows => {
    const f = fixture(rows);

    await expect(
      verifyLockedRestorationPredecessor(
        f.tx, FENCE, IDENTITY,
      ),
    ).rejects.toThrow();
  });

  it('rejects a different operation kind', async () => {
    const f = fixture();

    await expect(
      verifyLockedRestorationPredecessor(
        f.tx,
        { ...FENCE, kind: 'SESSION_REFRESH' },
        IDENTITY,
      ),
    ).rejects.toThrow();

    expect(f.query).not.toHaveBeenCalled();
  });

  it('rejects the same predecessor and successor', async () => {
    const f = fixture();

    await expect(
      verifyLockedRestorationPredecessor(
        f.tx,
        { ...FENCE, operationId: IDENTITY.operationId },
        IDENTITY,
      ),
    ).rejects.toThrow();

    expect(f.query).not.toHaveBeenCalled();
  });

  it('rejects an invalid context revision', async () => {
    const f = fixture();

    await expect(
      verifyLockedRestorationPredecessor(
        f.tx,
        { ...FENCE, revision: 1n },
        IDENTITY,
      ),
    ).rejects.toThrow();

    expect(f.query).not.toHaveBeenCalled();
  });
});
