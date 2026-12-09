import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  consumeSuccessfulLoginReservation,
} from './account-login-success.policy.js';

import {
  createAccountLoginThrottleKey,
} from './account-login-rate-limit.policy.js';

import {
  lockAccountLoginThrottle,
  readAccountLoginDatabaseTime,
} from './account-login-transaction.policy.js';

vi.mock('./account-login-transaction.policy.js', () => ({
  lockAccountLoginThrottle: vi.fn(),
  readAccountLoginDatabaseTime: vi.fn(),
}));

const USER_ID =
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const RESERVATION_ID =
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const OTHER_ID =
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const THROTTLE_KEY =
  createAccountLoginThrottleKey(USER_ID);

const CREATED_AT_MS = 1800000000000;
const EXPIRES_AT_MS = CREATED_AT_MS + 60000;
const NOW_MS = CREATED_AT_MS + 1000;

type Transaction = Parameters<
  typeof consumeSuccessfulLoginReservation
>[0];

type LockedParent = NonNullable<
  Awaited<ReturnType<typeof lockAccountLoginThrottle>>
>;

const lockParent = vi.mocked(lockAccountLoginThrottle);
const readTime = vi.mocked(readAccountLoginDatabaseTime);

const findFirst = vi.fn();
const deleteMany = vi.fn();

const tx = {
  authLoginAttempt: {
    findFirst,
    deleteMany,
  },
} as unknown as Transaction;

function reservation() {
  return {
    id: RESERVATION_ID,
    throttleKey: THROTTLE_KEY,
    status: 'RESERVED',
    createdAt: new Date(CREATED_AT_MS),
    expiresAt: new Date(EXPIRES_AT_MS),
    failedAt: null,
    failureSequence: null,
  };
}

function parent(sequence = 5n): LockedParent {
  return {
    key: THROTTLE_KEY,
    sequence,
  } as LockedParent;
}

function consume(
  userId: unknown = USER_ID,
  reservationId: unknown = RESERVATION_ID,
) {
  return consumeSuccessfulLoginReservation(
    tx,
    userId,
    reservationId,
  );
}

beforeEach(() => {
  vi.resetAllMocks();

  lockParent.mockResolvedValue(parent());
  readTime.mockResolvedValue(new Date(NOW_MS));

  findFirst.mockResolvedValue(reservation());
  deleteMany.mockResolvedValue({ count: 1 });
});

describe('Successful login reservation consumption', () => {
  it('consumes exactly the matching active reservation', async () => {
    await expect(consume()).resolves.toBe(true);

    expect(lockParent).toHaveBeenCalledExactlyOnceWith(
      tx,
      THROTTLE_KEY,
    );

    expect(readTime).toHaveBeenCalledExactlyOnceWith(tx);

    expect(findFirst).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: RESERVATION_ID,
        throttleKey: THROTTLE_KEY,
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

    expect(deleteMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: RESERVATION_ID,
        throttleKey: THROTTLE_KEY,
        status: 'RESERVED',
        createdAt: new Date(CREATED_AT_MS),
        expiresAt: new Date(EXPIRES_AT_MS),
        failedAt: null,
        failureSequence: null,
      },
    });
  });

  it('locks the parent before reading time and deleting', async () => {
    await consume();

    const order = [
      lockParent.mock.invocationCallOrder[0],
      readTime.mock.invocationCallOrder[0],
      findFirst.mock.invocationCallOrder[0],
      deleteMany.mock.invocationCallOrder[0],
    ];

    expect(order).toEqual(
      [...order].sort((a, b) => a - b),
    );

    expect(new Set(order).size).toBe(4);
  });

  it('normalizes uppercase UUID identifiers', async () => {
    await expect(
      consume(
        USER_ID.toUpperCase(),
        RESERVATION_ID.toUpperCase(),
      ),
    ).resolves.toBe(true);

    expect(lockParent).toHaveBeenCalledWith(
      tx,
      THROTTLE_KEY,
    );

    expect(deleteMany.mock.calls[0][0].where.id)
      .toBe(RESERVATION_ID);
  });

  it('permits consumption at the creation timestamp', async () => {
    readTime.mockResolvedValue(new Date(CREATED_AT_MS));

    await expect(consume()).resolves.toBe(true);
  });

  it('permits consumption one millisecond before expiry', async () => {
    readTime.mockResolvedValue(new Date(EXPIRES_AT_MS - 1));

    await expect(consume()).resolves.toBe(true);
  });

  it('preserves the maximum parent failure sequence', async () => {
    const locked = Object.freeze(
      parent(9223372036854775807n),
    );

    lockParent.mockResolvedValue(locked);

    await expect(consume()).resolves.toBe(true);

    expect(locked.sequence).toBe(9223372036854775807n);
  });

  it('does not consume when the parent is missing', async () => {
    lockParent.mockResolvedValue(null);

    await expect(consume()).resolves.toBe(false);

    expect(readTime).not.toHaveBeenCalled();
    expect(findFirst).not.toHaveBeenCalled();
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('does not consume a missing reservation', async () => {
    findFirst.mockResolvedValue(null);

    await expect(consume()).resolves.toBe(false);

    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('rejects repeated consumption of a removed reservation', async () => {
    findFirst
      .mockResolvedValueOnce(reservation())
      .mockResolvedValueOnce(null);

    await expect(consume()).resolves.toBe(true);
    await expect(consume()).resolves.toBe(false);

    expect(deleteMany).toHaveBeenCalledTimes(1);
  });

  it('scopes lookup to the requesting account', async () => {
    findFirst.mockResolvedValue(null);

    await expect(
      consume(OTHER_ID, RESERVATION_ID),
    ).resolves.toBe(false);

    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: RESERVATION_ID,
          throttleKey:
            createAccountLoginThrottleKey(OTHER_ID),
        },
      }),
    );

    expect(deleteMany).not.toHaveBeenCalled();
  });

  it.each([
    EXPIRES_AT_MS,
    EXPIRES_AT_MS + 1,
    EXPIRES_AT_MS + 60000,
  ])('preserves expired reservation at %s', async (time) => {
    readTime.mockResolvedValue(new Date(time));

    await expect(consume()).resolves.toBe(false);

    expect(deleteMany).not.toHaveBeenCalled();
  });

  it.each([
    NOW_MS,
    CREATED_AT_MS + 1000000,
  ])('preserves recorded failure at %s', async (time) => {
    const failedAt = new Date(CREATED_AT_MS + 500);

    findFirst.mockResolvedValue({
      ...reservation(),
      status: 'FAILED',
      failedAt,
      failureSequence: 5n,
      expiresAt: new Date(
        failedAt.getTime() + 900000,
      ),
    });

    readTime.mockResolvedValue(new Date(time));

    await expect(consume()).resolves.toBe(false);

    expect(deleteMany).not.toHaveBeenCalled();
  });
});

describe('Successful reservation identity validation', () => {
  const invalidIdentifiers: unknown[] = [
    null,
    '',
    'invalid',
    'aaaaaaaa-aaaa-1aaa-8aaa-aaaaaaaaaaaa',
    'aaaaaaaa-aaaa-4aaa-7aaa-aaaaaaaaaaaa',
    ' aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    123,
    {},
    [],
  ];

  it.each(invalidIdentifiers.map((value) => [value]))(
    'rejects invalid user identifier %j',
    async (value) => {
      await expect(
        consume(value, RESERVATION_ID),
      ).rejects.toThrow();

      expect(lockParent).not.toHaveBeenCalled();
      expect(deleteMany).not.toHaveBeenCalled();
    },
  );

  it.each(invalidIdentifiers.map((value) => [value]))(
    'rejects invalid reservation identifier %j',
    async (value) => {
      await expect(
        consume(USER_ID, value),
      ).rejects.toThrow();

      expect(lockParent).not.toHaveBeenCalled();
      expect(deleteMany).not.toHaveBeenCalled();
    },
  );

  it('rejects an undefined user identifier', async () => {
    await expect(
      consumeSuccessfulLoginReservation(
        tx,
        undefined,
        RESERVATION_ID,
      ),
    ).rejects.toThrow();

    expect(lockParent).not.toHaveBeenCalled();
  });

  it('rejects an undefined reservation identifier', async () => {
    await expect(
      consumeSuccessfulLoginReservation(
        tx,
        USER_ID,
        undefined,
      ),
    ).rejects.toThrow();

    expect(lockParent).not.toHaveBeenCalled();
  });
});

describe('Successful reservation state validation', () => {
  const invalidStates: Array<
    [string, Record<string, unknown>]
  > = [
    ['incorrect reservation ID', { id: OTHER_ID }],
    ['incorrect account key', {
      throttleKey: createAccountLoginThrottleKey(OTHER_ID),
    }],
    ['unknown status', { status: 'UNKNOWN' }],
    ['missing status', { status: null }],
    ['reserved with failure timestamp', {
      failedAt: new Date(NOW_MS),
    }],
    ['reserved with failure sequence', {
      failureSequence: 1n,
    }],
    ['invalid creation date', {
      createdAt: new Date(NaN),
    }],
    ['invalid expiry date', {
      expiresAt: new Date(NaN),
    }],
    ['non-Date creation value', {
      createdAt: CREATED_AT_MS,
    }],
    ['non-Date expiry value', {
      expiresAt: EXPIRES_AT_MS,
    }],
    ['future creation timestamp', {
      createdAt: new Date(NOW_MS + 1),
      expiresAt: new Date(NOW_MS + 60001),
    }],
    ['shortened reservation duration', {
      expiresAt: new Date(EXPIRES_AT_MS - 1),
    }],
    ['extended reservation duration', {
      expiresAt: new Date(EXPIRES_AT_MS + 1),
    }],
  ];

  it.each(invalidStates)(
    'rejects %s without deleting',
    async (_label, override) => {
      findFirst.mockResolvedValue({
        ...reservation(),
        ...override,
      });

      await expect(consume()).rejects.toThrow();

      expect(deleteMany).not.toHaveBeenCalled();
    },
  );

  it('rejects invalid authoritative database time', async () => {
    readTime.mockResolvedValue(new Date(NaN));

    await expect(consume()).rejects.toThrow();

    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('rejects database time preceding reservation creation', async () => {
    readTime.mockResolvedValue(
      new Date(CREATED_AT_MS - 1),
    );

    await expect(consume()).rejects.toThrow();

    expect(deleteMany).not.toHaveBeenCalled();
  });
});

describe('Successful reservation transaction failure safety', () => {
  it.each([0, 2, -1, NaN])(
    'rejects unexpected deletion count %s',
    async (count) => {
      deleteMany.mockResolvedValue({ count });

      await expect(consume()).rejects.toThrow();
    },
  );

  it('propagates parent lock failure', async () => {
    const error = new Error('synthetic lock failure');

    lockParent.mockRejectedValue(error);

    await expect(consume()).rejects.toBe(error);

    expect(readTime).not.toHaveBeenCalled();
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('propagates database time failure', async () => {
    const error = new Error('synthetic time failure');

    readTime.mockRejectedValue(error);

    await expect(consume()).rejects.toBe(error);

    expect(findFirst).not.toHaveBeenCalled();
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('propagates reservation lookup failure', async () => {
    const error = new Error('synthetic lookup failure');

    findFirst.mockRejectedValue(error);

    await expect(consume()).rejects.toBe(error);

    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('propagates reservation deletion failure', async () => {
    const error = new Error('synthetic deletion failure');

    deleteMany.mockRejectedValue(error);

    await expect(consume()).rejects.toBe(error);
  });
});
