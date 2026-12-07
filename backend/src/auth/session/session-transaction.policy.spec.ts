import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  SESSION_TRANSACTION_POLICY,
  SESSION_TRANSACTION_OPTIONS,
  configureSessionTransaction,
  lockSessionUser,
  lockRefreshTokenHash,
  isRefreshTokenHashAvailable,
} from './session-transaction.policy.js';

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const HASH = 'a'.repeat(64);

function createTransaction() {
  const executeRaw = vi.fn().mockResolvedValue(0);

  const queryRaw = vi.fn().mockResolvedValue([]);

  const current = vi.fn().mockResolvedValue(null);

  const historical = vi.fn().mockResolvedValue(null);

  const tx = {
    $executeRaw: executeRaw,
    $queryRaw: queryRaw,
    authSession: {
      findUnique: current,
    },
    authRefreshTokenHistory: {
      findUnique: historical,
    },
  } as unknown as Prisma.TransactionClient;

  return {
    tx,
    executeRaw,
    queryRaw,
    current,
    historical,
  };
}

function sqlText(value: unknown): string {
  return Array.from(
    value as TemplateStringsArray,
  ).join('?').replace(/\s+/g, ' ').trim();
}

describe('Session transaction configuration', () => {
  it('uses an immutable transaction policy', () => {
    expect(
      Object.isFrozen(SESSION_TRANSACTION_POLICY),
    ).toBe(true);
  });

  it('uses immutable transaction options', () => {
    expect(
      Object.isFrozen(SESSION_TRANSACTION_OPTIONS),
    ).toBe(true);
  });

  it('uses ReadCommitted isolation', () => {
    expect(
      SESSION_TRANSACTION_OPTIONS.isolationLevel,
    ).toBe(
      Prisma.TransactionIsolationLevel.ReadCommitted,
    );
  });

  it('bounds transaction acquisition wait', () => {
    expect(
      SESSION_TRANSACTION_OPTIONS.maxWait,
    ).toBe(5000);
  });

  it('bounds transaction execution time', () => {
    expect(
      SESSION_TRANSACTION_OPTIONS.timeout,
    ).toBe(10000);
  });

  it('preserves the shared advisory namespace', () => {
    expect(
      SESSION_TRANSACTION_POLICY.refreshHashLockNamespace,
    ).toBe(1129464148);
  });

  it('sets a transaction-local lock timeout', async () => {
    const { tx, executeRaw } = createTransaction();

    await configureSessionTransaction(tx);

    expect(executeRaw).toHaveBeenCalledTimes(1);

    const [sql, ...parameters] =
      executeRaw.mock.calls[0];

    expect(sqlText(sql)).toBe(
      "SET LOCAL lock_timeout = '3s'",
    );

    expect(parameters).toEqual([]);
  });

  it('propagates transaction configuration failure', async () => {
    const { tx, executeRaw } = createTransaction();

    const failure = new Error('Synthetic failure');

    executeRaw.mockRejectedValueOnce(failure);

    await expect(
      configureSessionTransaction(tx),
    ).rejects.toBe(failure);
  });
});

describe('User row locking', () => {
  it('locks the exact user using a bound UUID', async () => {
    const { tx, queryRaw } = createTransaction();

    queryRaw.mockResolvedValueOnce([
      { id: USER_ID },
    ]);

    await expect(
      lockSessionUser(tx, USER_ID),
    ).resolves.toBe(true);

    expect(queryRaw).toHaveBeenCalledTimes(1);

    const [sql, ...parameters] =
      queryRaw.mock.calls[0];

    expect(sqlText(sql)).toBe(
      'SELECT "id" FROM "User" WHERE "id" = ?::uuid FOR UPDATE',
    );

    expect(parameters).toEqual([USER_ID]);

    expect(sqlText(sql)).not.toContain(USER_ID);
  });

  it('returns false when the user does not exist', async () => {
    const { tx } = createTransaction();

    await expect(
      lockSessionUser(tx, USER_ID),
    ).resolves.toBe(false);
  });

  it('fails closed for an unexpected multiple-row result', async () => {
    const { tx, queryRaw } = createTransaction();

    queryRaw.mockResolvedValueOnce([
      { id: USER_ID },
      { id: USER_ID },
    ]);

    await expect(
      lockSessionUser(tx, USER_ID),
    ).resolves.toBe(false);
  });

  it('propagates a user lock failure', async () => {
    const { tx, queryRaw } = createTransaction();

    const failure = new Error('Synthetic lock timeout');

    queryRaw.mockRejectedValueOnce(failure);

    await expect(
      lockSessionUser(tx, USER_ID),
    ).rejects.toBe(failure);
  });
});

describe('Refresh token hash advisory locking', () => {
  it('uses a transaction-scoped advisory lock', async () => {
    const { tx, queryRaw } = createTransaction();

    queryRaw.mockResolvedValueOnce([
      { acquired: 1 },
    ]);

    await lockRefreshTokenHash(tx, HASH);

    expect(queryRaw).toHaveBeenCalledTimes(1);

    const [sql, ...parameters] =
      queryRaw.mock.calls[0];

    expect(sqlText(sql)).toBe(
      'SELECT 1::integer AS acquired FROM pg_advisory_xact_lock( ?::integer, hashtext(?::text) )',
    );

    expect(parameters).toEqual([
      SESSION_TRANSACTION_POLICY.refreshHashLockNamespace,
      HASH,
    ]);

    expect(sqlText(sql)).not.toContain(HASH);
  });

  it('propagates an advisory lock failure', async () => {
    const { tx, queryRaw } = createTransaction();

    const failure = new Error('Synthetic advisory failure');

    queryRaw.mockRejectedValueOnce(failure);

    await expect(
      lockRefreshTokenHash(tx, HASH),
    ).rejects.toBe(failure);
  });
});

const invalidHashes = [
  '',
  'a'.repeat(63),
  'a'.repeat(65),
  'A'.repeat(64),
  'g'.repeat(64),
  'a'.repeat(63) + '\n',
  'a'.repeat(63) + ' ',
  'a'.repeat(63) + '\0',
  null,
  undefined,
  123,
  {},
  [],
];

describe('Invalid hash rejection', () => {
  it.each(invalidHashes)(
    'rejects invalid advisory hash %# without querying',
    async (value) => {
      const {
        tx,
        queryRaw,
        current,
        historical,
      } = createTransaction();

      await expect(
        lockRefreshTokenHash(
          tx,
          value as string,
        ),
      ).rejects.toBeInstanceOf(TypeError);

      expect(queryRaw).not.toHaveBeenCalled();
      expect(current).not.toHaveBeenCalled();
      expect(historical).not.toHaveBeenCalled();
    },
  );

  it.each(invalidHashes)(
    'rejects invalid availability hash %# without querying',
    async (value) => {
      const {
        tx,
        queryRaw,
        current,
        historical,
      } = createTransaction();

      await expect(
        isRefreshTokenHashAvailable(
          tx,
          value as string,
        ),
      ).rejects.toBeInstanceOf(TypeError);

      expect(queryRaw).not.toHaveBeenCalled();
      expect(current).not.toHaveBeenCalled();
      expect(historical).not.toHaveBeenCalled();
    },
  );
});

describe('Cross-table hash availability', () => {
  it('accepts a hash absent from both tables', async () => {
    const {
      tx,
      current,
      historical,
    } = createTransaction();

    await expect(
      isRefreshTokenHashAvailable(tx, HASH),
    ).resolves.toBe(true);

    expect(current).toHaveBeenCalledWith({
      where: {
        refreshTokenHash: HASH,
      },
      select: {
        id: true,
      },
    });

    expect(historical).toHaveBeenCalledWith({
      where: {
        tokenHash: HASH,
      },
      select: {
        id: true,
      },
    });

    expect(
      current.mock.invocationCallOrder[0],
    ).toBeLessThan(
      historical.mock.invocationCallOrder[0],
    );
  });

  it('rejects an existing current hash', async () => {
    const {
      tx,
      current,
      historical,
    } = createTransaction();

    current.mockResolvedValueOnce({
      id: USER_ID,
    });

    await expect(
      isRefreshTokenHashAvailable(tx, HASH),
    ).resolves.toBe(false);

    expect(historical).not.toHaveBeenCalled();
  });

  it('rejects an existing historical hash', async () => {
    const {
      tx,
      historical,
    } = createTransaction();

    historical.mockResolvedValueOnce({
      id: USER_ID,
    });

    await expect(
      isRefreshTokenHashAvailable(tx, HASH),
    ).resolves.toBe(false);
  });

  it('propagates current hash lookup failure', async () => {
    const {
      tx,
      current,
      historical,
    } = createTransaction();

    const failure = new Error('Synthetic current lookup failure');

    current.mockRejectedValueOnce(failure);

    await expect(
      isRefreshTokenHashAvailable(tx, HASH),
    ).rejects.toBe(failure);

    expect(historical).not.toHaveBeenCalled();
  });

  it('propagates historical hash lookup failure', async () => {
    const {
      tx,
      historical,
    } = createTransaction();

    const failure = new Error('Synthetic history lookup failure');

    historical.mockRejectedValueOnce(failure);

    await expect(
      isRefreshTokenHashAvailable(tx, HASH),
    ).rejects.toBe(failure);
  });
});
