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
  AuthRateLimit,
} from './auth-rate-limit.decorator.js';

import {
  AuthRateLimitGuard,
} from './auth-rate-limit.guard.js';

import type {
  AuthRateLimitOperation,
} from './auth-rate-limit.policy.js';

const cases = [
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
] as const;

function applyToMethod(
  decorator: MethodDecorator,
) {
  class TestController {
    endpoint() {
      return true;
    }

    unprotected() {
      return true;
    }
  }

  const descriptor =
    Object.getOwnPropertyDescriptor(
      TestController.prototype,
      'endpoint',
    )!;

  decorator(
    TestController.prototype,
    'endpoint',
    descriptor,
  );

  return TestController;
}

describe('Authentication rate limit decorator', () => {
  it.each(cases)(
    'applies the approved %s endpoint policy',
    (operation, limit, ttl) => {
      const Actual = applyToMethod(
        AuthRateLimit(operation),
      );

      const Expected = applyToMethod(
        Throttle({
          default: {
            limit,
            ttl,
            blockDuration: 0,
          },
        }),
      );

      const actual = Actual.prototype.endpoint;
      const expected = Expected.prototype.endpoint;

      const keys =
        Reflect.getOwnMetadataKeys(expected);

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

      expect(
        Reflect.getOwnMetadata(
          GUARDS_METADATA,
          actual,
        ),
      ).toEqual([AuthRateLimitGuard]);

      expect(new Actual().endpoint()).toBe(true);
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
    'rejects invalid decorator operation %s',
    (operation) => {
      expect(() =>
        AuthRateLimit(
          operation as AuthRateLimitOperation,
        ),
      ).toThrow(
        'Invalid authentication rate limit operation.',
      );
    },
  );

  it('does not affect unprotected endpoints or the controller', () => {
    const Controller = applyToMethod(
      AuthRateLimit('login'),
    );

    expect(
      Reflect.getOwnMetadataKeys(
        Controller.prototype.unprotected,
      ),
    ).toEqual([]);

    expect(
      Reflect.getOwnMetadata(
        GUARDS_METADATA,
        Controller,
      ),
    ).toBeUndefined();

    expect(
      new Controller().unprotected(),
    ).toBe(true);
  });
});
