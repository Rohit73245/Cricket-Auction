import {
  BadRequestException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  PrismaService,
} from '../../prisma.service.js';

import {
  ThrottlerStorageService,
} from '@nestjs/throttler';

import {
  AccountEmailRateLimitService,
} from '../rate-limit/account-email-rate-limit.service.js';

import {
  EmailVerificationConsumptionService,
} from './email-verification-consumption.service.js';

import {
  OneTimeTokenService,
} from './one-time-token.service.js';

const USER_ID =
  'abcdef12-1111-4111-8111-111111111111';

const PURPOSE = 'EMAIL_VERIFICATION' as const;

function fixture() {
  const tokens = new OneTimeTokenService();

  const generated = tokens.generate(PURPOSE);

  const storage = new ThrottlerStorageService();

  const limiter = new AccountEmailRateLimitService(
    storage,
  );

  const assertAllowed = vi.spyOn(
    limiter,
    'assertAllowed',
  );

  const candidate = {
    userId: USER_ID,
    purpose: PURPOSE,
  };

  const token = {
    id: 'abcdef12-2222-4222-8222-222222222222',
    userId: USER_ID,
    purpose: PURPOSE,
    createdAt: new Date(Date.now() - 1000),
    expiresAt: new Date(Date.now() + 60000),
    usedAt: null as Date | null,
  };

  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue([
      { id: USER_ID },
    ]),
    authToken: {
      findUnique: vi.fn().mockResolvedValueOnce(
        candidate,
      ).mockResolvedValue(token),
      updateMany: vi.fn().mockResolvedValue({
        count: 1,
      }),
    },
    user: {
      findUnique: vi.fn().mockResolvedValue({
        id: USER_ID,
        emailVerifiedAt: null,
      }),
      updateMany: vi.fn().mockResolvedValue({
        count: 1,
      }),
    },
  };

  const transaction = vi.fn(
    async (
      callback: (client: typeof tx) => Promise<unknown>,
    ) => callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  const service =
    new EmailVerificationConsumptionService(
      prisma,
      tokens,
      limiter,
    );

  return {
    service,
    generated,
    storage,
    limiter,
    assertAllowed,
    candidate,
    token,
    tx,
    transaction,
  };
}

describe('Email verification account-limit integration', () => {
  it('counts known tokens before successful consumption', async () => {
    const f = fixture();

    try {
      await expect(
        f.service.consume(f.generated.token),
      ).resolves.toEqual({ verified: true });

      expect(
        f.assertAllowed,
      ).toHaveBeenCalledExactlyOnceWith(
        'verifyEmail',
        USER_ID,
      );

      expect(
        f.assertAllowed.mock.invocationCallOrder[0],
      ).toBeLessThan(
        f.tx.authToken.updateMany.mock
          .invocationCallOrder[0],
      );
    } finally {
      f.storage.onApplicationShutdown();
    }
  });

  it('does not count malformed tokens', async () => {
    const f = fixture();

    try {
      await expect(
        f.service.consume('invalid-token'),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(f.assertAllowed).not.toHaveBeenCalled();
      expect(f.transaction).not.toHaveBeenCalled();
    } finally {
      f.storage.onApplicationShutdown();
    }
  });

  it.each([
    null,
    {
      userId: USER_ID,
      purpose: 'PASSWORD_RESET',
    },
  ])('does not count unrelated token candidates %#', async (candidate) => {
    const f = fixture();

    try {
      f.tx.authToken.findUnique.mockReset();
      f.tx.authToken.findUnique.mockResolvedValue(
        candidate,
      );

      await expect(
        f.service.consume(f.generated.token),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(f.assertAllowed).not.toHaveBeenCalled();
      expect(
        f.tx.authToken.updateMany,
      ).not.toHaveBeenCalled();
    } finally {
      f.storage.onApplicationShutdown();
    }
  });

  it.each([
    'expired',
    'consumed',
    'verified-account',
  ])('counts known invalid tokens: %s', async (state) => {
    const f = fixture();

    try {
      if (state === 'expired') {
        f.token.createdAt =
          new Date(Date.now() - 10000);

        f.token.expiresAt =
          new Date(Date.now() - 1000);
      }

      if (state === 'consumed') {
        f.token.usedAt = new Date();
      }

      if (state === 'verified-account') {
        f.tx.user.findUnique.mockResolvedValue({
          id: USER_ID,
          emailVerifiedAt: new Date(),
        });
      }

      await expect(
        f.service.consume(f.generated.token),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(
        f.assertAllowed,
      ).toHaveBeenCalledExactlyOnceWith(
        'verifyEmail',
        USER_ID,
      );

      expect(
        f.tx.authToken.updateMany,
      ).not.toHaveBeenCalled();

      expect(
        f.tx.user.updateMany,
      ).not.toHaveBeenCalled();
    } finally {
      f.storage.onApplicationShutdown();
    }
  });

  it('returns 429 without acquiring the user lock or mutating data', async () => {
    const f = fixture();

    try {
      for (let i = 0; i < 10; i++) {
        await f.limiter.assertAllowed(
          'verifyEmail',
          USER_ID,
        );
      }

      const error = await f.service.consume(
        f.generated.token,
      ).catch((reason: unknown) => reason);

      expect(error).toBeInstanceOf(HttpException);

      expect(
        (error as HttpException).getStatus(),
      ).toBe(429);

      expect(f.tx.$queryRaw).not.toHaveBeenCalled();

      expect(
        f.tx.authToken.updateMany,
      ).not.toHaveBeenCalled();

      expect(
        f.tx.user.updateMany,
      ).not.toHaveBeenCalled();
    } finally {
      f.storage.onApplicationShutdown();
    }
  });

  it('sanitizes storage failures without consuming the token', async () => {
    const f = fixture();

    try {
      vi.spyOn(
        f.storage,
        'increment',
      ).mockRejectedValue(
        new Error('PRIVATE_STORAGE_FAILURE'),
      );

      const error = await f.service.consume(
        f.generated.token,
      ).catch((reason: unknown) => reason);

      expect(error).toBeInstanceOf(
        ServiceUnavailableException,
      );

      expect((error as Error).message).toBe(
        'Authentication temporarily unavailable. Please try again.',
      );

      expect(f.tx.$queryRaw).not.toHaveBeenCalled();

      expect(
        f.tx.authToken.updateMany,
      ).not.toHaveBeenCalled();

      expect(
        f.tx.user.updateMany,
      ).not.toHaveBeenCalled();
    } finally {
      f.storage.onApplicationShutdown();
    }
  });

  it('enforces ten known-token attempts across repeated consumption requests', async () => {
    const f = fixture();

    try {
      f.tx.authToken.findUnique.mockReset();

      f.tx.authToken.findUnique.mockResolvedValue({
        ...f.token,
        usedAt: new Date(),
      });

      for (let i = 0; i < 10; i++) {
        await expect(
          f.service.consume(f.generated.token),
        ).rejects.toBeInstanceOf(
          BadRequestException,
        );
      }

      const error = await f.service.consume(
        f.generated.token,
      ).catch((reason: unknown) => reason);

      expect(error).toBeInstanceOf(HttpException);

      expect(
        (error as HttpException).getStatus(),
      ).toBe(429);

      expect(f.assertAllowed).toHaveBeenCalledTimes(11);

      expect(
        f.tx.authToken.updateMany,
      ).not.toHaveBeenCalled();

      expect(
        f.tx.user.updateMany,
      ).not.toHaveBeenCalled();
    } finally {
      f.storage.onApplicationShutdown();
    }
  });
});
