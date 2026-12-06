import 'reflect-metadata';

import {
  BadRequestException,
} from '@nestjs/common';

import { Reflector } from '@nestjs/core';

import {
  ThrottlerStorageService,
} from '@nestjs/throttler';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import {
  AuthRateLimitGuard,
} from './auth-rate-limit.guard.js';

import {
  createAuthRateLimitOptions,
} from './auth-rate-limit.config.js';

import {
  getAuthIpRateLimit,
} from './auth-rate-limit.policy.js';

class TestableAuthRateLimitGuard
  extends AuthRateLimitGuard {

  track(
    ip: unknown,
    headers: Record<string, unknown> = {},
  ): Promise<string> {
    return this.getTracker({ ip, headers });
  }
}

describe('Authentication IP normalization and isolation', () => {
  let storage: ThrottlerStorageService;
  let guard: TestableAuthRateLimitGuard;

  beforeEach(async () => {
    storage = new ThrottlerStorageService();

    guard = new TestableAuthRateLimitGuard(
      createAuthRateLimitOptions(),
      storage,
      new Reflector(),
    );

    await guard.onModuleInit();
  });

  afterEach(() => {
    storage.onApplicationShutdown();
  });

  describe('Actual guard normalization', () => {
    it.each([
      ['192.0.2.1', '192.0.2.1'],
      ['192.0.2.2', '192.0.2.2'],
      ['::ffff:192.0.2.1', '192.0.2.1'],
      ['::ffff:c000:201', '192.0.2.1'],
      ['::ffff:c000:202', '192.0.2.2'],
      ['::ffff:127.0.0.1', '127.0.0.1'],
      ['::1', '::1'],
      ['0:0:0:0:0:0:0:1', '::1'],
      [
        '2001:db8:1:1::1',
        '2001:db8:1:1::/64',
      ],
      [
        '2001:db8:1:1::2',
        '2001:db8:1:1::/64',
      ],
      [
        '2001:db8:1:1:ffff:ffff:ffff:ffff',
        '2001:db8:1:1::/64',
      ],
      [
        '2001:0db8:0001:0001:0000:0000:0000:0001',
        '2001:db8:1:1::/64',
      ],
      [
        '2001:DB8:1:1::1',
        '2001:db8:1:1::/64',
      ],
      [
        '2001:db8:1:2::1',
        '2001:db8:1:2::/64',
      ],
      ['fe80::1', 'fe80::/64'],
      ['fe80::1%en0', 'fe80::/64'],
    ])(
      'normalizes %s to %s',
      async (ip, expected) => {
        await expect(
          guard.track(ip),
        ).resolves.toBe(expected);
      },
    );
  });

  describe('Equivalent and independent identities', () => {
    it.each([
      [
        '192.0.2.1',
        '::ffff:192.0.2.1',
        true,
      ],
      [
        '192.0.2.1',
        '::ffff:c000:201',
        true,
      ],
      [
        '192.0.2.1',
        '192.0.2.2',
        false,
      ],
      [
        '2001:db8:1:1::1',
        '2001:db8:1:1::2',
        true,
      ],
      [
        '2001:db8:1:1::1',
        '2001:db8:1:2::1',
        false,
      ],
      [
        '2001:db8:1:1::1',
        '2001:0db8:0001:0001:0000:0000:0000:0001',
        true,
      ],
      [
        '2001:DB8:1:1::1',
        '2001:db8:1:1::1',
        true,
      ],
      [
        '::ffff:192.0.2.1',
        '::ffff:192.0.2.2',
        false,
      ],
    ] as const)(
      'compares %s and %s: same identity = %s',
      async (first, second, expected) => {
        const firstTracker =
          await guard.track(first);

        const secondTracker =
          await guard.track(second);

        expect(
          firstTracker === secondTracker,
        ).toBe(expected);
      },
    );
  });

  describe('Client IP validation', () => {
    it.each([
      { ip: undefined },
      { ip: null },
      { ip: [] },
      { ip: {} },
      { ip: 123 },
      { ip: '' },
      { ip: 'not-an-ip' },
      { ip: '192.0.2.999' },
      { ip: ' 192.0.2.1 ' },
      { ip: '2001:db8:::1' },
    ])(
      'rejects invalid IP $ip',
      async ({ ip }) => {
        await expect(
          guard.track(ip),
        ).rejects.toBeInstanceOf(
          BadRequestException,
        );
      },
    );

    it(
      'ignores forwarding headers when resolving its tracker',
      async () => {
        await expect(
          guard.track('192.0.2.1', {
            'x-forwarded-for': '198.51.100.10',
            'x-real-ip': '203.0.113.10',
            forwarded: 'for=203.0.113.20',
          }),
        ).resolves.toBe('192.0.2.1');
      },
    );
  });

  describe('Normalized identities with actual storage', () => {
    const policy =
      getAuthIpRateLimit('registration');

    async function hit(ip: string) {
      const tracker = await guard.track(ip);

      return storage.increment(
        `registration:${tracker}`,
        policy.ttl,
        policy.limit,
        policy.blockDuration,
        'default',
      );
    }

    async function exhaust(ip: string) {
      for (let i = 0; i < policy.limit; i++) {
        const result = await hit(ip);

        expect(result.isBlocked).toBe(false);
      }
    }

    it(
      'shares IPv4 allowance with both mapped IPv6 forms',
      async () => {
        await exhaust('192.0.2.1');

        expect(
          (await hit('::ffff:192.0.2.1'))
            .isBlocked,
        ).toBe(true);

        expect(
          (await hit('::ffff:c000:201'))
            .isBlocked,
        ).toBe(true);
      },
    );

    it(
      'shares allowance within the same IPv6 subnet',
      async () => {
        await exhaust('2001:db8:1:1::1');

        expect(
          (await hit('2001:db8:1:1::2'))
            .isBlocked,
        ).toBe(true);

        expect(
          (
            await hit(
              '2001:db8:1:1:ffff:ffff:ffff:ffff',
            )
          ).isBlocked,
        ).toBe(true);
      },
    );

    it(
      'preserves independent IPv4 client allowances',
      async () => {
        await exhaust('192.0.2.1');

        expect(
          (await hit('192.0.2.1')).isBlocked,
        ).toBe(true);

        const independent =
          await hit('192.0.2.2');

        expect(independent.isBlocked).toBe(false);
        expect(independent.totalHits).toBe(1);
      },
    );

    it(
      'preserves independent IPv6 subnet allowances',
      async () => {
        await exhaust('2001:db8:1:1::1');

        expect(
          (await hit('2001:db8:1:1::2'))
            .isBlocked,
        ).toBe(true);

        const independent =
          await hit('2001:db8:1:2::1');

        expect(independent.isBlocked).toBe(false);
        expect(independent.totalHits).toBe(1);
      },
    );

    it(
      'preserves independent mapped IPv4 allowances',
      async () => {
        await exhaust('::ffff:192.0.2.1');

        expect(
          (await hit('192.0.2.1')).isBlocked,
        ).toBe(true);

        const independent =
          await hit('::ffff:c000:202');

        expect(independent.isBlocked).toBe(false);
        expect(independent.totalHits).toBe(1);
      },
    );
  });
});
