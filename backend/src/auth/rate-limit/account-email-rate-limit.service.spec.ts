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
  AccountEmailRateLimitService,
  type AccountEmailRateLimitOperation,
} from './account-email-rate-limit.service.js';

const USER_A =
  'abcdef12-1111-4111-8111-111111111111';

const USER_B =
  'abcdef12-2222-4222-8222-222222222222';

const UNAVAILABLE =
  'Authentication temporarily unavailable. Please try again.';

const POLICIES = [
  [
    'verifyEmail',
    10,
    'auth-email-verify-account',
  ],
  [
    'resendVerification',
    3,
    'auth-email-resend-account',
  ],
] as const;

function fixture() {
  const increment = vi.fn().mockResolvedValue({
    totalHits: 1,
    isBlocked: false,
    timeToExpire: 900,
    timeToBlockExpire: 0,
  });

  const storage: ThrottlerStorage = { increment };

  return {
    increment,
    service: new AccountEmailRateLimitService(storage),
  };
}

async function expectBlocked(
  pending: Promise<void>,
) {
  const error = await pending.catch(
    (reason: unknown) => reason,
  );

  expect(error).toBeInstanceOf(HttpException);

  expect(
    (error as HttpException).getStatus(),
  ).toBe(429);
}

describe('AccountEmailRateLimitService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each(POLICIES)(
    '%s uses the exact approved storage policy',
    async (operation, limit, namespace) => {
      const { service, increment } = fixture();

      await expect(
        service.assertAllowed(operation, USER_A),
      ).resolves.toBeUndefined();

      expect(increment).toHaveBeenCalledExactlyOnceWith(
        `${namespace}:${USER_A}`,
        900000,
        limit,
        0,
        namespace,
      );
    },
  );

  it.each(POLICIES)(
    '%s normalizes equivalent UUID casing',
    async (operation, _limit, namespace) => {
      const { service, increment } = fixture();

      await service.assertAllowed(
        operation,
        USER_A.toUpperCase(),
      );

      expect(increment.mock.calls[0][0]).toBe(
        `${namespace}:${USER_A}`,
      );
    },
  );

  it.each([
    undefined,
    null,
    '',
    'invalid',
    123,
    {},
    [],
    USER_A + ' ',
    ' ' + USER_A,
    'someone@example.com',
    'abcdef12-1111-1111-8111-111111111111',
  ])('rejects invalid account identifiers %#', async (id) => {
    const { service, increment } = fixture();

    await expect(
      service.assertAllowed('verifyEmail', id),
    ).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(increment).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    '',
    'login',
    'refreshToken',
    'forgotPassword',
    'constructor',
    '__proto__',
    {},
    123,
  ])('rejects unsupported operations %#', async (operation) => {
    const { service, increment } = fixture();

    await expect(
      service.assertAllowed(
        operation as AccountEmailRateLimitOperation,
        USER_A,
      ),
    ).rejects.toThrow(UNAVAILABLE);

    expect(increment).not.toHaveBeenCalled();
  });

  it.each(POLICIES)(
    '%s accepts every permitted request count',
    async (operation, limit) => {
      const { service, increment } = fixture();

      for (let count = 1; count <= limit; count++) {
        increment.mockResolvedValue({
          totalHits: count,
          isBlocked: false,
        });

        await expect(
          service.assertAllowed(operation, USER_A),
        ).resolves.toBeUndefined();
      }
    },
  );

  it.each(POLICIES)(
    '%s rejects requests above the allowance',
    async (operation, limit) => {
      const { service, increment } = fixture();

      increment.mockResolvedValue({
        totalHits: limit + 1,
        isBlocked: true,
      });

      await expectBlocked(
        service.assertAllowed(operation, USER_A),
      );
    },
  );

  it.each(POLICIES)(
    '%s sanitizes storage exceptions',
    async (operation) => {
      const { service, increment } = fixture();

      increment.mockRejectedValue(
        new Error('PRIVATE_STORAGE_FAILURE'),
      );

      await expect(
        service.assertAllowed(operation, USER_A),
      ).rejects.toThrow(UNAVAILABLE);
    },
  );

  it('does not expose exceptions originating in storage', async () => {
    const { service, increment } = fixture();

    increment.mockRejectedValue(
      new HttpException('PRIVATE_STORAGE_ERROR', 429),
    );

    const error = await service
      .assertAllowed('verifyEmail', USER_A)
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect((error as HttpException).getStatus()).toBe(503);

    expect((error as Error).message).toBe(UNAVAILABLE);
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
    { totalHits: 10, isBlocked: true },
    { totalHits: 11, isBlocked: false },
  ])('rejects malformed storage results %#', async (result) => {
    const { service, increment } = fixture();

    increment.mockResolvedValue(result);

    await expect(
      service.assertAllowed('verifyEmail', USER_A),
    ).rejects.toThrow(UNAVAILABLE);
  });

  describe('actual throttler storage', () => {
    it.each(POLICIES)(
      '%s enforces the exact allowance',
      async (operation, limit) => {
        const storage = new ThrottlerStorageService();

        const service =
          new AccountEmailRateLimitService(storage);

        try {
          for (let i = 0; i < limit; i++) {
            await service.assertAllowed(
              operation,
              USER_A,
            );
          }

          for (let i = 0; i < 5; i++) {
            await expectBlocked(
              service.assertAllowed(operation, USER_A),
            );
          }

          await expect(
            service.assertAllowed(operation, USER_B),
          ).resolves.toBeUndefined();
        } finally {
          storage.onApplicationShutdown();
        }
      },
    );

    it.each(POLICIES)(
      '%s enforces concurrent request boundaries',
      async (operation, limit) => {
        const storage = new ThrottlerStorageService();

        const service =
          new AccountEmailRateLimitService(storage);

        try {
          const results = await Promise.allSettled(
            Array.from(
              { length: 25 },
              () => service.assertAllowed(
                operation,
                USER_A,
              ),
            ),
          );

          expect(
            results.filter(
              (result) => result.status === 'fulfilled',
            ),
          ).toHaveLength(limit);

          const rejected = results.filter(
            (result) => result.status === 'rejected',
          );

          expect(rejected).toHaveLength(25 - limit);

          for (const result of rejected) {
            expect(result.reason).toBeInstanceOf(
              HttpException,
            );

            expect(result.reason.getStatus()).toBe(429);
          }
        } finally {
          storage.onApplicationShutdown();
        }
      },
    );

    it.each(POLICIES)(
      '%s recovers at the exact expiration boundary',
      async (operation, limit) => {
        vi.useFakeTimers();

        vi.setSystemTime(
          new Date('2026-12-10T00:00:00Z'),
        );

        const storage = new ThrottlerStorageService();

        const service =
          new AccountEmailRateLimitService(storage);

        try {
          for (let i = 0; i < limit; i++) {
            await service.assertAllowed(
              operation,
              USER_A,
            );
          }

          vi.advanceTimersByTime(899999);

          await expectBlocked(
            service.assertAllowed(operation, USER_A),
          );

          vi.advanceTimersByTime(1);

          await expect(
            service.assertAllowed(operation, USER_A),
          ).resolves.toBeUndefined();
        } finally {
          storage.onApplicationShutdown();
        }
      },
    );

    it('isolates verification and resend counters', async () => {
      const storage = new ThrottlerStorageService();

      const service =
        new AccountEmailRateLimitService(storage);

      try {
        for (let i = 0; i < 3; i++) {
          await service.assertAllowed(
            'resendVerification',
            USER_A,
          );
        }

        await expectBlocked(
          service.assertAllowed(
            'resendVerification',
            USER_A,
          ),
        );

        for (let i = 0; i < 10; i++) {
          await service.assertAllowed(
            'verifyEmail',
            USER_A,
          );
        }

        await expectBlocked(
          service.assertAllowed('verifyEmail', USER_A),
        );

        await expect(
          service.assertAllowed('verifyEmail', USER_B),
        ).resolves.toBeUndefined();

        await expect(
          service.assertAllowed(
            'resendVerification',
            USER_B,
          ),
        ).resolves.toBeUndefined();

        expect(storage.storage.size).toBe(4);
      } finally {
        storage.onApplicationShutdown();
      }
    });

    it('shares counters across service instances', async () => {
      const storage = new ThrottlerStorageService();

      const first =
        new AccountEmailRateLimitService(storage);

      const second =
        new AccountEmailRateLimitService(storage);

      try {
        await first.assertAllowed(
          'resendVerification',
          USER_A,
        );

        await second.assertAllowed(
          'resendVerification',
          USER_A,
        );

        await first.assertAllowed(
          'resendVerification',
          USER_A,
        );

        await expectBlocked(
          second.assertAllowed(
            'resendVerification',
            USER_A,
          ),
        );
      } finally {
        storage.onApplicationShutdown();
      }
    });

    it('does not extend the window after rejected requests', async () => {
      vi.useFakeTimers();

      vi.setSystemTime(
        new Date('2026-12-10T00:00:00Z'),
      );

      const storage = new ThrottlerStorageService();

      const service =
        new AccountEmailRateLimitService(storage);

      try {
        for (let i = 0; i < 3; i++) {
          await service.assertAllowed(
            'resendVerification',
            USER_A,
          );
        }

        for (let i = 0; i < 14; i++) {
          vi.advanceTimersByTime(60000);

          await expectBlocked(
            service.assertAllowed(
              'resendVerification',
              USER_A,
            ),
          );
        }

        vi.advanceTimersByTime(60000);

        await expect(
          service.assertAllowed(
            'resendVerification',
            USER_A,
          ),
        ).resolves.toBeUndefined();
      } finally {
        storage.onApplicationShutdown();
      }
    });

    it('clears account counters on storage shutdown', async () => {
      const storage = new ThrottlerStorageService();

      const service =
        new AccountEmailRateLimitService(storage);

      try {
        await service.assertAllowed(
          'verifyEmail',
          USER_A,
        );

        await service.assertAllowed(
          'resendVerification',
          USER_B,
        );

        expect(storage.storage.size).toBe(2);
      } finally {
        storage.onApplicationShutdown();
      }

      expect(storage.storage.size).toBe(0);
    });
  });
});
