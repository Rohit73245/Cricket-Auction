import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  BadRequestException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';

import type {
  PrismaService,
} from '../../prisma.service.js';

import type {
  PasswordHashService,
} from '../password/password-hash.service.js';

import type {
  AccountEmailRateLimitService,
} from '../rate-limit/account-email-rate-limit.service.js';

import {
  isSupportedPasswordHash,
} from '../password/password-hash.policy.js';

import type {
  OneTimeTokenService,
} from './one-time-token.service.js';

import {
  SESSION_TRANSACTION_OPTIONS,
} from '../session/session-transaction.policy.js';

import {
  PasswordResetConsumptionService,
} from './password-reset-consumption.service.js';

const USER_ID = '12345678-1234-4234-8234-123456789abc';
const OTHER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TOKEN_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const TOKEN = 'A'.repeat(43);
const TOKEN_HASH = 'a'.repeat(64);

const PASSWORD = 'SyntheticResetPassword123!';
const OLD_HASH = 'synthetic-old-password-hash';

const NEW_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$' +
  Buffer.alloc(16, 1).toString('base64').replace(/=+$/, '') +
  '$' +
  Buffer.alloc(32, 2).toString('base64').replace(/=+$/, '');

const NOW = new Date('2026-12-11T12:00:00.000Z');

describe('PasswordResetConsumptionService', () => {
  function fixture() {
    const candidate = {
      userId: USER_ID,
      purpose: 'PASSWORD_RESET',
      createdAt: new Date(NOW.getTime() - 60000),
      expiresAt: new Date(NOW.getTime() + 840000),
      usedAt: null,
    };

    const lockedToken = {
      ...candidate,
      id: TOKEN_ID,
    };

    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([
        { id: USER_ID },
      ]),
      authToken: {
        findUnique: vi.fn().mockResolvedValue(lockedToken),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: USER_ID,
          passwordHash: OLD_HASH,
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      authSession: {
        updateMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
    };

    const prisma = {
      authToken: {
        findUnique: vi.fn().mockResolvedValue(candidate),
      },
      $transaction: vi.fn(
        async (
          callback: (client: typeof tx) => Promise<unknown>,
          _options: unknown,
        ) => callback(tx),
      ),
    };

    const tokens = {
      hashPresentedToken: vi.fn().mockReturnValue(TOKEN_HASH),
    };

    const passwords = {
      hashPassword: vi.fn().mockResolvedValue(NEW_HASH),
    };

    const rateLimit = {
      assertAllowed: vi.fn().mockResolvedValue(undefined),
    };

    const service = new PasswordResetConsumptionService(
      prisma as unknown as PrismaService,
      tokens as unknown as OneTimeTokenService,
      passwords as unknown as PasswordHashService,
      rateLimit as unknown as AccountEmailRateLimitService,
    );

    const consume = () => service.consume(
      TOKEN,
      PASSWORD,
      PASSWORD,
    );

    function expectNoWrites() {
      expect(tx.authToken.updateMany).not.toHaveBeenCalled();
      expect(tx.user.updateMany).not.toHaveBeenCalled();
      expect(tx.authSession.updateMany).not.toHaveBeenCalled();
    }

    return {
      service,
      candidate,
      lockedToken,
      prisma,
      tx,
      tokens,
      passwords,
      rateLimit,
      consume,
      expectNoWrites,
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

  it('uses a structurally valid synthetic password hash', () => {
    expect(isSupportedPasswordHash(NEW_HASH)).toBe(true);
  });

  it('returns only the committed reset outcome', async () => {
    const f = fixture();

    const result = await f.consume();

    expect(result).toEqual({ reset: true });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.keys(result)).toEqual(['reset']);
  });

  it('hashes the presented token using PASSWORD_RESET purpose', async () => {
    const f = fixture();

    await f.consume();

    expect(f.tokens.hashPresentedToken)
      .toHaveBeenCalledExactlyOnceWith(
        'PASSWORD_RESET',
        TOKEN,
      );
  });

  it('looks up only the required candidate fields', async () => {
    const f = fixture();

    await f.consume();

    expect(f.prisma.authToken.findUnique)
      .toHaveBeenCalledExactlyOnceWith({
        where: { tokenHash: TOKEN_HASH },
        select: {
          userId: true,
          purpose: true,
          createdAt: true,
          expiresAt: true,
          usedAt: true,
        },
      });
  });

  it('enforces the account reset rate limit', async () => {
    const f = fixture();

    await f.consume();

    expect(f.rateLimit.assertAllowed)
      .toHaveBeenCalledExactlyOnceWith(
        'resetPassword',
        USER_ID,
      );
  });

  it('hashes the password before opening the transaction', async () => {
    const f = fixture();

    await f.consume();

    expect(f.passwords.hashPassword)
      .toHaveBeenCalledExactlyOnceWith(PASSWORD);

    expect(
      f.rateLimit.assertAllowed.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.passwords.hashPassword.mock.invocationCallOrder[0],
    );

    expect(
      f.passwords.hashPassword.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.prisma.$transaction.mock.invocationCallOrder[0],
    );
  });

  it('uses the approved transaction options', async () => {
    const f = fixture();

    await f.consume();

    expect(f.prisma.$transaction)
      .toHaveBeenCalledExactlyOnceWith(
        expect.any(Function),
        SESSION_TRANSACTION_OPTIONS,
      );
  });

  it('configures and locks before revalidating the token', async () => {
    const f = fixture();

    await f.consume();

    expect(
      f.tx.$executeRaw.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.tx.$queryRaw.mock.invocationCallOrder[0],
    );

    expect(
      f.tx.$queryRaw.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.tx.authToken.findUnique.mock.invocationCallOrder[0],
    );
  });

  it('writes only the supported password hash', async () => {
    const f = fixture();

    await f.consume();

    expect(f.tx.user.updateMany)
      .toHaveBeenCalledExactlyOnceWith({
        where: {
          id: USER_ID,
          passwordHash: OLD_HASH,
        },
        data: { passwordHash: NEW_HASH },
      });
  });

  it('revokes existing sessions within the transaction', async () => {
    const f = fixture();

    await f.consume();

    expect(f.tx.authSession.updateMany)
      .toHaveBeenCalledExactlyOnceWith({
        where: {
          userId: USER_ID,
          revokedAt: null,
        },
        data: {
          revokedAt: NOW,
          updatedAt: NOW,
        },
      });
  });

  it.each([
    [null, null],
    [undefined, undefined],
    ['', ''],
    ['short', 'short'],
    [123, 123],
    [{}, {}],
    [PASSWORD, 'DifferentPassword123!'],
    [PASSWORD, undefined],
  ])('rejects invalid password input %#', async (password, confirmation) => {
    const f = fixture();

    await expect(
      f.service.consume(TOKEN, password, confirmation),
    ).rejects.toMatchObject({
      status: 400,
      message: 'Invalid authentication request.',
    });

    expect(f.tokens.hashPresentedToken).not.toHaveBeenCalled();
    expect(f.passwords.hashPassword).not.toHaveBeenCalled();
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
    f.expectNoWrites();
  });

  it('sanitizes malformed token errors', async () => {
    const f = fixture();

    f.tokens.hashPresentedToken.mockImplementationOnce(() => {
      throw new BadRequestException('synthetic-sensitive-detail');
    });

    await expect(f.consume()).rejects.toMatchObject({
      status: 400,
      message: 'Invalid or expired authentication token.',
    });

    expect(f.prisma.authToken.findUnique).not.toHaveBeenCalled();
    expect(f.passwords.hashPassword).not.toHaveBeenCalled();
    f.expectNoWrites();
  });

  it('sanitizes token hashing infrastructure failures', async () => {
    const f = fixture();

    f.tokens.hashPresentedToken.mockImplementationOnce(() => {
      throw new Error('synthetic-sensitive-detail');
    });

    await expect(f.consume()).rejects.toMatchObject({
      status: 503,
      message: 'Authentication temporarily unavailable. Please try again.',
    });

    expect(f.prisma.authToken.findUnique).not.toHaveBeenCalled();
    f.expectNoWrites();
  });

  it('rejects unknown tokens without expensive hashing', async () => {
    const f = fixture();

    f.prisma.authToken.findUnique.mockResolvedValueOnce(null);

    await expect(f.consume()).rejects.toMatchObject({
      status: 400,
    });

    expect(f.rateLimit.assertAllowed).not.toHaveBeenCalled();
    expect(f.passwords.hashPassword).not.toHaveBeenCalled();
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
    f.expectNoWrites();
  });

  it('rejects a token belonging to another purpose', async () => {
    const f = fixture();

    f.prisma.authToken.findUnique.mockResolvedValueOnce({
      ...f.candidate,
      purpose: 'EMAIL_VERIFICATION',
    });

    await expect(f.consume()).rejects.toMatchObject({
      status: 400,
    });

    expect(f.rateLimit.assertAllowed).not.toHaveBeenCalled();
    expect(f.passwords.hashPassword).not.toHaveBeenCalled();
    f.expectNoWrites();
  });

  it.each([
    null,
    undefined,
    '',
    'invalid',
    123,
  ])('rejects corrupt candidate account identifiers %#', async userId => {
    const f = fixture();

    f.prisma.authToken.findUnique.mockResolvedValueOnce({
      ...f.candidate,
      userId,
    });

    await expect(f.consume()).rejects.toMatchObject({
      status: 503,
    });

    expect(f.rateLimit.assertAllowed).not.toHaveBeenCalled();
    expect(f.passwords.hashPassword).not.toHaveBeenCalled();
    f.expectNoWrites();
  });

  it.each([
    { usedAt: NOW },
    { expiresAt: NOW },
    { expiresAt: new Date(NOW.getTime() - 1) },
    { createdAt: new Date(NOW.getTime() + 1) },
  ])('counts but rejects ineligible known tokens %#', async patch => {
    const f = fixture();

    f.prisma.authToken.findUnique.mockResolvedValueOnce({
      ...f.candidate,
      ...patch,
    });

    await expect(f.consume()).rejects.toMatchObject({
      status: 400,
    });

    expect(f.rateLimit.assertAllowed)
      .toHaveBeenCalledExactlyOnceWith(
        'resetPassword',
        USER_ID,
      );

    expect(f.passwords.hashPassword).not.toHaveBeenCalled();
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
    f.expectNoWrites();
  });

  it.each([
    { createdAt: new Date(NaN) },
    { expiresAt: new Date(NaN) },
    { createdAt: null },
    { expiresAt: null },
    { expiresAt: new Date(NOW.getTime() - 60000) },
  ])('rejects corrupt candidate timestamps %#', async patch => {
    const f = fixture();

    f.prisma.authToken.findUnique.mockResolvedValueOnce({
      ...f.candidate,
      ...patch,
    });

    await expect(f.consume()).rejects.toMatchObject({
      status: 503,
    });

    expect(f.passwords.hashPassword).not.toHaveBeenCalled();
    f.expectNoWrites();
  });

  it('rejects account throttling before password hashing', async () => {
    const f = fixture();

    f.rateLimit.assertAllowed.mockRejectedValueOnce(
      new HttpException(
        'synthetic-sensitive-detail',
        HttpStatus.TOO_MANY_REQUESTS,
      ),
    );

    await expect(f.consume()).rejects.toMatchObject({
      status: 429,
      message: 'Too many requests. Please try again later.',
    });

    expect(f.passwords.hashPassword).not.toHaveBeenCalled();
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
    f.expectNoWrites();
  });

  it('fails closed when account rate limiting fails', async () => {
    const f = fixture();

    f.rateLimit.assertAllowed.mockRejectedValueOnce(
      new Error('synthetic-sensitive-detail'),
    );

    await expect(f.consume()).rejects.toMatchObject({
      status: 503,
    });

    expect(f.passwords.hashPassword).not.toHaveBeenCalled();
    f.expectNoWrites();
  });

  it('sanitizes candidate lookup failures', async () => {
    const f = fixture();

    f.prisma.authToken.findUnique.mockRejectedValueOnce(
      new Error('synthetic-sensitive-detail'),
    );

    await expect(f.consume()).rejects.toMatchObject({
      status: 503,
      message: 'Authentication temporarily unavailable. Please try again.',
    });

    expect(f.passwords.hashPassword).not.toHaveBeenCalled();
    f.expectNoWrites();
  });

  it('preserves credentials when password hashing fails', async () => {
    const f = fixture();

    f.passwords.hashPassword.mockRejectedValueOnce(
      new Error('synthetic-sensitive-detail'),
    );

    await expect(f.consume()).rejects.toMatchObject({
      status: 503,
    });

    expect(f.prisma.$transaction).not.toHaveBeenCalled();
    f.expectNoWrites();
  });

  it.each([
    null,
    undefined,
    '',
    'unsupported-hash',
    123,
  ])('rejects unsupported hashing results %#', async hash => {
    const f = fixture();

    f.passwords.hashPassword.mockResolvedValueOnce(hash);

    await expect(f.consume()).rejects.toMatchObject({
      status: 503,
    });

    expect(f.prisma.$transaction).not.toHaveBeenCalled();
    f.expectNoWrites();
  });

  it('rejects a deleted account after hashing', async () => {
    const f = fixture();

    f.tx.$queryRaw.mockResolvedValueOnce([]);

    await expect(f.consume()).rejects.toMatchObject({
      status: 400,
    });

    expect(f.tx.authToken.findUnique).not.toHaveBeenCalled();
    f.expectNoWrites();
  });

  it('rejects a token removed before locked revalidation', async () => {
    const f = fixture();

    f.tx.authToken.findUnique.mockResolvedValueOnce(null);

    await expect(f.consume()).rejects.toMatchObject({
      status: 400,
    });

    f.expectNoWrites();
  });

  it.each([
    { usedAt: NOW },
    { expiresAt: NOW },
    { userId: OTHER_ID },
    { purpose: 'EMAIL_VERIFICATION' },
  ])('rejects concurrent token state changes %#', async patch => {
    const f = fixture();

    f.tx.authToken.findUnique.mockResolvedValueOnce({
      ...f.lockedToken,
      ...patch,
    });

    await expect(f.consume()).rejects.toMatchObject({
      status: 400,
    });

    f.expectNoWrites();
  });

  it('rejects expiry during password hashing', async () => {
    const f = fixture();

    f.passwords.hashPassword.mockImplementationOnce(async () => {
      vi.setSystemTime(
        new Date(NOW.getTime() + 840000),
      );

      return NEW_HASH;
    });

    await expect(f.consume()).rejects.toMatchObject({
      status: 400,
    });

    f.expectNoWrites();
  });

  it('rejects an account whose password credential was removed', async () => {
    const f = fixture();

    f.tx.user.findUnique.mockResolvedValueOnce({
      id: USER_ID,
      passwordHash: null,
    });

    await expect(f.consume()).rejects.toMatchObject({
      status: 400,
    });

    f.expectNoWrites();
  });

  it('sanitizes transaction configuration failures', async () => {
    const f = fixture();

    f.tx.$executeRaw.mockRejectedValueOnce(
      new Error('synthetic-sensitive-detail'),
    );

    await expect(f.consume()).rejects.toMatchObject({
      status: 503,
    });

    expect(f.tx.$queryRaw).not.toHaveBeenCalled();
    f.expectNoWrites();
  });

  it('sanitizes user lock failures', async () => {
    const f = fixture();

    f.tx.$queryRaw.mockRejectedValueOnce(
      new Error('synthetic-sensitive-detail'),
    );

    await expect(f.consume()).rejects.toMatchObject({
      status: 503,
    });

    f.expectNoWrites();
  });

  it('does not report success when session revocation fails', async () => {
    const f = fixture();

    f.tx.authSession.updateMany.mockRejectedValueOnce(
      new Error('synthetic-sensitive-detail'),
    );

    await expect(f.consume()).rejects.toMatchObject({
      status: 503,
      message: 'Authentication temporarily unavailable. Please try again.',
    });
  });

  it('does not report success when transaction commit fails', async () => {
    const f = fixture();

    f.prisma.$transaction.mockImplementationOnce(
      async callback => {
        await callback(f.tx);

        throw new Error('synthetic-commit-failure');
      },
    );

    await expect(f.consume()).rejects.toMatchObject({
      status: 503,
    });
  });

  it.each([
    null,
    undefined,
    {},
    { kind: 'UNEXPECTED' },
  ])('rejects unexpected transaction outcomes %#', async outcome => {
    const f = fixture();

    f.prisma.$transaction.mockResolvedValueOnce(outcome);

    await expect(f.consume()).rejects.toMatchObject({
      status: 503,
    });

    f.expectNoWrites();
  });
});
