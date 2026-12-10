import {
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
import type { AuthConfig } from '../../config/auth.config.js';

import {
  configureSessionTransaction,
  lockSessionUser,
  SESSION_TRANSACTION_OPTIONS,
} from '../session/session-transaction.policy.js';

import {
  OneTimeTokenService,
} from './one-time-token.service.js';

import {
  EmailVerificationIssuanceService,
} from './email-verification-issuance.service.js';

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

const EMAIL = 'synthetic@example.invalid';

const PURPOSE = 'EMAIL_VERIFICATION';

const NOW = new Date('2026-12-10T12:00:00.000Z');

const TOKEN = Buffer.alloc(32, 21).toString('base64url');

const HASH = 'a'.repeat(64);

const ERROR =
  'Authentication temporarily unavailable. Please try again.';

describe('EmailVerificationIssuanceService', () => {
  const tx = {
    user: {
      findUnique: vi.fn(),
    },
    authToken: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
      create: vi.fn(),
    },
  };

  const prisma = {
    $transaction: vi.fn(),
  };

  const tokens = {
    generate: vi.fn(),
  };

  let config: AuthConfig;

  let service: EmailVerificationIssuanceService;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);

    config = {
      emailVerificationTtlSeconds: 86400,
    } as AuthConfig;

    vi.mocked(configureSessionTransaction)
      .mockResolvedValue(undefined);

    // The production issuance service requires a truthy
    // result from the existing user-row locking helper.
    vi.mocked(lockSessionUser).mockResolvedValue(
      true as unknown as Awaited<
        ReturnType<typeof lockSessionUser>
      >,
    );

    tx.user.findUnique.mockResolvedValue({
      id: USER_ID,
      email: EMAIL,
      emailVerifiedAt: null,
    });

    tx.authToken.findFirst.mockResolvedValue(null);

    tx.authToken.updateMany.mockResolvedValue({
      count: 1,
    });

    tx.authToken.create.mockResolvedValue({
      id: 'synthetic-token-record',
    });

    tokens.generate.mockReturnValue({
      token: TOKEN,
      tokenHash: HASH,
    });

    prisma.$transaction.mockImplementation(
      async (callback: (client: typeof tx) => unknown) =>
        await callback(tx),
    );

    service = new EmailVerificationIssuanceService(
      prisma as unknown as PrismaService,
      tokens as unknown as OneTimeTokenService,
      config,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function expectNoMutation() {
    expect(tokens.generate).not.toHaveBeenCalled();

    expect(tx.authToken.updateMany)
      .not.toHaveBeenCalled();

    expect(tx.authToken.create)
      .not.toHaveBeenCalled();
  }

  it('issues the exact internal credential response', async () => {
    const result = await service.issue(USER_ID);

    expect(result).toEqual({
      kind: 'ISSUED',
      userId: USER_ID,
      email: EMAIL,
      token: TOKEN,
      expiresAt: '2026-12-11T12:00:00.000Z',
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(result).not.toHaveProperty('tokenHash');
  });

  it('uses the existing transaction options', async () => {
    await service.issue(USER_ID);

    expect(prisma.$transaction)
      .toHaveBeenCalledExactlyOnceWith(
        expect.any(Function),
        SESSION_TRANSACTION_OPTIONS,
      );
  });

  it('normalizes uppercase user identifiers', async () => {
    await service.issue(USER_ID.toUpperCase());

    expect(lockSessionUser)
      .toHaveBeenCalledExactlyOnceWith(tx, USER_ID);

    expect(tx.user.findUnique)
      .toHaveBeenCalledWith({
        where: { id: USER_ID },
        select: {
          id: true,
          email: true,
          emailVerifiedAt: true,
        },
      });
  });

  it('locks the user before reading account and token state', async () => {
    await service.issue(USER_ID);

    const order = [
      vi.mocked(configureSessionTransaction)
        .mock.invocationCallOrder[0]!,
      vi.mocked(lockSessionUser)
        .mock.invocationCallOrder[0]!,
      tx.user.findUnique.mock.invocationCallOrder[0]!,
      tx.authToken.findFirst.mock.invocationCallOrder[0]!,
      tokens.generate.mock.invocationCallOrder[0]!,
      tx.authToken.updateMany.mock.invocationCallOrder[0]!,
      tx.authToken.create.mock.invocationCallOrder[0]!,
    ];

    expect(order).toEqual(
      [...order].sort((a, b) => a - b),
    );

    expect(new Set(order).size).toBe(order.length);
  });

  it('restricts cooldown lookup to the account and purpose', async () => {
    await service.issue(USER_ID);

    expect(tx.authToken.findFirst)
      .toHaveBeenCalledExactlyOnceWith({
        where: {
          userId: USER_ID,
          purpose: PURPOSE,
        },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
  });

  it('invalidates only unused email verification tokens', async () => {
    await service.issue(USER_ID);

    expect(tx.authToken.updateMany)
      .toHaveBeenCalledExactlyOnceWith({
        where: {
          userId: USER_ID,
          purpose: PURPOSE,
          usedAt: null,
        },
        data: { usedAt: NOW },
      });
  });

  it('persists only the hash and approved metadata', async () => {
    await service.issue(USER_ID);

    expect(tokens.generate)
      .toHaveBeenCalledExactlyOnceWith(PURPOSE);

    expect(tx.authToken.create)
      .toHaveBeenCalledExactlyOnceWith({
        data: {
          userId: USER_ID,
          purpose: PURPOSE,
          tokenHash: HASH,
          createdAt: NOW,
          expiresAt: new Date(
            NOW.getTime() + 86400000,
          ),
        },
        select: { id: true },
      });

    expect(JSON.stringify(
      tx.authToken.create.mock.calls,
    )).not.toContain(TOKEN);
  });

  it.each([
    null,
    undefined,
    '',
    123,
    {},
    [],
    'invalid-user-id',
    USER_ID + ' ',
  ])('rejects invalid user identifier %#', async (id) => {
    await expect(service.issue(id))
      .rejects.toThrow(ServiceUnavailableException);

    expect(prisma.$transaction).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it.each([
    0,
    -1,
    1.5,
    86401,
    Infinity,
    NaN,
    undefined,
    '86400',
  ])('rejects invalid configured TTL %#', async (ttl) => {
    service = new EmailVerificationIssuanceService(
      prisma as unknown as PrismaService,
      tokens as unknown as OneTimeTokenService,
      {
        emailVerificationTtlSeconds: ttl,
      } as AuthConfig,
    );

    await expect(service.issue(USER_ID))
      .rejects.toThrow(ERROR);

    expect(prisma.$transaction).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it('does not issue when the user lock finds no account', async () => {
    vi.mocked(lockSessionUser).mockResolvedValueOnce(
      false as unknown as Awaited<
        ReturnType<typeof lockSessionUser>
      >,
    );

    expect(await service.issue(USER_ID))
      .toEqual({ kind: 'NOT_ELIGIBLE' });

    expect(tx.user.findUnique).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it('does not issue for a missing account', async () => {
    tx.user.findUnique.mockResolvedValueOnce(null);

    expect(await service.issue(USER_ID))
      .toEqual({ kind: 'NOT_ELIGIBLE' });

    expect(tx.authToken.findFirst).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it('does not issue for an already verified account', async () => {
    tx.user.findUnique.mockResolvedValueOnce({
      id: USER_ID,
      email: EMAIL,
      emailVerifiedAt: NOW,
    });

    expect(await service.issue(USER_ID))
      .toEqual({ kind: 'NOT_ELIGIBLE' });

    expect(tx.authToken.findFirst).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it.each([
    {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      email: EMAIL,
    },
    { id: USER_ID, email: '' },
    { id: USER_ID, email: null },
  ])('rejects inconsistent account metadata %#', async (account) => {
    tx.user.findUnique.mockResolvedValueOnce({
      ...account,
      emailVerifiedAt: null,
    });

    await expect(service.issue(USER_ID))
      .rejects.toThrow(ERROR);

    expectNoMutation();
  });

  it.each([0, 1, 30000, 59999, -1000])(
    'enforces cooldown at elapsed time %i ms',
    async (elapsed) => {
      tx.authToken.findFirst.mockResolvedValueOnce({
        createdAt: new Date(NOW.getTime() - elapsed),
      });

      const result = await service.issue(USER_ID);

      expect(result).toEqual({ kind: 'COOLDOWN' });
      expect(Object.isFrozen(result)).toBe(true);

      expectNoMutation();
    },
  );

  it.each([60000, 60001, 120000])(
    'permits issuance at elapsed time %i ms',
    async (elapsed) => {
      tx.authToken.findFirst.mockResolvedValueOnce({
        createdAt: new Date(NOW.getTime() - elapsed),
      });

      expect(await service.issue(USER_ID))
        .toMatchObject({ kind: 'ISSUED' });

      expect(tx.authToken.create).toHaveBeenCalledOnce();
    },
  );

  it('rejects invalid persisted cooldown timestamps', async () => {
    tx.authToken.findFirst.mockResolvedValueOnce({
      createdAt: new Date(NaN),
    });

    await expect(service.issue(USER_ID))
      .rejects.toThrow(ERROR);

    expectNoMutation();
  });

  it('sanitizes transaction initialization failures', async () => {
    vi.mocked(configureSessionTransaction)
      .mockRejectedValueOnce(
        new Error('PRIVATE_TRANSACTION_FAILURE'),
      );

    await expect(service.issue(USER_ID))
      .rejects.toThrow(ERROR);

    expect(lockSessionUser).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it('sanitizes user lock failures', async () => {
    vi.mocked(lockSessionUser).mockRejectedValueOnce(
      new Error('PRIVATE_LOCK_FAILURE'),
    );

    await expect(service.issue(USER_ID))
      .rejects.toThrow(ERROR);

    expect(tx.user.findUnique).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it('sanitizes account lookup failures', async () => {
    tx.user.findUnique.mockRejectedValueOnce(
      new Error('PRIVATE_ACCOUNT_FAILURE'),
    );

    await expect(service.issue(USER_ID))
      .rejects.toThrow(ERROR);

    expectNoMutation();
  });

  it('sanitizes cooldown lookup failures', async () => {
    tx.authToken.findFirst.mockRejectedValueOnce(
      new Error('PRIVATE_TOKEN_LOOKUP_FAILURE'),
    );

    await expect(service.issue(USER_ID))
      .rejects.toThrow(ERROR);

    expectNoMutation();
  });

  it('does not invalidate tokens if generation fails', async () => {
    tokens.generate.mockImplementationOnce(() => {
      throw new Error('PRIVATE_GENERATION_FAILURE');
    });

    await expect(service.issue(USER_ID))
      .rejects.toThrow(ERROR);

    expect(tx.authToken.updateMany)
      .not.toHaveBeenCalled();

    expect(tx.authToken.create)
      .not.toHaveBeenCalled();
  });

  it('does not create a token if invalidation fails', async () => {
    tx.authToken.updateMany.mockRejectedValueOnce(
      new Error('PRIVATE_INVALIDATION_FAILURE'),
    );

    await expect(service.issue(USER_ID))
      .rejects.toThrow(ERROR);

    expect(tx.authToken.create)
      .not.toHaveBeenCalled();
  });

  it('does not expose credentials when token creation fails', async () => {
    tx.authToken.create.mockRejectedValueOnce(
      Object.assign(
        new Error('PRIVATE_TOKEN_COLLISION'),
        { code: 'P2002' },
      ),
    );

    await expect(service.issue(USER_ID))
      .rejects.toThrow(ERROR);

    expect(tx.authToken.updateMany)
      .toHaveBeenCalledOnce();
  });

  it('does not expose credentials when transaction commit fails', async () => {
    prisma.$transaction.mockImplementationOnce(
      async (callback: (client: typeof tx) => unknown) => {
        await callback(tx);

        throw new Error('PRIVATE_COMMIT_FAILURE');
      },
    );

    await expect(service.issue(USER_ID))
      .rejects.toThrow(ERROR);

    expect(tx.authToken.create).toHaveBeenCalledOnce();
  });

  it('waits for transaction completion before returning credentials', async () => {
    let commit!: () => void;
    let reachedCommit!: () => void;

    const commitGate = new Promise<void>((resolve) => {
      commit = resolve;
    });

    const commitReached = new Promise<void>((resolve) => {
      reachedCommit = resolve;
    });

    prisma.$transaction.mockImplementationOnce(
      async (callback: (client: typeof tx) => unknown) => {
        const result = await callback(tx);

        reachedCommit();

        await commitGate;

        return result;
      },
    );

    let returned = false;

    const pending = service.issue(USER_ID).then((result) => {
      returned = true;
      return result;
    });

    await commitReached;

    try {
      expect(returned).toBe(false);
    } finally {
      commit();
    }

    expect(await pending).toMatchObject({
      kind: 'ISSUED',
      token: TOKEN,
    });
  });
});
