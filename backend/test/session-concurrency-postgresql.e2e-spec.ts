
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

describe('Actual PostgreSQL credential concurrency', () => {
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
    // Existing isolated databases may contain valid
    // historical refresh-token fixtures from earlier tests.
    const crossTableCollisions = await prisma.$queryRaw<
      Array<{ count: number }>
    >`
      SELECT COUNT(*)::integer AS count
      FROM "AuthSession" AS session
      JOIN "AuthRefreshTokenHistory" AS history
        ON session."refreshTokenHash" = history."tokenHash"
    `;

    expect(crossTableCollisions).toEqual([{ count: 0 }]);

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

  it('verifies the isolated database before concurrency tests', () => {
    expect(databaseVerified).toBe(true);
  });

  it('rejects stale credentials after a concurrent password change commits', async () => {
    const account = await createVerifiedAccount();

    const replacement = await passwords.hashPassword(
      ' ReplacementConcurrencyPassword456! ',
    );

    let login:
      | Promise<PromiseSettledResult<CreatedSessionCredentials>>
      | undefined;

    try {
      await prisma.$transaction(async tx => {
        await configureSessionTransaction(tx);

        expect(
          await lockSessionUser(tx, account.userId),
        ).toBe(true);

        const [connection] = await tx.$queryRaw<
          Array<{ pid: number }>
        >`SELECT pg_backend_pid() AS pid`;

        await tx.user.update({
          where: { id: account.userId },
          data: { passwordHash: replacement },
        });

        login = sessions.createForVerifiedPassword(
          account.userId,
          account.passwordHash,
        ).then(
          value => ({ status: 'fulfilled', value } as const),
          reason => ({ status: 'rejected', reason } as const),
        );

        await waitForBlockedTransaction(connection.pid);

        expect(await sessionsFor(account.userId))
          .toHaveLength(0);

      }, SESSION_TRANSACTION_OPTIONS);

      if (!login) {
        throw new Error('Concurrent login was not started.');
      }

      const result = await login;

      expect(result.status).toBe('rejected');

      if (result.status === 'rejected') {
        expect(result.reason).toMatchObject({
          status: 401,
          message: 'Invalid authentication credentials.',
        });
      }

      expect(await sessionsFor(account.userId))
        .toHaveLength(0);

      const updated = await prisma.user.findUniqueOrThrow({
        where: { id: account.userId },
      });

      expect(updated.passwordHash).toBe(replacement);

      expect(await passwords.verifyPassword(
        ' ReplacementConcurrencyPassword456! ',
        replacement,
      )).toBe(true);

      await sessions.createForVerifiedPassword(
        account.userId,
        replacement,
      );

      expect(await sessionsFor(account.userId))
        .toHaveLength(1);

    } finally {
      await login;
    }
  }, 15000);

  it('allows valid credentials after a concurrent password change rolls back', async () => {
    const account = await createVerifiedAccount();

    const replacement = await passwords.hashPassword(
      ' RolledBackConcurrencyPassword789! ',
    );

    const rollback = new Error(
      'Intentional synthetic password change rollback',
    );

    let login:
      | Promise<PromiseSettledResult<CreatedSessionCredentials>>
      | undefined;

    try {
      await expect(
        prisma.$transaction(async tx => {
          await configureSessionTransaction(tx);

          expect(
            await lockSessionUser(tx, account.userId),
          ).toBe(true);

          const [connection] = await tx.$queryRaw<
            Array<{ pid: number }>
          >`SELECT pg_backend_pid() AS pid`;

          await tx.user.update({
            where: { id: account.userId },
            data: { passwordHash: replacement },
          });

          login = sessions.createForVerifiedPassword(
            account.userId,
            account.passwordHash,
          ).then(
            value => ({ status: 'fulfilled', value } as const),
            reason => ({ status: 'rejected', reason } as const),
          );

          await waitForBlockedTransaction(connection.pid);

          throw rollback;

        }, SESSION_TRANSACTION_OPTIONS),
      ).rejects.toBe(rollback);

      if (!login) {
        throw new Error('Concurrent login was not started.');
      }

      const result = await login;

      expect(result.status).toBe('fulfilled');

      const stored = await prisma.user.findUniqueOrThrow({
        where: { id: account.userId },
      });

      expect(stored.passwordHash).toBe(account.passwordHash);

      const persisted = await sessionsFor(account.userId);

      expect(persisted).toHaveLength(1);
      expect(persisted[0].revokedAt).toBeNull();

      if (result.status === 'fulfilled') {
        expect(persisted[0].id)
          .toBe(result.value.sessionId);
      }

    } finally {
      await login;
    }
  }, 15000);

  it('serializes simultaneous valid logins and creates independent sessions', async () => {
    const account = await createVerifiedAccount();

    const logins: Array<
      Promise<PromiseSettledResult<CreatedSessionCredentials>>
    > = [];

    try {
      await prisma.$transaction(async tx => {
        await configureSessionTransaction(tx);

        expect(
          await lockSessionUser(tx, account.userId),
        ).toBe(true);

        const [connection] = await tx.$queryRaw<
          Array<{ pid: number }>
        >`SELECT pg_backend_pid() AS pid`;

        for (let index = 0; index < 3; index++) {
          logins.push(
            sessions.createForVerifiedPassword(
              account.userId,
              account.passwordHash,
            ).then(
              value => ({ status: 'fulfilled', value } as const),
              reason => ({ status: 'rejected', reason } as const),
            ),
          );
        }

        await waitForBlockedTransaction(connection.pid);

        expect(await sessionsFor(account.userId))
          .toHaveLength(0);

      }, SESSION_TRANSACTION_OPTIONS);

      const results = await Promise.all(logins);

      expect(results).toHaveLength(3);

      expect(
        results.every(result => result.status === 'fulfilled'),
      ).toBe(true);

      const persisted = await sessionsFor(account.userId);

      expect(persisted).toHaveLength(3);

      expect(
        new Set(persisted.map(row => row.id)).size,
      ).toBe(3);

      expect(
        new Set(persisted.map(row => row.refreshTokenHash)).size,
      ).toBe(3);

      expect(
        persisted.every(row => row.revokedAt === null),
      ).toBe(true);

      for (const result of results) {
        if (result.status === 'fulfilled') {
          const row = persisted.find(
            item => item.id === result.value.sessionId,
          );

          expect(row?.refreshTokenHash).toBe(
            refreshTokens.hashPresentedToken(
              result.value.refreshToken,
            ),
          );
        }
      }

    } finally {
      await Promise.all(logins);
    }
  }, 15000);

  it('revokes a session created immediately before a concurrent simulated password reset', async () => {
    const account = await createVerifiedAccount();

    const existing = await sessions.createForVerifiedPassword(
      account.userId,
      account.passwordHash,
    );

    const replacement = await passwords.hashPassword(
      ' ReverseConcurrencyPassword987! ',
    );

    const {
      lockRefreshTokenHash,
    } = await import(
      '../src/auth/session/session-transaction.policy.js'
    );

    const generated = refreshTokens.generate();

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

    const controlledSessions = new SessionCreationService(
      prisma,
      new ControlledRefreshTokenService(),
      config,
    );

    type ResetResult = {
      revokedCount: number;
    };

    let login:
      | Promise<PromiseSettledResult<CreatedSessionCredentials>>
      | undefined;

    let reset:
      | Promise<PromiseSettledResult<ResetResult>>
      | undefined;

    async function findBlockedPid(
      blockerPid: number,
      deadline: number,
    ): Promise<number> {
      while (performance.now() < deadline) {
        const rows = await prisma.$queryRaw<
          Array<{ pid: number }>
        >`
          SELECT activity.pid
          FROM pg_stat_activity AS activity
          WHERE activity.datname = current_database()
            AND activity.wait_event_type = 'Lock'
            AND ${blockerPid}::integer =
              ANY(pg_blocking_pids(activity.pid))
          ORDER BY activity.pid
        `;

        if (rows.length === 1) {
          return rows[0].pid;
        }

        await delay(10);
      }

      throw new Error(
        'Expected reverse-order lock contention was not observed.',
      );
    }

    try {
      await prisma.$transaction(async tx => {
        await configureSessionTransaction(tx);

        await lockRefreshTokenHash(
          tx,
          generated.tokenHash,
        );

        const [connection] = await tx.$queryRaw<
          Array<{ pid: number }>
        >`SELECT pg_backend_pid() AS pid`;

        const deadline = performance.now() + 2000;

        login = controlledSessions.createForVerifiedPassword(
          account.userId,
          account.passwordHash,
        ).then(
          value => ({ status: 'fulfilled', value } as const),
          reason => ({ status: 'rejected', reason } as const),
        );

        const loginPid = await findBlockedPid(
          connection.pid,
          deadline,
        );

        console.log(
          'PASS: Login holds user lock and waits for hash lock.',
        );

        reset = prisma.$transaction(async resetTx => {
          await configureSessionTransaction(resetTx);

          expect(
            await lockSessionUser(resetTx, account.userId),
          ).toBe(true);

          await resetTx.user.update({
            where: { id: account.userId },
            data: { passwordHash: replacement },
          });

          const revokedAt = new Date();

          const result = await resetTx.authSession.updateMany({
            where: {
              userId: account.userId,
              revokedAt: null,
            },
            data: { revokedAt },
          });

          return { revokedCount: result.count };

        }, SESSION_TRANSACTION_OPTIONS).then(
          value => ({ status: 'fulfilled', value } as const),
          reason => ({ status: 'rejected', reason } as const),
        );

        const resetPid = await findBlockedPid(
          loginPid,
          deadline,
        );

        expect(resetPid).not.toBe(loginPid);
        expect(resetPid).not.toBe(connection.pid);

        console.log(
          'PASS: Simulated reset waits for the login user lock.',
        );

        const beforeRelease = await sessionsFor(account.userId);

        expect(beforeRelease).toHaveLength(1);
        expect(beforeRelease[0].id).toBe(existing.sessionId);
        expect(beforeRelease[0].revokedAt).toBeNull();

        // Commit this coordinating transaction to release
        // the advisory lock and allow the real login to finish.

      }, SESSION_TRANSACTION_OPTIONS);

      if (!login || !reset) {
        throw new Error(
          'Reverse-order transactions were not started.',
        );
      }

      const loginResult = await login;
      const resetResult = await reset;

      expect(loginResult.status).toBe('fulfilled');
      expect(resetResult.status).toBe('fulfilled');

      if (
        loginResult.status !== 'fulfilled' ||
        resetResult.status !== 'fulfilled'
      ) {
        throw new Error(
          'Reverse-order transactions did not complete.',
        );
      }

      expect(resetResult.value.revokedCount).toBe(2);

      const persisted = await sessionsFor(account.userId);

      expect(persisted).toHaveLength(2);

      expect(
        persisted.map(row => row.id).sort(),
      ).toEqual([
        existing.sessionId,
        loginResult.value.sessionId,
      ].sort());

      expect(
        persisted.every(row => row.revokedAt !== null),
      ).toBe(true);

      expect(
        persisted.find(
          row => row.id === loginResult.value.sessionId,
        )?.refreshTokenHash,
      ).toBe(generated.tokenHash);

      const updated = await prisma.user.findUniqueOrThrow({
        where: { id: account.userId },
      });

      expect(updated.passwordHash).toBe(replacement);

      await expect(
        sessions.createForVerifiedPassword(
          account.userId,
          account.passwordHash,
        ),
      ).rejects.toMatchObject({ status: 401 });

      expect(
        await prisma.authSession.count({
          where: {
            userId: account.userId,
            revokedAt: null,
          },
        }),
      ).toBe(0);

      console.log(
        'PASS: Both old-password sessions revoked atomically.',
      );

      const fresh = await sessions.createForVerifiedPassword(
        account.userId,
        replacement,
      );

      const finalSessions = await sessionsFor(account.userId);

      expect(finalSessions).toHaveLength(3);

      const active = finalSessions.filter(
        row => row.revokedAt === null,
      );

      expect(active).toHaveLength(1);
      expect(active[0].id).toBe(fresh.sessionId);

      console.log(
        'PASS: Only the new-password session remains active.',
      );

    } finally {
      await Promise.all([login, reset]);
    }
  }, 15000);

  it('rejects session creation after a PostgreSQL user row lock timeout and permits retry', async () => {
    requireVerifiedDatabase();

    const account = await createVerifiedAccount();

    const userBefore = await prisma.user.findUniqueOrThrow({
      where: { id: account.userId },
    });

    const sessionCountBefore = await prisma.authSession.count();

    let pending:
      | Promise<PromiseSettledResult<CreatedSessionCredentials>>
      | undefined;

    try {
      await prisma.$transaction(async tx => {
        await configureSessionTransaction(tx);

        expect(
          await lockSessionUser(tx, account.userId),
        ).toBe(true);

        const [connection] = await tx.$queryRaw<
          Array<{ pid: number }>
        >`SELECT pg_backend_pid() AS pid`;

        const startedAt = performance.now();

        pending = sessions.createForVerifiedPassword(
          account.userId,
          account.passwordHash,
        ).then(
          value => ({ status: 'fulfilled', value } as const),
          reason => ({ status: 'rejected', reason } as const),
        );

        await waitForBlockedTransaction(connection.pid);

        console.log('PASS: Actual PostgreSQL user row lock contention observed.');

        // Keep the blocking transaction open until the
        // session creation transaction reaches its lock timeout.
        const result = await pending;

        const elapsedMs = performance.now() - startedAt;

        expect(result.status).toBe('rejected');

        if (result.status !== 'rejected') {
          throw new Error('Session unexpectedly created during lock contention.');
        }

        expect(result.reason).toMatchObject({
          status: 503,
          message: 'Authentication temporarily unavailable. Please try again.',
        });

        expect(elapsedMs).toBeGreaterThanOrEqual(2800);
        expect(elapsedMs).toBeLessThan(9000);

        expect(await sessionsFor(account.userId)).toHaveLength(0);

        expect(await prisma.authSession.count())
          .toBe(sessionCountBefore);

        console.log(
          `PASS: User row lock timeout safely rejected after ${Math.round(elapsedMs)} ms.`,
        );

        console.log('PASS: No session persisted during timeout.');

      }, SESSION_TRANSACTION_OPTIONS);

    } finally {
      await pending;
    }

    const userAfter = await prisma.user.findUniqueOrThrow({
      where: { id: account.userId },
    });

    expect(userAfter).toEqual(userBefore);

    const credentials = await sessions.createForVerifiedPassword(
      account.userId,
      account.passwordHash,
    );

    const persisted = await sessionsFor(account.userId);

    expect(persisted).toHaveLength(1);
    expect(persisted[0].id).toBe(credentials.sessionId);
    expect(persisted[0].revokedAt).toBeNull();

    expect(await prisma.authSession.count())
      .toBe(sessionCountBefore + 1);

    console.log('PASS: Account unchanged after timeout.');
    console.log('PASS: Session creation recovered after lock release.');
  }, 20000);

  it('rejects session creation after a PostgreSQL advisory lock timeout and permits retry', async () => {
    requireVerifiedDatabase();

    const account = await createVerifiedAccount();

    const userBefore = await prisma.user.findUniqueOrThrow({
      where: { id: account.userId },
    });

    const sessionCountBefore = await prisma.authSession.count();

    const historyCountBefore =
      await prisma.authRefreshTokenHistory.count();

    const generated = refreshTokens.generate();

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

    const service = new SessionCreationService(
      prisma,
      new ControlledRefreshTokenService(),
      config,
    );

    const {
      lockRefreshTokenHash,
      isRefreshTokenHashAvailable,
    } = await import(
      '../src/auth/session/session-transaction.policy.js'
    );

    let pending:
      | Promise<PromiseSettledResult<CreatedSessionCredentials>>
      | undefined;

    try {
      await prisma.$transaction(async tx => {
        await configureSessionTransaction(tx);

        await lockRefreshTokenHash(tx, generated.tokenHash);

        expect(await isRefreshTokenHashAvailable(
          tx,
          generated.tokenHash,
        )).toBe(true);

        const [connection] = await tx.$queryRaw<
          Array<{ pid: number }>
        >`SELECT pg_backend_pid() AS pid`;

        const startedAt = performance.now();

        pending = service.createForVerifiedPassword(
          account.userId,
          account.passwordHash,
        ).then(
          value => ({ status: 'fulfilled', value } as const),
          reason => ({ status: 'rejected', reason } as const),
        );

        await waitForBlockedTransaction(connection.pid);

        const waiters = await prisma.$queryRaw<
          Array<{ pid: number; waitEvent: string }>
        >`
          SELECT
            activity.pid,
            activity.wait_event AS "waitEvent"
          FROM pg_stat_activity AS activity
          WHERE activity.datname = current_database()
            AND activity.wait_event_type = 'Lock'
            AND activity.wait_event = 'advisory'
            AND ${connection.pid}::integer =
              ANY(pg_blocking_pids(activity.pid))
        `;

        expect(waiters).toHaveLength(1);

        expect(waiters[0].pid).not.toBe(connection.pid);

        console.log(
          'PASS: Actual PostgreSQL advisory lock contention observed.',
        );

        // Keep the advisory lock until session creation
        // reaches its configured PostgreSQL lock timeout.

        const result = await pending;

        const elapsedMs = performance.now() - startedAt;

        expect(result.status).toBe('rejected');

        if (result.status !== 'rejected') {
          throw new Error(
            'Session unexpectedly created during advisory lock contention.',
          );
        }

        expect(result.reason).toMatchObject({
          status: 503,
          message: 'Authentication temporarily unavailable. Please try again.',
        });

        expect(elapsedMs).toBeGreaterThanOrEqual(2800);
        expect(elapsedMs).toBeLessThan(9000);

        expect(await sessionsFor(account.userId)).toHaveLength(0);

        expect(await prisma.authSession.count())
          .toBe(sessionCountBefore);

        expect(await prisma.authRefreshTokenHistory.count())
          .toBe(historyCountBefore);

        expect(await isRefreshTokenHashAvailable(
          tx,
          generated.tokenHash,
        )).toBe(true);

        console.log(
          `PASS: Advisory lock timeout safely rejected after ${Math.round(elapsedMs)} ms.`,
        );

        console.log(
          'PASS: No session or historical hash persisted during timeout.',
        );

      }, SESSION_TRANSACTION_OPTIONS);

    } finally {
      await pending;
    }

    const userAfter = await prisma.user.findUniqueOrThrow({
      where: { id: account.userId },
    });

    expect(userAfter).toEqual(userBefore);

    console.log('PASS: Account unchanged after advisory timeout.');

    // Retry using the same genuine token and hash.

    const credentials = await service.createForVerifiedPassword(
      account.userId,
      account.passwordHash,
    );

    const persisted = await sessionsFor(account.userId);

    expect(persisted).toHaveLength(1);

    expect(persisted[0].id).toBe(credentials.sessionId);
    expect(persisted[0].userId).toBe(account.userId);
    expect(persisted[0].refreshTokenHash).toBe(generated.tokenHash);
    expect(persisted[0].revokedAt).toBeNull();

    expect(credentials.refreshToken).toBe(generated.token);

    expect(await prisma.authSession.count())
      .toBe(sessionCountBefore + 1);

    expect(await prisma.authRefreshTokenHistory.count())
      .toBe(historyCountBefore);

    expect(JSON.stringify(persisted[0]))
      .not.toContain(generated.token);

    console.log(
      'PASS: Same hash successfully allocated after advisory lock release.',
    );

    console.log(
      'PASS: No plaintext refresh token persisted.',
    );

  }, 20000);


  it('rolls back an actual PostgreSQL session insertion failure and permits retry', async () => {
    requireVerifiedDatabase();

    // Verify the actual database again immediately before
    // introducing temporary test-only database objects.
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

    expect(identity).toEqual([{
      database: expectedDatabase,
      schema: 'public',
      oid: expectedOid,
    }]);

    const account = await createVerifiedAccount();

    const userBefore = await prisma.user.findUniqueOrThrow({
      where: { id: account.userId },
    });

    const sessionCountBefore = await prisma.authSession.count();

    const historyCountBefore =
      await prisma.authRefreshTokenHistory.count();

    const generated = refreshTokens.generate();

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

    const service = new SessionCreationService(
      prisma,
      new ControlledRefreshTokenService(),
      config,
    );

    const {
      lockRefreshTokenHash,
      isRefreshTokenHashAvailable,
    } = await import(
      '../src/auth/session/session-transaction.policy.js'
    );

    // Validate the generated UUID before using it in DDL.
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
        .test(account.userId)
    ) {
      throw new Error('Invalid synthetic account identifier.');
    }

    const existingObjects = await prisma.$queryRaw<
      Array<{ count: number }>
    >`
      SELECT (
        (SELECT COUNT(*)
         FROM pg_trigger
         WHERE tgname = 'session_test_insert_failure'
           AND NOT tgisinternal)
        +
        (SELECT COUNT(*)
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname = 'session_test_insert_failure_fn')
        +
        (SELECT COUNT(*)
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname = 'session_test_insert_failure_seq')
      )::integer AS count
    `;

    expect(existingObjects).toEqual([{ count: 0 }]);

    let objectsInstalled = false;

    try {
      // Install all temporary objects atomically.
      await prisma.$transaction(async tx => {
        await configureSessionTransaction(tx);

        await tx.$executeRawUnsafe(`
          CREATE SEQUENCE public.session_test_insert_failure_seq
          START WITH 1
          INCREMENT BY 1
        `);

        await tx.$executeRawUnsafe(`
          CREATE FUNCTION public.session_test_insert_failure_fn()
          RETURNS trigger
          LANGUAGE plpgsql
          AS $body$
          BEGIN
            PERFORM nextval(
              'public.session_test_insert_failure_seq'::regclass
            );

            RAISE EXCEPTION
              'Synthetic session insertion failure'
              USING ERRCODE = 'P0001';

            RETURN NEW;
          END;
          $body$
        `);

        await tx.$executeRawUnsafe(`
          CREATE TRIGGER session_test_insert_failure
          AFTER INSERT ON public."AuthSession"
          FOR EACH ROW
          WHEN (NEW."userId" = '${account.userId}'::uuid)
          EXECUTE FUNCTION
            public.session_test_insert_failure_fn()
        `);

      }, SESSION_TRANSACTION_OPTIONS);

      objectsInstalled = true;

      const before = await prisma.$queryRaw<
        Array<{ value: number; called: boolean }>
      >`
        SELECT
          last_value::integer AS value,
          is_called AS called
        FROM public.session_test_insert_failure_seq
      `;

      expect(before).toEqual([{
        value: 1,
        called: false,
      }]);

      const result = await service.createForVerifiedPassword(
        account.userId,
        account.passwordHash,
      ).then(
        value => ({ status: 'fulfilled', value } as const),
        reason => ({ status: 'rejected', reason } as const),
      );

      expect(result.status).toBe('rejected');

      if (result.status !== 'rejected') {
        throw new Error(
          'Credentials unexpectedly returned after insertion failure.',
        );
      }

      expect(result.reason).toMatchObject({
        status: 503,
        message: 'Authentication temporarily unavailable. Please try again.',
      });

      expect(result.reason.getResponse()).toEqual({
        statusCode: 503,
        message: 'Authentication temporarily unavailable. Please try again.',
        error: 'Service Unavailable',
      });

      // PostgreSQL sequence advancement is not rolled back.
      // This proves the AFTER INSERT trigger actually executed.
      const after = await prisma.$queryRaw<
        Array<{ value: number; called: boolean }>
      >`
        SELECT
          last_value::integer AS value,
          is_called AS called
        FROM public.session_test_insert_failure_seq
      `;

      expect(after).toEqual([{
        value: 1,
        called: true,
      }]);

      console.log(
        'PASS: Actual PostgreSQL AFTER INSERT failure observed.',
      );

      console.log(
        'PASS: Generic 503 returned without credentials.',
      );

      expect(await sessionsFor(account.userId)).toHaveLength(0);

      expect(await prisma.authSession.count())
        .toBe(sessionCountBefore);

      expect(await prisma.authRefreshTokenHistory.count())
        .toBe(historyCountBefore);

      expect(await prisma.user.findUniqueOrThrow({
        where: { id: account.userId },
      })).toEqual(userBefore);

      console.log(
        'PASS: Failed insertion left no session or historical hash.',
      );

      console.log(
        'PASS: Account unchanged after insertion rollback.',
      );

      // Verify that both transaction locks can be acquired
      // again and that the attempted token hash is available.
      await prisma.$transaction(async tx => {
        await configureSessionTransaction(tx);

        expect(
          await lockSessionUser(tx, account.userId),
        ).toBe(true);

        await lockRefreshTokenHash(tx, generated.tokenHash);

        expect(
          await isRefreshTokenHashAvailable(
            tx,
            generated.tokenHash,
          ),
        ).toBe(true);

      }, SESSION_TRANSACTION_OPTIONS);

      console.log(
        'PASS: User and advisory locks released after rollback.',
      );

    } finally {
      if (objectsInstalled) {
        await prisma.$transaction(async tx => {
          await configureSessionTransaction(tx);

          await tx.$executeRawUnsafe(`
            DROP TRIGGER session_test_insert_failure
            ON public."AuthSession"
          `);

          await tx.$executeRawUnsafe(`
            DROP FUNCTION public.session_test_insert_failure_fn()
          `);

          await tx.$executeRawUnsafe(`
            DROP SEQUENCE public.session_test_insert_failure_seq
          `);

        }, SESSION_TRANSACTION_OPTIONS);
      }
    }

    const remainingObjects = await prisma.$queryRaw<
      Array<{ count: number }>
    >`
      SELECT (
        (SELECT COUNT(*)
         FROM pg_trigger
         WHERE tgname = 'session_test_insert_failure'
           AND NOT tgisinternal)
        +
        (SELECT COUNT(*)
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname = 'session_test_insert_failure_fn')
        +
        (SELECT COUNT(*)
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname = 'session_test_insert_failure_seq')
      )::integer AS count
    `;

    expect(remainingObjects).toEqual([{ count: 0 }]);

    console.log(
      'PASS: Temporary trigger, function and sequence removed.',
    );

    const credentials = await service.createForVerifiedPassword(
      account.userId,
      account.passwordHash,
    );

    const persisted = await sessionsFor(account.userId);

    expect(persisted).toHaveLength(1);

    expect(persisted[0].id).toBe(credentials.sessionId);
    expect(persisted[0].userId).toBe(account.userId);
    expect(persisted[0].refreshTokenHash).toBe(generated.tokenHash);
    expect(persisted[0].revokedAt).toBeNull();

    expect(credentials.refreshToken).toBe(generated.token);

    expect(await prisma.authSession.count())
      .toBe(sessionCountBefore + 1);

    expect(await prisma.authRefreshTokenHistory.count())
      .toBe(historyCountBefore);

    expect(await prisma.user.findUniqueOrThrow({
      where: { id: account.userId },
    })).toEqual(userBefore);

    expect(JSON.stringify(persisted[0]))
      .not.toContain(generated.token);

    console.log(
      'PASS: Same refresh-token hash successfully allocated after rollback.',
    );

    console.log(
      'PASS: No plaintext refresh token persisted.',
    );

  }, 30000);

});
