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
  AccountLoginReleaseService,
} from './account-login-release.service.js';

import {
  ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
  MAX_LOGIN_FAILURE_SEQUENCE,
} from './account-login-transaction.policy.js';

const USER_ID = 'abcdef12-1234-4abc-8abc-123456789abc';
const RESERVATION_ID = '12345678-1234-4abc-8abc-123456789abc';
const OTHER_ID = 'abcdef34-1234-4abc-8abc-123456789abc';
const KEY = 'account:' + USER_ID;

const CREATED_MS = Date.parse('2026-12-08T12:00:00.123Z');
const NOW_MS = CREATED_MS + 10_000;
const MESSAGE =
  'Authentication temporarily unavailable. Please try again.';

function reservedAttempt() {
  return {
    id: RESERVATION_ID,
    throttleKey: KEY,
    status: 'RESERVED',
    createdAt: new Date(CREATED_MS),
    expiresAt: new Date(CREATED_MS + 60_000),
    failedAt: null,
    failureSequence: null,
  };
}

function failedAttempt() {
  return {
    ...reservedAttempt(),
    status: 'FAILED',
    failedAt: new Date(CREATED_MS + 5_000),
    failureSequence: 3n,
    expiresAt: new Date(CREATED_MS + 5_000 + 900_000),
  };
}

function fixture() {
  const calls: string[] = [];

  const state = {
    sequence: 3n,
    now: NOW_MS,
    attempt: reservedAttempt() as unknown,
    parentExists: true,
  };

  const executeRaw = vi.fn(
    async (
      strings: TemplateStringsArray,
      ..._values: unknown[]
    ): Promise<number> => {
      if (!strings.join('?').includes('SET LOCAL lock_timeout')) {
        throw new Error('Unexpected SQL execution');
      }

      calls.push('configure');
      return 0;
    },
  );

  const queryRaw = vi.fn(
    async (
      strings: TemplateStringsArray,
      ..._values: unknown[]
    ): Promise<unknown[]> => {
      const sql = strings.join('?');

      if (sql.includes('FROM "AuthLoginThrottle"')) {
        calls.push('lock-parent');

        return state.parentExists
          ? [{ key: KEY, sequence: state.sequence }]
          : [];
      }

      if (sql.includes('clock_timestamp()')) {
        calls.push('database-time');
        return [{ epochMs: BigInt(state.now) }];
      }

      throw new Error('Unexpected SQL query');
    },
  );

  const findFirst = vi.fn(
    async (_args: unknown): Promise<unknown> => {
      calls.push('find-attempt');
      return state.attempt;
    },
  );

  const updateParent = vi.fn(
    async (_args: unknown): Promise<{ count: number }> => {
      calls.push('update-parent');
      return { count: 1 };
    },
  );

  const deleteAttempt = vi.fn(
    async (_args: unknown): Promise<{ count: number }> => {
      calls.push('delete-attempt');
      return { count: 1 };
    },
  );

  const tx = {
    $executeRaw: executeRaw,
    $queryRaw: queryRaw,
    authLoginThrottle: {
      updateMany: updateParent,
    },
    authLoginAttempt: {
      findFirst,
      deleteMany: deleteAttempt,
    },
  };

  const transaction = vi.fn(
    async (
      callback: (client: typeof tx) => Promise<unknown>,
      _options: unknown,
    ): Promise<unknown> => {
      calls.push('begin');

      try {
        const result = await callback(tx);
        calls.push('commit');
        return result;
      } catch (error) {
        calls.push('rollback');
        throw error;
      }
    },
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  return {
    service: new AccountLoginReleaseService(prisma),
    state,
    calls,
    transaction,
    executeRaw,
    queryRaw,
    findFirst,
    updateParent,
    deleteAttempt,
  };
}

type Fixture = ReturnType<typeof fixture>;

function expectNoWrites(f: Fixture) {
  expect(f.updateParent).not.toHaveBeenCalled();
  expect(f.deleteAttempt).not.toHaveBeenCalled();
}

async function expectUnavailable(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );

  expect(error).toBeInstanceOf(ServiceUnavailableException);

  const exception = error as ServiceUnavailableException;

  expect(exception.getStatus()).toBe(503);
  expect(exception.message).toBe(MESSAGE);
  expect(JSON.stringify(exception.getResponse())).not.toContain(USER_ID);
  expect(JSON.stringify(exception.getResponse())).not.toContain(RESERVATION_ID);
  expect(JSON.stringify(exception.getResponse())).not.toContain('private diagnostic');
}


describe('AccountLoginReleaseService', () => {
  it('releases only the matching reservation after commit', async () => {
    const f = fixture();

    const result = await f.service.releaseReservation(
      USER_ID, RESERVATION_ID,
    );

    expect(result).toEqual({ status: 'RELEASED' });
    expect(Object.isFrozen(result)).toBe(true);

    expect(f.calls).toEqual([
      'begin',
      'configure',
      'lock-parent',
      'database-time',
      'find-attempt',
      'delete-attempt',
      'commit',
    ]);

    expect(f.transaction).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
    );

    expect(f.deleteAttempt).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: RESERVATION_ID,
        throttleKey: KEY,
        status: 'RESERVED',
        createdAt: new Date(CREATED_MS),
        expiresAt: new Date(CREATED_MS + 60_000),
        failedAt: null,
        failureSequence: null,
      },
    });

    expect(f.updateParent).not.toHaveBeenCalled();
  });

  it('normalizes UUIDs and uses parameterized account locking', async () => {
    const f = fixture();

    await f.service.releaseReservation(
      USER_ID.toUpperCase(),
      RESERVATION_ID.toUpperCase(),
    );

    expect(f.findFirst).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: RESERVATION_ID,
        throttleKey: KEY,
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

    const calls = f.queryRaw.mock.calls;
    expect(calls).toHaveLength(2);

    const sql = calls[0]?.[0].join('?') ?? '';

    expect(sql).toContain('FOR UPDATE');
    expect(sql).not.toContain(USER_ID);
    expect(sql).not.toContain('FROM "User"');
    expect(calls[0]?.slice(1)).toEqual([KEY]);
    expect(f.executeRaw).toHaveBeenCalledTimes(1);
  });

  it('does not create a missing limiter parent', async () => {
    const f = fixture();
    f.state.parentExists = false;

    expect(
      await f.service.releaseReservation(USER_ID, RESERVATION_ID),
    ).toEqual({ status: 'RESERVATION_NOT_FOUND' });

    expect(f.calls).toEqual([
      'begin', 'configure', 'lock-parent', 'commit',
    ]);

    expect(f.findFirst).not.toHaveBeenCalled();
    expectNoWrites(f);
  });

  it('returns not found for a missing reservation', async () => {
    const f = fixture();
    f.state.attempt = null;

    expect(
      await f.service.releaseReservation(USER_ID, RESERVATION_ID),
    ).toEqual({ status: 'RESERVATION_NOT_FOUND' });

    expectNoWrites(f);
  });

  it('does not delete a reservation twice', async () => {
    const f = fixture();

    f.deleteAttempt.mockImplementationOnce(async () => {
      f.calls.push('delete-attempt');
      f.state.attempt = null;
      return { count: 1 };
    });

    expect(
      await f.service.releaseReservation(USER_ID, RESERVATION_ID),
    ).toEqual({ status: 'RELEASED' });

    expect(
      await f.service.releaseReservation(USER_ID, RESERVATION_ID),
    ).toEqual({ status: 'RESERVATION_NOT_FOUND' });

    expect(f.deleteAttempt).toHaveBeenCalledTimes(1);
    expect(f.updateParent).not.toHaveBeenCalled();
  });

  const invalidIds: unknown[] = [
    null, undefined, '', 0, 1, true, false, {}, [],
    'someone@example.com',
    'username',
    'account:' + USER_ID,
    'unknown:' + 'a'.repeat(64),
    ' ' + USER_ID,
    USER_ID + ' ',
    USER_ID + '\n',
    'abcdef12-1234-1abc-8abc-123456789abc',
    'abcdef12-1234-4abc-7abc-123456789abc',
    'not-a-uuid',
  ];

  for (const [index, invalid] of invalidIds.entries()) {
    it('rejects invalid account identity #' + index, async () => {
      const f = fixture();

      await expectUnavailable(
        f.service.releaseReservation(invalid, RESERVATION_ID),
      );

      expect(f.transaction).not.toHaveBeenCalled();
      expectNoWrites(f);
    });

    it('rejects invalid reservation identity #' + index, async () => {
      const f = fixture();

      await expectUnavailable(
        f.service.releaseReservation(USER_ID, invalid),
      );

      expect(f.transaction).not.toHaveBeenCalled();
      expectNoWrites(f);
    });
  }

  for (const offset of [0, 1, 1000, 30_000, 59_998, 59_999]) {
    it('releases active reservation at offset ' + offset, async () => {
      const f = fixture();
      f.state.now = CREATED_MS + offset;

      expect(
        await f.service.releaseReservation(USER_ID, RESERVATION_ID),
      ).toEqual({ status: 'RELEASED' });

      expect(f.deleteAttempt).toHaveBeenCalledTimes(1);
      expect(f.updateParent).not.toHaveBeenCalled();
    });
  }

  for (const offset of [60_000, 60_001, 120_000, 900_000]) {
    it('preserves expired reservation at offset ' + offset, async () => {
      const f = fixture();
      f.state.now = CREATED_MS + offset;

      expect(
        await f.service.releaseReservation(USER_ID, RESERVATION_ID),
      ).toEqual({ status: 'RESERVATION_EXPIRED' });

      expectNoWrites(f);
    });
  }

  for (const offset of [5_000, 5_001, 60_000, 904_999]) {
    it('preserves active recorded failure at offset ' + offset, async () => {
      const f = fixture();
      f.state.attempt = failedAttempt();
      f.state.now = CREATED_MS + offset;

      const result = await f.service.releaseReservation(
        USER_ID, RESERVATION_ID,
      );

      expect(result).toEqual({ status: 'ALREADY_RECORDED' });
      expect(Object.isFrozen(result)).toBe(true);
      expectNoWrites(f);
    });
  }

  for (const offset of [905_000, 905_001, 1_000_000]) {
    it('preserves expired recorded failure at offset ' + offset, async () => {
      const f = fixture();
      f.state.attempt = failedAttempt();
      f.state.now = CREATED_MS + offset;

      expect(
        await f.service.releaseReservation(USER_ID, RESERVATION_ID),
      ).toEqual({ status: 'RESERVATION_EXPIRED' });

      expectNoWrites(f);
    });
  }

  const corruptReservations: Array<[string, Record<string, unknown>]> = [
    ['wrong reservation ID', { id: OTHER_ID }],
    ['wrong account', { throttleKey: 'account:' + OTHER_ID }],
    ['unknown namespace', { throttleKey: 'unknown:' + 'a'.repeat(64) }],
    ['invalid status', { status: 'SOLD' }],
    ['missing status', { status: undefined }],
    ['invalid creation date', { createdAt: new Date(NaN) }],
    ['invalid expiry date', { expiresAt: new Date(NaN) }],
    ['string creation date', { createdAt: new Date(CREATED_MS).toISOString() }],
    ['string expiry date', { expiresAt: new Date(CREATED_MS + 60_000).toISOString() }],
    ['null creation date', { createdAt: null }],
    ['null expiry date', { expiresAt: null }],
    ['short reservation duration', { expiresAt: new Date(CREATED_MS + 59_999) }],
    ['long reservation duration', { expiresAt: new Date(CREATED_MS + 60_001) }],
    ['unexpected failure time', { failedAt: new Date(NOW_MS) }],
    ['unexpected failure sequence', { failureSequence: 1n }],
    ['missing failure time', { failedAt: undefined }],
    ['missing failure sequence', { failureSequence: undefined }],
  ];

  for (const [name, patch] of corruptReservations) {
    it('rejects corrupt reservation: ' + name, async () => {
      const f = fixture();
      f.state.attempt = { ...reservedAttempt(), ...patch };

      await expectUnavailable(
        f.service.releaseReservation(USER_ID, RESERVATION_ID),
      );

      expectNoWrites(f);
      expect(f.calls.at(-1)).toBe('rollback');
    });
  }

  const corruptFailures: Array<[string, Record<string, unknown>]> = [
    ['null failure time', { failedAt: null }],
    ['invalid failure time', { failedAt: new Date(NaN) }],
    ['string failure time', { failedAt: '2026-12-08' }],
    ['null sequence', { failureSequence: null }],
    ['numeric sequence', { failureSequence: 3 }],
    ['zero sequence', { failureSequence: 0n }],
    ['negative sequence', { failureSequence: -1n }],
    ['sequence above parent', { failureSequence: 4n }],
    ['sequence overflow', { failureSequence: MAX_LOGIN_FAILURE_SEQUENCE + 1n }],
    ['failure before creation', {
      failedAt: new Date(CREATED_MS - 1),
      expiresAt: new Date(CREATED_MS - 1 + 900_000),
    }],
    ['failure at reservation expiry', {
      failedAt: new Date(CREATED_MS + 60_000),
      expiresAt: new Date(CREATED_MS + 960_000),
    }],
    ['failure in the future', {
      failedAt: new Date(NOW_MS + 1),
      expiresAt: new Date(NOW_MS + 900_001),
    }],
    ['short failure retention', {
      expiresAt: new Date(CREATED_MS + 904_999),
    }],
    ['long failure retention', {
      expiresAt: new Date(CREATED_MS + 905_001),
    }],
  ];

  for (const [name, patch] of corruptFailures) {
    it('rejects corrupt recorded failure: ' + name, async () => {
      const f = fixture();
      f.state.attempt = { ...failedAttempt(), ...patch };

      await expectUnavailable(
        f.service.releaseReservation(USER_ID, RESERVATION_ID),
      );

      expectNoWrites(f);
      expect(f.calls.at(-1)).toBe('rollback');
    });
  }

  it('rejects database time before reservation creation', async () => {
    const f = fixture();
    f.state.now = CREATED_MS - 1;

    await expectUnavailable(
      f.service.releaseReservation(USER_ID, RESERVATION_ID),
    );

    expectNoWrites(f);
  });

  for (const sequence of [
    0n, 1n, 10n, 1_000_000n,
    MAX_LOGIN_FAILURE_SEQUENCE - 1n,
    MAX_LOGIN_FAILURE_SEQUENCE,
  ]) {
    it('releases without incrementing parent sequence ' + sequence, async () => {
      const f = fixture();
      f.state.sequence = sequence;

      expect(
        await f.service.releaseReservation(USER_ID, RESERVATION_ID),
      ).toEqual({ status: 'RELEASED' });

      expect(f.state.sequence).toBe(sequence);
      expect(f.updateParent).not.toHaveBeenCalled();
      expect(f.deleteAttempt).toHaveBeenCalledTimes(1);
    });
  }

  for (const sequence of [-1n, MAX_LOGIN_FAILURE_SEQUENCE + 1n]) {
    it('rejects invalid parent sequence ' + sequence, async () => {
      const f = fixture();
      f.state.sequence = sequence;

      await expectUnavailable(
        f.service.releaseReservation(USER_ID, RESERVATION_ID),
      );

      expectNoWrites(f);
    });
  }

  for (const count of [0, 2, -1, NaN, Infinity, 1.5]) {
    it('rejects invalid deletion count ' + count, async () => {
      const f = fixture();
      f.deleteAttempt.mockResolvedValueOnce({ count });

      await expectUnavailable(
        f.service.releaseReservation(USER_ID, RESERVATION_ID),
      );

      expect(f.updateParent).not.toHaveBeenCalled();
      expect(f.calls.at(-1)).toBe('rollback');
      expect(f.calls).not.toContain('commit');
    });
  }

  const infrastructureStages = [
    'transaction',
    'executeRaw',
    'queryRaw',
    'findFirst',
    'deleteAttempt',
  ] as const;

  for (const stage of infrastructureStages) {
    it('sanitizes infrastructure failure at ' + stage, async () => {
      const f = fixture();

      f[stage].mockRejectedValueOnce(
        new Error('private diagnostic ' + USER_ID),
      );

      await expectUnavailable(
        f.service.releaseReservation(USER_ID, RESERVATION_ID),
      );

      expect(f.calls).not.toContain('commit');
      expect(f.updateParent).not.toHaveBeenCalled();
    });
  }

  it('sanitizes database time query failure', async () => {
    const f = fixture();

    f.queryRaw.mockResolvedValueOnce([
      { key: KEY, sequence: 3n },
    ]);

    f.queryRaw.mockRejectedValueOnce(
      new Error('private diagnostic'),
    );

    await expectUnavailable(
      f.service.releaseReservation(USER_ID, RESERVATION_ID),
    );

    expect(f.findFirst).not.toHaveBeenCalled();
    expectNoWrites(f);
  });

  it('does not report successful release when commit fails', async () => {
    const f = fixture();
    const original = f.transaction.getMockImplementation();

    if (!original) {
      throw new Error('Missing transaction mock');
    }

    f.transaction.mockImplementationOnce(
      async (callback, options): Promise<unknown> => {
        await original(callback, options);
        f.calls.push('commit-failed');
        throw new Error('private diagnostic');
      },
    );

    await expectUnavailable(
      f.service.releaseReservation(USER_ID, RESERVATION_ID),
    );

    expect(f.calls.at(-1)).toBe('commit-failed');
    expect(f.updateParent).not.toHaveBeenCalled();
  });
});
