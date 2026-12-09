import 'reflect-metadata';

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Prisma } from '../../../generated/prisma/client.js';
import { Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AUTH_CONFIG } from '../../config/auth-config.module.js';
import { parseAuthConfig } from '../../config/auth.config.js';
import { PrismaService } from '../../prisma.service.js';
import { AuthModule } from '../auth.module.js';
import { SessionModule } from '../session/session.module.js';
import { AUTHENTICATION_ACCOUNT_SELECT } from '../account/account-selection.policy.js';
import { PasswordHashService } from '../password/password-hash.service.js';
import { AccessTokenService } from '../jwt/access-token.service.js';
import { SessionRevocationService } from '../session/session-revocation.service.js';
import { AuthWorkflowModule } from './auth-workflow.module.js';
import { LoginWorkflowService } from './login-workflow.service.js';
import { DummyPasswordVerificationService } from './dummy-password-verification.service.js';

const USER_ID = 'abcdef12-1234-4123-8123-123456789abc';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const PASSWORD = ' SyntheticLoginPassword123! ';

const CONFIG = parseAuthConfig({
  NODE_ENV: 'test',
  FRONTEND_URL: 'http://localhost:4200',
  AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
  AUTH_COOKIE_SECURE: 'false',
});

const PROBE = Symbol('LOGIN_PROBE');

@Module({
  imports: [AuthWorkflowModule],
  providers: [
    {
      provide: PROBE,
      inject: [LoginWorkflowService],
      useFactory: (service: LoginWorkflowService) => service,
    },
  ],
})
class LoginConsumerModule {}

function createDatabaseMock() {
  const forbidden = () => {
    throw new Error('Unexpected database operation');
  };

  const create = vi.fn(async (input: {
    data: {
      userId: string;
      refreshTokenHash: string;
      createdAt: Date;
      expiresAt: Date;
    };
  }) => ({
    id: SESSION_ID,
    userId: input.data.userId,
    createdAt: input.data.createdAt,
    expiresAt: input.data.expiresAt,
  }));

  type Attempt = {
    id: string;
    throttleKey: string;
    status: 'RESERVED' | 'FAILED';
    createdAt: Date;
    expiresAt: Date;
    failedAt: Date | null;
    failureSequence: bigint | null;
  };

  const attempts = new Map<string, Attempt>();
  const parents = new Map<string, bigint>();

  function matches(
    attempt: Attempt,
    where: Prisma.AuthLoginAttemptWhereInput,
  ): boolean {
    for (const [key, expected] of Object.entries(where)) {
      const actual = attempt[key as keyof Attempt];

      if (!(key in attempt)) {
        throw new Error('Unexpected synthetic attempt filter');
      }

      if (expected instanceof Date) {
        if (
          !(actual instanceof Date) ||
          actual.getTime() !== expected.getTime()
        ) {
          return false;
        }
      } else if (
        expected !== null &&
        typeof expected === 'object'
      ) {
        if (!(actual instanceof Date)) {
          throw new Error('Unexpected synthetic filter type');
        }

        for (const [operator, value] of Object.entries(expected)) {
          if (!(value instanceof Date)) {
            throw new Error('Unexpected synthetic filter value');
          }

          if (operator === 'lte') {
            if (actual.getTime() > value.getTime()) return false;
          } else if (operator === 'gt') {
            if (actual.getTime() <= value.getTime()) return false;
          } else {
            throw new Error('Unexpected synthetic filter operator');
          }
        }
      } else if (actual !== expected) {
        return false;
      }
    }

    return true;
  }

  const tx = {
    $executeRaw: vi.fn(async (
      sql: TemplateStringsArray,
      ...parameters: unknown[]
    ) => {
      const text = Array.from(sql).join('?');

      if (text.includes('SET LOCAL lock_timeout')) {
        return 0;
      }

      if (text.includes('INSERT INTO "AuthLoginThrottle"')) {
        const key = parameters[0];

        if (typeof key !== 'string') {
          throw new Error('Invalid synthetic throttle key');
        }

        if (parents.has(key)) return 0;

        parents.set(key, 0n);
        return 1;
      }

      throw new Error('Unexpected synthetic SQL execution');
    }),
    $queryRaw: vi.fn(async (
      sql: TemplateStringsArray,
      ...parameters: unknown[]
    ) => {
      const text = Array.from(sql).join('?');

      if (
        text.includes('FROM "AuthLoginThrottle"') &&
        text.includes('FOR UPDATE')
      ) {
        const key = parameters[0];

        if (typeof key !== 'string') {
          throw new Error('Invalid synthetic throttle lock');
        }

        const sequence = parents.get(key);

        return sequence === undefined
          ? []
          : [{ key, sequence }];
      }

      if (text.includes('clock_timestamp()')) {
        return [{ epochMs: BigInt(Date.now()) }];
      }

      if (
        text.includes('FROM "User"') &&
        text.includes('FOR UPDATE')
      ) {
        return parameters[0] === USER_ID
          ? [{ id: USER_ID }]
          : [];
      }

      if (text.includes('pg_advisory_xact_lock')) {
        return [{ acquired: 1 }];
      }

      throw new Error('Unexpected synthetic SQL');
    }),
    user: {
      findUnique: vi.fn(),
    },
    authSession: {
      findUnique: vi.fn(async () => null),
      create,
    },
    authRefreshTokenHistory: {
      findUnique: vi.fn(async () => null),
    },
    authLoginAttempt: {
      create: vi.fn(async (input: {
        data: Omit<Attempt, 'id'>;
      }) => {
        const attempt: Attempt = {
          id: randomUUID(),
          ...input.data,
        };

        if (!parents.has(attempt.throttleKey)) {
          throw new Error('Missing synthetic throttle parent');
        }

        attempts.set(attempt.id, attempt);
        return { ...attempt };
      }),

      findFirst: vi.fn(async (input: {
        where: Prisma.AuthLoginAttemptWhereInput;
      }) => {
        const attempt = [...attempts.values()].find(
          row => matches(row, input.where),
        );

        return attempt ? { ...attempt } : null;
      }),

      count: vi.fn(async (input: {
        where: Prisma.AuthLoginAttemptWhereInput;
      }) => [...attempts.values()].filter(
        row => matches(row, input.where),
      ).length),

      deleteMany: vi.fn(async (input: {
        where: Prisma.AuthLoginAttemptWhereInput;
      }) => {
        let count = 0;

        for (const [id, attempt] of attempts) {
          if (matches(attempt, input.where)) {
            attempts.delete(id);
            count += 1;
          }
        }

        return { count };
      }),

      updateMany: vi.fn(async (input: {
        where: Prisma.AuthLoginAttemptWhereInput;
        data: Partial<Attempt>;
      }) => {
        let count = 0;

        for (const [id, attempt] of attempts) {
          if (matches(attempt, input.where)) {
            attempts.set(id, {
              ...attempt,
              ...input.data,
            });

            count += 1;
          }
        }

        return { count };
      }),
    },

    authLoginThrottle: {
      updateMany: vi.fn(async (input: {
        where: { key: string; sequence?: bigint };
        data: { sequence: bigint; updatedAt?: Date };
      }) => {
        const current = parents.get(input.where.key);

        if (
          current === undefined ||
          (
            input.where.sequence !== undefined &&
            current !== input.where.sequence
          )
        ) {
          return { count: 0 };
        }

        parents.set(input.where.key, input.data.sequence);
        return { count: 1 };
      }),
    },
  };

  const prisma = {
    $connect: vi.fn(forbidden),
    $disconnect: vi.fn(forbidden),
    $queryRaw: vi.fn(forbidden),
    $executeRaw: vi.fn(forbidden),
    user: {
      findUnique: vi.fn(),
      create: vi.fn(forbidden),
      update: vi.fn(forbidden),
      delete: vi.fn(forbidden),
    },
    $transaction: vi.fn(async (
      callback: (transaction: typeof tx) => Promise<unknown>,
      _options: unknown,
    ) => {
      const previousAttempts = structuredClone(attempts);
      const previousParents = structuredClone(parents);

      try {
        return await callback(tx);
      } catch (error) {
        attempts.clear();
        parents.clear();

        for (const [id, row] of previousAttempts) {
          attempts.set(id, row);
        }

        for (const [key, sequence] of previousParents) {
          parents.set(key, sequence);
        }

        throw error;
      }
    }),
  };

  return { prisma, tx, create, attempts, parents };
}

describe('Login workflow runtime integration', () => {
  let module: TestingModule | undefined;
  let database: ReturnType<typeof createDatabaseMock>;
  let hash: string;

  function context(): TestingModule {
    if (!module) {
      throw new Error('Missing login testing module');
    }
    return module;
  }

  function workflow(): LoginWorkflowService {
    return context()
      .select(LoginConsumerModule)
      .get<LoginWorkflowService>(PROBE, { strict: true });
  }

  function passwords(): PasswordHashService {
    return context()
      .select(AuthModule)
      .get(PasswordHashService, { strict: true });
  }

  function tokens(): AccessTokenService {
    return context()
      .select(AuthModule)
      .get(AccessTokenService, { strict: true });
  }

  function dummy(): DummyPasswordVerificationService {
    return context()
      .select(AuthWorkflowModule)
      .get(DummyPasswordVerificationService, { strict: true });
  }

  function revocations(): SessionRevocationService {
    return context()
      .select(SessionModule)
      .get(SessionRevocationService, { strict: true });
  }

  function login(identifier = ' SyntheticUser ', password = PASSWORD) {
    return workflow().login({ identifier, password });
  }

  beforeEach(async () => {
    database = createDatabaseMock();

    module = await Test.createTestingModule({
      imports: [LoginConsumerModule],
    })
      .overrideProvider(AUTH_CONFIG)
      .useValue(CONFIG)
      .overrideProvider(PrismaService)
      .useValue(database.prisma)
      .compile();

    await module.init();

    hash = await passwords().hashPassword(PASSWORD);

    database.prisma.user.findUnique.mockResolvedValue({
      id: USER_ID,
      passwordHash: hash,
      emailVerifiedAt: null,
    });

    database.tx.user.findUnique.mockResolvedValue({
      id: USER_ID,
      passwordHash: hash,
    });
  }, 15000);

  afterEach(async () => {
    try {
      await module?.close();

      for (const operation of [
        database.prisma.$connect,
        database.prisma.$disconnect,
        database.prisma.$queryRaw,
        database.prisma.$executeRaw,
        database.prisma.user.create,
        database.prisma.user.update,
        database.prisma.user.delete,
      ]) {
        expect(operation).not.toHaveBeenCalled();
      }
    } finally {
      module = undefined;
      vi.restoreAllMocks();
    }
  });

  it('initializes the real workflow module without persistence', () => {
    expect(context().get(PrismaService)).toBe(database.prisma);
    expect(context().get(AUTH_CONFIG)).toBe(CONFIG);
    expect(database.prisma.user.findUnique).not.toHaveBeenCalled();
    expect(database.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('exports the same login provider to its consumer', () => {
    expect(workflow()).toBeInstanceOf(LoginWorkflowService);
    expect(workflow()).toBe(
      context().select(AuthWorkflowModule)
        .get(LoginWorkflowService, { strict: true }),
    );
  });

  it('authenticates a normalized username using native password verification', async () => {
    const verify = vi.spyOn(passwords(), 'verifyPassword');
    const result = await login();

    expect(database.prisma.user.findUnique).toHaveBeenCalledWith({
      where: { usernameNormalized: 'syntheticuser' },
      select: AUTHENTICATION_ACCOUNT_SELECT,
    });

    expect(verify).toHaveBeenCalledExactlyOnceWith(PASSWORD, hash);
    expect(result.userId).toBe(USER_ID);
    expect(result.sessionId).toBe(SESSION_ID);
    expect(database.create).toHaveBeenCalledOnce();
    expect(database.prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(database.tx.authLoginAttempt.create).toHaveBeenCalledOnce();
    expect(database.attempts.size).toBe(0);
  }, 15000);

  it('authenticates a normalized email address', async () => {
    const result = await login(' SYNTHETIC@EXAMPLE.COM ');

    expect(database.prisma.user.findUnique).toHaveBeenCalledWith({
      where: { email: 'synthetic@example.com' },
      select: AUTHENTICATION_ACCOUNT_SELECT,
    });

    expect(result.userId).toBe(USER_ID);
  }, 15000);

  it('issues a JWT that the real token service can verify', async () => {
    const result = await login();
    const verified = await tokens().verify(result.accessToken);

    expect(verified.userId).toBe(USER_ID);
    expect(verified.sessionId).toBe(SESSION_ID);
    expect(result.tokenType).toBe('Bearer');
    expect(result.expiresIn).toBe(CONFIG.jwt.accessTokenTtlSeconds);
  }, 15000);

  it('persists the refresh token hash rather than its plaintext', async () => {
    const result = await login();
    const stored = database.create.mock.calls[0][0].data;

    expect(stored.refreshTokenHash).toBe(
      createHash('sha256').update(result.refreshToken, 'utf8').digest('hex'),
    );

    expect(stored.refreshTokenHash).not.toBe(result.refreshToken);
    expect(JSON.stringify(stored)).not.toContain(result.refreshToken);
  }, 15000);

  it('returns exactly the eight approved frozen credential fields', async () => {
    const result = await login();

    expect(Object.keys(result).sort()).toEqual([
      'userId',
      'sessionId',
      'accessToken',
      'tokenType',
      'expiresIn',
      'refreshToken',
      'sessionCreatedAt',
      'sessionExpiresAt',
    ].sort());

    expect(Object.isFrozen(result)).toBe(true);
    expect(JSON.stringify(result)).not.toContain(hash);
    expect(JSON.stringify(result)).not.toContain(PASSWORD);
  }, 15000);

  it('waits for the simulated transaction completion before issuing JWT', async () => {
    let committed = false;

    const transaction =
      database.prisma.$transaction.getMockImplementation()!;

    database.prisma.$transaction
      .mockImplementationOnce(transaction)
      .mockImplementationOnce(async (callback, options) => {
        const result = await transaction(callback, options);
        committed = true;
        return result;
      });

    const issue = tokens().issue.bind(tokens());

    vi.spyOn(tokens(), 'issue').mockImplementationOnce(
      async (identity) => {
        expect(committed).toBe(true);
        return issue(identity);
      },
    );

    await login();
    expect(committed).toBe(true);
  }, 15000);

  it('rejects a wrong password without creating a session', async () => {
    await expect(login('SyntheticUser', 'WrongPassword123!'))
      .rejects.toMatchObject({
        status: 401,
        message: 'Invalid authentication credentials.',
      });

    expect(database.prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(database.create).not.toHaveBeenCalled();
    expect(database.attempts.size).toBe(1);
    expect([...database.attempts.values()][0].status).toBe('FAILED');
  }, 15000);

  it('does not trim the submitted password', async () => {
    await expect(login('SyntheticUser', PASSWORD.trim()))
      .rejects.toMatchObject({ status: 401 });

    expect(database.create).not.toHaveBeenCalled();
  }, 15000);

  it('performs real dummy verification for an unknown account', async () => {
    database.prisma.user.findUnique.mockResolvedValueOnce(null);
    const verify = vi.spyOn(dummy(), 'verify');

    await expect(login()).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });

    expect(verify).toHaveBeenCalledExactlyOnceWith(PASSWORD);
    expect(database.prisma.$transaction).not.toHaveBeenCalled();
  }, 15000);

  it('rejects a passwordless account after dummy verification', async () => {
    database.prisma.user.findUnique.mockResolvedValueOnce({
      id: USER_ID,
      passwordHash: null,
      emailVerifiedAt: null,
    });

    const verify = vi.spyOn(dummy(), 'verify');

    await expect(login()).rejects.toMatchObject({ status: 401 });

    expect(verify).toHaveBeenCalledExactlyOnceWith(PASSWORD);
    expect(database.create).not.toHaveBeenCalled();
  }, 15000);

  it('rejects an unsupported stored hash after dummy verification', async () => {
    database.prisma.user.findUnique.mockResolvedValueOnce({
      id: USER_ID,
      passwordHash: 'unsupported-synthetic-hash',
      emailVerifiedAt: null,
    });

    const verify = vi.spyOn(dummy(), 'verify');

    await expect(login()).rejects.toMatchObject({ status: 401 });

    expect(verify).toHaveBeenCalledExactlyOnceWith(PASSWORD);
    expect(database.create).not.toHaveBeenCalled();
  }, 15000);

  it('rejects malformed input before account lookup', async () => {
    await expect(login('', PASSWORD))
      .rejects.toMatchObject({ status: 400 });

    expect(database.prisma.user.findUnique).not.toHaveBeenCalled();
    expect(database.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('sanitizes account persistence failures', async () => {
    database.prisma.user.findUnique.mockRejectedValueOnce(
      new Error('Confidential synthetic lookup failure'),
    );

    await expect(login()).rejects.toMatchObject({
      status: 503,
      message: 'Authentication temporarily unavailable. Please try again.',
    });

    expect(database.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a password hash changed before locked session creation', async () => {
    const replacement = await passwords().hashPassword('ReplacementPassword123!');

    database.tx.user.findUnique.mockResolvedValueOnce({
      id: USER_ID,
      passwordHash: replacement,
    });

    const issue = vi.spyOn(tokens(), 'issue');

    await expect(login()).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });

    expect(database.create).not.toHaveBeenCalled();
    expect(issue).not.toHaveBeenCalled();
  }, 15000);

  it('does not issue JWT when the session transaction fails', async () => {
    const transaction =
      database.prisma.$transaction.getMockImplementation()!;

    database.prisma.$transaction
      .mockImplementationOnce(transaction)
      .mockRejectedValueOnce(
        new Error('Confidential synthetic transaction failure'),
      );

    const issue = vi.spyOn(tokens(), 'issue');

    await expect(login()).rejects.toMatchObject({
      status: 503,
      message: 'Authentication temporarily unavailable. Please try again.',
    });

    expect(issue).not.toHaveBeenCalled();
  }, 15000);

  it('requests compensation for only the newly created session when JWT issuance fails', async () => {
    vi.spyOn(tokens(), 'issue').mockRejectedValueOnce(
      new Error('Confidential synthetic JWT failure'),
    );

    const revoke = vi.spyOn(revocations(), 'revokeSession')
      .mockRejectedValueOnce(new Error('Controlled compensation failure'));

    const revokeAll = vi.spyOn(revocations(), 'revokeAllSessions');

    await expect(login()).rejects.toMatchObject({
      status: 503,
      message: 'Authentication temporarily unavailable. Please try again.',
    });

    expect(database.create).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledExactlyOnceWith(USER_ID, SESSION_ID);
    expect(revokeAll).not.toHaveBeenCalled();
  }, 15000);
});
