import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  revokeAccountSessionsLocked,
} from './session-account-revocation.policy.js';

const USER_ID =
  'abcdef12-1111-4111-8111-111111111111';

const OTHER_USER_ID =
  '22222222-2222-4222-8222-222222222222';

const NOW = 1_800_000_000_000;

const ERROR_MESSAGE =
  'Account session revocation failed.';

function fixture() {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);

  const updateMany = vi.fn()
    .mockResolvedValue({ count: 3 });

  const update = vi.fn();
  const findUnique = vi.fn();
  const findMany = vi.fn();
  const create = vi.fn();
  const remove = vi.fn();
  const deleteMany = vi.fn();

  const historyCreate = vi.fn();
  const historyUpdate = vi.fn();
  const historyDelete = vi.fn();

  const userUpdate = vi.fn();
  const userDelete = vi.fn();

  const transaction = vi.fn();
  const queryRaw = vi.fn();
  const executeRaw = vi.fn();

  const tx = {
    authSession: {
      updateMany,
      update,
      findUnique,
      findMany,
      create,
      delete: remove,
      deleteMany,
    },
    authRefreshTokenHistory: {
      create: historyCreate,
      update: historyUpdate,
      deleteMany: historyDelete,
    },
    user: {
      update: userUpdate,
      delete: userDelete,
    },
    $transaction: transaction,
    $queryRaw: queryRaw,
    $executeRaw: executeRaw,
  } as unknown as Prisma.TransactionClient;

  return {
    tx,
    updateMany,
    forbiddenOperations: [
      update,
      findUnique,
      findMany,
      create,
      remove,
      deleteMany,
      historyCreate,
      historyUpdate,
      historyDelete,
      userUpdate,
      userDelete,
      transaction,
      queryRaw,
      executeRaw,
    ],
    run: () => revokeAccountSessionsLocked(
      tx,
      USER_ID,
    ),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Account-wide session revocation policy', () => {
  it('returns an immutable internal outcome', async () => {
    const f = fixture();

    const result = await f.run();

    expect(result).toEqual({
      kind: 'ACCOUNT_SESSIONS_REVOKED',
      revokedCount: 3,
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('uses exactly one account-scoped bulk update', async () => {
    const f = fixture();

    await f.run();

    expect(f.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        userId: USER_ID,
        revokedAt: null,
      },
      data: {
        revokedAt: new Date(NOW),
        updatedAt: new Date(NOW),
      },
    });
  });

  it('normalizes uppercase account identifiers', async () => {
    const f = fixture();

    await revokeAccountSessionsLocked(
      f.tx,
      USER_ID.toUpperCase(),
    );

    expect(f.updateMany.mock.calls[0][0].where)
      .toEqual({
        userId: USER_ID,
        revokedAt: null,
      });
  });

  it('includes expired sessions without an expiry filter', async () => {
    const f = fixture();

    await f.run();

    expect(f.updateMany.mock.calls[0][0].where)
      .not.toHaveProperty('expiresAt');
  });

  it('excludes previously revoked sessions', async () => {
    const f = fixture();

    await f.run();

    expect(f.updateMany.mock.calls[0][0].where)
      .toHaveProperty('revokedAt', null);
  });

  it('changes only revocation and update timestamps', async () => {
    const f = fixture();

    await f.run();

    expect(
      Object.keys(f.updateMany.mock.calls[0][0].data)
        .sort(),
    ).toEqual(['revokedAt', 'updatedAt']);
  });

  it('does not perform unrelated database operations', async () => {
    const f = fixture();

    await f.run();

    for (const operation of f.forbiddenOperations) {
      expect(operation).not.toHaveBeenCalled();
    }
  });

  it.each([0, 1, 2, 10, 100, 1000])(
    'returns the actual affected count %s',
    async (count) => {
      const f = fixture();

      f.updateMany.mockResolvedValue({ count });

      expect(await f.run()).toEqual({
        kind: 'ACCOUNT_SESSIONS_REVOKED',
        revokedCount: count,
      });
    },
  );

  it('supports repeated revocation with zero additional changes', async () => {
    const f = fixture();

    f.updateMany
      .mockResolvedValueOnce({ count: 3 })
      .mockResolvedValueOnce({ count: 0 });

    expect((await f.run()).revokedCount).toBe(3);

    vi.mocked(Date.now).mockReturnValue(NOW + 1000);

    expect((await f.run()).revokedCount).toBe(0);

    expect(f.updateMany).toHaveBeenCalledTimes(2);

    for (const call of f.updateMany.mock.calls) {
      expect(call[0].where).toEqual({
        userId: USER_ID,
        revokedAt: null,
      });
    }
  });

  it('uses the current trusted timestamp on each invocation', async () => {
    const f = fixture();

    await f.run();

    vi.mocked(Date.now).mockReturnValue(NOW + 5000);

    await f.run();

    expect(f.updateMany.mock.calls[1][0].data)
      .toEqual({
        revokedAt: new Date(NOW + 5000),
        updatedAt: new Date(NOW + 5000),
      });
  });

  it.each([
    undefined,
    null,
    '',
    ' ',
    'invalid',
    123,
    true,
    {},
    [],
    Symbol('identifier'),
    `${USER_ID} `,
    ` ${USER_ID}`,
  ])('rejects malformed account identity %#', async (id) => {
    const f = fixture();

    await expect(
      revokeAccountSessionsLocked(f.tx, id),
    ).rejects.toThrow(ERROR_MESSAGE);

    expect(f.updateMany).not.toHaveBeenCalled();

    for (const operation of f.forbiddenOperations) {
      expect(operation).not.toHaveBeenCalled();
    }
  });

  it.each([
    NaN,
    Infinity,
    -Infinity,
    0,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER,
    8_640_000_000_000_001,
  ])('rejects invalid trusted time %#', async (now) => {
    const f = fixture();

    vi.mocked(Date.now).mockReturnValue(now);

    await expect(f.run()).rejects.toThrow(ERROR_MESSAGE);

    expect(f.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    {},
    { count: undefined },
    { count: null },
    { count: -1 },
    { count: 1.5 },
    { count: NaN },
    { count: Infinity },
    { count: -Infinity },
    { count: '3' },
    { count: true },
    { count: {} },
    { count: Number.MAX_SAFE_INTEGER + 1 },
  ])('rejects malformed mutation outcome %#', async (result) => {
    const f = fixture();

    f.updateMany.mockResolvedValue(result);

    await expect(f.run()).rejects.toThrow(ERROR_MESSAGE);
  });

  it('propagates database failure to the enclosing transaction', async () => {
    const f = fixture();

    const failure = new Error('Synthetic database failure');

    f.updateMany.mockRejectedValue(failure);

    await expect(f.run()).rejects.toBe(failure);
  });

  it('does not expose unexpected credential or identity fields', async () => {
    const f = fixture();

    f.updateMany.mockResolvedValue({
      count: 3,
      refreshTokenHash: 'synthetic-secret',
      passwordHash: 'synthetic-password',
      userId: USER_ID,
      unrelatedUserId: OTHER_USER_ID,
    });

    const result = await f.run();

    expect(Object.keys(result).sort()).toEqual([
      'kind',
      'revokedCount',
    ]);

    expect(JSON.stringify(result)).not.toContain('synthetic');
    expect(JSON.stringify(result)).not.toContain(USER_ID);
    expect(JSON.stringify(result)).not.toContain(OTHER_USER_ID);
  });

  it('scopes separate invocations to their respective accounts', async () => {
    const f = fixture();

    await f.run();

    await revokeAccountSessionsLocked(
      f.tx,
      OTHER_USER_ID,
    );

    expect(f.updateMany.mock.calls[0][0].where)
      .toEqual({
        userId: USER_ID,
        revokedAt: null,
      });

    expect(f.updateMany.mock.calls[1][0].where)
      .toEqual({
        userId: OTHER_USER_ID,
        revokedAt: null,
      });
  });

  it('preserves session state in a simulated bulk mutation', async () => {
    const f = fixture();

    const sessions = [
      {
        id: 'active',
        userId: USER_ID,
        refreshTokenHash: 'a'.repeat(64),
        createdAt: new Date(NOW - 120000),
        expiresAt: new Date(NOW + 60000),
        lastUsedAt: new Date(NOW - 60000),
        updatedAt: new Date(NOW - 60000),
        revokedAt: null as Date | null,
      },
      {
        id: 'expired',
        userId: USER_ID,
        refreshTokenHash: 'b'.repeat(64),
        createdAt: new Date(NOW - 120000),
        expiresAt: new Date(NOW - 1000),
        lastUsedAt: new Date(NOW - 60000),
        updatedAt: new Date(NOW - 60000),
        revokedAt: null as Date | null,
      },
      {
        id: 'previously-revoked',
        userId: USER_ID,
        refreshTokenHash: 'c'.repeat(64),
        createdAt: new Date(NOW - 120000),
        expiresAt: new Date(NOW + 60000),
        lastUsedAt: new Date(NOW - 60000),
        updatedAt: new Date(NOW - 5000),
        revokedAt: new Date(NOW - 5000),
      },
      {
        id: 'unrelated',
        userId: OTHER_USER_ID,
        refreshTokenHash: 'd'.repeat(64),
        createdAt: new Date(NOW - 120000),
        expiresAt: new Date(NOW + 60000),
        lastUsedAt: new Date(NOW - 60000),
        updatedAt: new Date(NOW - 60000),
        revokedAt: null as Date | null,
      },
    ];

    const before = structuredClone(sessions);

    f.updateMany.mockImplementation(async ({ where, data }) => {
      let count = 0;

      for (const session of sessions) {
        if (
          session.userId === where.userId &&
          session.revokedAt === where.revokedAt
        ) {
          Object.assign(session, data);
          count++;
        }
      }

      return { count };
    });

    expect((await f.run()).revokedCount).toBe(2);

    for (const index of [0, 1]) {
      expect(sessions[index]).toEqual({
        ...before[index],
        revokedAt: new Date(NOW),
        updatedAt: new Date(NOW),
      });
    }

    expect(sessions[2]).toEqual(before[2]);
    expect(sessions[3]).toEqual(before[3]);

    const afterFirst = structuredClone(sessions);

    vi.mocked(Date.now).mockReturnValue(NOW + 10000);

    expect((await f.run()).revokedCount).toBe(0);
    expect(sessions).toEqual(afterFirst);
  });
});
