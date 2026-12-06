import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ThrottlerStorageService,
} from '@nestjs/throttler';

import {
  AUTH_IP_RATE_LIMITS,
} from './auth-rate-limit.policy.js';

import {
  AUTH_THROTTLER_NAME,
} from './auth-rate-limit.config.js';

const START_TIME = Date.parse(
  '2026-01-01T10:00:00.000Z',
);

const SECOND = 1_000;
const MINUTE = 60_000;

const APPROVED_POLICIES = [
  ['registration', 20, 900_000],
  ['login', 50, 900_000],
  ['googleAuthentication', 50, 900_000],
  ['forgotPassword', 15, 900_000],
  ['resetPassword', 20, 900_000],
  ['resendVerification', 15, 900_000],
  ['verifyEmail', 30, 900_000],
  ['refreshToken', 120, 60_000],
] as const;

describe('Authentication rate limit storage', () => {
  let storage: ThrottlerStorageService;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START_TIME);

    storage = new ThrottlerStorageService();
  });

  afterEach(() => {
    try {
      storage.onApplicationShutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  function hit(
    key: string,
    ttl = MINUTE,
    limit = 3,
    name = AUTH_THROTTLER_NAME,
  ) {
    return storage.increment(
      key,
      ttl,
      limit,
      0,
      name,
    );
  }

  async function fill(
    key: string,
    count: number,
    ttl = MINUTE,
    limit = 3,
  ) {
    for (let index = 0; index < count; index++) {
      const result = await hit(
        key,
        ttl,
        limit,
      );

      expect(result.isBlocked).toBe(false);
      expect(result.totalHits).toBe(index + 1);
    }
  }

  describe('Approved operation policies', () => {
    it.each(APPROVED_POLICIES)(
      '%s enforces its exact approved allowance',
      async (operation, limit, ttl) => {
        const policy = AUTH_IP_RATE_LIMITS[operation];

        expect(policy).toEqual({
          limit,
          ttl,
          blockDuration: 0,
        });

        await fill(operation, limit, ttl, limit);

        const blocked = await hit(
          operation,
          ttl,
          limit,
        );

        expect(blocked.isBlocked).toBe(true);
        expect(blocked.timeToBlockExpire).toBe(
          ttl / SECOND,
        );
      },
    );

    it.each(APPROVED_POLICIES)(
      '%s releases allowance at its exact expiry boundary',
      async (operation, limit, ttl) => {
        await fill(operation, limit, ttl, limit);

        await vi.advanceTimersByTimeAsync(ttl - 1);

        const before = await hit(
          operation,
          ttl,
          limit,
        );

        expect(before.isBlocked).toBe(true);
        expect(before.timeToBlockExpire).toBe(1);

        await vi.advanceTimersByTimeAsync(1);

        const after = await hit(
          operation,
          ttl,
          limit,
        );

        expect(after.isBlocked).toBe(false);
        expect(after.totalHits).toBe(1);
        expect(after.timeToBlockExpire).toBe(0);
      },
    );
  });

  describe('Rejected request behaviour', () => {
    it('does not count rejected requests as accepted hits', async () => {
      await fill('client', 3);

      for (let index = 0; index < 100; index++) {
        const result = await hit('client');

        expect(result.isBlocked).toBe(true);
        expect(result.timeToBlockExpire).toBe(60);
      }

      expect(
        storage.storage
          .get('client')
          ?.totalHits.get(AUTH_THROTTLER_NAME),
      ).toBe(3);
    });

    it('does not extend expiry after repeated rejected requests', async () => {
      await fill('client', 3);

      for (let elapsed = 1; elapsed < 60; elapsed++) {
        await vi.advanceTimersByTimeAsync(SECOND);

        const result = await hit('client');

        expect(result.isBlocked).toBe(true);
        expect(result.timeToBlockExpire).toBe(
          60 - elapsed,
        );
      }

      await vi.advanceTimersByTimeAsync(SECOND);

      const result = await hit('client');

      expect(result.isBlocked).toBe(false);
      expect(result.totalHits).toBe(1);
    });

    it('rounds fractional remaining seconds upward', async () => {
      await fill('client', 3);

      await vi.advanceTimersByTimeAsync(59_001);

      const result = await hit('client');

      expect(result.isBlocked).toBe(true);
      expect(result.timeToBlockExpire).toBe(1);
    });

    it('does not create an additional blocking period', async () => {
      await fill('client', 3);

      const blocked = await hit('client');

      expect(blocked.isBlocked).toBe(true);

      expect(
        storage.storage.get('client')?.blockExpiresAt,
      ).toBe(0);

      await vi.advanceTimersByTimeAsync(MINUTE);

      const recovered = await hit('client');

      expect(recovered.isBlocked).toBe(false);
    });
  });

  describe('Rolling window behaviour', () => {
    it('releases staggered request slots individually', async () => {
      await hit('client');

      await vi.advanceTimersByTimeAsync(10 * SECOND);
      await hit('client');

      await vi.advanceTimersByTimeAsync(10 * SECOND);
      await hit('client');

      const blocked = await hit('client');

      expect(blocked.isBlocked).toBe(true);
      expect(blocked.timeToBlockExpire).toBe(40);

      await vi.advanceTimersByTimeAsync(40 * SECOND);

      const first = await hit('client');

      expect(first.isBlocked).toBe(false);
      expect(first.totalHits).toBe(3);

      const blockedAgain = await hit('client');

      expect(blockedAgain.isBlocked).toBe(true);
      expect(blockedAgain.timeToBlockExpire).toBe(10);

      await vi.advanceTimersByTimeAsync(10 * SECOND);

      const second = await hit('client');

      expect(second.isBlocked).toBe(false);
      expect(second.totalHits).toBe(3);

      await vi.advanceTimersByTimeAsync(10 * SECOND);

      const third = await hit('client');

      expect(third.isBlocked).toBe(false);
      expect(third.totalHits).toBe(3);
    });

    it('does not reset all counters when only the oldest hit expires', async () => {
      await hit('client');

      await vi.advanceTimersByTimeAsync(30 * SECOND);

      await hit('client');
      await hit('client');

      await vi.advanceTimersByTimeAsync(30 * SECOND);

      expect(
        (await hit('client')).isBlocked,
      ).toBe(false);

      const blocked = await hit('client');

      expect(blocked.isBlocked).toBe(true);
      expect(blocked.timeToBlockExpire).toBe(30);
    });

    it('restores the full allowance after all previous hits expire', async () => {
      await fill('client', 3);

      await vi.advanceTimersByTimeAsync(2 * MINUTE);

      await fill('client', 3);

      expect(
        (await hit('client')).isBlocked,
      ).toBe(true);
    });

    it('supports repeated restriction and recovery cycles', async () => {
      for (let cycle = 0; cycle < 5; cycle++) {
        await fill('client', 3);

        expect(
          (await hit('client')).isBlocked,
        ).toBe(true);

        await vi.advanceTimersByTimeAsync(MINUTE);
      }

      const result = await hit('client');

      expect(result.isBlocked).toBe(false);
      expect(result.totalHits).toBe(1);
    });
  });

  describe('Storage key isolation', () => {
    it('maintains independent client counters', async () => {
      await fill('client-a', 3);

      expect(
        (await hit('client-a')).isBlocked,
      ).toBe(true);

      const other = await hit('client-b');

      expect(other.isBlocked).toBe(false);
      expect(other.totalHits).toBe(1);
    });

    it('maintains independent endpoint counters', async () => {
      await fill('client-a:registration', 3);

      expect(
        (await hit('client-a:registration')).isBlocked,
      ).toBe(true);

      const login = await hit('client-a:login');

      expect(login.isBlocked).toBe(false);
      expect(login.totalHits).toBe(1);
    });

    it('maintains independent expiry timestamps', async () => {
      await fill('client-a', 3);

      await vi.advanceTimersByTimeAsync(30 * SECOND);

      await fill('client-b', 3);

      await vi.advanceTimersByTimeAsync(30 * SECOND);

      expect(
        (await hit('client-a')).isBlocked,
      ).toBe(false);

      const other = await hit('client-b');

      expect(other.isBlocked).toBe(true);
      expect(other.timeToBlockExpire).toBe(30);
    });

    it('isolates one-minute and fifteen-minute windows', async () => {
      await fill('refresh', 3, MINUTE);
      await fill('login', 3, 15 * MINUTE);

      await vi.advanceTimersByTimeAsync(MINUTE);

      expect(
        (await hit('refresh', MINUTE)).isBlocked,
      ).toBe(false);

      const login = await hit(
        'login',
        15 * MINUTE,
      );

      expect(login.isBlocked).toBe(true);
      expect(login.timeToBlockExpire).toBe(840);
    });
  });

  describe('Storage cleanup and lifecycle', () => {
    it('evicts expired idle records automatically', async () => {
      await hit('expired');

      expect(
        storage.storage.has('expired'),
      ).toBe(true);

      await vi.advanceTimersByTimeAsync(MINUTE);

      expect(
        storage.storage.has('expired'),
      ).toBe(false);
    });

    it('preserves records containing unexpired hits', async () => {
      await hit('active');

      await vi.advanceTimersByTimeAsync(30 * SECOND);

      await hit('active');

      await vi.advanceTimersByTimeAsync(30 * SECOND);

      expect(
        storage.storage.has('active'),
      ).toBe(true);

      const result = await hit('active');

      expect(result.totalHits).toBe(2);
      expect(result.isBlocked).toBe(false);
    });

    it('eventually evicts expired staggered records', async () => {
      await hit('staggered');

      await vi.advanceTimersByTimeAsync(30 * SECOND);

      await hit('staggered');

      await vi.advanceTimersByTimeAsync(90 * SECOND);

      expect(
        storage.storage.has('staggered'),
      ).toBe(false);
    });

    it('clears records and sweep timers on shutdown', async () => {
      await hit('client-a');
      await hit('client-b');

      expect(storage.storage.size).toBe(2);
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      storage.onApplicationShutdown();

      expect(storage.storage.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('supports repeated shutdown cleanup safely', async () => {
      await hit('client');

      storage.onApplicationShutdown();
      storage.onApplicationShutdown();

      expect(storage.storage.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('starts with empty counters in a new storage instance', async () => {
      await fill('client', 3);

      const replacement = new ThrottlerStorageService();

      try {
        const result = await replacement.increment(
          'client',
          MINUTE,
          3,
          0,
          AUTH_THROTTLER_NAME,
        );

        expect(result.isBlocked).toBe(false);
        expect(result.totalHits).toBe(1);
      } finally {
        replacement.onApplicationShutdown();
      }
    });
  });
});
