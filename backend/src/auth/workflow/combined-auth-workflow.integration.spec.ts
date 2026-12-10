import 'reflect-metadata';

import {
  EmailVerificationDeliveryService,
} from '../email/email-verification-delivery.service.js';

import {
  createHash,
  randomBytes,
  randomUUID,
} from 'node:crypto';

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

import { Prisma } from '../../../generated/prisma/client.js';

import { AUTH_CONFIG } from '../../config/auth-config.module.js';
import { parseAuthConfig } from '../../config/auth.config.js';
import { PrismaService } from '../../prisma.service.js';

import { AuthModule } from '../auth.module.js';

import {
  OWN_ACCOUNT_SELECT,
  AUTHENTICATION_ACCOUNT_SELECT,
} from '../account/account-selection.policy.js';

import { PasswordHashService } from '../password/password-hash.service.js';
import { AccessTokenService } from '../jwt/access-token.service.js';
import { isSupportedPasswordHash } from '../password/password-hash.policy.js';

import type { RegisterDto } from '../dto/register.dto.js';

import { AuthWorkflowModule } from './auth-workflow.module.js';
import { RegistrationWorkflowService } from './registration-workflow.service.js';
import { LoginWorkflowService } from './login-workflow.service.js';

import {
  DummyPasswordVerificationService,
} from './dummy-password-verification.service.js';

const CONFIG = parseAuthConfig({
  NODE_ENV: 'test',
  FRONTEND_URL: 'http://localhost:4200',
  AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
  AUTH_COOKIE_SECURE: 'false',
});

const PASSWORD_A = ' SyntheticCombinedPassword123! ';
const PASSWORD_B = ' DifferentSyntheticPassword456! ';

const ACCOUNT_A: RegisterDto = Object.freeze({
  fullName: ' Synthetic Account Alpha ',
  username: 'SyntheticAlpha',
  email: ' ALPHA@EXAMPLE.COM ',
  password: PASSWORD_A,
  confirmPassword: PASSWORD_A,
});

const ACCOUNT_B: RegisterDto = Object.freeze({
  fullName: ' Synthetic Account Beta ',
  username: 'SyntheticBeta',
  email: ' BETA@EXAMPLE.COM ',
  password: PASSWORD_B,
  confirmPassword: PASSWORD_B,
});

const INVALID_CREDENTIALS = 'Invalid authentication credentials.';

const UNAVAILABLE =
  'Authentication temporarily unavailable. Please try again.';

const PROBE = Symbol('COMBINED_AUTH_WORKFLOW_PROBE');

@Module({
  imports: [AuthWorkflowModule],
  providers: [
    {
      provide: PROBE,
      inject: [
        RegistrationWorkflowService,
        LoginWorkflowService,
      ],
      useFactory: (
        registration: RegistrationWorkflowService,
        login: LoginWorkflowService,
      ) => ({ registration, login }),
    },
  ],
})
class CombinedWorkflowConsumerModule {}

type AccountData = {
  fullName: string;
  username: string;
  usernameNormalized: string;
  email: string;
  passwordHash: string;
  emailVerifiedAt: Date | null;
};

type StoredAccount = AccountData & {
  id: string;
  createdAt: Date;
  updatedAt: Date;
};

type SessionData = {
  userId: string;
  refreshTokenHash: string;
  createdAt: Date;
  expiresAt: Date;
};

type StoredSession = SessionData & {
  id: string;
};

type AccountWhere = {
  id?: string;
  usernameNormalized?: string;
  email?: string;
};

function createDatabaseMock() {
  const accounts = new Map<string, StoredAccount>();
  const sessions = new Map<string, StoredSession>();

  const forbidden = vi.fn(() => {
    throw new Error('Unexpected synthetic database operation');
  });

  function findAccount(where: AccountWhere) {
    const entries = Object.entries(where);

    if (entries.length !== 1) {
      throw new Error('Unexpected synthetic account selector');
    }

    return [...accounts.values()].find((account) =>
      entries.every(([key, value]) =>
        account[key as keyof AccountWhere] === value,
      ),
    ) ?? null;
  }

  const createAccount = vi.fn(async (input: {
    data: AccountData;
    select: typeof OWN_ACCOUNT_SELECT;
  }) => {
    const data = input.data;

    const duplicate = [...accounts.values()].find(
      (account) =>
        account.usernameNormalized === data.usernameNormalized ||
        account.email === data.email,
    );

    if (duplicate) {
      throw new Prisma.PrismaClientKnownRequestError(
        'Synthetic private uniqueness diagnostic',
        {
          code: 'P2002',
          clientVersion: 'test',
        },
      );
    }

    const now = new Date();

    const account: StoredAccount = {
      ...data,
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
    };

    accounts.set(account.id, account);

    return {
      id: account.id,
      fullName: account.fullName,
      username: account.username,
      email: account.email,
      emailVerifiedAt: account.emailVerifiedAt,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
    };
  });

  const lookupAccount = vi.fn(async (input: {
    where: AccountWhere;
    select: typeof AUTHENTICATION_ACCOUNT_SELECT;
  }) => {
    const account = findAccount(input.where);

    return account
      ? {
          id: account.id,
          passwordHash: account.passwordHash,
          emailVerifiedAt: account.emailVerifiedAt,
        }
      : null;
  });

  const createSession = vi.fn(async (input: {
    data: SessionData;
  }) => {
    const data = input.data;

    if (!accounts.has(data.userId)) {
      throw new Error('Synthetic session account missing');
    }

    if (
      [...sessions.values()].some(
        (session) =>
          session.refreshTokenHash === data.refreshTokenHash,
      )
    ) {
      throw new Error('Synthetic refresh hash collision');
    }

    const session: StoredSession = {
      ...data,
      id: randomUUID(),
    };

    sessions.set(session.id, session);

    return {
      id: session.id,
      userId: session.userId,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
    };
  });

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
        const id = parameters[0];

        return typeof id === 'string' && accounts.has(id)
          ? [{ id }]
          : [];
      }

      if (text.includes('pg_advisory_xact_lock')) {
        return [{ acquired: 1 }];
      }

      throw new Error('Unexpected synthetic SQL');
    }),
    user: {
      findUnique: vi.fn(async (input: {
        where: { id: string };
      }) => {
        const account = accounts.get(input.where.id);

        return account
          ? {
              id: account.id,
              passwordHash: account.passwordHash,
            }
          : null;
      }),
    },

    authSession: {
      findUnique: vi.fn(async (input: {
        where: { refreshTokenHash: string };
      }) => {
        const session = [...sessions.values()].find(
          (item) =>
            item.refreshTokenHash === input.where.refreshTokenHash,
        );

        return session ? { id: session.id } : null;
      }),

      create: createSession,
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
    $connect: forbidden,
    $disconnect: forbidden,
    $queryRaw: forbidden,
    $executeRaw: forbidden,

    user: {
      create: createAccount,
      findUnique: lookupAccount,
      update: forbidden,
      delete: forbidden,
    },

    $transaction: vi.fn(async (
      callback: (transaction: typeof tx) => Promise<unknown>,
      _options: unknown,
    ) => {
      // In-memory rollback simulation for sequential tests.
      // This does not model PostgreSQL locking or concurrency.
      const previousSessions = new Map(sessions);
      const previousAttempts = structuredClone(attempts);
      const previousParents = structuredClone(parents);

      try {
        return await callback(tx);
      } catch (error) {
        sessions.clear();
        attempts.clear();
        parents.clear();

        for (const [id, attempt] of previousAttempts) {
          attempts.set(id, attempt);
        }

        for (const [key, sequence] of previousParents) {
          parents.set(key, sequence);
        }

        for (const [id, session] of previousSessions) {
          sessions.set(id, session);
        }

        throw error;
      }
    }),
  };

  return {
    prisma,
    tx,
    accounts,
    sessions,
    attempts,
    parents,
    forbidden,
    createAccount,
    lookupAccount,
    createSession,
  };
}

describe('Combined internal authentication workflow integration', () => {
  let module: TestingModule | undefined;
  let database: ReturnType<typeof createDatabaseMock>;

  function context(): TestingModule {
    if (!module) {
      throw new Error('Missing combined testing module');
    }

    return module;
  }

  function workflows() {
    return context()
      .select(CombinedWorkflowConsumerModule)
      .get<{
        registration: RegistrationWorkflowService;
        login: LoginWorkflowService;
      }>(PROBE, { strict: true });
  }

  function passwords() {
    return context()
      .select(AuthModule)
      .get(PasswordHashService, { strict: true });
  }

  function tokens() {
    return context()
      .select(AuthModule)
      .get(AccessTokenService, { strict: true });
  }

  function dummy() {
    return context()
      .select(AuthWorkflowModule)
      .get(DummyPasswordVerificationService, { strict: true });
  }

  function register(input: RegisterDto = ACCOUNT_A) {
    return workflows().registration.register(input);
  }

  function login(
    identifier = ' SyntheticAlpha ',
    password = PASSWORD_A,
  ) {
    return workflows().login.login({ identifier, password });
  }

  beforeEach(async () => {
    database = createDatabaseMock();

    module = await Test.createTestingModule({
      imports: [CombinedWorkflowConsumerModule],
    })
      .overrideProvider(AUTH_CONFIG)
      .useValue(CONFIG)
      .overrideProvider(PrismaService)
      .useValue(database.prisma)
      .overrideProvider(EmailVerificationDeliveryService)
      .useValue({
        deliver: vi.fn().mockResolvedValue(undefined),
      })
      .compile();

    await module.init();
  }, 15000);

  afterEach(async () => {
    try {
      await module?.close();
      expect(database.forbidden).not.toHaveBeenCalled();
    } finally {
      module = undefined;
      vi.restoreAllMocks();
    }
  });

  it('exports both real workflows to the same consumer', () => {
    const services = workflows();

    expect(services.registration).toBeInstanceOf(
      RegistrationWorkflowService,
    );

    expect(services.login).toBeInstanceOf(LoginWorkflowService);

    expect(context().get(PrismaService)).toBe(database.prisma);

    expect(database.accounts.size).toBe(0);
    expect(database.sessions.size).toBe(0);
  });

  it('registers with a genuine native password hash and logs in', async () => {
    const account = await register();

    const stored = database.accounts.get(account.id)!;

    expect(isSupportedPasswordHash(stored.passwordHash)).toBe(true);
    expect(stored.passwordHash).not.toBe(PASSWORD_A);

    expect(
      await passwords().verifyPassword(
        PASSWORD_A,
        stored.passwordHash,
      ),
    ).toBe(true);

    const result = await login();

    expect(result.userId).toBe(account.id);
    expect(database.sessions.size).toBe(1);
    expect(database.attempts.size).toBe(0);
    expect([...database.parents.values()]).toEqual([0n]);
    expect(database.prisma.$transaction).toHaveBeenCalledTimes(2);
  }, 15000);

  it('authenticates the same registered account through both aliases', async () => {
    const account = await register();

    const usernameLogin = await login(' SYNTHETICALPHA ');
    const emailLogin = await login(' ALPHA@EXAMPLE.COM ');

    expect(usernameLogin.userId).toBe(account.id);
    expect(emailLogin.userId).toBe(account.id);

    expect(database.lookupAccount).toHaveBeenNthCalledWith(1, {
      where: { usernameNormalized: 'syntheticalpha' },
      select: AUTHENTICATION_ACCOUNT_SELECT,
    });

    expect(database.lookupAccount).toHaveBeenNthCalledWith(2, {
      where: { email: 'alpha@example.com' },
      select: AUTHENTICATION_ACCOUNT_SELECT,
    });
  }, 15000);

  it('does not create a session or JWT during registration', async () => {
    const issue = vi.spyOn(tokens(), 'issue');

    const account = await register();

    expect(account.emailVerified).toBe(false);
    expect(database.accounts.size).toBe(1);
    expect(database.sessions.size).toBe(0);
    expect(database.prisma.$transaction).not.toHaveBeenCalled();
    expect(database.attempts.size).toBe(0);
    expect(database.parents.size).toBe(0);
    expect(issue).not.toHaveBeenCalled();
    expect(account).not.toHaveProperty('accessToken');
    expect(account).not.toHaveProperty('refreshToken');
  }, 15000);

  it('rejects incorrect passwords for a newly registered account', async () => {
    await register();

    await expect(
      login('SyntheticAlpha', PASSWORD_B),
    ).rejects.toMatchObject({
      status: 401,
      message: INVALID_CREDENTIALS,
    });

    expect(database.sessions.size).toBe(0);
    expect(database.prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(database.attempts.size).toBe(1);
    expect([...database.attempts.values()][0].status).toBe('FAILED');
    expect([...database.parents.values()]).toEqual([1n]);
  }, 15000);

  it('preserves the exact password across registration and login', async () => {
    const account = await register();

    await expect(
      login('SyntheticAlpha', PASSWORD_A.trim()),
    ).rejects.toMatchObject({ status: 401 });

    const result = await login();

    expect(result.userId).toBe(account.id);
    expect(database.sessions.size).toBe(1);
  }, 15000);

  it('rejects unknown aliases without authenticating an existing account', async () => {
    await register();

    const verify = vi.spyOn(dummy(), 'verify');

    await expect(
      login('UnknownSyntheticUser'),
    ).rejects.toMatchObject({
      status: 401,
      message: INVALID_CREDENTIALS,
    });

    await expect(
      login('unknown@example.com'),
    ).rejects.toMatchObject({
      status: 401,
      message: INVALID_CREDENTIALS,
    });

    expect(verify).toHaveBeenCalledTimes(2);
    expect(database.accounts.size).toBe(1);
    expect(database.sessions.size).toBe(0);
  }, 15000);

  it('keeps credentials isolated between independently registered accounts', async () => {
    const alpha = await register(ACCOUNT_A);
    const beta = await register(ACCOUNT_B);

    expect(alpha.id).not.toBe(beta.id);

    await expect(
      login('SyntheticAlpha', PASSWORD_B),
    ).rejects.toMatchObject({ status: 401 });

    await expect(
      login('beta@example.com', PASSWORD_A),
    ).rejects.toMatchObject({ status: 401 });

    expect(database.sessions.size).toBe(0);

    const first = await login('SyntheticAlpha', PASSWORD_A);
    const second = await login('SyntheticBeta', PASSWORD_B);

    expect(first.userId).toBe(alpha.id);
    expect(second.userId).toBe(beta.id);
    expect(first.sessionId).not.toBe(second.sessionId);
  }, 15000);

  it('preserves the original account after a duplicate username conflict', async () => {
    const account = await register();

    await expect(
      register({
        ...ACCOUNT_B,
        username: 'SYNTHETICALPHA',
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: 'Unable to create account with the supplied details.',
    });

    expect(database.accounts.size).toBe(1);

    const result = await login();

    expect(result.userId).toBe(account.id);
  }, 15000);

  it('preserves the original account after a duplicate email conflict', async () => {
    const account = await register();

    await expect(
      register({
        ...ACCOUNT_B,
        email: ' ALPHA@EXAMPLE.COM ',
      }),
    ).rejects.toMatchObject({ status: 409 });

    expect(database.accounts.size).toBe(1);

    const result = await login('alpha@example.com');

    expect(result.userId).toBe(account.id);
  }, 15000);

  it('creates independent sessions for repeated successful logins', async () => {
    const account = await register();

    const first = await login();
    const second = await login();

    expect(first.userId).toBe(account.id);
    expect(second.userId).toBe(account.id);

    expect(first.sessionId).not.toBe(second.sessionId);
    expect(first.refreshToken).not.toBe(second.refreshToken);
    expect(database.sessions.size).toBe(2);
  }, 15000);

  it('binds each JWT to its registered account and created session', async () => {
    const alpha = await register(ACCOUNT_A);
    const beta = await register(ACCOUNT_B);

    const first = await login('SyntheticAlpha', PASSWORD_A);
    const second = await login('SyntheticBeta', PASSWORD_B);

    const firstClaims = await tokens().verify(first.accessToken);
    const secondClaims = await tokens().verify(second.accessToken);

    expect(firstClaims.userId).toBe(alpha.id);
    expect(firstClaims.sessionId).toBe(first.sessionId);

    expect(secondClaims.userId).toBe(beta.id);
    expect(secondClaims.sessionId).toBe(second.sessionId);
  }, 15000);

  it('stores only the refresh hash associated with each session', async () => {
    const account = await register();

    const first = await login();
    const second = await login();

    for (const result of [first, second]) {
      const stored = database.sessions.get(result.sessionId)!;

      expect(stored.userId).toBe(account.id);

      expect(stored.refreshTokenHash).toBe(
        createHash('sha256')
          .update(result.refreshToken, 'utf8')
          .digest('hex'),
      );

      expect(JSON.stringify(stored)).not.toContain(
        result.refreshToken,
      );
    }
  }, 15000);

  it('does not expose password material in either workflow response', async () => {
    const account = await register();
    const result = await login();

    const hash = database.accounts.get(account.id)!.passwordHash;

    expect(Object.isFrozen(account)).toBe(true);
    expect(Object.isFrozen(result)).toBe(true);

    for (const response of [account, result]) {
      expect(response).not.toHaveProperty('password');
      expect(response).not.toHaveProperty('confirmPassword');
      expect(response).not.toHaveProperty('passwordHash');

      expect(JSON.stringify(response)).not.toContain(PASSWORD_A);
      expect(JSON.stringify(response)).not.toContain(hash);
    }

    expect(Object.keys(account)).toHaveLength(7);
    expect(Object.keys(result)).toHaveLength(8);
  }, 15000);

  it('rejects login after a failed registration without creating a session', async () => {
    database.createAccount.mockRejectedValueOnce(
      new Error('Confidential synthetic persistence failure'),
    );

    await expect(register()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    await expect(login()).rejects.toMatchObject({
      status: 401,
      message: INVALID_CREDENTIALS,
    });

    expect(database.accounts.size).toBe(0);
    expect(database.sessions.size).toBe(0);
  }, 15000);

  it('preserves an account when login persistence fails and permits a later login', async () => {
    const account = await register();
    const originalAccount = structuredClone(
      database.accounts.get(account.id)!,
    );

    const verify = vi.spyOn(passwords(), 'verifyPassword');
    const issue = vi.spyOn(tokens(), 'issue');

    let sessionPersistenceReached = false;
    let attemptsAtPersistence: number | undefined;
    let parentSequencesAtPersistence: bigint[] | undefined;

    database.createSession.mockImplementationOnce(async () => {
      sessionPersistenceReached = true;

      // The successful reservation has already been consumed
      // inside the session transaction, but not yet committed.
      attemptsAtPersistence = database.attempts.size;
      parentSequencesAtPersistence = [...database.parents.values()];

      throw new Error('Confidential synthetic session persistence failure');
    });

    await expect(login()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(sessionPersistenceReached).toBe(true);
    expect(attemptsAtPersistence).toBe(0);
    expect(parentSequencesAtPersistence).toEqual([0n]);
    expect(verify).toHaveBeenCalledOnce();
    expect(database.createSession).toHaveBeenCalledOnce();
    expect(database.prisma.$transaction).toHaveBeenCalledTimes(3);

    expect(issue).not.toHaveBeenCalled();
    expect(database.accounts.size).toBe(1);
    expect(database.accounts.get(account.id)).toEqual(originalAccount);
    expect(database.sessions.size).toBe(0);
    expect(database.attempts.size).toBe(0);
    expect(database.parents.size).toBe(1);
    expect([...database.parents.values()]).toEqual([0n]);

    const result = await login();

    expect(result.userId).toBe(account.id);
    expect(database.sessions.size).toBe(1);
    expect(database.accounts.get(account.id)).toEqual(originalAccount);
    expect(database.createSession).toHaveBeenCalledTimes(2);
    expect(database.prisma.$transaction).toHaveBeenCalledTimes(5);
    expect(database.attempts.size).toBe(0);
    expect([...database.parents.values()]).toEqual([0n]);
    expect(issue).toHaveBeenCalledOnce();
  }, 15000);

  it('does not change email verification state during internal login', async () => {
    const account = await register();

    expect(account.emailVerified).toBe(false);

    await login();

    expect(
      database.accounts.get(account.id)!.emailVerifiedAt,
    ).toBeNull();
  }, 15000);

  it('does not replace the registered password hash during login', async () => {
    const account = await register();

    const originalHash =
      database.accounts.get(account.id)!.passwordHash;

    const hash = vi.spyOn(passwords(), 'hashPassword');
    const rehash = vi.spyOn(passwords(), 'needsRehash');

    await login();

    expect(hash).not.toHaveBeenCalled();
    expect(rehash).not.toHaveBeenCalled();

    expect(
      database.accounts.get(account.id)!.passwordHash,
    ).toBe(originalHash);
  }, 15000);
});
