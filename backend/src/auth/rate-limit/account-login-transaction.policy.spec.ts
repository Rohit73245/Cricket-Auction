import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
  MAX_LOGIN_FAILURE_SEQUENCE,
  configureAccountLoginTransaction,
  ensureAccountLoginThrottle,
  isValidLoginFailureSequence,
  lockAccountLoginThrottle,
  nextLoginFailureSequence,
  readAccountLoginDatabaseTime,
} from './account-login-transaction.policy.js';

import {
  SESSION_TRANSACTION_OPTIONS,
} from '../session/session-transaction.policy.js';

const KEY =
  'account:12345678-1234-4234-8234-123456789abc';

const OTHER_KEY =
  'account:87654321-1234-4234-8234-123456789abc';

const INVALID_KEYS: unknown[] = [
  null,
  undefined,
  123,
  {},
  [],
  '',
  'someone@example.com',
  'username',
  KEY.toUpperCase(),
  KEY + '\n',
  KEY + ' ',
  ' ' + KEY,
  'account:invalid',
  'account:12345678-1234-1234-8234-123456789abc',
  'account:12345678-1234-4234-1234-123456789abc',
  'unknown:' + 'a'.repeat(64),
];

function makeTransaction() {
  const execute = vi.fn();
  const query = vi.fn();

  const tx = {
    $executeRaw: execute,
    $queryRaw: query,
  } as unknown as Prisma.TransactionClient;

  return { tx, execute, query };
}

function sqlText(call: unknown[]): string {
  return (call[0] as readonly string[])
    .join('?')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('account login transaction policy', () => {
  let mock: ReturnType<typeof makeTransaction>;

  beforeEach(() => {
    mock = makeTransaction();
  });

  describe('transaction configuration', () => {
    it('reuses the existing transaction options', () => {
      expect(ACCOUNT_LOGIN_TRANSACTION_OPTIONS)
        .toBe(SESSION_TRANSACTION_OPTIONS);
    });

    it('uses ReadCommitted isolation', () => {
      expect(ACCOUNT_LOGIN_TRANSACTION_OPTIONS.isolationLevel)
        .toBe('ReadCommitted');
    });

    it('uses the approved transaction timeouts', () => {
      expect(ACCOUNT_LOGIN_TRANSACTION_OPTIONS.maxWait)
        .toBe(5000);

      expect(ACCOUNT_LOGIN_TRANSACTION_OPTIONS.timeout)
        .toBe(10000);
    });

    it('keeps transaction options frozen', () => {
      expect(Object.isFrozen(
        ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
      )).toBe(true);
    });

    it('configures the three-second local lock timeout', async () => {
      mock.execute.mockResolvedValue(0);

      await configureAccountLoginTransaction(mock.tx);

      expect(mock.execute).toHaveBeenCalledTimes(1);

      expect(sqlText(mock.execute.mock.calls[0]))
        .toBe("SET LOCAL lock_timeout = '3s'");

      expect(mock.query).not.toHaveBeenCalled();
    });

    it('propagates transaction configuration failures', async () => {
      const error = new Error('database unavailable');

      mock.execute.mockRejectedValue(error);

      await expect(
        configureAccountLoginTransaction(mock.tx),
      ).rejects.toBe(error);
    });
  });

  describe('failure sequence', () => {
    it('matches the PostgreSQL signed BIGINT maximum', () => {
      expect(MAX_LOGIN_FAILURE_SEQUENCE)
        .toBe(9223372036854775807n);
    });

    const valid: bigint[] = [
      0n,
      1n,
      10n,
      9007199254740993n,
      MAX_LOGIN_FAILURE_SEQUENCE - 1n,
      MAX_LOGIN_FAILURE_SEQUENCE,
    ];

    for (const value of valid) {
      it(`accepts sequence ${value}`, () => {
        expect(isValidLoginFailureSequence(value))
          .toBe(true);
      });
    }

    const invalid: unknown[] = [
      -1n,
      MAX_LOGIN_FAILURE_SEQUENCE + 1n,
      0,
      1,
      -1,
      1.5,
      NaN,
      Infinity,
      '0',
      '1',
      null,
      undefined,
      true,
      false,
      {},
      [],
    ];

    invalid.forEach((value, index) => {
      it(`rejects invalid sequence case ${index}`, () => {
        expect(isValidLoginFailureSequence(value))
          .toBe(false);
      });

      it(`rejects invalid increment case ${index}`, () => {
        expect(() => nextLoginFailureSequence(value))
          .toThrow('Invalid account login failure sequence.');
      });
    });

    for (const value of valid.slice(0, -1)) {
      it(`increments sequence ${value} exactly`, () => {
        expect(nextLoginFailureSequence(value))
          .toBe(value + 1n);
      });
    }

    it('rejects sequence overflow', () => {
      expect(() => nextLoginFailureSequence(
        MAX_LOGIN_FAILURE_SEQUENCE,
      )).toThrow('Invalid account login failure sequence.');
    });
  });

  describe('database clock', () => {
    it('returns the exact database timestamp', async () => {
      mock.query.mockResolvedValue([
        { epochMs: 1796745600123n },
      ]);

      const result =
        await readAccountLoginDatabaseTime(mock.tx);

      expect(result).toBeInstanceOf(Date);
      expect(result.getTime()).toBe(1796745600123);
    });

    it('uses wall-clock epoch milliseconds', async () => {
      mock.query.mockResolvedValue([{ epochMs: 1n }]);

      await readAccountLoginDatabaseTime(mock.tx);

      const sql = sqlText(mock.query.mock.calls[0]);

      expect(sql).toContain('clock_timestamp()');
      expect(sql).toContain('extract(epoch FROM');
      expect(sql).toContain('floor(');
      expect(sql).toContain('1000');
      expect(sql).toContain('::bigint');
      expect(mock.execute).not.toHaveBeenCalled();
    });

    it('accepts the maximum representable Date', async () => {
      mock.query.mockResolvedValue([
        { epochMs: 8640000000000000n },
      ]);

      expect(
        (await readAccountLoginDatabaseTime(mock.tx))
          .getTime(),
      ).toBe(8640000000000000);
    });

    const invalidResults: unknown[] = [
      null,
      undefined,
      {},
      [],
      [null],
      [{}],
      [{ epochMs: null }],
      [{ epochMs: '1796745600123' }],
      [{ epochMs: 1796745600123 }],
      [{ epochMs: 0n }],
      [{ epochMs: -1n }],
      [{ epochMs: 8640000000000001n }],
      [{ epochMs: 9007199254740992n }],
      [{ epochMs: 1n }, { epochMs: 2n }],
    ];

    invalidResults.forEach((value, index) => {
      it(`rejects invalid clock result ${index}`, async () => {
        mock.query.mockResolvedValue(value);

        await expect(
          readAccountLoginDatabaseTime(mock.tx),
        ).rejects.toThrow(
          'Invalid account login database time.',
        );
      });
    });

    it('propagates database clock failures', async () => {
      const error = new Error('database clock failure');

      mock.query.mockRejectedValue(error);

      await expect(
        readAccountLoginDatabaseTime(mock.tx),
      ).rejects.toBe(error);
    });
  });

  describe('parent initialization', () => {
    for (const count of [0, 1]) {
      it(`accepts affected row count ${count}`, async () => {
        mock.execute.mockResolvedValue(count);

        await expect(
          ensureAccountLoginThrottle(mock.tx, KEY),
        ).resolves.toBeUndefined();

        expect(mock.execute).toHaveBeenCalledTimes(1);
        expect(mock.query).not.toHaveBeenCalled();
      });
    }

    it('uses parameterized insert without resetting existing parents', async () => {
      mock.execute.mockResolvedValue(1);

      await ensureAccountLoginThrottle(mock.tx, KEY);

      const call = mock.execute.mock.calls[0];
      const sql = sqlText(call);

      expect(call.slice(1)).toEqual([KEY]);
      expect(sql).not.toContain(KEY);

      expect(sql).toContain(
        'INSERT INTO "AuthLoginThrottle"',
      );

      expect(sql).toContain('0::bigint');
      expect(sql).toContain('"createdAt"');
      expect(sql).toContain('"updatedAt"');
      expect(sql).toContain("'milliseconds'");
      expect(sql).toContain("AT TIME ZONE 'UTC'");
      expect(sql).toContain('limiter_clock.value');

      expect(sql).toContain(
        'ON CONFLICT ("key") DO NOTHING',
      );

      expect(sql).not.toContain('DO UPDATE');
    });

    const invalidCounts: unknown[] = [
      -1, 2, 1.5, NaN, Infinity,
      '1', 1n, null, undefined, {},
    ];

    invalidCounts.forEach((count, index) => {
      it(`rejects invalid insert result ${index}`, async () => {
        mock.execute.mockResolvedValue(count);

        await expect(
          ensureAccountLoginThrottle(mock.tx, KEY),
        ).rejects.toThrow(
          'Invalid account login throttle creation result.',
        );
      });
    });

    INVALID_KEYS.forEach((key, index) => {
      it(`rejects invalid initialization key ${index}`, async () => {
        await expect(
          ensureAccountLoginThrottle(mock.tx, key),
        ).rejects.toThrow(
          'Invalid account login throttle key.',
        );

        expect(mock.execute).not.toHaveBeenCalled();
        expect(mock.query).not.toHaveBeenCalled();
      });
    });

    it('propagates parent initialization failures', async () => {
      const error = new Error('insert failure');

      mock.execute.mockRejectedValue(error);

      await expect(
        ensureAccountLoginThrottle(mock.tx, KEY),
      ).rejects.toBe(error);
    });
  });

  describe('parent row locking', () => {
    it('returns null for a missing parent', async () => {
      mock.query.mockResolvedValue([]);

      await expect(
        lockAccountLoginThrottle(mock.tx, KEY),
      ).resolves.toBeNull();
    });

    for (const sequence of [
      0n,
      1n,
      9007199254740993n,
      MAX_LOGIN_FAILURE_SEQUENCE,
    ]) {
      it(`returns frozen locked parent with sequence ${sequence}`, async () => {
        mock.query.mockResolvedValue([
          { key: KEY, sequence },
        ]);

        const result =
          await lockAccountLoginThrottle(mock.tx, KEY);

        expect(result).toEqual({ key: KEY, sequence });
        expect(Object.isFrozen(result)).toBe(true);
      });
    }

    it('uses a parameterized FOR UPDATE row lock', async () => {
      mock.query.mockResolvedValue([]);

      await lockAccountLoginThrottle(mock.tx, KEY);

      expect(mock.query).toHaveBeenCalledTimes(1);

      const call = mock.query.mock.calls[0];
      const sql = sqlText(call);

      expect(call.slice(1)).toEqual([KEY]);
      expect(sql).not.toContain(KEY);

      expect(sql).toBe(
        'SELECT "key", "sequence" ' +
        'FROM "AuthLoginThrottle" ' +
        'WHERE "key" = ? FOR UPDATE',
      );

      expect(mock.execute).not.toHaveBeenCalled();
    });

    const invalidResults: unknown[] = [
      null,
      undefined,
      {},
      [null],
      [{}],
      [{ key: OTHER_KEY, sequence: 0n }],
      [{ key: KEY, sequence: -1n }],
      [{ key: KEY, sequence: 0 }],
      [{ key: KEY, sequence: '0' }],
      [{ key: KEY, sequence: null }],
      [{ key: KEY }],
      [{ sequence: 0n }],
      [{
        key: KEY,
        sequence: MAX_LOGIN_FAILURE_SEQUENCE + 1n,
      }],
      [
        { key: KEY, sequence: 0n },
        { key: KEY, sequence: 1n },
      ],
    ];

    invalidResults.forEach((value, index) => {
      it(`rejects corrupted lock result ${index}`, async () => {
        mock.query.mockResolvedValue(value);

        await expect(
          lockAccountLoginThrottle(mock.tx, KEY),
        ).rejects.toThrow(
          'Invalid account login throttle lock result.',
        );
      });
    });

    INVALID_KEYS.forEach((key, index) => {
      it(`rejects invalid locking key ${index}`, async () => {
        await expect(
          lockAccountLoginThrottle(mock.tx, key),
        ).rejects.toThrow(
          'Invalid account login throttle key.',
        );

        expect(mock.query).not.toHaveBeenCalled();
        expect(mock.execute).not.toHaveBeenCalled();
      });
    });

    it('propagates database row-lock failures', async () => {
      const error = new Error('lock timeout');

      mock.query.mockRejectedValue(error);

      await expect(
        lockAccountLoginThrottle(mock.tx, KEY),
      ).rejects.toBe(error);
    });
  });
});
