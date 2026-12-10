import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  AccountLoginCleanupService,
  ACCOUNT_LOGIN_CLEANUP_BATCH_SIZE,
} from './account-login-cleanup.service.js';

import {
  ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
} from './account-login-transaction.policy.js';

import { createAccountLoginThrottleKey } from './account-login-rate-limit.policy.js';

const KEY_A =
  createAccountLoginThrottleKey('11111111-1111-4111-8111-111111111111');

const KEY_B =
  createAccountLoginThrottleKey('22222222-2222-4222-8222-222222222222');

const KEY_C =
  createAccountLoginThrottleKey('33333333-3333-4333-8333-333333333333');

const ID_A =
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const ID_B =
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const ID_C =
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const DISCOVERY_TIME = 1796800000000n;
const DELETION_TIME = DISCOVERY_TIME + 1000n;

const A = {
  id: ID_A,
  throttleKey: KEY_A,
};

const B = {
  id: ID_B,
  throttleKey: KEY_B,
};

const C = {
  id: ID_C,
  throttleKey: KEY_C,
};

function transactionFixture() {
  const executeRaw = vi.fn(
    async (..._args: unknown[]) => 0,
  );

  const queryRaw = vi.fn(
    async (..._args: unknown[]): Promise<unknown> => [],
  );

  const findMany = vi.fn(
    async (..._args: unknown[]): Promise<unknown> => [],
  );

  const deleteMany = vi.fn(
    async (..._args: unknown[]): Promise<unknown> => ({
      count: 0,
    }),
  );

  const tx = {
    $executeRaw: executeRaw,
    $queryRaw: queryRaw,
    authLoginAttempt: {
      findMany,
      deleteMany,
    },
  };

  return {
    tx,
    executeRaw,
    queryRaw,
    findMany,
    deleteMany,
  };
}

type TransactionFixture =
  ReturnType<typeof transactionFixture>;

function discovery(rows: unknown = []) {
  const f = transactionFixture();

  f.queryRaw.mockResolvedValueOnce([
    { epochMs: DISCOVERY_TIME },
  ]);

  f.queryRaw.mockResolvedValueOnce(rows);

  return f;
}

function account(
  key: string,
  count: unknown = 1,
) {
  const f = transactionFixture();

  f.queryRaw
    .mockResolvedValueOnce([{ key }])
    .mockResolvedValueOnce([
      { epochMs: DELETION_TIME },
    ]);

  f.deleteMany.mockResolvedValueOnce({ count });

  return f;
}

function fixture(
  ...transactions: TransactionFixture[]
) {
  let index = 0;

  const transaction = vi.fn(
    async (
      callback: (
        tx: TransactionFixture['tx'],
      ) => Promise<unknown>,
      _options: unknown,
    ) => {
      const current = transactions[index++];

      if (!current) {
        throw new Error('Unexpected transaction.');
      }

      return callback(current.tx);
    },
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  return {
    transaction,
    service: new AccountLoginCleanupService(prisma),
  };
}

function result(
  discoveredCandidates = 0,
  processedAccounts = 0,
  skippedAccounts = 0,
  failedAccounts = 0,
  deletedAttempts = 0,
) {
  return {
    discoveredCandidates,
    processedAccounts,
    skippedAccounts,
    failedAccounts,
    deletedAttempts,
  };
}

describe('AccountLoginCleanupService', () => {
  it('returns frozen zero counts for empty discovery', async () => {
    const d = discovery();
    const f = fixture(d);

    const actual =
      await f.service.cleanupExpiredAttempts();

    expect(actual).toEqual(result());
    expect(Object.isFrozen(actual)).toBe(true);
    expect(f.transaction).toHaveBeenCalledTimes(1);
    expect(d.deleteMany).not.toHaveBeenCalled();
  });

  it('uses bounded deterministic discovery with database time', async () => {
    const d = discovery();
    const f = fixture(d);

    await f.service.cleanupExpiredAttempts();

    expect(ACCOUNT_LOGIN_CLEANUP_BATCH_SIZE).toBe(500);

    expect(d.queryRaw).toHaveBeenCalledTimes(2);

    const [template, ...parameters] =
      d.queryRaw.mock.calls[1];

    expect(Array.isArray(template)).toBe(true);

    const sql = (template as readonly string[])
      .join('?')
      .replace(/\s+/g, ' ')
      .trim();

    expect(sql).toBe(
      'SELECT "id", "throttleKey" ' +
      'FROM "AuthLoginAttempt" ' +
      'WHERE "expiresAt" <= ? ' +
      'AND length("throttleKey") = 44 ' +
      'AND "throttleKey" COLLATE "C" ~ ? ' +
      'ORDER BY "expiresAt" ASC, "id" ASC ' +
      'LIMIT ?',
    );

    expect(parameters).toEqual([
      new Date(Number(DISCOVERY_TIME)),
      '^account:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
      500,
    ]);

    expect(d.findMany).not.toHaveBeenCalled();
  });

  it('deletes only selected expired attempts for the locked account', async () => {
    const d = discovery([A]);
    const a = account(KEY_A);
    const f = fixture(d, a);

    expect(
      await f.service.cleanupExpiredAttempts(),
    ).toEqual(result(1, 1, 0, 0, 1));

    expect(a.deleteMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        throttleKey: KEY_A,
        id: {
          in: [ID_A],
        },
        expiresAt: {
          lte: new Date(Number(DELETION_TIME)),
        },
      },
    });
  });

  it('uses parameterized nonblocking parent locking', async () => {
    const a = account(KEY_A);
    const f = fixture(discovery([A]), a);

    await f.service.cleanupExpiredAttempts();

    const call = a.queryRaw.mock.calls[0];

    const sql = (
      call[0] as readonly string[]
    ).join('?');

    expect(sql).toContain('FROM "AuthLoginThrottle"');
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(sql).not.toContain(KEY_A);
    expect(sql).not.toContain('FROM "User"');
    expect(call.slice(1)).toEqual([KEY_A]);
  });

  it('configures every transaction using the existing policy', async () => {
    const d = discovery([A]);
    const a = account(KEY_A);
    const f = fixture(d, a);

    await f.service.cleanupExpiredAttempts();

    expect(f.transaction).toHaveBeenCalledTimes(2);

    for (const call of f.transaction.mock.calls) {
      expect(call[1]).toEqual(
        ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
      );
    }

    for (const tx of [d, a]) {
      expect(tx.executeRaw).toHaveBeenCalledTimes(1);

      const sql = (
        tx.executeRaw.mock.calls[0][0] as readonly string[]
      ).join('?');

      expect(sql).toContain('lock_timeout');
    }
  });

  it('reads fresh database time after acquiring the parent lock', async () => {
    const a = account(KEY_A);
    const f = fixture(discovery([A]), a);

    await f.service.cleanupExpiredAttempts();

    expect(a.queryRaw).toHaveBeenCalledTimes(2);

    const clockSql = (
      a.queryRaw.mock.calls[1][0] as readonly string[]
    ).join('?');

    expect(clockSql).toContain('clock_timestamp()');

    expect(
      a.queryRaw.mock.invocationCallOrder[0],
    ).toBeLessThan(
      a.queryRaw.mock.invocationCallOrder[1],
    );

    expect(
      a.queryRaw.mock.invocationCallOrder[1],
    ).toBeLessThan(
      a.deleteMany.mock.invocationCallOrder[0],
    );
  });

  it('groups nonadjacent candidates for the same account', async () => {
    const d = discovery([
      A,
      B,
      { ...C, throttleKey: KEY_A },
    ]);

    const a = account(KEY_A, 2);
    const b = account(KEY_B, 1);
    const f = fixture(d, a, b);

    expect(
      await f.service.cleanupExpiredAttempts(),
    ).toEqual(result(3, 2, 0, 0, 3));

    expect(f.transaction).toHaveBeenCalledTimes(3);

    expect(a.deleteMany).toHaveBeenCalledWith({
      where: {
        throttleKey: KEY_A,
        id: {
          in: [ID_A, ID_C],
        },
        expiresAt: {
          lte: new Date(Number(DELETION_TIME)),
        },
      },
    });
  });

  it('skips a missing or busy parent without reading deletion time', async () => {
    const a = transactionFixture();

    a.queryRaw.mockResolvedValueOnce([]);

    const f = fixture(discovery([A]), a);

    expect(
      await f.service.cleanupExpiredAttempts(),
    ).toEqual(result(1, 0, 1, 0, 0));

    expect(a.queryRaw).toHaveBeenCalledTimes(1);
    expect(a.deleteMany).not.toHaveBeenCalled();
  });

  it('accepts zero deletions after expiry revalidation', async () => {
    const a = account(KEY_A, 0);
    const f = fixture(discovery([A]), a);

    expect(
      await f.service.cleanupExpiredAttempts(),
    ).toEqual(result(1, 1, 0, 0, 0));
  });

  it('accepts partial deletion within the candidate count', async () => {
    const a = account(KEY_A, 1);

    const f = fixture(
      discovery([
        A,
        { ...B, throttleKey: KEY_A },
      ]),
      a,
    );

    expect(
      await f.service.cleanupExpiredAttempts(),
    ).toEqual(result(2, 1, 0, 0, 1));
  });

  it('continues processing after an account deletion fails', async () => {
    const a = account(KEY_A);
    const b = account(KEY_B);
    const c = account(KEY_C);

    b.deleteMany.mockReset();
    b.deleteMany.mockRejectedValueOnce(
      new Error('Confidential database diagnostic'),
    );

    const f = fixture(
      discovery([A, B, C]),
      a,
      b,
      c,
    );

    const actual =
      await f.service.cleanupExpiredAttempts();

    expect(actual).toEqual(result(3, 2, 0, 1, 2));

    expect(JSON.stringify(actual)).not.toContain(
      'Confidential',
    );

    expect(JSON.stringify(actual)).not.toContain(KEY_B);
    expect(c.deleteMany).toHaveBeenCalledTimes(1);
  });

  it('does not count deletion from a failed transaction commit', async () => {
    const a = account(KEY_A);
    const b = account(KEY_B);

    const f = fixture(
      discovery([A, B]),
      a,
      b,
    );

    const normal = f.transaction.getMockImplementation()!;

    let calls = 0;

    f.transaction.mockImplementation(
      async (callback, options) => {
        calls += 1;

        const value = await normal(callback, options);

        if (calls === 2) {
          throw new Error('Synthetic commit failure');
        }

        return value;
      },
    );

    expect(
      await f.service.cleanupExpiredAttempts(),
    ).toEqual(result(2, 1, 0, 1, 1));

    expect(a.deleteMany).toHaveBeenCalledTimes(1);
    expect(b.deleteMany).toHaveBeenCalledTimes(1);
  });

  it('sanitizes discovery transaction failures', async () => {
    const d = discovery();
    const f = fixture(d);

    f.transaction.mockRejectedValueOnce(
      new Error('Private database connection details'),
    );

    await expect(
      f.service.cleanupExpiredAttempts(),
    ).rejects.toThrow(
      /^Account login cleanup unavailable\.$/,
    );
  });

  it('sanitizes discovery query failures', async () => {
    const d = discovery();

    d.queryRaw.mockReset();

    d.queryRaw
      .mockResolvedValueOnce([
        { epochMs: DISCOVERY_TIME },
      ])
      .mockRejectedValueOnce(
        new Error('Private SQL details'),
      );

    const f = fixture(d);

    await expect(
      f.service.cleanupExpiredAttempts(),
    ).rejects.toThrow(
      /^Account login cleanup unavailable\.$/,
    );

    expect(d.queryRaw).toHaveBeenCalledTimes(2);
    expect(f.transaction).toHaveBeenCalledTimes(1);
    expect(d.deleteMany).not.toHaveBeenCalled();
  });

  it('fails closed on an invalid discovery database clock', async () => {
    const d = transactionFixture();

    d.queryRaw.mockResolvedValueOnce([
      { epochMs: 'invalid' },
    ]);

    const f = fixture(d);

    await expect(
      f.service.cleanupExpiredAttempts(),
    ).rejects.toThrow(
      'Account login cleanup unavailable.',
    );

    expect(d.queryRaw).toHaveBeenCalledTimes(1);
    expect(f.transaction).toHaveBeenCalledTimes(1);
    expect(d.findMany).not.toHaveBeenCalled();
    expect(d.deleteMany).not.toHaveBeenCalled();
  });

  it('does not delete when the locked account clock is invalid', async () => {
    const a = transactionFixture();

    a.queryRaw
      .mockResolvedValueOnce([{ key: KEY_A }])
      .mockResolvedValueOnce([
        { epochMs: 'invalid' },
      ]);

    const f = fixture(discovery([A]), a);

    expect(
      await f.service.cleanupExpiredAttempts(),
    ).toEqual(result(1, 0, 0, 1, 0));

    expect(a.deleteMany).not.toHaveBeenCalled();
  });

  it.each([
    ['null discovery', null],
    ['object discovery', {}],
    ['string discovery', 'invalid'],
    ['null candidate', [null]],
    ['missing ID', [{ throttleKey: KEY_A }]],
    ['invalid ID', [{ ...A, id: 'invalid' }]],
    ['uppercase ID', [{ ...A, id: ID_A.toUpperCase() }]],
    ['numeric ID', [{ ...A, id: 123 }]],
    ['missing throttle key', [{ id: ID_A }]],
    ['invalid throttle key', [{ ...A, throttleKey: 'invalid' }]],
    ['duplicate candidate', [A, A]],
    ['duplicate ID across accounts', [
      A,
      { ...A, throttleKey: KEY_B },
    ]],
  ] as Array<[string, unknown]>)(
    'rejects malformed discovery: %s',
    async (_name, rows) => {
      const d = discovery(rows);
      const f = fixture(d);

      await expect(
        f.service.cleanupExpiredAttempts(),
      ).rejects.toThrow(
        'Account login cleanup unavailable.',
      );

      expect(f.transaction).toHaveBeenCalledTimes(1);
      expect(d.deleteMany).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'unknown namespace',
      'unknown:' + 'a'.repeat(64),
    ],
    [
      'uppercase namespace',
      'ACCOUNT:' + KEY_A.slice(8),
    ],
    [
      'uppercase UUID',
      'account:ABCDEF12-1234-4ABC-8ABC-123456789ABC',
    ],
    [
      'unsupported UUID version',
      'account:abcdef12-1234-1abc-8abc-123456789abc',
    ],
    [
      'unsupported UUID variant',
      'account:abcdef12-1234-4abc-7abc-123456789abc',
    ],
    [
      'trailing whitespace',
      KEY_A + ' ',
    ],
    [
      'trailing newline',
      KEY_A + '\n',
    ],
  ])(
    'rejects unexpected namespace query response: %s',
    async (_name, throttleKey) => {
      const d = discovery([
        A,
        { ...B, throttleKey },
      ]);

      const f = fixture(d);

      await expect(
        f.service.cleanupExpiredAttempts(),
      ).rejects.toThrow(
        /^Account login cleanup unavailable\.$/,
      );

      expect(f.transaction).toHaveBeenCalledTimes(1);
      expect(d.queryRaw).toHaveBeenCalledTimes(2);
      expect(d.deleteMany).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['null lock result', null],
    ['object lock result', {}],
    ['wrong parent', [{ key: KEY_B }]],
    ['missing key', [{}]],
    ['null parent', [null]],
    ['multiple parents', [
      { key: KEY_A },
      { key: KEY_A },
    ]],
  ] as Array<[string, unknown]>)(
    'fails closed on malformed parent locking: %s',
    async (_name, rows) => {
      const a = transactionFixture();

      a.queryRaw.mockResolvedValueOnce(rows);

      const f = fixture(discovery([A]), a);

      expect(
        await f.service.cleanupExpiredAttempts(),
      ).toEqual(result(1, 0, 0, 1, 0));

      expect(a.queryRaw).toHaveBeenCalledTimes(1);
      expect(a.deleteMany).not.toHaveBeenCalled();
    },
  );

  it.each([
    -1,
    2,
    0.5,
    NaN,
    Infinity,
    '1',
    null,
    undefined,
  ])(
    'rejects invalid deletion count %s',
    async (count) => {
      const a = account(KEY_A);

      a.deleteMany.mockReset();

      a.deleteMany.mockResolvedValueOnce({ count });

      const f = fixture(discovery([A]), a);

      expect(
        await f.service.cleanupExpiredAttempts(),
      ).toEqual(result(1, 0, 0, 1, 0));
    },
  );

  it('accepts exactly 500 unique candidates', async () => {
    const rows = Array.from(
      { length: 500 },
      (_, index) => ({
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-' +
          index.toString(16).padStart(12, '0'),
        throttleKey: KEY_A,
      }),
    );

    const a = account(KEY_A, 500);
    const f = fixture(discovery(rows), a);

    expect(
      await f.service.cleanupExpiredAttempts(),
    ).toEqual(result(500, 1, 0, 0, 500));

    expect(a.deleteMany).toHaveBeenCalledTimes(1);
  });

  it('rejects more than 500 discovered candidates', async () => {
    const rows = Array.from(
      { length: 501 },
      (_, index) => ({
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-' +
          index.toString(16).padStart(12, '0'),
        throttleKey: KEY_A,
      }),
    );

    const d = discovery(rows);
    const f = fixture(d);

    await expect(
      f.service.cleanupExpiredAttempts(),
    ).rejects.toThrow(
      'Account login cleanup unavailable.',
    );

    expect(f.transaction).toHaveBeenCalledTimes(1);
    expect(d.deleteMany).not.toHaveBeenCalled();
  });

  it('returns accurate aggregate counts for mixed outcomes', async () => {
    const a = account(KEY_A, 1);
    const b = transactionFixture();
    const c = account(KEY_C);

    b.queryRaw.mockResolvedValueOnce([]);

    c.deleteMany.mockReset();

    c.deleteMany.mockRejectedValueOnce(
      new Error('Synthetic account failure'),
    );

    const f = fixture(
      discovery([A, B, C]),
      a,
      b,
      c,
    );

    expect(
      await f.service.cleanupExpiredAttempts(),
    ).toEqual(result(3, 1, 1, 1, 1));
  });
});


describe('AccountLoginCleanupService cooperative cancellation', () => {
  function cancellationDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;

    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    return { promise, resolve, reject };
  }

  it('pre-aborted signal prevents discovery transaction', async () => {
    const controller = new AbortController();
    controller.abort();

    const f = fixture();

    const actual = await f.service.cleanupExpiredAttempts(
      controller.signal,
    );

    expect(actual).toEqual(result());
    expect(Object.isFrozen(actual)).toBe(true);
    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('cancellation during discovery prevents account transactions', async () => {
    const controller = new AbortController();
    const entered = cancellationDeferred<void>();
    const pending = cancellationDeferred<unknown>();

    const d = transactionFixture();

    d.queryRaw
      .mockResolvedValueOnce([{ epochMs: DISCOVERY_TIME }])
      .mockImplementationOnce(() => {
        entered.resolve(undefined);
        return pending.promise;
      });

    const a = account(KEY_A);
    const f = fixture(d, a);

    const operation = f.service.cleanupExpiredAttempts(
      controller.signal,
    );

    await entered.promise;
    controller.abort();

    expect(f.transaction).toHaveBeenCalledTimes(1);

    pending.resolve([A]);

    expect(await operation).toEqual(result(1, 0, 0, 0, 0));
    expect(f.transaction).toHaveBeenCalledTimes(1);
    expect(a.deleteMany).not.toHaveBeenCalled();
  });

  it('cancellation during active account transaction allows settlement', async () => {
    const controller = new AbortController();
    const entered = cancellationDeferred<void>();
    const pending = cancellationDeferred<unknown>();

    const d = discovery([A, B]);
    const a = account(KEY_A);
    const b = account(KEY_B);

    a.deleteMany.mockReset();
    a.deleteMany.mockImplementationOnce(() => {
      entered.resolve(undefined);
      return pending.promise;
    });

    const f = fixture(d, a, b);

    let settled = false;

    const operation = f.service
      .cleanupExpiredAttempts(controller.signal)
      .then((value) => {
        settled = true;
        return value;
      });

    await entered.promise;
    controller.abort();
    await Promise.resolve();

    expect(settled).toBe(false);
    expect(f.transaction).toHaveBeenCalledTimes(2);

    pending.resolve({ count: 1 });

    expect(await operation).toEqual(result(2, 1, 0, 0, 1));
    expect(settled).toBe(true);
    expect(b.deleteMany).not.toHaveBeenCalled();
  });

  it('committed deletion counts remain accurate after cancellation', async () => {
    const controller = new AbortController();

    const d = discovery([A, B, C]);
    const a = account(KEY_A);
    const b = account(KEY_B);
    const c = account(KEY_C);

    b.deleteMany.mockReset();
    b.deleteMany.mockImplementationOnce(async () => {
      controller.abort();
      return { count: 1 };
    });

    const f = fixture(d, a, b, c);

    const actual = await f.service.cleanupExpiredAttempts(
      controller.signal,
    );

    expect(actual).toEqual(result(3, 2, 0, 0, 2));
    expect(Object.isFrozen(actual)).toBe(true);
    expect(a.deleteMany).toHaveBeenCalledTimes(1);
    expect(b.deleteMany).toHaveBeenCalledTimes(1);
    expect(c.deleteMany).not.toHaveBeenCalled();
    expect(f.transaction).toHaveBeenCalledTimes(3);
  });

  it('cancellation prevents subsequent account transactions', async () => {
    const controller = new AbortController();

    const d = discovery([A, B, C]);
    const a = account(KEY_A);
    const b = account(KEY_B);
    const c = account(KEY_C);

    a.deleteMany.mockReset();
    a.deleteMany.mockImplementationOnce(async () => {
      controller.abort();
      return { count: 1 };
    });

    const f = fixture(d, a, b, c);

    expect(
      await f.service.cleanupExpiredAttempts(controller.signal),
    ).toEqual(result(3, 1, 0, 0, 1));

    expect(f.transaction).toHaveBeenCalledTimes(2);
    expect(b.executeRaw).not.toHaveBeenCalled();
    expect(b.queryRaw).not.toHaveBeenCalled();
    expect(b.deleteMany).not.toHaveBeenCalled();
    expect(c.executeRaw).not.toHaveBeenCalled();
    expect(c.queryRaw).not.toHaveBeenCalled();
    expect(c.deleteMany).not.toHaveBeenCalled();
  });

  it('failed active transaction remains correctly counted', async () => {
    const controller = new AbortController();
    const entered = cancellationDeferred<void>();
    const pending = cancellationDeferred<unknown>();

    const d = discovery([A, B, C]);
    const a = account(KEY_A);
    const b = account(KEY_B);
    const c = account(KEY_C);

    b.deleteMany.mockReset();
    b.deleteMany.mockImplementationOnce(() => {
      entered.resolve(undefined);
      return pending.promise;
    });

    const f = fixture(d, a, b, c);

    const operation = f.service.cleanupExpiredAttempts(
      controller.signal,
    );

    await entered.promise;
    controller.abort();

    pending.reject(new Error('Synthetic transaction failure'));

    expect(await operation).toEqual(result(3, 1, 0, 1, 1));
    expect(f.transaction).toHaveBeenCalledTimes(3);
    expect(c.deleteMany).not.toHaveBeenCalled();
  });

  it('cancellation does not produce artificial account failures', async () => {
    const controller = new AbortController();

    const d = discovery([A, B, C]);
    const a = transactionFixture();
    const b = account(KEY_B);
    const c = account(KEY_C);

    a.queryRaw.mockImplementationOnce(async () => {
      controller.abort();
      return [];
    });

    const f = fixture(d, a, b, c);

    expect(
      await f.service.cleanupExpiredAttempts(controller.signal),
    ).toEqual(result(3, 0, 1, 0, 0));

    expect(f.transaction).toHaveBeenCalledTimes(2);
    expect(a.deleteMany).not.toHaveBeenCalled();
    expect(b.deleteMany).not.toHaveBeenCalled();
    expect(c.deleteMany).not.toHaveBeenCalled();
  });

  it('calls without a signal preserve existing behavior', async () => {
    const withoutSignal = fixture(
      discovery([A, B]),
      account(KEY_A),
      account(KEY_B),
    );

    const withSignal = fixture(
      discovery([A, B]),
      account(KEY_A),
      account(KEY_B),
    );

    const controller = new AbortController();

    const originalResult =
      await withoutSignal.service.cleanupExpiredAttempts();

    const signalResult =
      await withSignal.service.cleanupExpiredAttempts(
        controller.signal,
      );

    expect(originalResult).toEqual(result(2, 2, 0, 0, 2));
    expect(signalResult).toEqual(originalResult);
    expect(withoutSignal.transaction).toHaveBeenCalledTimes(3);
    expect(withSignal.transaction).toHaveBeenCalledTimes(3);
  });
});
