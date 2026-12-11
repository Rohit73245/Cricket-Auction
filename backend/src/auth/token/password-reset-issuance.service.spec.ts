import 'reflect-metadata';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../../prisma.service.js';
import type { AuthConfig } from '../../config/auth.config.js';

import {
  OneTimeTokenService,
} from './one-time-token.service.js';

import {
  PasswordResetIssuanceService,
} from './password-reset-issuance.service.js';

const USER_ID = '12345678-1234-4234-8234-123456789abc';
const EMAIL = 'reset@example.invalid';
const NOW = new Date('2026-12-10T12:00:00.000Z');
const PURPOSE = 'PASSWORD_RESET';

describe('PasswordResetIssuanceService', () => {
  function fixture(ttl = 900) {
    const account = {
      id: USER_ID,
      email: EMAIL,
      passwordHash: 'synthetic-existing-password-hash',
    };

    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([{ id: USER_ID }]),
      user: {
        findUnique: vi.fn().mockResolvedValue(account),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
      authToken: {
        findFirst: vi.fn().mockResolvedValue(null),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn().mockResolvedValue({ id: USER_ID }),
      },
      authSession: {
        updateMany: vi.fn(),
        deleteMany: vi.fn(),
      },
      authRefreshTokenHistory: {
        deleteMany: vi.fn(),
        updateMany: vi.fn(),
      },
    };

    const transaction = vi.fn(
      async (callback: (value: typeof tx) => Promise<unknown>) =>
        callback(tx),
    );

    const prisma = {
      $transaction: transaction,
    } as unknown as PrismaService;

    const tokens = new OneTimeTokenService();

    const generate = vi.spyOn(tokens, 'generate');

    const config = {
      passwordResetTtlSeconds: ttl,
    } as AuthConfig;

    const service = new PasswordResetIssuanceService(
      prisma,
      tokens,
      config,
    );

    return {
      service,
      tx,
      transaction,
      account,
      tokens,
      generate,
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('issues a purpose-separated token with exact expiry', async () => {
    const f = fixture();
    const result = await f.service.issue(USER_ID);

    expect(result.kind).toBe('ISSUED');

    if (result.kind !== 'ISSUED') {
      throw new Error('Expected issuance');
    }

    expect(result.userId).toBe(USER_ID);
    expect(result.email).toBe(EMAIL);
    expect(result.expiresAt).toBe(
      new Date(NOW.getTime() + 900000).toISOString(),
    );

    expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Object.isFrozen(result)).toBe(true);
    expect(f.generate).toHaveBeenCalledWith(PURPOSE);

    const stored = f.tx.authToken.create.mock.calls[0][0];

    expect(stored).toEqual({
      data: {
        userId: USER_ID,
        purpose: PURPOSE,
        tokenHash: f.tokens.hashPresentedToken(
          PURPOSE,
          result.token,
        ),
        createdAt: NOW,
        expiresAt: new Date(NOW.getTime() + 900000),
      },
      select: { id: true },
    });

    expect(JSON.stringify(stored)).not.toContain(result.token);

    expect(stored.data.tokenHash).not.toBe(
      f.tokens.hashPresentedToken(
        'EMAIL_VERIFICATION',
        result.token,
      ),
    );
  });

  it('invalidates only unused password reset tokens', async () => {
    const f = fixture();

    await f.service.issue(USER_ID);

    expect(f.tx.authToken.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        userId: USER_ID,
        purpose: PURPOSE,
        usedAt: null,
      },
      data: { usedAt: NOW },
    });

    expect(
      f.tx.authToken.updateMany.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.tx.authToken.create.mock.invocationCallOrder[0],
    );
  });

  it('locks the user before reading or changing token records', async () => {
    const f = fixture();

    await f.service.issue(USER_ID);

    expect(f.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(f.tx.$queryRaw).toHaveBeenCalledTimes(1);

    expect(
      f.tx.$executeRaw.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.tx.$queryRaw.mock.invocationCallOrder[0],
    );

    expect(
      f.tx.$queryRaw.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.tx.user.findUnique.mock.invocationCallOrder[0],
    );

    expect(f.transaction).toHaveBeenCalledTimes(1);
  });

  it('normalizes uppercase UUIDs', async () => {
    const f = fixture();

    await f.service.issue(USER_ID.toUpperCase());

    expect(f.tx.user.findUnique).toHaveBeenCalledWith({
      where: { id: USER_ID },
      select: {
        id: true,
        email: true,
        passwordHash: true,
      },
    });
  });

  it.each([
    null,
    undefined,
    '',
    'invalid',
    123,
    {},
    [],
    USER_ID + ' ',
  ])('rejects invalid user IDs without a transaction', async value => {
    const f = fixture();

    await expect(f.service.issue(value))
      .rejects.toMatchObject({ status: 503 });

    expect(f.transaction).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
  });

  it.each([
    0,
    -1,
    901,
    86400,
    1.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ])('rejects invalid reset TTL %s', async ttl => {
    const f = fixture(ttl);

    await expect(f.service.issue(USER_ID))
      .rejects.toMatchObject({ status: 503 });

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it.each([60, 300, 899, 900])(
    'honors configured TTL of %s seconds',
    async ttl => {
      const f = fixture(ttl);
      const result = await f.service.issue(USER_ID);

      expect(result).toMatchObject({
        kind: 'ISSUED',
        expiresAt: new Date(
          NOW.getTime() + ttl * 1000,
        ).toISOString(),
      });
    },
  );

  it('does not issue when the user lock finds no account', async () => {
    const f = fixture();

    f.tx.$queryRaw.mockResolvedValue([]);

    expect(await f.service.issue(USER_ID))
      .toEqual({ kind: 'NOT_ELIGIBLE' });

    expect(f.tx.user.findUnique).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
    expect(f.tx.authToken.create).not.toHaveBeenCalled();
  });

  it('does not issue for a missing account', async () => {
    const f = fixture();

    f.tx.user.findUnique.mockResolvedValue(null);

    expect(await f.service.issue(USER_ID))
      .toEqual({ kind: 'NOT_ELIGIBLE' });

    expect(f.tx.authToken.findFirst).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
  });

  it('does not issue for a Google-only account', async () => {
    const f = fixture();

    f.tx.user.findUnique.mockResolvedValue({
      ...f.account,
      passwordHash: null,
    });

    expect(await f.service.issue(USER_ID))
      .toEqual({ kind: 'NOT_ELIGIBLE' });

    expect(f.tx.authToken.findFirst).not.toHaveBeenCalled();
    expect(f.tx.authToken.updateMany).not.toHaveBeenCalled();
    expect(f.tx.authToken.create).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
  });

  it('rejects a mismatched database account identity', async () => {
    const f = fixture();

    f.tx.user.findUnique.mockResolvedValue({
      ...f.account,
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    });

    await expect(f.service.issue(USER_ID))
      .rejects.toMatchObject({ status: 503 });

    expect(f.generate).not.toHaveBeenCalled();
  });

  it.each(['', null, 123])(
    'rejects an invalid stored email',
    async email => {
      const f = fixture();

      f.tx.user.findUnique.mockResolvedValue({
        ...f.account,
        email,
      });

      await expect(f.service.issue(USER_ID))
        .rejects.toMatchObject({ status: 503 });

      expect(f.generate).not.toHaveBeenCalled();
    },
  );

  it.each([-1000, 0, 1000, 30000, 59999])(
    'enforces cooldown at elapsed time %s ms',
    async elapsed => {
      const f = fixture();

      f.tx.authToken.findFirst.mockResolvedValue({
        createdAt: new Date(NOW.getTime() - elapsed),
      });

      const result = await f.service.issue(USER_ID);

      expect(result).toEqual({ kind: 'COOLDOWN' });
      expect(Object.isFrozen(result)).toBe(true);

      expect(f.tx.authToken.findFirst).toHaveBeenCalledWith({
        where: {
          userId: USER_ID,
          purpose: PURPOSE,
        },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });

      expect(f.generate).not.toHaveBeenCalled();
      expect(f.tx.authToken.updateMany).not.toHaveBeenCalled();
      expect(f.tx.authToken.create).not.toHaveBeenCalled();
    },
  );

  it.each([60000, 60001, 900000])(
    'allows issuance after %s ms',
    async elapsed => {
      const f = fixture();

      f.tx.authToken.findFirst.mockResolvedValue({
        createdAt: new Date(NOW.getTime() - elapsed),
      });

      expect(await f.service.issue(USER_ID))
        .toMatchObject({ kind: 'ISSUED' });
    },
  );

  it('rejects an invalid previous-token timestamp', async () => {
    const f = fixture();

    f.tx.authToken.findFirst.mockResolvedValue({
      createdAt: new Date(NaN),
    });

    await expect(f.service.issue(USER_ID))
      .rejects.toMatchObject({ status: 503 });

    expect(f.generate).not.toHaveBeenCalled();
  });

  it('preserves passwords, sessions and refresh history', async () => {
    const f = fixture();

    await f.service.issue(USER_ID);

    expect(f.tx.user.update).not.toHaveBeenCalled();
    expect(f.tx.user.updateMany).not.toHaveBeenCalled();
    expect(f.tx.authSession.updateMany).not.toHaveBeenCalled();
    expect(f.tx.authSession.deleteMany).not.toHaveBeenCalled();

    expect(
      f.tx.authRefreshTokenHistory.deleteMany,
    ).not.toHaveBeenCalled();

    expect(
      f.tx.authRefreshTokenHistory.updateMany,
    ).not.toHaveBeenCalled();
  });

  it.each([
    'configure',
    'lock',
    'account',
    'lookup',
    'invalidate',
    'insert',
    'transaction',
  ])('sanitizes %s failures', async stage => {
    const f = fixture();

    const failure = new Error('synthetic-sensitive-detail');

    const mocks = {
      configure: f.tx.$executeRaw,
      lock: f.tx.$queryRaw,
      account: f.tx.user.findUnique,
      lookup: f.tx.authToken.findFirst,
      invalidate: f.tx.authToken.updateMany,
      insert: f.tx.authToken.create,
      transaction: f.transaction,
    };

    mocks[stage as keyof typeof mocks]
      .mockRejectedValueOnce(failure);

    await expect(f.service.issue(USER_ID))
      .rejects.toMatchObject({
        status: 503,
        message: 'Authentication temporarily unavailable. Please try again.',
      });
  });

  it('does not invalidate tokens if generation fails', async () => {
    const f = fixture();

    f.generate.mockImplementationOnce(() => {
      throw new Error('synthetic-generation-failure');
    });

    await expect(f.service.issue(USER_ID))
      .rejects.toMatchObject({ status: 503 });

    expect(f.tx.authToken.updateMany).not.toHaveBeenCalled();
    expect(f.tx.authToken.create).not.toHaveBeenCalled();
  });

  it('does not insert when invalidation fails', async () => {
    const f = fixture();

    f.tx.authToken.updateMany.mockRejectedValueOnce(
      new Error('synthetic-invalidation-failure'),
    );

    await expect(f.service.issue(USER_ID))
      .rejects.toMatchObject({ status: 503 });

    expect(f.tx.authToken.create).not.toHaveBeenCalled();
  });

  it('does not return plaintext when transaction commit fails', async () => {
    const f = fixture();

    f.transaction.mockImplementationOnce(async callback => {
      await callback(f.tx);
      throw new Error('synthetic-commit-failure');
    });

    await expect(f.service.issue(USER_ID))
      .rejects.toMatchObject({ status: 503 });

    expect(f.tx.authToken.create).toHaveBeenCalledTimes(1);
  });
});
