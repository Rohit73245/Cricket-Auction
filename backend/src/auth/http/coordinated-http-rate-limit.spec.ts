import 'reflect-metadata';

import {
  GUARDS_METADATA,
} from '@nestjs/common/constants.js';

import {
  Throttle,
} from '@nestjs/throttler';

import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  CoordinatedHttpContextController,
} from './coordinated-http-context.controller.js';

import {
  AuthOriginGuard,
} from './auth-origin.guard.js';

import {
  AuthRateLimitGuard,
} from '../rate-limit/auth-rate-limit.guard.js';

import {
  AUTH_IP_RATE_LIMITS,
  AUTH_INDIVIDUAL_RATE_LIMITS,
} from '../rate-limit/auth-rate-limit.policy.js';

const cases = [
  [
    'prepareContext',
    'coordinatedContextPrepare',
    30,
    900000,
  ],
  [
    'confirmContext',
    'coordinatedContextConfirm',
    120,
    60000,
  ],
  [
    'prepareOperation',
    'coordinatedOperationPrepare',
    120,
    60000,
  ],
  [
    'confirmOperation',
    'coordinatedOperationConfirm',
    120,
    60000,
  ],
  [
    'preparationStatus',
    'coordinatedOperationConfirm',
    120,
    60000,
  ],
  [
    'cancelPreparationRequest',
    'coordinatedOperationConfirm',
    120,
    60000,
  ],
] as const;

describe('Coordinated HTTP rate-limit protection', () => {
  it.each(cases)(
    '%s uses the approved immutable policy',
    (_method, policy, limit, ttl) => {
      expect(AUTH_IP_RATE_LIMITS[policy]).toEqual({
        limit,
        ttl,
        blockDuration: 0,
      });

      expect(
        Object.isFrozen(AUTH_IP_RATE_LIMITS[policy]),
      ).toBe(true);
    },
  );

  it.each(cases)(
    '%s uses the existing authentication rate-limit guard',
    method => {
      const handler =
        CoordinatedHttpContextController.prototype[method];

      expect(
        Reflect.getOwnMetadata(
          GUARDS_METADATA,
          handler,
        ),
      ).toEqual([AuthRateLimitGuard]);
    },
  );

  it.each(cases)(
    '%s uses the exact approved throttle metadata',
    (method, _policy, limit, ttl) => {
      class Probe {
        endpoint() {}
      }

      const descriptor =
        Object.getOwnPropertyDescriptor(
          Probe.prototype,
          'endpoint',
        )!;

      Throttle({
        default: {
          limit,
          ttl,
          blockDuration: 0,
        },
      })(
        Probe.prototype,
        'endpoint',
        descriptor,
      );

      const expected = Probe.prototype.endpoint;

      const actual =
        CoordinatedHttpContextController.prototype[method];

      const keys = Reflect.getOwnMetadataKeys(expected);

      expect(keys.length).toBeGreaterThan(0);

      for (const key of keys) {
        const actualMetadata = Reflect.getOwnMetadata(key, actual);
const expectedMetadata = Reflect.getOwnMetadata(key, expected);

if (
  typeof actualMetadata === 'function'
  && expectedMetadata === undefined
  && actualMetadata.name === 'generateKey'
) {
  const firstContext = {
    getClass: () => class LegacyController {},
    getHandler: () => function legacyHandler() {},
  };

  const secondContext = {
    getClass: () => class CoordinatedController {},
    getHandler: () => function coordinatedHandler() {},
  };

  const tracker = '192.0.2.10';

  const firstKey = actualMetadata(
    firstContext, tracker, 'default',
  );

  expect(firstKey).toMatch(/^[a-f0-9]{64}$/);

  expect(
    actualMetadata(secondContext, tracker, 'default'),
  ).toBe(firstKey);

  expect(
    actualMetadata(firstContext, tracker, 'default'),
  ).toBe(firstKey);

  expect(
    actualMetadata(firstContext, '192.0.2.11', 'default'),
  ).not.toBe(firstKey);

  expect(
    actualMetadata(firstContext, tracker, 'another-policy'),
  ).not.toBe(firstKey);
} else {
  expect(actualMetadata).toEqual(expectedMetadata);
}
      }
    },
  );

  it('preserves controller-wide trusted-origin protection', () => {
    expect(
      Reflect.getOwnMetadata(
        GUARDS_METADATA,
        CoordinatedHttpContextController,
      ),
    ).toEqual([AuthOriginGuard]);
  });

  it('preserves all existing IP rate-limit policies', () => {
    const previous = {
      registration: [20, 900000],
      login: [50, 900000],
      googleAuthentication: [50, 900000],
      forgotPassword: [15, 900000],
      resetPassword: [20, 900000],
      resendVerification: [15, 900000],
      verifyEmail: [30, 900000],
      refreshToken: [120, 60000],
      logout: [120, 60000],
      ownAccount: [120, 60000],
      usernameAvailability: [30, 60000],
    } as const;

    for (const [name, [limit, ttl]] of Object.entries(previous)) {
      expect(
        AUTH_IP_RATE_LIMITS[
          name as keyof typeof AUTH_IP_RATE_LIMITS
        ],
      ).toEqual({
        limit,
        ttl,
        blockDuration: 0,
      });
    }

    expect(Object.keys(AUTH_IP_RATE_LIMITS))
      .toHaveLength(15);
  });

  it('preserves account and session individual limits', () => {
    expect(AUTH_INDIVIDUAL_RATE_LIMITS).toEqual({
      login: {
        limit: 10,
        ttl: 900000,
        scope: 'account',
        count: 'failedAttempts',
      },
      forgotPassword: {
        limit: 3,
        ttl: 900000,
        scope: 'account',
        count: 'requests',
      },
      resetPassword: {
        limit: 5,
        ttl: 900000,
        scope: 'account',
        count: 'requests',
      },
      resendVerification: {
        limit: 3,
        ttl: 900000,
        scope: 'account',
        count: 'requests',
      },
      verifyEmail: {
        limit: 10,
        ttl: 900000,
        scope: 'account',
        count: 'requests',
      },
      refreshToken: {
        limit: 30,
        ttl: 60000,
        scope: 'session',
        count: 'requests',
      },
    });
  });
});
