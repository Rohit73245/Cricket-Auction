import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  AUTH_RATE_LIMIT_WINDOW,
  AUTH_IP_RATE_LIMITS,
  AUTH_INDIVIDUAL_RATE_LIMITS,
  AUTH_EMAIL_COOLDOWN_MS,
  AUTH_RATE_LIMIT_MESSAGE,
  getAuthIpRateLimit,
  type AuthRateLimitOperation,
} from './auth-rate-limit.policy.js';

const ipCases = [
  ['coordinatedContextPrepare', 30, 900_000],
  ['coordinatedContextConfirm', 120, 60_000],
  ['coordinatedOperationPrepare', 120, 60_000],
  ['coordinatedOperationConfirm', 120, 60_000],
  ['registration', 20, 900_000],
  ['login', 50, 900_000],
  ['googleAuthentication', 50, 900_000],
  ['forgotPassword', 15, 900_000],
  ['resetPassword', 20, 900_000],
  ['resendVerification', 15, 900_000],
  ['verifyEmail', 30, 900_000],
  ['refreshToken', 120, 60_000],
  ['logout', 120, 60_000],
    ['ownAccount', 120, 60_000],
    ['usernameAvailability', 30, 60_000],
] as const;

const individualCases = [
  ['login', 10, 900_000, 'account', 'failedAttempts'],
  ['forgotPassword', 3, 900_000, 'account', 'requests'],
  ['resetPassword', 5, 900_000, 'account', 'requests'],
  ['resendVerification', 3, 900_000, 'account', 'requests'],
  ['verifyEmail', 10, 900_000, 'account', 'requests'],
  ['refreshToken', 30, 60_000, 'session', 'requests'],
] as const;

describe('Authentication rate limit policies', () => {
  describe('Approved IP policies', () => {
    it.each(ipCases)(
      '%s has the approved limit and window',
      (operation, limit, ttl) => {
        expect(AUTH_IP_RATE_LIMITS[operation]).toEqual({
          limit,
          ttl,
          blockDuration: 0,
        });
      },
    );
  });

  describe('Approved individual policies', () => {
    it.each(individualCases)(
      '%s has the approved individual policy',
      (operation, limit, ttl, scope, count) => {
        expect(
          AUTH_INDIVIDUAL_RATE_LIMITS[operation],
        ).toEqual({
          limit,
          ttl,
          scope,
          count,
        });
      },
    );
  });

  describe('Policy lookup', () => {
    it.each(ipCases)(
      'returns the exact policy for %s',
      (operation) => {
        expect(
          getAuthIpRateLimit(operation),
        ).toBe(
          AUTH_IP_RATE_LIMITS[operation],
        );
      },
    );

    it.each([
      '',
      'unknown',
      'LOGIN',
      ' login ',
      'constructor',
      '__proto__',
      'toString',
      null,
      undefined,
      123,
    ])(
      'rejects invalid operation %s',
      (operation) => {
        expect(() =>
          getAuthIpRateLimit(
            operation as AuthRateLimitOperation,
          ),
        ).toThrow(
          'Invalid authentication rate limit operation.',
        );
      },
    );
  });

  describe('Policy immutability', () => {
    it('freezes the IP policy collection', () => {
      expect(
        Object.isFrozen(AUTH_IP_RATE_LIMITS),
      ).toBe(true);

      expect(
        Reflect.set(
          AUTH_IP_RATE_LIMITS,
          'login',
          {},
        ),
      ).toBe(false);
    });

    it('freezes the individual policy collection', () => {
      expect(
        Object.isFrozen(AUTH_INDIVIDUAL_RATE_LIMITS),
      ).toBe(true);

      expect(
        Reflect.set(
          AUTH_INDIVIDUAL_RATE_LIMITS,
          'login',
          {},
        ),
      ).toBe(false);
    });

    it('freezes the time window collection', () => {
      expect(
        Object.isFrozen(AUTH_RATE_LIMIT_WINDOW),
      ).toBe(true);
    });

    it.each(ipCases)(
      'freezes the %s IP policy',
      (operation) => {
        const policy =
          AUTH_IP_RATE_LIMITS[operation];

        expect(Object.isFrozen(policy)).toBe(true);

        expect(
          Reflect.set(policy, 'limit', 999999),
        ).toBe(false);

        expect(
          Reflect.set(policy, 'ttl', 1),
        ).toBe(false);

        expect(
          Reflect.set(policy, 'blockDuration', 1),
        ).toBe(false);
      },
    );

    it.each(individualCases)(
      'freezes the %s individual policy',
      (operation) => {
        const policy =
          AUTH_INDIVIDUAL_RATE_LIMITS[operation];

        expect(Object.isFrozen(policy)).toBe(true);

        expect(
          Reflect.set(policy, 'limit', 999999),
        ).toBe(false);

        expect(
          Reflect.set(policy, 'ttl', 1),
        ).toBe(false);
      },
    );

    it('contains exactly fifteen IP policies', () => {
      expect(
        Object.keys(AUTH_IP_RATE_LIMITS).sort(),
      ).toEqual(
        ipCases.map(([operation]) => operation).sort(),
      );
    });

    it('contains exactly six individual policies', () => {
      expect(
        Object.keys(
          AUTH_INDIVIDUAL_RATE_LIMITS,
        ).sort(),
      ).toEqual(
        individualCases
          .map(([operation]) => operation)
          .sort(),
      );
    });
  });

  describe('Shared policy constants', () => {
    it('defines one minute in milliseconds', () => {
      expect(
        AUTH_RATE_LIMIT_WINDOW.ONE_MINUTE_MS,
      ).toBe(60_000);
    });

    it('defines fifteen minutes in milliseconds', () => {
      expect(
        AUTH_RATE_LIMIT_WINDOW.FIFTEEN_MINUTES_MS,
      ).toBe(900_000);
    });

    it('defines the approved email cooldown', () => {
      expect(
        AUTH_EMAIL_COOLDOWN_MS,
      ).toBe(60_000);
    });

    it('defines a generic rate limit message', () => {
      expect(
        AUTH_RATE_LIMIT_MESSAGE,
      ).toBe(
        'Too many requests. Please try again later.',
      );
    });
  });
});
