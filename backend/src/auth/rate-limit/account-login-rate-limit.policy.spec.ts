import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ACCOUNT_LOGIN_RATE_LIMIT,
  createAccountLoginThrottleKey,
  isAccountLoginThrottleKey,
  hasAccountLoginCapacity,
  getLoginReservationExpiry,
  getLoginFailureExpiry,
  isLoginReservationActive,
} from './account-login-rate-limit.policy.js';

import {
  AUTH_INDIVIDUAL_RATE_LIMITS,
  AUTH_RATE_LIMIT_WINDOW,
} from './auth-rate-limit.policy.js';

const USER_ID =
  '550e8400-e29b-41d4-a716-446655440000';

const ACCOUNT_KEY = 'account:' + USER_ID;

const CREATED_MS = Date.UTC(2026, 0, 1, 12, 0, 0);

function dateAt(offsetMs = 0): Date {
  return new Date(CREATED_MS + offsetMs);
}

describe('account login rate-limit policy', () => {
  describe('approved constants', () => {
    it('matches the approved security policy', () => {
      expect(ACCOUNT_LOGIN_RATE_LIMIT).toEqual({
        failureLimit: 10,
        failureWindowMs: 900_000,
        reservationTtlMs: 60_000,
        cleanupIntervalMs: 300_000,
        cleanupMaximumBatchSize: 500,
        lockTimeoutMs: 3_000,
      });
    });

    it('reuses the existing authentication policy', () => {
      expect(ACCOUNT_LOGIN_RATE_LIMIT.failureLimit)
        .toBe(AUTH_INDIVIDUAL_RATE_LIMITS.login.limit);

      expect(ACCOUNT_LOGIN_RATE_LIMIT.failureWindowMs)
        .toBe(AUTH_INDIVIDUAL_RATE_LIMITS.login.ttl);

      expect(ACCOUNT_LOGIN_RATE_LIMIT.reservationTtlMs)
        .toBe(AUTH_RATE_LIMIT_WINDOW.ONE_MINUTE_MS);

      expect(AUTH_INDIVIDUAL_RATE_LIMITS.login.scope)
        .toBe('account');

      expect(AUTH_INDIVIDUAL_RATE_LIMITS.login.count)
        .toBe('failedAttempts');
    });

    it('exposes an immutable policy object', () => {
      expect(Object.isFrozen(ACCOUNT_LOGIN_RATE_LIMIT))
        .toBe(true);
    });
  });

  describe('account identity', () => {
    it('creates a canonical account UUID key', () => {
      expect(createAccountLoginThrottleKey(USER_ID))
        .toBe(ACCOUNT_KEY);
    });

    it('normalizes uppercase UUIDs to the same key', () => {
      expect(
        createAccountLoginThrottleKey(USER_ID.toUpperCase()),
      ).toBe(ACCOUNT_KEY);
    });

    it('keeps distinct accounts separate', () => {
      expect(
        createAccountLoginThrottleKey(
          '550e8400-e29b-41d4-a716-446655440001',
        ),
      ).not.toBe(ACCOUNT_KEY);
    });

    const invalidIdentities: unknown[] = [
      null,
      undefined,
      false,
      123,
      1n,
      {},
      [],
      '',
      'rohit',
      'example@example.com',
      ACCOUNT_KEY,
      'unknown:' + 'a'.repeat(64),
      ' ' + USER_ID,
      USER_ID + ' ',
      USER_ID + '\\n',
      '550e8400-e29b-11d4-a716-446655440000',
      '550e8400-e29b-41d4-7716-446655440000',
      '00000000-0000-0000-0000-000000000000',
      USER_ID.slice(0, -1),
      USER_ID + '0',
      USER_ID.replace('550e', 'zzzz'),
      new String(USER_ID),
    ];

    it.each(invalidIdentities.map(
      (value, index) => ({ value, index }),
    ))('rejects invalid identity $index', ({ value }) => {
      expect(
        () => createAccountLoginThrottleKey(value),
      ).toThrow(
        'Invalid account login rate-limit identity.',
      );
    });

    it('does not expose raw identifiers in errors', () => {
      const identifier = 'private@example.com';

      try {
        createAccountLoginThrottleKey(identifier);
        throw new Error('Expected rejection');
      } catch (error) {
        expect(error).toBeInstanceOf(TypeError);
        expect(String(error)).not.toContain(identifier);
      }
    });
  });

  describe('canonical key validation', () => {
    it('accepts a canonical account key', () => {
      expect(isAccountLoginThrottleKey(ACCOUNT_KEY))
        .toBe(true);
    });

    const invalidKeys: unknown[] = [
      null,
      undefined,
      false,
      123,
      {},
      [],
      '',
      USER_ID,
      'ACCOUNT:' + USER_ID,
      'account:' + USER_ID.toUpperCase(),
      'unknown:' + 'a'.repeat(64),
      'account:example@example.com',
      'account:username',
      'account:' + USER_ID.slice(0, -1),
      ACCOUNT_KEY + '0',
      ' ' + ACCOUNT_KEY,
      ACCOUNT_KEY + ' ',
      ACCOUNT_KEY + '\\n',
      'account:550e8400-e29b-11d4-a716-446655440000',
      'account:550e8400-e29b-41d4-7716-446655440000',
      new String(ACCOUNT_KEY),
    ];

    it.each(invalidKeys.map(
      (value, index) => ({ value, index }),
    ))('rejects invalid key $index', ({ value }) => {
      expect(isAccountLoginThrottleKey(value))
        .toBe(false);
    });
  });

  describe('attempt capacity', () => {
    const combinations = Array.from(
      { length: 12 },
      (_, failures) => Array.from(
        { length: 12 },
        (_, reservations) => ({
          failures,
          reservations,
          allowed: failures + reservations < 10,
        }),
      ),
    ).flat();

    it.each(combinations)(
      '$failures failures and $reservations reservations',
      ({ failures, reservations, allowed }) => {
        expect(
          hasAccountLoginCapacity(failures, reservations),
        ).toBe(allowed);
      },
    );

    it('rejects capacity for very large valid counts', () => {
      expect(
        hasAccountLoginCapacity(
          Number.MAX_SAFE_INTEGER,
          Number.MAX_SAFE_INTEGER,
        ),
      ).toBe(false);
    });

    const invalidCounts: unknown[] = [
      -1,
      -0.5,
      0.5,
      NaN,
      Infinity,
      -Infinity,
      Number.MAX_SAFE_INTEGER + 1,
      '0',
      null,
      undefined,
      true,
      0n,
      {},
      [],
    ];

    it.each(invalidCounts.map(
      (value, index) => ({ value, index }),
    ))('rejects invalid failure count $index', ({ value }) => {
      expect(
        () => hasAccountLoginCapacity(value, 0),
      ).toThrow(
        'Invalid account login rate-limit count.',
      );
    });

    it.each(invalidCounts.map(
      (value, index) => ({ value, index }),
    ))('rejects invalid reservation count $index', ({ value }) => {
      expect(
        () => hasAccountLoginCapacity(0, value),
      ).toThrow(
        'Invalid account login rate-limit count.',
      );
    });
  });

  describe('expiry calculations', () => {
    it('sets reservation expiry exactly 60 seconds later', () => {
      expect(getLoginReservationExpiry(dateAt()))
        .toEqual(dateAt(60_000));
    });

    it('sets failure expiry exactly 15 minutes later', () => {
      expect(getLoginFailureExpiry(dateAt()))
        .toEqual(dateAt(900_000));
    });

    it('preserves millisecond precision', () => {
      expect(getLoginReservationExpiry(dateAt(123)))
        .toEqual(dateAt(60_123));

      expect(getLoginFailureExpiry(dateAt(456)))
        .toEqual(dateAt(900_456));
    });

    it('handles calendar boundaries using elapsed time', () => {
      const start = new Date(
        '2026-12-31T23:59:30.123Z',
      );

      expect(
        getLoginReservationExpiry(start).toISOString(),
      ).toBe('2027-01-01T00:00:30.123Z');

      expect(
        getLoginFailureExpiry(start).toISOString(),
      ).toBe('2027-01-01T00:14:30.123Z');
    });

    it('does not mutate the supplied date', () => {
      const original = dateAt();

      const reservation = getLoginReservationExpiry(original);
      const failure = getLoginFailureExpiry(original);

      expect(original.getTime()).toBe(CREATED_MS);
      expect(reservation).not.toBe(original);
      expect(failure).not.toBe(original);
    });

    it('does not depend on the application clock', () => {
      const spy = vi.spyOn(Date, 'now')
        .mockImplementation(() => {
          throw new Error('Application clock must not be used');
        });

      try {
        expect(getLoginReservationExpiry(dateAt()))
          .toEqual(dateAt(60_000));

        expect(getLoginFailureExpiry(dateAt()))
          .toEqual(dateAt(900_000));

        expect(
          isLoginReservationActive(
            dateAt(), dateAt(60_000), dateAt(1),
          ),
        ).toBe(true);
      } finally {
        spy.mockRestore();
      }
    });

    const invalidDates: unknown[] = [
      null,
      undefined,
      false,
      0,
      CREATED_MS,
      '2026-01-01T12:00:00.000Z',
      {},
      [],
      new Date(NaN),
    ];

    it.each(invalidDates.map(
      (value, index) => ({ value, index }),
    ))('rejects invalid reservation timestamp $index', ({ value }) => {
      expect(
        () => getLoginReservationExpiry(value),
      ).toThrow(TypeError);
    });

    it.each(invalidDates.map(
      (value, index) => ({ value, index }),
    ))('rejects invalid failure timestamp $index', ({ value }) => {
      expect(
        () => getLoginFailureExpiry(value),
      ).toThrow(TypeError);
    });

    it('rejects reservation date overflow', () => {
      expect(
        () => getLoginReservationExpiry(
          new Date(8_640_000_000_000_000),
        ),
      ).toThrow(TypeError);
    });

    it('rejects failure date overflow', () => {
      expect(
        () => getLoginFailureExpiry(
          new Date(8_640_000_000_000_000),
        ),
      ).toThrow(TypeError);
    });

    it('accepts the maximum representable expiry', () => {
      const maximum = 8_640_000_000_000_000;

      expect(
        getLoginReservationExpiry(
          new Date(maximum - 60_000),
        ).getTime(),
      ).toBe(maximum);

      expect(
        getLoginFailureExpiry(
          new Date(maximum - 900_000),
        ).getTime(),
      ).toBe(maximum);
    });
  });

  describe('reservation activity boundaries', () => {
    const boundaries = [
      { offset: -1, active: false },
      { offset: 0, active: true },
      { offset: 1, active: true },
      { offset: 30_000, active: true },
      { offset: 59_999, active: true },
      { offset: 60_000, active: false },
      { offset: 60_001, active: false },
      { offset: 900_000, active: false },
    ];

    it.each(boundaries)(
      'evaluates reservation at offset $offset',
      ({ offset, active }) => {
        expect(
          isLoginReservationActive(
            dateAt(),
            dateAt(60_000),
            dateAt(offset),
          ),
        ).toBe(active);
      },
    );

    it.each([-1, 0, 1, 59_999, 60_001, 120_000])(
      'rejects invalid reservation duration %i',
      (duration) => {
        expect(
          () => isLoginReservationActive(
            dateAt(),
            dateAt(duration),
            dateAt(),
          ),
        ).toThrow(
          'Invalid account login reservation duration.',
        );
      },
    );

    it('rejects invalid creation time', () => {
      expect(
        () => isLoginReservationActive(
          new Date(NaN), dateAt(60_000), dateAt(),
        ),
      ).toThrow(TypeError);
    });

    it('rejects invalid expiry time', () => {
      expect(
        () => isLoginReservationActive(
          dateAt(), new Date(NaN), dateAt(),
        ),
      ).toThrow(TypeError);
    });

    it('rejects invalid current time', () => {
      expect(
        () => isLoginReservationActive(
          dateAt(), dateAt(60_000), new Date(NaN),
        ),
      ).toThrow(TypeError);
    });

    it('does not mutate any supplied dates', () => {
      const created = dateAt();
      const expires = dateAt(60_000);
      const now = dateAt(30_000);

      expect(
        isLoginReservationActive(created, expires, now),
      ).toBe(true);

      expect(created).toEqual(dateAt());
      expect(expires).toEqual(dateAt(60_000));
      expect(now).toEqual(dateAt(30_000));
    });
  });
});
