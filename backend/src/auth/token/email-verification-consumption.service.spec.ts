import type {
  AccountEmailRateLimitService,
} from '../rate-limit/account-email-rate-limit.service.js';

import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../../prisma.service.js';

import {
  configureSessionTransaction,
  lockSessionUser,
  SESSION_TRANSACTION_OPTIONS,
} from '../session/session-transaction.policy.js';

import {
  OneTimeTokenService,
} from './one-time-token.service.js';

import {
  EmailVerificationConsumptionService,
} from './email-verification-consumption.service.js';

vi.mock(
  '../session/session-transaction.policy.js',
  async (importOriginal) => {
    const actual = await importOriginal<
      typeof import('../session/session-transaction.policy.js')
    >();

    return {
      ...actual,
      configureSessionTransaction: vi.fn(),
      lockSessionUser: vi.fn(),
    };
  },
);

const USER_ID =
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const OTHER_USER =
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const TOKEN_ID =
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const PURPOSE = 'EMAIL_VERIFICATION';

const NOW = new Date('2026-12-10T12:00:00.000Z');

const TOKEN = Buffer.alloc(32, 31).toString('base64url');

const HASH = 'a'.repeat(64);

const INVALID =
  'Invalid or expired authentication token.';

const UNAVAILABLE =
  'Authentication temporarily unavailable. Please try again.';

describe('EmailVerificationConsumptionService', () => {
  const tx = {
    authToken: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
  };

  const prisma = {
    $transaction: vi.fn(),
  };

  const tokens = {
    hashPresentedToken: vi.fn(),
  };

  let service: EmailVerificationConsumptionService;

  function tokenRecord(
    overrides: Record<string, unknown> = {},
  ) {
    return {
      id: TOKEN_ID,
      userId: USER_ID,
      purpose: PURPOSE,
      usedAt: null,
      createdAt: new Date(NOW.getTime() - 60000),
      expiresAt: new Date(NOW.getTime() + 60000),
      ...overrides,
    };
  }

  function setToken(
    overrides: Record<string, unknown>,
  ) {
    tx.authToken.findUnique
      .mockReset()
      .mockResolvedValueOnce({
        userId: USER_ID,
        purpose: PURPOSE,
      })
      .mockResolvedValueOnce(tokenRecord(overrides));
  }

  function expectNoMutation() {
    expect(tx.authToken.updateMany)
      .not.toHaveBeenCalled();

    expect(tx.user.updateMany)
      .not.toHaveBeenCalled();
  }

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);

    tokens.hashPresentedToken.mockReturnValue(HASH);

    vi.mocked(configureSessionTransaction)
      .mockResolvedValue(undefined);

    vi.mocked(lockSessionUser).mockResolvedValue(
      true as unknown as Awaited<
        ReturnType<typeof lockSessionUser>
      >,
    );

    setToken({});

    tx.user.findUnique.mockResolvedValue({
      id: USER_ID,
      emailVerifiedAt: null,
    });

    tx.authToken.updateMany.mockResolvedValue({
      count: 1,
    });

    tx.user.updateMany.mockResolvedValue({
      count: 1,
    });

    prisma.$transaction.mockImplementation(
      async (callback: (client: typeof tx) => unknown) =>
        await callback(tx),
    );

    const accountRateLimit = {
      assertAllowed: vi.fn().mockResolvedValue(undefined),
    } as unknown as AccountEmailRateLimitService;

    service = new EmailVerificationConsumptionService(
      prisma as unknown as PrismaService,
      tokens as unknown as OneTimeTokenService,
      accountRateLimit,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('returns only the approved verification result', async () => {
    const result = await service.consume(TOKEN);

    expect(result).toEqual({ verified: true });
    expect(Object.isFrozen(result)).toBe(true);

    expect(Object.keys(result)).toEqual(['verified']);
  });

  it('hashes the token using email verification purpose', async () => {
    await service.consume(TOKEN);

    expect(tokens.hashPresentedToken)
      .toHaveBeenCalledExactlyOnceWith(PURPOSE, TOKEN);

    expect(prisma.$transaction)
      .toHaveBeenCalledExactlyOnceWith(
        expect.any(Function),
        SESSION_TRANSACTION_OPTIONS,
      );
  });

  it('uses only the token hash for database lookup', async () => {
    await service.consume(TOKEN);

    expect(tx.authToken.findUnique)
      .toHaveBeenNthCalledWith(1, {
        where: { tokenHash: HASH },
        select: {
          userId: true,
          purpose: true,
        },
      });

    expect(tx.authToken.findUnique)
      .toHaveBeenNthCalledWith(2, {
        where: { tokenHash: HASH },
        select: {
          id: true,
          userId: true,
          purpose: true,
          expiresAt: true,
          usedAt: true,
          createdAt: true,
        },
      });

    expect(JSON.stringify(
      tx.authToken.findUnique.mock.calls,
    )).not.toContain(TOKEN);
  });

  it('revalidates token state after acquiring the user lock', async () => {
    await service.consume(TOKEN);

    const order = [
      vi.mocked(configureSessionTransaction)
        .mock.invocationCallOrder[0]!,
      tx.authToken.findUnique.mock.invocationCallOrder[0]!,
      vi.mocked(lockSessionUser)
        .mock.invocationCallOrder[0]!,
      tx.authToken.findUnique.mock.invocationCallOrder[1]!,
      tx.user.findUnique.mock.invocationCallOrder[0]!,
      tx.authToken.updateMany.mock.invocationCallOrder[0]!,
      tx.user.updateMany.mock.invocationCallOrder[0]!,
      tx.authToken.updateMany.mock.invocationCallOrder[1]!,
    ];

    expect(order).toEqual(
      [...order].sort((a, b) => a - b),
    );

    expect(new Set(order).size).toBe(order.length);
  });

  it('consumes only the exact eligible token', async () => {
    await service.consume(TOKEN);

    expect(tx.authToken.updateMany)
      .toHaveBeenNthCalledWith(1, {
        where: {
          id: TOKEN_ID,
          userId: USER_ID,
          purpose: PURPOSE,
          tokenHash: HASH,
          usedAt: null,
          expiresAt: { gt: NOW },
          createdAt: { lte: NOW },
        },
        data: { usedAt: NOW },
      });
  });

  it('updates only the intended account verification field', async () => {
    await service.consume(TOKEN);

    expect(tx.user.updateMany)
      .toHaveBeenCalledExactlyOnceWith({
        where: {
          id: USER_ID,
          emailVerifiedAt: null,
        },
        data: {
          emailVerifiedAt: NOW,
        },
      });
  });

  it('invalidates only remaining email verification tokens', async () => {
    await service.consume(TOKEN);

    expect(tx.authToken.updateMany)
      .toHaveBeenNthCalledWith(2, {
        where: {
          userId: USER_ID,
          purpose: PURPOSE,
          usedAt: null,
        },
        data: { usedAt: NOW },
      });
  });

  it.each([
    null,
    undefined,
    '',
    123,
    {},
    [],
    'invalid-token',
  ])('rejects malformed token %# before database access', async (value) => {
    tokens.hashPresentedToken.mockImplementationOnce(() => {
      throw new BadRequestException('PRIVATE_TOKEN_ERROR');
    });

    await expect(service.consume(value))
      .rejects.toThrow(INVALID);

    expect(prisma.$transaction).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it('sanitizes unexpected hashing failures', async () => {
    tokens.hashPresentedToken.mockImplementationOnce(() => {
      throw new Error('PRIVATE_HASH_FAILURE');
    });

    await expect(service.consume(TOKEN))
      .rejects.toThrow(UNAVAILABLE);

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects unknown tokens without locking a user', async () => {
    tx.authToken.findUnique
      .mockReset()
      .mockResolvedValueOnce(null);

    await expect(service.consume(TOKEN))
      .rejects.toThrow(INVALID);

    expect(lockSessionUser).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it('rejects password reset tokens', async () => {
    tx.authToken.findUnique
      .mockReset()
      .mockResolvedValueOnce({
        userId: USER_ID,
        purpose: 'PASSWORD_RESET',
      });

    await expect(service.consume(TOKEN))
      .rejects.toThrow(INVALID);

    expect(lockSessionUser).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it('rejects invalid persisted user identifiers', async () => {
    tx.authToken.findUnique
      .mockReset()
      .mockResolvedValueOnce({
        userId: 'invalid-user',
        purpose: PURPOSE,
      });

    await expect(service.consume(TOKEN))
      .rejects.toThrow(UNAVAILABLE);

    expect(lockSessionUser).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it('rejects a missing user during locking', async () => {
    vi.mocked(lockSessionUser).mockResolvedValueOnce(
      false as unknown as Awaited<
        ReturnType<typeof lockSessionUser>
      >,
    );

    await expect(service.consume(TOKEN))
      .rejects.toThrow(INVALID);

    expect(tx.authToken.findUnique)
      .toHaveBeenCalledTimes(1);

    expectNoMutation();
  });

  it('rejects a token removed before locked revalidation', async () => {
    tx.authToken.findUnique
      .mockReset()
      .mockResolvedValueOnce({
        userId: USER_ID,
        purpose: PURPOSE,
      })
      .mockResolvedValueOnce(null);

    await expect(service.consume(TOKEN))
      .rejects.toThrow(INVALID);

    expectNoMutation();
  });

  it.each([
    { userId: OTHER_USER },
    { purpose: 'PASSWORD_RESET' },
    { usedAt: NOW },
    { usedAt: new Date(NOW.getTime() - 1000) },
  ])('rejects ineligible locked token %#', async (overrides) => {
    setToken(overrides);

    await expect(service.consume(TOKEN))
      .rejects.toThrow(INVALID);

    expect(tx.user.findUnique).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it('rejects a missing account', async () => {
    tx.user.findUnique.mockResolvedValueOnce(null);

    await expect(service.consume(TOKEN))
      .rejects.toThrow(INVALID);

    expectNoMutation();
  });

  it('rejects an already verified account', async () => {
    tx.user.findUnique.mockResolvedValueOnce({
      id: USER_ID,
      emailVerifiedAt: NOW,
    });

    await expect(service.consume(TOKEN))
      .rejects.toThrow(INVALID);

    expectNoMutation();
  });

  it('rejects inconsistent account identity', async () => {
    tx.user.findUnique.mockResolvedValueOnce({
      id: OTHER_USER,
      emailVerifiedAt: null,
    });

    await expect(service.consume(TOKEN))
      .rejects.toThrow(UNAVAILABLE);

    expectNoMutation();
  });

  it.each([-60000, -1, 0])(
    'rejects expiry offset %i ms',
    async (offset) => {
      setToken({
        createdAt: new Date(NOW.getTime() - 120000),
        expiresAt: new Date(NOW.getTime() + offset),
      });

      await expect(service.consume(TOKEN))
        .rejects.toThrow(INVALID);

      expectNoMutation();
    },
  );

  it.each([1, 1000, 60000])(
    'accepts unexpired token at offset %i ms',
    async (offset) => {
      setToken({
        expiresAt: new Date(NOW.getTime() + offset),
      });

      expect(await service.consume(TOKEN))
        .toEqual({ verified: true });
    },
  );

  it('accepts creation timestamp equal to current time', async () => {
    setToken({ createdAt: NOW });

    expect(await service.consume(TOKEN))
      .toEqual({ verified: true });
  });

  it('rejects tokens created in the future', async () => {
    setToken({
      createdAt: new Date(NOW.getTime() + 1),
    });

    await expect(service.consume(TOKEN))
      .rejects.toThrow(INVALID);

    expectNoMutation();
  });

  it.each([
    { createdAt: new Date(NaN) },
    { expiresAt: new Date(NaN) },
    { createdAt: NOW, expiresAt: NOW },
    {
      createdAt: NOW,
      expiresAt: new Date(NOW.getTime() - 1),
    },
  ])('rejects inconsistent token timestamps %#', async (overrides) => {
    setToken(overrides);

    await expect(service.consume(TOKEN))
      .rejects.toThrow(UNAVAILABLE);

    expectNoMutation();
  });

  it('sanitizes transaction initialization failure', async () => {
    vi.mocked(configureSessionTransaction)
      .mockRejectedValueOnce(
        new Error('PRIVATE_TRANSACTION_ERROR'),
      );

    await expect(service.consume(TOKEN))
      .rejects.toThrow(UNAVAILABLE);

    expect(tx.authToken.findUnique)
      .not.toHaveBeenCalled();

    expectNoMutation();
  });

  it('sanitizes initial token lookup failure', async () => {
    tx.authToken.findUnique
      .mockReset()
      .mockRejectedValueOnce(
        new Error('PRIVATE_LOOKUP_ERROR'),
      );

    await expect(service.consume(TOKEN))
      .rejects.toThrow(UNAVAILABLE);

    expectNoMutation();
  });

  it('sanitizes user lock failure', async () => {
    vi.mocked(lockSessionUser)
      .mockRejectedValueOnce(
        new Error('PRIVATE_LOCK_ERROR'),
      );

    await expect(service.consume(TOKEN))
      .rejects.toThrow(UNAVAILABLE);

    expectNoMutation();
  });

  it('sanitizes locked token lookup failure', async () => {
    tx.authToken.findUnique
      .mockReset()
      .mockResolvedValueOnce({
        userId: USER_ID,
        purpose: PURPOSE,
      })
      .mockRejectedValueOnce(
        new Error('PRIVATE_REVALIDATION_ERROR'),
      );

    await expect(service.consume(TOKEN))
      .rejects.toThrow(UNAVAILABLE);

    expectNoMutation();
  });

  it('sanitizes account lookup failure', async () => {
    tx.user.findUnique.mockRejectedValueOnce(
      new Error('PRIVATE_ACCOUNT_ERROR'),
    );

    await expect(service.consume(TOKEN))
      .rejects.toThrow(UNAVAILABLE);

    expectNoMutation();
  });

  it.each([0, 2])(
    'rejects unexpected consumed row count %i',
    async (count) => {
      tx.authToken.updateMany.mockResolvedValueOnce({
        count,
      });

      await expect(service.consume(TOKEN))
        .rejects.toThrow(UNAVAILABLE);

      expect(tx.user.updateMany)
        .not.toHaveBeenCalled();

      expect(tx.authToken.updateMany)
        .toHaveBeenCalledTimes(1);
    },
  );

  it('stops when token consumption fails', async () => {
    tx.authToken.updateMany.mockRejectedValueOnce(
      new Error('PRIVATE_CONSUMPTION_ERROR'),
    );

    await expect(service.consume(TOKEN))
      .rejects.toThrow(UNAVAILABLE);

    expect(tx.user.updateMany)
      .not.toHaveBeenCalled();
  });

  it.each([0, 2])(
    'rejects unexpected verified account count %i',
    async (count) => {
      tx.user.updateMany.mockResolvedValueOnce({
        count,
      });

      await expect(service.consume(TOKEN))
        .rejects.toThrow(UNAVAILABLE);

      expect(tx.authToken.updateMany)
        .toHaveBeenCalledTimes(1);
    },
  );

  it('stops when account verification fails', async () => {
    tx.user.updateMany.mockRejectedValueOnce(
      new Error('PRIVATE_VERIFICATION_ERROR'),
    );

    await expect(service.consume(TOKEN))
      .rejects.toThrow(UNAVAILABLE);

    expect(tx.authToken.updateMany)
      .toHaveBeenCalledTimes(1);
  });

  it('rejects failure invalidating remaining tokens', async () => {
    tx.authToken.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(
        new Error('PRIVATE_INVALIDATION_ERROR'),
      );

    await expect(service.consume(TOKEN))
      .rejects.toThrow(UNAVAILABLE);

    expect(tx.user.updateMany)
      .toHaveBeenCalledOnce();
  });

  it('does not report success when commit fails', async () => {
    prisma.$transaction.mockImplementationOnce(
      async (callback: (client: typeof tx) => unknown) => {
        await callback(tx);

        throw new Error('PRIVATE_COMMIT_ERROR');
      },
    );

    await expect(service.consume(TOKEN))
      .rejects.toThrow(UNAVAILABLE);
  });

  it('rejects unexpected transaction outcomes', async () => {
    prisma.$transaction.mockResolvedValueOnce(
      'UNEXPECTED_OUTCOME',
    );

    await expect(service.consume(TOKEN))
      .rejects.toThrow(ServiceUnavailableException);
  });

  it('maps invalid transaction outcomes to bad request', async () => {
    prisma.$transaction.mockResolvedValueOnce('INVALID');

    await expect(service.consume(TOKEN))
      .rejects.toThrow(BadRequestException);
  });

  it('waits for commit before reporting verification success', async () => {
    let commit!: () => void;
    let reached!: () => void;

    const gate = new Promise<void>((resolve) => {
      commit = resolve;
    });

    const ready = new Promise<void>((resolve) => {
      reached = resolve;
    });

    prisma.$transaction.mockImplementationOnce(
      async (callback: (client: typeof tx) => unknown) => {
        const result = await callback(tx);

        reached();

        await gate;

        return result;
      },
    );

    let returned = false;

    const pending = service.consume(TOKEN).then((result) => {
      returned = true;
      return result;
    });

    await ready;

    try {
      expect(returned).toBe(false);
    } finally {
      commit();
    }

    expect(await pending)
      .toEqual({ verified: true });
  });

  it('rejects replay when locked token state is already used', async () => {
    expect(await service.consume(TOKEN))
      .toEqual({ verified: true });

    tx.authToken.updateMany.mockClear();
    tx.user.updateMany.mockClear();

    setToken({ usedAt: NOW });

    await expect(service.consume(TOKEN))
      .rejects.toThrow(INVALID);

    expectNoMutation();
  });
});
