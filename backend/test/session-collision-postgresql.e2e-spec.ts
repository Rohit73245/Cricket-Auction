
import {
  configureSessionTransaction,
  lockSessionUser,
  SESSION_TRANSACTION_OPTIONS,
} from '../src/auth/session/session-transaction.policy.js';

import { setTimeout as delay } from 'node:timers/promises';

import 'reflect-metadata';

import { Test, type TestingModule } from '@nestjs/testing';

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';

import {
  createHash,
  randomBytes,
  randomUUID,
} from 'node:crypto';

import { PrismaService } from '../src/prisma.service.js';

import {
  AUTH_CONFIG,
} from '../src/config/auth-config.module.js';

import {
  parseAuthConfig,
} from '../src/config/auth.config.js';

import {
  AccountModule,
} from '../src/auth/account/account.module.js';

import {
  AccountCreationService,
} from '../src/auth/account/account-creation.service.js';

import {
  PasswordHashService,
} from '../src/auth/password/password-hash.service.js';

import {
  SessionModule,
} from '../src/auth/session/session.module.js';

import {
  SessionCreationService,
  type CreatedSessionCredentials,
} from '../src/auth/session/session-creation.service.js';

import {
  RefreshTokenService,
} from '../src/auth/session/refresh-token.service.js';

import {
  isCanonicalRefreshToken,
  isCanonicalRefreshTokenHash,
} from '../src/auth/session/refresh-token.policy.js';

const expectedDatabase =
  process.env['SESSION_TEST_DATABASE'];

const expectedOid =
  process.env['SESSION_TEST_DATABASE_OID'];

const databaseUrl =
  process.env['DATABASE_URL'];

const password =
  ' SyntheticSessionPassword123! ';

const thirtyDaysMs =
  30 * 24 * 60 * 60 * 1000;

let module: TestingModule | undefined;
let prisma: PrismaService;
let accounts: AccountCreationService;
let passwords: PasswordHashService;
let sessions: SessionCreationService;
let refreshTokens: RefreshTokenService;

let databaseVerified = false;

function requireVerifiedDatabase(): void {
  if (!databaseVerified) {
    throw new Error('Isolated database not verified');
  }
}

function validateConnectionConfiguration(): void {
  if (
    !expectedDatabase ||
    !/^cricket_session_test_[0-9a-f]{16}$/.test(
      expectedDatabase,
    ) ||
    !expectedOid ||
    !/^[1-9][0-9]*$/.test(expectedOid) ||
    !Number.isSafeInteger(Number(expectedOid)) ||
    Number(expectedOid) > 4294967295 ||
    expectedOid === '25368' ||
    !databaseUrl
  ) {
    throw new Error('Missing isolated session database configuration');
  }

  const url = new URL(databaseUrl);

  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== 'localhost' ||
    url.port !== '5432' ||
    url.pathname !== `/${expectedDatabase}` ||
    url.searchParams.get('schema') !== 'public' ||
    url.searchParams.size !== 1 ||
    url.hash !== ''
  ) {
    throw new Error('Unsafe session test database connection');
  }
}

function registration() {
  return {
    fullName: 'Synthetic Session Account',
    username: `Sess_${randomBytes(5).toString('hex')}`,
    email: `${randomUUID()}@example.com`,
    password,
    confirmPassword: password,
  };
}

async function createVerifiedAccount() {
  requireVerifiedDatabase();

  const account =
    await accounts.createPasswordAccount(registration());

  const stored = await prisma.user.findUniqueOrThrow({
    where: { id: account.id },
  });

  if (stored.passwordHash === null) {
    throw new Error('Missing synthetic password hash');
  }

  expect(
    await passwords.verifyPassword(
      password,
      stored.passwordHash,
    ),
  ).toBe(true);

  return {
    userId: account.id,
    passwordHash: stored.passwordHash,
  };
}

async function createSession() {
  const account = await createVerifiedAccount();

  const credentials =
    await sessions.createForVerifiedPassword(
      account.userId,
      account.passwordHash,
    );

  return { account, credentials };
}

async function findStoredSession(
  credentials: CreatedSessionCredentials,
) {
  requireVerifiedDatabase();

  return prisma.authSession.findUniqueOrThrow({
    where: { id: credentials.sessionId },
  });
}

describe('Actual PostgreSQL refresh-token hash collisions', () => {
  beforeAll(async () => {
    validateConnectionConfiguration();

    const config = parseAuthConfig({
      NODE_ENV: 'test',
      FRONTEND_URL: 'http://localhost:4200',
      AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
      AUTH_COOKIE_SECURE: 'false',
      AUTH_REFRESH_TOKEN_TTL_SECONDS: '2592000',
    });

    module = await Test.createTestingModule({
      imports: [AccountModule, SessionModule],
    })
      .overrideProvider(AUTH_CONFIG)
      .useValue(config)
      .compile();

    prisma = module.get(PrismaService);

    await module.init();

    const identity = await prisma.$queryRaw<
      Array<{
        database: string;
        schema: string;
        oid: string;
      }>
    >`
      SELECT
        current_database() AS database,
        current_schema() AS schema,
        (
          SELECT oid::text
          FROM pg_database
          WHERE datname = current_database()
        ) AS oid
    `;

    expect(identity).toEqual([
      {
        database: expectedDatabase,
        schema: 'public',
        oid: expectedOid,
      },
    ]);



    expect(await prisma.authIdentity.count()).toBe(0);
    expect(await prisma.authToken.count()).toBe(0);
    expect(
      await prisma.authRefreshTokenHistory.count(),
    ).toBe(0);

    accounts = module.get(AccountCreationService);
    passwords = module.get(PasswordHashService);
    sessions = module.get(SessionCreationService);
    refreshTokens = module.get(RefreshTokenService);

    databaseVerified = true;

    console.log(
      `PASS: Actual Prisma identity verified: ${expectedDatabase}|public|${expectedOid}`,
    );
  }, 15000);

  afterAll(async () => {
    databaseVerified = false;
    await module?.close();
  }, 15000);

  async function waitForBlockedTransaction(
    blockerPid: number,
    minimumWaiters = 1,
  ): Promise<void> {
    const deadline = performance.now() + 2000;

    while (performance.now() < deadline) {
      const rows = await prisma.$queryRaw<
        Array<{ count: number }>
      >`
        SELECT COUNT(*)::integer AS count
        FROM pg_stat_activity AS activity
        WHERE activity.datname = current_database()
          AND activity.wait_event_type = 'Lock'
          AND ${blockerPid}::integer =
            ANY(pg_blocking_pids(activity.pid))
      `;

      if (rows[0]?.count >= minimumWaiters) {
        console.log(
          'PASS: Actual PostgreSQL lock contention observed.',
        );
        return;
      }

      await delay(20);
    }

    throw new Error(
      'Expected PostgreSQL lock contention was not observed.',
    );
  }

  async function sessionsFor(userId: string) {
    return prisma.authSession.findMany({
      where: { userId },
      orderBy: { id: 'asc' },
    });
  }

  function controlledService(
    generated: ReturnType<RefreshTokenService['generate']>,
  ) {
    class ControlledRefreshTokenService
      extends RefreshTokenService {
      override generate() {
        return generated;
      }
    }

    const config = parseAuthConfig({
      NODE_ENV: 'test',
      FRONTEND_URL: 'http://localhost:4200',
      AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
      AUTH_COOKIE_SECURE: 'false',
      AUTH_REFRESH_TOKEN_TTL_SECONDS: '2592000',
    });

    return new SessionCreationService(
      prisma,
      new ControlledRefreshTokenService(),
      config,
    );
  }

  const unavailable = {
    status: 503,
    message: 'Authentication temporarily unavailable. Please try again.',
  };

  it('rejects a collision with an existing current session hash', async () => {
    const owner = await createVerifiedAccount();
    const other = await createVerifiedAccount();

    const generated = refreshTokens.generate();
    const service = controlledService(generated);

    const first = await service.createForVerifiedPassword(
      owner.userId,
      owner.passwordHash,
    );

    const before = await findStoredSession(first);

    await expect(
      service.createForVerifiedPassword(
        other.userId,
        other.passwordHash,
      ),
    ).rejects.toMatchObject(unavailable);

    expect(await sessionsFor(other.userId)).toHaveLength(0);

    expect(await findStoredSession(first)).toEqual(before);

    expect(await prisma.authSession.count({
      where: {
        refreshTokenHash: generated.tokenHash,
      },
    })).toBe(1);

    console.log('PASS: Current hash collision rejected without mutation.');
  }, 15000);

  it('rejects a collision with a historical refresh-token hash', async () => {
    const { credentials } = await createSession();
    const other = await createVerifiedAccount();

    const generated = refreshTokens.generate();

    const {
      lockRefreshTokenHash,
      isRefreshTokenHashAvailable,
    } = await import(
      '../src/auth/session/session-transaction.policy.js'
    );

    const history = await prisma.$transaction(async tx => {
      await configureSessionTransaction(tx);

      await lockRefreshTokenHash(tx, generated.tokenHash);

      expect(await isRefreshTokenHashAvailable(
        tx,
        generated.tokenHash,
      )).toBe(true);

      return tx.authRefreshTokenHistory.create({
        data: {
          sessionId: credentials.sessionId,
          tokenHash: generated.tokenHash,
          consumedAt: new Date(),
        },
      });
    }, SESSION_TRANSACTION_OPTIONS);

    const before = await findStoredSession(credentials);

    await expect(
      controlledService(generated).createForVerifiedPassword(
        other.userId,
        other.passwordHash,
      ),
    ).rejects.toMatchObject(unavailable);

    expect(await sessionsFor(other.userId)).toHaveLength(0);

    expect(await prisma.authSession.count({
      where: {
        refreshTokenHash: generated.tokenHash,
      },
    })).toBe(0);

    expect(await prisma.authRefreshTokenHistory.findUniqueOrThrow({
      where: { id: history.id },
    })).toEqual(history);

    expect(await findStoredSession(credentials)).toEqual(before);

    console.log('PASS: Historical hash collision rejected without mutation.');
  }, 15000);

  it('allows only one concurrent allocation of an identical hash across users', async () => {
    const first = await createVerifiedAccount();
    const second = await createVerifiedAccount();

    const generated = refreshTokens.generate();
    const service = controlledService(generated);

    const { lockRefreshTokenHash } = await import(
      '../src/auth/session/session-transaction.policy.js'
    );

    const pending: Array<
      Promise<PromiseSettledResult<CreatedSessionCredentials>>
    > = [];

    try {
      await prisma.$transaction(async tx => {
        await configureSessionTransaction(tx);

        await lockRefreshTokenHash(tx, generated.tokenHash);

        const [connection] = await tx.$queryRaw<
          Array<{ pid: number }>
        >`SELECT pg_backend_pid() AS pid`;

        for (const account of [first, second]) {
          pending.push(
            service.createForVerifiedPassword(
              account.userId,
              account.passwordHash,
            ).then(
              value => ({ status: 'fulfilled', value } as const),
              reason => ({ status: 'rejected', reason } as const),
            ),
          );
        }

        await waitForBlockedTransaction(connection.pid);

        expect(await sessionsFor(first.userId)).toHaveLength(0);
        expect(await sessionsFor(second.userId)).toHaveLength(0);
      }, SESSION_TRANSACTION_OPTIONS);

      const results = await Promise.all(pending);

      const successes = results.filter(
        result => result.status === 'fulfilled',
      );

      const failures = results.filter(
        result => result.status === 'rejected',
      );

      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);

      for (const failure of failures) {
        if (failure.status === 'rejected') {
          expect(failure.reason).toMatchObject(unavailable);
        }
      }

      const stored = await prisma.authSession.findMany({
        where: {
          refreshTokenHash: generated.tokenHash,
        },
      });

      expect(stored).toHaveLength(1);
      expect(stored[0].revokedAt).toBeNull();

      expect([
        first.userId,
        second.userId,
      ]).toContain(stored[0].userId);

      for (const success of successes) {
        if (success.status === 'fulfilled') {
          expect(stored[0].id).toBe(success.value.sessionId);
          expect(stored[0].userId).toBe(success.value.userId);
        }
      }

      console.log('PASS: Exactly one concurrent identical-hash allocation succeeded.');
    } finally {
      await Promise.all(pending);
    }
  }, 15000);

  it('releases the advisory lock after rollback and permits subsequent allocation', async () => {
    const account = await createVerifiedAccount();
    const generated = refreshTokens.generate();

    const {
      lockRefreshTokenHash,
      isRefreshTokenHashAvailable,
    } = await import(
      '../src/auth/session/session-transaction.policy.js'
    );

    const rollback = new Error('Intentional synthetic hash lock rollback');

    let pending:
      | Promise<PromiseSettledResult<CreatedSessionCredentials>>
      | undefined;

    try {
      await expect(
        prisma.$transaction(async tx => {
          await configureSessionTransaction(tx);

          await lockRefreshTokenHash(tx, generated.tokenHash);

          expect(await isRefreshTokenHashAvailable(
            tx,
            generated.tokenHash,
          )).toBe(true);

          const [connection] = await tx.$queryRaw<
            Array<{ pid: number }>
          >`SELECT pg_backend_pid() AS pid`;

          pending = controlledService(generated)
            .createForVerifiedPassword(
              account.userId,
              account.passwordHash,
            ).then(
              value => ({ status: 'fulfilled', value } as const),
              reason => ({ status: 'rejected', reason } as const),
            );

          await waitForBlockedTransaction(connection.pid);

          expect(await sessionsFor(account.userId)).toHaveLength(0);

          throw rollback;
        }, SESSION_TRANSACTION_OPTIONS),
      ).rejects.toBe(rollback);

      if (!pending) {
        throw new Error('Concurrent allocation was not started.');
      }

      const result = await pending;

      expect(result.status).toBe('fulfilled');

      const stored = await sessionsFor(account.userId);

      expect(stored).toHaveLength(1);
      expect(stored[0].refreshTokenHash).toBe(generated.tokenHash);

      console.log('PASS: Advisory lock released after rollback.');
    } finally {
      await pending;
    }
  }, 15000);

  it('permits independent concurrent allocations of different hashes', async () => {
    const first = await createVerifiedAccount();
    const second = await createVerifiedAccount();

    const firstToken = refreshTokens.generate();
    const secondToken = refreshTokens.generate();

    expect(firstToken.tokenHash).not.toBe(secondToken.tokenHash);

    const results = await Promise.allSettled([
      controlledService(firstToken).createForVerifiedPassword(
        first.userId,
        first.passwordHash,
      ),
      controlledService(secondToken).createForVerifiedPassword(
        second.userId,
        second.passwordHash,
      ),
    ]);

    expect(results.every(
      result => result.status === 'fulfilled',
    )).toBe(true);

    const firstRows = await sessionsFor(first.userId);
    const secondRows = await sessionsFor(second.userId);

    expect(firstRows).toHaveLength(1);
    expect(secondRows).toHaveLength(1);

    expect(firstRows[0].refreshTokenHash).toBe(firstToken.tokenHash);
    expect(secondRows[0].refreshTokenHash).toBe(secondToken.tokenHash);

    expect(firstRows[0].id).not.toBe(secondRows[0].id);

    console.log('PASS: Different hashes allocated successfully.');
  }, 15000);
});
