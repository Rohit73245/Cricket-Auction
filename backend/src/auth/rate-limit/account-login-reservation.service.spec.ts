import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ServiceUnavailableException,
} from '@nestjs/common';

import type {
  PrismaService,
} from '../../prisma.service.js';

import {
  AccountLoginReservationService,
} from './account-login-reservation.service.js';

import {
  ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
} from './account-login-transaction.policy.js';

const USER_ID =
  'abcdef12-1234-4abc-8abc-123456789abc';

const RESERVATION_ID =
  '12345678-1234-4abc-8abc-123456789abc';

const KEY = 'account:' + USER_ID;

const NOW_MS = Date.parse(
  '2026-12-08T12:00:00.123Z',
);

const NOW = new Date(NOW_MS);
const EXPIRY = new Date(NOW_MS + 60_000);

const MESSAGE =
  'Authentication temporarily unavailable. Please try again.';

function fixture() {
  const calls: string[] = [];

  const executeRaw = vi.fn(
    async (strings: TemplateStringsArray, ..._values: unknown[]): Promise<number> => {
      const sql = strings.join('?');

      if (sql.includes('SET LOCAL lock_timeout')) {
        calls.push('configure');
        return 0;
      }

      if (sql.includes('INSERT INTO "AuthLoginThrottle"')) {
        calls.push('ensure-parent');
        return 1;
      }

      throw new Error('Unexpected SQL execution');
    },
  );

  const queryRaw = vi.fn(
    async (strings: TemplateStringsArray, ..._values: unknown[]) => {
      const sql = strings.join('?');

      if (sql.includes('FROM "User"')) {
        calls.push('lock-user');
        return [{ id: USER_ID }];
      }

      if (sql.includes('FROM "AuthLoginThrottle"')) {
        calls.push('lock-parent');
        return [{ key: KEY, sequence: 0n }];
      }

      if (sql.includes('clock_timestamp()')) {
        calls.push('database-time');
        return [{ epochMs: BigInt(NOW_MS) }];
      }

      throw new Error('Unexpected SQL query');
    },
  );

  const deleteMany = vi.fn(
    async (_args: unknown) => {
      calls.push('delete-expired');
      return { count: 0 };
    },
  );

  const count = vi.fn(
    async (_args: unknown) => {
      calls.push('count-active');
      return 0;
    },
  );

  const create = vi.fn(
    async (_args: unknown) => {
      calls.push('create-reservation');

      return {
        id: RESERVATION_ID,
        throttleKey: KEY,
        status: 'RESERVED',
        createdAt: new Date(NOW_MS),
        expiresAt: new Date(NOW_MS + 60_000),
        failedAt: null,
        failureSequence: null,
      };
    },
  );

  const tx = {
    $executeRaw: executeRaw,
    $queryRaw: queryRaw,
    authLoginAttempt: {
      deleteMany,
      count,
      create,
    },
  };

  const transaction = vi.fn(
    async (
      callback: (client: typeof tx) => Promise<unknown>,
      _options: unknown,
    ) => {
      calls.push('begin');

      const result = await callback(tx);

      calls.push('commit');

      return result;
    },
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  return {
    service: new AccountLoginReservationService(prisma),
    transaction,
    executeRaw,
    queryRaw,
    deleteMany,
    count,
    create,
    tx,
    calls,
  };
}

async function expectUnavailable(
  promise: Promise<unknown>,
) {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );

  expect(error).toBeInstanceOf(
    ServiceUnavailableException,
  );

  expect(
    (error as ServiceUnavailableException).getStatus(),
  ).toBe(503);

  expect(
    (error as ServiceUnavailableException).message,
  ).toBe(MESSAGE);
}

describe('AccountLoginReservationService', () => {
  it('returns an immutable committed reservation', async () => {
    const f = fixture();

    const result = await f.service.reserve(USER_ID);

    expect(result).toEqual({
      status: 'RESERVED',
      reservationId: RESERVATION_ID,
      userId: USER_ID,
      createdAt: NOW.toISOString(),
      expiresAt: EXPIRY.toISOString(),
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(f.calls.at(-1)).toBe('commit');
    expect(f.transaction).toHaveBeenCalledTimes(1);
  });

  it('uses the existing transaction options', async () => {
    const f = fixture();

    await f.service.reserve(USER_ID);

    expect(f.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
    );

    expect(
      ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
    ).toEqual({
      isolationLevel: 'ReadCommitted',
      maxWait: 5000,
      timeout: 10000,
    });
  });

  it('preserves the complete transaction operation order', async () => {
    const f = fixture();

    await f.service.reserve(USER_ID);

    expect(f.calls).toEqual([
      'begin',
      'configure',
      'lock-user',
      'ensure-parent',
      'lock-parent',
      'database-time',
      'delete-expired',
      'count-active',
      'count-active',
      'create-reservation',
      'commit',
    ]);
  });

  it('normalizes uppercase UUIDs to the same account key', async () => {
    const f = fixture();

    const result = await f.service.reserve(
      USER_ID.toUpperCase(),
    );

    expect(result).toMatchObject({
      status: 'RESERVED',
      userId: USER_ID,
    });

    expect(f.queryRaw.mock.calls[0]?.[1]).toBe(USER_ID);
    expect(f.executeRaw.mock.calls[1]?.[1]).toBe(KEY);
    expect(f.queryRaw.mock.calls[1]?.[1]).toBe(KEY);
  });

  it('deletes only expired attempts belonging to this account', async () => {
    const f = fixture();

    await f.service.reserve(USER_ID);

    expect(f.deleteMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        throttleKey: KEY,
        expiresAt: { lte: NOW },
      },
    });
  });

  it('counts only unexpired failures and reservations', async () => {
    const f = fixture();

    await f.service.reserve(USER_ID);

    expect(f.count).toHaveBeenNthCalledWith(1, {
      where: {
        throttleKey: KEY,
        status: 'FAILED',
        expiresAt: { gt: NOW },
      },
    });

    expect(f.count).toHaveBeenNthCalledWith(2, {
      where: {
        throttleKey: KEY,
        status: 'RESERVED',
        expiresAt: { gt: NOW },
      },
    });

    expect(f.count).toHaveBeenCalledTimes(2);
  });

  it('creates an exact sixty-second reservation', async () => {
    const f = fixture();

    await f.service.reserve(USER_ID);

    expect(f.create).toHaveBeenCalledExactlyOnceWith({
      data: {
        throttleKey: KEY,
        status: 'RESERVED',
        createdAt: NOW,
        expiresAt: EXPIRY,
        failedAt: null,
        failureSequence: null,
      },
      select: {
        id: true,
        throttleKey: true,
        status: true,
        createdAt: true,
        expiresAt: true,
        failedAt: true,
        failureSequence: true,
      },
    });
  });

  it('supports an existing stable limiter parent', async () => {
    const f = fixture();

    f.executeRaw
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0);

    expect(
      await f.service.reserve(USER_ID),
    ).toMatchObject({ status: 'RESERVED' });
  });

  it('reclaims expired attempt capacity', async () => {
    const f = fixture();

    f.deleteMany.mockResolvedValueOnce({
      count: 10,
    });

    expect(
      await f.service.reserve(USER_ID),
    ).toMatchObject({ status: 'RESERVED' });

    expect(f.create).toHaveBeenCalledTimes(1);
  });

  it('returns account-not-found without creating limiter records', async () => {
    const f = fixture();

    f.queryRaw.mockResolvedValueOnce([]);

    const result = await f.service.reserve(USER_ID);

    expect(result).toEqual({
      status: 'ACCOUNT_NOT_FOUND',
    });

    expect(Object.isFrozen(result)).toBe(true);

    expect(f.calls).toEqual([
      'begin',
      'configure',
      'commit',
    ]);

    expect(f.executeRaw).toHaveBeenCalledTimes(1);
    expect(f.queryRaw).toHaveBeenCalledTimes(1);
    expect(f.deleteMany).not.toHaveBeenCalled();
    expect(f.count).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
  });

  const capacityCases: Array<[number, number]> = [];

  for (let failures = 0; failures <= 11; failures++) {
    for (let reservations = 0; reservations <= 11; reservations++) {
      capacityCases.push([failures, reservations]);
    }
  }

  it.each(capacityCases)(
    'enforces capacity with %i failures and %i reservations',
    async (failures, reservations) => {
      const f = fixture();

      f.count
        .mockResolvedValueOnce(failures)
        .mockResolvedValueOnce(reservations);

      const result = await f.service.reserve(USER_ID);

      const allowed = failures + reservations < 10;

      expect(result.status).toBe(
        allowed ? 'RESERVED' : 'BLOCKED',
      );

      expect(Object.isFrozen(result)).toBe(true);

      expect(f.create).toHaveBeenCalledTimes(
        allowed ? 1 : 0,
      );

      expect(f.executeRaw).toHaveBeenCalledTimes(2);
      expect(f.deleteMany).toHaveBeenCalledTimes(1);
      expect(f.calls.at(-1)).toBe('commit');

      if (!allowed) {
        expect(result).toEqual({ status: 'BLOCKED' });
      }
    },
  );

  const invalidIdentities: unknown[] = [
    undefined,
    null,
    '',
    ' ',
    'example@example.com',
    'username',
    KEY,
    'unknown:' + 'a'.repeat(64),
    'not-a-uuid',
    USER_ID + ' ',
    ' ' + USER_ID,
    USER_ID + '\n',
    USER_ID.replace('-4abc-', '-1abc-'),
    USER_ID.replace('-8abc-', '-7abc-'),
    123,
    true,
    [],
    {},
    new String(USER_ID),
  ];

  it.each(invalidIdentities)(
    'rejects invalid internal identity %# before opening a transaction',
    async (identity) => {
      const f = fixture();

      await expectUnavailable(
        f.service.reserve(identity),
      );

      expect(f.transaction).not.toHaveBeenCalled();
      expect(f.executeRaw).not.toHaveBeenCalled();
      expect(f.queryRaw).not.toHaveBeenCalled();
      expect(f.create).not.toHaveBeenCalled();
    },
  );

  it.each([
    -1,
    0.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ])(
    'rejects an invalid deletion count: %s',
    async (invalidCount) => {
      const f = fixture();

      f.deleteMany.mockResolvedValueOnce({
        count: invalidCount,
      });

      await expectUnavailable(
        f.service.reserve(USER_ID),
      );

      expect(f.count).not.toHaveBeenCalled();
      expect(f.create).not.toHaveBeenCalled();
      expect(f.calls).not.toContain('commit');
    },
  );

  it.each([
    -1,
    0.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ])(
    'rejects an invalid active failure count: %s',
    async (invalidCount) => {
      const f = fixture();

      f.count.mockResolvedValueOnce(invalidCount);

      await expectUnavailable(
        f.service.reserve(USER_ID),
      );

      expect(f.create).not.toHaveBeenCalled();
      expect(f.calls).not.toContain('commit');
    },
  );

  it.each([
    -1,
    0.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ])(
    'rejects an invalid active reservation count: %s',
    async (invalidCount) => {
      const f = fixture();

      f.count
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(invalidCount);

      await expectUnavailable(
        f.service.reserve(USER_ID),
      );

      expect(f.create).not.toHaveBeenCalled();
      expect(f.calls).not.toContain('commit');
    },
  );

  it('fails closed when the limiter parent is missing', async () => {
    const f = fixture();

    f.queryRaw
      .mockResolvedValueOnce([{ id: USER_ID }])
      .mockResolvedValueOnce([]);

    await expectUnavailable(
      f.service.reserve(USER_ID),
    );

    expect(f.deleteMany).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
  });

  it('fails closed when the parent sequence is invalid', async () => {
    const f = fixture();

    f.queryRaw
      .mockResolvedValueOnce([{ id: USER_ID }])
      .mockResolvedValueOnce([
        { key: KEY, sequence: -1n },
      ]);

    await expectUnavailable(
      f.service.reserve(USER_ID),
    );

    expect(f.deleteMany).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
  });

  it('fails closed when database time is invalid', async () => {
    const f = fixture();

    f.queryRaw
      .mockResolvedValueOnce([{ id: USER_ID }])
      .mockResolvedValueOnce([
        { key: KEY, sequence: 0n },
      ])
      .mockResolvedValueOnce([{ epochMs: 0n }]);

    await expectUnavailable(
      f.service.reserve(USER_ID),
    );

    expect(f.deleteMany).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
  });

  it('rejects an unexpected parent creation count', async () => {
    const f = fixture();

    f.executeRaw
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(2);

    await expectUnavailable(
      f.service.reserve(USER_ID),
    );

    expect(f.deleteMany).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
  });

  const corruptReservations: Array<
    [string, Record<string, unknown>]
  > = [
    ['invalid ID', { id: 'invalid' }],
    ['wrong account', { throttleKey: 'wrong' }],
    ['wrong status', { status: 'FAILED' }],
    ['wrong creation time', {
      createdAt: new Date(NOW_MS + 1),
    }],
    ['wrong expiry', {
      expiresAt: new Date(NOW_MS + 60_001),
    }],
    ['invalid creation date', {
      createdAt: new Date(NaN),
    }],
    ['invalid expiry date', {
      expiresAt: new Date(NaN),
    }],
    ['unexpected failure timestamp', {
      failedAt: NOW,
    }],
    ['unexpected failure sequence', {
      failureSequence: 1n,
    }],
  ];

  it.each(corruptReservations)(
    'rejects malformed persisted reservation: %s',
    async (_description, changes) => {
      const f = fixture();

      f.create.mockResolvedValueOnce({
        id: RESERVATION_ID,
        throttleKey: KEY,
        status: 'RESERVED',
        createdAt: NOW,
        expiresAt: EXPIRY,
        failedAt: null,
        failureSequence: null,
        ...changes,
      } as Awaited<ReturnType<typeof f.create>>);

      await expectUnavailable(
        f.service.reserve(USER_ID),
      );

      expect(f.calls).not.toContain('commit');
    },
  );

  it.each([
    'transaction',
    'configure',
    'user-lock',
    'ensure-parent',
    'parent-lock',
    'database-time',
    'delete-expired',
    'count-failures',
    'count-reservations',
    'create-reservation',
  ])(
    'sanitizes infrastructure failure during %s',
    async (stage) => {
      const f = fixture();

      const error = new Error(
        'Private database details: ' + USER_ID,
      );

      switch (stage) {
        case 'transaction':
          f.transaction.mockRejectedValueOnce(error);
          break;

        case 'configure':
          f.executeRaw.mockRejectedValueOnce(error);
          break;

        case 'user-lock':
          f.queryRaw.mockRejectedValueOnce(error);
          break;

        case 'ensure-parent':
          f.executeRaw
            .mockResolvedValueOnce(0)
            .mockRejectedValueOnce(error);
          break;

        case 'parent-lock':
          f.queryRaw
            .mockResolvedValueOnce([{ id: USER_ID }])
            .mockRejectedValueOnce(error);
          break;

        case 'database-time':
          f.queryRaw
            .mockResolvedValueOnce([{ id: USER_ID }])
            .mockResolvedValueOnce([
              { key: KEY, sequence: 0n },
            ])
            .mockRejectedValueOnce(error);
          break;

        case 'delete-expired':
          f.deleteMany.mockRejectedValueOnce(error);
          break;

        case 'count-failures':
          f.count.mockRejectedValueOnce(error);
          break;

        case 'count-reservations':
          f.count
            .mockResolvedValueOnce(0)
            .mockRejectedValueOnce(error);
          break;

        case 'create-reservation':
          f.create.mockRejectedValueOnce(error);
          break;
      }

      await expectUnavailable(
        f.service.reserve(USER_ID),
      );

      expect(f.calls).not.toContain('commit');
    },
  );

  it('withholds a reservation if the transaction commit fails', async () => {
    const f = fixture();

    f.transaction.mockImplementationOnce(
      async (callback) => {
        await callback(f.tx);

        throw new Error(
          'Commit failed: private database details',
        );
      },
    );

    await expectUnavailable(
      f.service.reserve(USER_ID),
    );

    expect(f.create).toHaveBeenCalledTimes(1);
  });

  it('does not return a reservation before transaction completion', async () => {
    const f = fixture();

    let allowCommit!: () => void;
    let callbackFinished!: () => void;

    const commitGate = new Promise<void>((resolve) => {
      allowCommit = resolve;
    });

    const callbackGate = new Promise<void>((resolve) => {
      callbackFinished = resolve;
    });

    f.transaction.mockImplementationOnce(
      async (callback) => {
        const result = await callback(f.tx);

        callbackFinished();

        await commitGate;

        return result;
      },
    );

    let returned = false;

    const pending = f.service.reserve(USER_ID).then(
      (result) => {
        returned = true;
        return result;
      },
    );

    await callbackGate;

    expect(returned).toBe(false);

    allowCommit();

    expect(await pending).toMatchObject({
      status: 'RESERVED',
    });

    expect(returned).toBe(true);
  });
});
