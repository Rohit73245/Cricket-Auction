import {
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  ThrottlerStorageService,
} from '@nestjs/throttler';

import type {
  ThrottlerStorage,
} from '@nestjs/throttler';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  SessionRefreshRateLimitService,
} from './session-refresh-rate-limit.service.js';

const SESSION_A =
  'abcdef12-1111-4111-8111-111111111111';

const SESSION_B =
  'abcdef12-2222-4222-8222-222222222222';

const UNAVAILABLE =
  'Authentication temporarily unavailable. Please try again.';

function fixture() {
  const increment = vi.fn();

  increment.mockResolvedValue({
    totalHits: 1,
    isBlocked: false,
    timeToExpire: 60,
    timeToBlockExpire: 0,
  });

  const storage: ThrottlerStorage = { increment };

  return {
    increment,
    service: new SessionRefreshRateLimitService(storage),
  };
}

describe('SessionRefreshRateLimitService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('uses the expected storage namespace and policy', async () => {
    const { service, increment } = fixture();

    await expect(
      service.assertAllowed(SESSION_A),
    ).resolves.toBeUndefined();

    expect(increment).toHaveBeenCalledExactlyOnceWith(
      `auth-refresh-session:${SESSION_A}`,
      60000,
      30,
      0,
      'auth-refresh-session',
    );
  });

  it('normalizes equivalent UUID casing', async () => {
    const { service, increment } = fixture();

    await service.assertAllowed(SESSION_A.toUpperCase());

    expect(increment.mock.calls[0][0]).toBe(
      `auth-refresh-session:${SESSION_A}`,
    );
  });

  it.each([
    undefined,
    null,
    '',
    'invalid',
    123,
    {},
    [],
    SESSION_A + ' ',
    ' ' + SESSION_A,
    'abcdef12-1111-1111-8111-111111111111',
  ])('rejects invalid session identifiers: %j', async (id) => {
    const { service, increment } = fixture();

    await expect(
      service.assertAllowed(id),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(increment).not.toHaveBeenCalled();
  });

  it.each([1, 15, 29, 30])(
    'allows a valid request count of %i',
    async (totalHits) => {
      const { service, increment } = fixture();

      increment.mockResolvedValue({
        totalHits,
        isBlocked: false,
      });

      await expect(
        service.assertAllowed(SESSION_A),
      ).resolves.toBeUndefined();
    },
  );

  it('returns HTTP 429 when the allowance is exhausted', async () => {
    const { service, increment } = fixture();

    increment.mockResolvedValue({
      totalHits: 31,
      isBlocked: true,
    });

    const error = await service.assertAllowed(SESSION_A)
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(429);
  });

  it('sanitizes storage failures', async () => {
    const { service, increment } = fixture();

    increment.mockRejectedValue(
      new Error('Synthetic confidential storage failure'),
    );

    await expect(
      service.assertAllowed(SESSION_A),
    ).rejects.toThrow(UNAVAILABLE);
  });

  it.each([
    null,
    undefined,
    {},
    { totalHits: 0, isBlocked: false },
    { totalHits: -1, isBlocked: false },
    { totalHits: 1.5, isBlocked: false },
    { totalHits: NaN, isBlocked: false },
    { totalHits: Infinity, isBlocked: false },
    { totalHits: '1', isBlocked: false },
    { totalHits: 1, isBlocked: 'false' },
    { totalHits: 30, isBlocked: true },
    { totalHits: 31, isBlocked: false },
  ])('rejects invalid storage results: %j', async (result) => {
    const { service, increment } = fixture();

    increment.mockResolvedValue(result);

    await expect(
      service.assertAllowed(SESSION_A),
    ).rejects.toThrow(UNAVAILABLE);
  });

  describe('actual throttler storage', () => {
    it('allows 30 requests and rejects subsequent requests', async () => {
      const storage = new ThrottlerStorageService();
      const service = new SessionRefreshRateLimitService(storage);

      try {
        for (let i = 0; i < 30; i++) {
          await service.assertAllowed(SESSION_A);
        }

        for (let i = 0; i < 5; i++) {
          const error = await service.assertAllowed(SESSION_A)
            .catch((reason: unknown) => reason);

          expect(error).toBeInstanceOf(HttpException);
          expect((error as HttpException).getStatus()).toBe(429);
        }

        await expect(
          service.assertAllowed(SESSION_B),
        ).resolves.toBeUndefined();
      } finally {
        storage.onApplicationShutdown();
      }
    });

    it('enforces the limit across concurrent requests', async () => {
      const storage = new ThrottlerStorageService();
      const service = new SessionRefreshRateLimitService(storage);

      try {
        const results = await Promise.allSettled(
          Array.from(
            { length: 50 },
            () => service.assertAllowed(SESSION_A),
          ),
        );

        expect(
          results.filter((result) => result.status === 'fulfilled'),
        ).toHaveLength(30);

        const rejected = results.filter(
          (result) => result.status === 'rejected',
        );

        expect(rejected).toHaveLength(20);

        for (const result of rejected) {
          expect(result.reason).toBeInstanceOf(HttpException);
          expect(result.reason.getStatus()).toBe(429);
        }
      } finally {
        storage.onApplicationShutdown();
      }
    });

    it('restores allowance after the rolling window expires', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-10T00:00:00Z'));

      const storage = new ThrottlerStorageService();
      const service = new SessionRefreshRateLimitService(storage);

      try {
        for (let i = 0; i < 30; i++) {
          await service.assertAllowed(SESSION_A);
        }

        vi.advanceTimersByTime(59999);

        const error = await service.assertAllowed(SESSION_A)
          .catch((reason: unknown) => reason);

        expect(error).toBeInstanceOf(HttpException);
        expect((error as HttpException).getStatus()).toBe(429);

        vi.advanceTimersByTime(1);

        await expect(
          service.assertAllowed(SESSION_A),
        ).resolves.toBeUndefined();
      } finally {
        storage.onApplicationShutdown();
      }
    });

    it('does not retain storage records after shutdown', async () => {
      const storage = new ThrottlerStorageService();
      const service = new SessionRefreshRateLimitService(storage);

      try {
        await service.assertAllowed(SESSION_A);
        await service.assertAllowed(SESSION_B);

        expect(storage.storage.size).toBe(2);
      } finally {
        storage.onApplicationShutdown();
      }

      expect(storage.storage.size).toBe(0);
    });
  });
});
