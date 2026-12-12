import {
  SessionRefreshRateLimitService,
} from '../src/auth/rate-limit/session-refresh-rate-limit.service.js';

import {
  revokeAccountSessionsLocked,
} from '../src/auth/session/session-account-revocation.policy.js';

import { setTimeout as delay } from 'node:timers/promises';

import {
  configureSessionTransaction,
  lockSessionUser,
  lockAuthSession,
  lockRefreshTokenHash,
  isRefreshTokenHashAvailable,
  SESSION_TRANSACTION_OPTIONS,
} from '../src/auth/session/session-transaction.policy.js';

import 'reflect-metadata';


import { HttpException } from '@nestjs/common';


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

import {
  SessionRotationService,
} from '../src/auth/session/session-rotation.service.js';

import {
  SessionLookupService,
} from '../src/auth/session/session-lookup.service.js';

import {
  SessionRevocationService,
} from '../src/auth/session/session-revocation.service.js';

let lookup: SessionLookupService;
let revocation: SessionRevocationService;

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
let rotation: SessionRotationService;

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

async function snapshotSession(
  credentials: CreatedSessionCredentials,
) {
  requireVerifiedDatabase();

  return {
    session: await findStoredSession(credentials),
    history: await prisma.authRefreshTokenHistory.findMany({
      where: { sessionId: credentials.sessionId },
      orderBy: { id: 'asc' },
    }),
    account: await prisma.user.findUniqueOrThrow({
      where: { id: credentials.userId },
    }),
  };
}

async function expectRotationRejection(
  token: string,
  status: number,
  message: string,
): Promise<void> {
  try {
    await rotation.rotate(token);
  } catch (error) {
    expect(error).toBeInstanceOf(HttpException);

    if (!(error instanceof HttpException)) {
      throw error;
    }

    expect(error.getStatus()).toBe(status);
    expect(error.message).toBe(message);

    expect(JSON.stringify(error.getResponse()))
      .not.toContain(token);

    return;
  }

  throw new Error('Rejected token unexpectedly issued credentials');
}

describe('Session revocation PostgreSQL concurrency', () => {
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

    // Fresh databases remain the default.
    // Continuing a verified synthetic test run requires
    // an explicit expected baseline.
    const baseline =
      process.env['SESSION_TEST_EXPECTED_COUNTS'] ??
      '0|0|0|0|0';

    if (!/^(0|[1-9][0-9]*)(\|(0|[1-9][0-9]*)){4}$/.test(baseline)) {
      throw new Error('Invalid isolated database baseline');
    }

    const expectedCounts = baseline.split('|').map(Number);

    if (!expectedCounts.every(Number.isSafeInteger)) {
      throw new Error('Invalid isolated database counts');
    }

    expect(expectedCounts[2]).toBe(0);
    expect(expectedCounts[3]).toBe(0);

    const actualCounts = [
      await prisma.user.count(),
      await prisma.authSession.count(),
      await prisma.authIdentity.count(),
      await prisma.authToken.count(),
      await prisma.authRefreshTokenHistory.count(),
    ];

    expect(actualCounts).toEqual(expectedCounts);

    const collisions = await prisma.$queryRaw<
      Array<{ count: string }>
    >`
      SELECT COUNT(*)::text AS count
      FROM "AuthSession" AS s
      JOIN "AuthRefreshTokenHistory" AS h
        ON s."refreshTokenHash" = h."tokenHash"
    `;

    expect(collisions).toEqual([{ count: '0' }]);

    accounts = module.get(AccountCreationService);
    passwords = module.get(PasswordHashService);
    sessions = module.get(SessionCreationService);
    refreshTokens = module.get(RefreshTokenService);
    rotation = module.get(SessionRotationService);

    lookup = module.get(SessionLookupService);
    revocation = module.get(SessionRevocationService);

    databaseVerified = true;

    console.log(
      `PASS: Actual Prisma identity verified: ${expectedDatabase}|public|${expectedOid}`,
    );
  }, 15000);

  afterAll(async () => {
    databaseVerified = false;
    await module?.close();
  }, 15000);

  async function createAdditionalSession(
    account: Awaited<ReturnType<typeof createVerifiedAccount>>,
  ) {
    requireVerifiedDatabase();

    return sessions.createForVerifiedPassword(
      account.userId,
      account.passwordHash,
    );
  }

  async function makeExpired(
    credentials: CreatedSessionCredentials,
  ) {
    requireVerifiedDatabase();

    const now = Date.now();

    return prisma.authSession.update({
      where: {
        id: credentials.sessionId,
        userId: credentials.userId,
      },
      data: {
        createdAt: new Date(now - 120000),
        lastUsedAt: new Date(now - 90000),
        updatedAt: new Date(now - 90000),
        expiresAt: new Date(now - 60000),
      },
    });
  }

  function expectRevocationOnly(
    before: Awaited<ReturnType<typeof findStoredSession>>,
    after: Awaited<ReturnType<typeof findStoredSession>>,
  ) {
    expect(before.revokedAt).toBeNull();

    expect(after.revokedAt).toBeInstanceOf(Date);

    expect(after.updatedAt).toEqual(after.revokedAt);

    expect(after.revokedAt!.getTime())
      .toBeGreaterThanOrEqual(before.lastUsedAt.getTime());

    expect(after).toEqual({
      ...before,
      revokedAt: after.revokedAt,
      updatedAt: after.updatedAt,
    });
  }

  async function expectUnauthorized(
    operation: Promise<unknown>,
  ) {
    await expect(operation).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });
  }


  function settle<T>(
    operation: Promise<T>,
  ): Promise<PromiseSettledResult<T>> {
    return operation.then(
      value => ({ status: 'fulfilled', value } as const),
      reason => ({ status: 'rejected', reason } as const),
    );
  }

  function fulfilled<T>(result: PromiseSettledResult<T>): T {
    expect(result.status).toBe('fulfilled');

    if (result.status !== 'fulfilled') {
      throw new Error('Expected successful concurrent operation.');
    }

    return result.value;
  }

  async function observeWaiter(
    blockerPid: number,
    queryFragment: string,
    deadline: number,
  ): Promise<number> {
    while (performance.now() < deadline) {
      const rows = await prisma.$queryRaw<
        Array<{ pid: number; query: string }>
      >`
        SELECT activity.pid, activity.query
        FROM pg_stat_activity AS activity
        WHERE activity.datname = current_database()
          AND activity.wait_event_type = 'Lock'
          AND ${blockerPid}::integer =
            ANY(pg_blocking_pids(activity.pid))
      `;

      const matching = rows.filter(
        row => row.query.includes(queryFragment),
      );

      if (matching.length === 1) {
        return matching[0].pid;
      }

      await delay(10);
    }

    throw new Error(
      'Expected PostgreSQL lock contention not observed.',
    );
  }

  it.each([
    ['SINGLE', 'ROTATION_FIRST'],
    ['SINGLE', 'REVOCATION_FIRST'],
    ['ALL', 'ROTATION_FIRST'],
    ['ALL', 'REVOCATION_FIRST'],
  ] as const)(
    'serializes %s revocation with %s execution order',
    async (mode, order) => {
      requireVerifiedDatabase();

      const { account, credentials } = await createSession();

      const sibling = await createAdditionalSession(account);

      const unrelated = (await createSession()).credentials;

      const targetBefore = await snapshotSession(credentials);
      const siblingBefore = await snapshotSession(sibling);
      const unrelatedBefore = await snapshotSession(unrelated);

      const historyCount = await prisma.authRefreshTokenHistory.count();
      const sessionCount = await prisma.authSession.count();

      const generated = refreshTokens.generate();

      class ControlledRefreshTokenService
        extends RefreshTokenService {
        override generate() {
          return generated;
        }
      }

      const controlledRotation = new SessionRotationService(
        prisma,
        new ControlledRefreshTokenService(),
        module!.get(SessionRefreshRateLimitService),
      );

      function revoke() {
        return mode === 'SINGLE'
          ? revocation.revokeSession(
              account.userId,
              credentials.sessionId,
            )
          : revocation.revokeAllSessions(account.userId);
      }

      type RevocationResult = Awaited<ReturnType<typeof revoke>>;

      let rotating:
        | Promise<PromiseSettledResult<CreatedSessionCredentials>>
        | undefined;

      let revoking:
        | Promise<PromiseSettledResult<RevocationResult>>
        | undefined;

      try {
        await prisma.$transaction(async tx => {
          await configureSessionTransaction(tx);

          const [coordinator] = await tx.$queryRaw<
            Array<{ pid: number }>
          >`SELECT pg_backend_pid() AS pid`;

          const deadline = performance.now() + 2000;

          if (order === 'ROTATION_FIRST') {
            await lockRefreshTokenHash(tx, generated.tokenHash);

            expect(await isRefreshTokenHashAvailable(
              tx,
              generated.tokenHash,
            )).toBe(true);

            rotating = settle(
              controlledRotation.rotate(credentials.refreshToken),
            );

            const rotationPid = await observeWaiter(
              coordinator.pid,
              'pg_advisory_xact_lock',
              deadline,
            );

            revoking = settle<RevocationResult>(revoke());

            const revocationPid = await observeWaiter(
              rotationPid,
              '"User"',
              deadline,
            );

            expect(revocationPid).not.toBe(rotationPid);
            expect(revocationPid).not.toBe(coordinator.pid);

            console.log(
              `PASS: ${mode} revocation waits for rotation User lock.`,
            );
          } else {
            // Test-only coordinator holds the target session row.
            // Real revocation obtains the User lock before waiting
            // for this session row to become available.

            expect(await lockAuthSession(
              tx,
              account.userId,
              credentials.sessionId,
            )).toBe(true);

            revoking = settle<RevocationResult>(revoke());

            const revocationPid = await observeWaiter(
              coordinator.pid,
              '"AuthSession"',
              deadline,
            );

            rotating = settle(
              controlledRotation.rotate(credentials.refreshToken),
            );

            const rotationPid = await observeWaiter(
              revocationPid,
              '"User"',
              deadline,
            );

            expect(rotationPid).not.toBe(revocationPid);
            expect(rotationPid).not.toBe(coordinator.pid);

            console.log(
              `PASS: Rotation waits for ${mode} revocation User lock.`,
            );
          }

          // Uncommitted operations must not change externally
          // visible account, session or token-history state.

          expect(await snapshotSession(credentials))
            .toEqual(targetBefore);

          expect(await snapshotSession(sibling))
            .toEqual(siblingBefore);

          expect(await snapshotSession(unrelated))
            .toEqual(unrelatedBefore);

          // Commit the coordinator and release its lock.
        }, SESSION_TRANSACTION_OPTIONS);

        if (!rotating || !revoking) {
          throw new Error('Concurrent operations were not started.');
        }

        const rotationResult = await rotating;
        const revocationResult = fulfilled(await revoking);

        if (mode === 'SINGLE') {
          expect(revocationResult).toEqual({
            kind: 'REVOKED',
          });
        } else {
          expect(revocationResult).toEqual({
            kind: 'ACCOUNT_SESSIONS_REVOKED',
            revokedCount: 2,
          });
        }

        const targetAfter = await snapshotSession(credentials);
        const siblingAfter = await snapshotSession(sibling);

        expect(targetAfter.account).toEqual(targetBefore.account);
        expect(siblingAfter.account).toEqual(siblingBefore.account);

        expect(targetAfter.session.revokedAt).toBeInstanceOf(Date);
        expect(targetAfter.session.updatedAt)
          .toEqual(targetAfter.session.revokedAt);

        expect(targetAfter.session.revokedAt!.getTime())
          .toBeGreaterThanOrEqual(
            targetAfter.session.lastUsedAt.getTime(),
          );

        if (order === 'ROTATION_FIRST') {
          const rotated = fulfilled(rotationResult);

          expect(rotated.refreshToken).toBe(generated.token);
          expect(rotated.sessionId).toBe(credentials.sessionId);
          expect(rotated.userId).toBe(credentials.userId);
          expect(rotated.createdAt).toBe(credentials.createdAt);
          expect(rotated.expiresAt).toBe(credentials.expiresAt);

          expect(targetAfter.session).toEqual({
            ...targetBefore.session,
            refreshTokenHash: generated.tokenHash,
            lastUsedAt: targetAfter.session.lastUsedAt,
            updatedAt: targetAfter.session.revokedAt,
            revokedAt: targetAfter.session.revokedAt,
          });

          expect(targetAfter.history).toHaveLength(
            targetBefore.history.length + 1,
          );

          expect(targetAfter.history[0].tokenHash)
            .toBe(targetBefore.session.refreshTokenHash);

          expect(targetAfter.history[0].consumedAt)
            .toEqual(targetAfter.session.lastUsedAt);

          expect(await prisma.authRefreshTokenHistory.count())
            .toBe(historyCount + 1);

          await expectRotationRejection(
            generated.token,
            401,
            'Invalid authentication credentials.',
          );
        } else {
          expect(rotationResult.status).toBe('rejected');

          if (rotationResult.status !== 'rejected') {
            throw new Error(
              'Rotation unexpectedly returned credentials.',
            );
          }

          expect(rotationResult.reason).toBeInstanceOf(HttpException);

          expect(rotationResult.reason).toMatchObject({
            status: 401,
            message: 'Invalid authentication credentials.',
          });

          expect(JSON.stringify(rotationResult.reason.getResponse()))
            .not.toContain(credentials.refreshToken);

          expectRevocationOnly(
            targetBefore.session,
            targetAfter.session,
          );

          expect(targetAfter.history).toEqual(targetBefore.history);

          expect(await prisma.authRefreshTokenHistory.count())
            .toBe(historyCount);

          await prisma.$transaction(async tx => {
            await configureSessionTransaction(tx);
            await lockRefreshTokenHash(tx, generated.tokenHash);

            expect(await isRefreshTokenHashAvailable(
              tx,
              generated.tokenHash,
            )).toBe(true);
          }, SESSION_TRANSACTION_OPTIONS);
        }

        if (mode === 'SINGLE') {
          expect(siblingAfter).toEqual(siblingBefore);

          expect(await lookup.findActiveSession(
            sibling.userId,
            sibling.sessionId,
          )).toMatchObject({
            sessionId: sibling.sessionId,
            userId: sibling.userId,
          });
        } else {
          expectRevocationOnly(
            siblingBefore.session,
            siblingAfter.session,
          );

          expect(siblingAfter.session.revokedAt)
            .toEqual(targetAfter.session.revokedAt);

          expect(siblingAfter.history)
            .toEqual(siblingBefore.history);

          await expectUnauthorized(
            lookup.findActiveSession(
              sibling.userId,
              sibling.sessionId,
            ),
          );

          await expectRotationRejection(
            sibling.refreshToken,
            401,
            'Invalid authentication credentials.',
          );
        }

        await expectUnauthorized(
          lookup.findActiveSession(
            credentials.userId,
            credentials.sessionId,
          ),
        );

        await expectRotationRejection(
          credentials.refreshToken,
          401,
          'Invalid authentication credentials.',
        );

        expect(await snapshotSession(credentials))
          .toEqual(targetAfter);

        expect(await snapshotSession(sibling))
          .toEqual(siblingAfter);

        expect(await snapshotSession(unrelated))
          .toEqual(unrelatedBefore);

        expect(await prisma.authSession.count())
          .toBe(sessionCount);

        console.log(
          `PASS: ${mode}|${order} final state verified.`,
        );
      } finally {
        await Promise.all([rotating, revoking]);
      }
    },
    20000,
  );


  it.each([
    'CREATION_FIRST',
    'REVOCATION_FIRST',
  ] as const)(
    'serializes session creation with %s execution order',
    async order => {
      requireVerifiedDatabase();

      const { account, credentials } = await createSession();

      const previouslyRevoked =
        await createAdditionalSession(account);

      const unrelated = (await createSession()).credentials;

      await revocation.revokeSession(
        account.userId,
        previouslyRevoked.sessionId,
      );

      const existingBefore = await snapshotSession(credentials);

      const revokedBefore =
        await snapshotSession(previouslyRevoked);

      const unrelatedBefore =
        await snapshotSession(unrelated);

      const historyCount =
        await prisma.authRefreshTokenHistory.count();

      const sessionCount = await prisma.authSession.count();

      const generated = refreshTokens.generate();

      class ControlledCreationTokenService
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

      const controlledCreation = new SessionCreationService(
        prisma,
        new ControlledCreationTokenService(),
        config,
      );

      function create() {
        return controlledCreation.createForVerifiedPassword(
          account.userId,
          account.passwordHash,
        );
      }

      function revoke() {
        return revocation.revokeAllSessions(account.userId);
      }

      type RevocationResult =
        Awaited<ReturnType<typeof revoke>>;

      let creating:
        | Promise<PromiseSettledResult<CreatedSessionCredentials>>
        | undefined;

      let revoking:
        | Promise<PromiseSettledResult<RevocationResult>>
        | undefined;

      try {
        await prisma.$transaction(async tx => {
          await configureSessionTransaction(tx);

          const [coordinator] = await tx.$queryRaw<
            Array<{ pid: number }>
          >`SELECT pg_backend_pid() AS pid`;

          const deadline = performance.now() + 2000;

          if (order === 'CREATION_FIRST') {
            await lockRefreshTokenHash(
              tx,
              generated.tokenHash,
            );

            expect(await isRefreshTokenHashAvailable(
              tx,
              generated.tokenHash,
            )).toBe(true);

            creating = settle(create());

            const creationPid = await observeWaiter(
              coordinator.pid,
              'pg_advisory_xact_lock',
              deadline,
            );

            revoking = settle(revoke());

            const revocationPid = await observeWaiter(
              creationPid,
              '"User"',
              deadline,
            );

            expect(revocationPid).not.toBe(creationPid);
            expect(revocationPid).not.toBe(coordinator.pid);

            console.log(
              'PASS: Logout-all waits for creation User lock.',
            );
          } else {
            expect(await lockAuthSession(
              tx,
              account.userId,
              credentials.sessionId,
            )).toBe(true);

            revoking = settle(revoke());

            const revocationPid = await observeWaiter(
              coordinator.pid,
              '"AuthSession"',
              deadline,
            );

            creating = settle(create());

            const creationPid = await observeWaiter(
              revocationPid,
              '"User"',
              deadline,
            );

            expect(creationPid).not.toBe(revocationPid);
            expect(creationPid).not.toBe(coordinator.pid);

            console.log(
              'PASS: Creation waits for logout-all User lock.',
            );
          }

          expect(await snapshotSession(credentials))
            .toEqual(existingBefore);

          expect(await snapshotSession(previouslyRevoked))
            .toEqual(revokedBefore);

          expect(await snapshotSession(unrelated))
            .toEqual(unrelatedBefore);

          expect(await prisma.authSession.count())
            .toBe(sessionCount);

          expect(await prisma.authRefreshTokenHistory.count())
            .toBe(historyCount);

        }, SESSION_TRANSACTION_OPTIONS);

        if (!creating || !revoking) {
          throw new Error(
            'Concurrent creation and revocation were not started.',
          );
        }

        const created = fulfilled(await creating);
        const revoked = fulfilled(await revoking);

        expect(revoked).toEqual({
          kind: 'ACCOUNT_SESSIONS_REVOKED',
          revokedCount: order === 'CREATION_FIRST' ? 2 : 1,
        });

        expect(created.userId).toBe(account.userId);
        expect(created.refreshToken).toBe(generated.token);

        const existingAfter =
          await snapshotSession(credentials);

        const createdAfter =
          await snapshotSession(created);

        expectRevocationOnly(
          existingBefore.session,
          existingAfter.session,
        );

        expect(existingAfter.account)
          .toEqual(existingBefore.account);

        expect(existingAfter.history)
          .toEqual(existingBefore.history);

        expect(createdAfter.account)
          .toEqual(existingBefore.account);

        expect(createdAfter.history).toEqual([]);

        expect(createdAfter.session.id)
          .toBe(created.sessionId);

        expect(createdAfter.session.userId)
          .toBe(account.userId);

        expect(createdAfter.session.refreshTokenHash)
          .toBe(generated.tokenHash);

        expect(createdAfter.session.createdAt.toISOString())
          .toBe(created.createdAt);

        expect(createdAfter.session.expiresAt.toISOString())
          .toBe(created.expiresAt);

        expect(createdAfter.session.lastUsedAt)
          .toEqual(createdAfter.session.createdAt);

        expect(createdAfter.session.expiresAt.getTime()
          - createdAfter.session.createdAt.getTime())
          .toBe(thirtyDaysMs);

        expect(JSON.stringify(createdAfter.session))
          .not.toContain(generated.token);

        if (order === 'CREATION_FIRST') {
          expect(createdAfter.session.revokedAt)
            .toBeInstanceOf(Date);

          expect(createdAfter.session.revokedAt)
            .toEqual(existingAfter.session.revokedAt);

          expect(createdAfter.session.updatedAt)
            .toEqual(createdAfter.session.revokedAt);

          expect(createdAfter.session.revokedAt!.getTime())
            .toBeGreaterThanOrEqual(
              createdAfter.session.lastUsedAt.getTime(),
            );

          await expectUnauthorized(
            lookup.findActiveSession(
              created.userId,
              created.sessionId,
            ),
          );

          await expectRotationRejection(
            created.refreshToken,
            401,
            'Invalid authentication credentials.',
          );
        } else {
          expect(createdAfter.session.revokedAt).toBeNull();

          expect(createdAfter.session.updatedAt)
            .toEqual(createdAfter.session.createdAt);

          expect(createdAfter.session.createdAt.getTime())
            .toBeGreaterThanOrEqual(
              existingAfter.session.revokedAt!.getTime(),
            );

          expect(await lookup.findActiveSession(
            created.userId,
            created.sessionId,
          )).toMatchObject({
            userId: created.userId,
            sessionId: created.sessionId,
            createdAt: created.createdAt,
            expiresAt: created.expiresAt,
          });
        }

        await expectUnauthorized(
          lookup.findActiveSession(
            credentials.userId,
            credentials.sessionId,
          ),
        );

        await expectRotationRejection(
          credentials.refreshToken,
          401,
          'Invalid authentication credentials.',
        );

        await expectUnauthorized(
          lookup.findActiveSession(
            previouslyRevoked.userId,
            previouslyRevoked.sessionId,
          ),
        );

        await expectRotationRejection(
          previouslyRevoked.refreshToken,
          401,
          'Invalid authentication credentials.',
        );

        expect(await snapshotSession(credentials))
          .toEqual(existingAfter);

        expect(await snapshotSession(created))
          .toEqual(createdAfter);

        expect(await snapshotSession(previouslyRevoked))
          .toEqual(revokedBefore);

        expect(await snapshotSession(unrelated))
          .toEqual(unrelatedBefore);

        expect(await prisma.authSession.count())
          .toBe(sessionCount + 1);

        expect(await prisma.authRefreshTokenHistory.count())
          .toBe(historyCount);

        const activeSessions = await prisma.authSession.findMany({
          where: {
            userId: account.userId,
            revokedAt: null,
          },
        });

        expect(activeSessions.map(row => row.id)).toEqual(
          order === 'CREATION_FIRST'
            ? []
            : [created.sessionId],
        );

        console.log(
          `PASS: CREATION|${order} final state verified.`,
        );
      } finally {
        await Promise.all([creating, revoking]);
      }
    },
    20000,
  );


  it.each(['SINGLE', 'ALL'] as const)(
    'serializes repeated %s revocation requests',
    async mode => {
      requireVerifiedDatabase();

      const { account, credentials } = await createSession();

      const sibling = await createAdditionalSession(account);

      const previouslyRevoked =
        await createAdditionalSession(account);

      const unrelated = (await createSession()).credentials;

      // Establish real refresh-token history before revocation.
      const rotated = await rotation.rotate(
        credentials.refreshToken,
      );

      await revocation.revokeSession(
        account.userId,
        previouslyRevoked.sessionId,
      );

      const targetBefore = await snapshotSession(rotated);

      const siblingBefore = await snapshotSession(sibling);

      const revokedBefore =
        await snapshotSession(previouslyRevoked);

      const unrelatedBefore =
        await snapshotSession(unrelated);

      expect(targetBefore.history).toHaveLength(1);

      expect(targetBefore.session.revokedAt).toBeNull();

      expect(siblingBefore.session.revokedAt).toBeNull();

      expect(revokedBefore.session.revokedAt)
        .toBeInstanceOf(Date);

      const historyCount =
        await prisma.authRefreshTokenHistory.count();

      const sessionCount = await prisma.authSession.count();

      function revoke() {
        return mode === 'SINGLE'
          ? revocation.revokeSession(
              account.userId,
              rotated.sessionId,
            )
          : revocation.revokeAllSessions(account.userId);
      }

      type RevocationResult =
        Awaited<ReturnType<typeof revoke>>;

      let first:
        | Promise<PromiseSettledResult<RevocationResult>>
        | undefined;

      let second:
        | Promise<PromiseSettledResult<RevocationResult>>
        | undefined;

      let firstCompleted = false;
      let secondCompleted = false;

      let firstTransactionId: string | undefined;

      try {
        await prisma.$transaction(async tx => {
          await configureSessionTransaction(tx);

          const [coordinator] = await tx.$queryRaw<
            Array<{ pid: number }>
          >`SELECT pg_backend_pid() AS pid`;

          // Test-only coordinator blocks the first request
          // at the target session row.
          expect(await lockAuthSession(
            tx,
            account.userId,
            rotated.sessionId,
          )).toBe(true);

          const deadline = performance.now() + 2000;

          first = settle<RevocationResult>(revoke())
            .then(result => {
              firstCompleted = true;
              return result;
            });

          const firstPid = await observeWaiter(
            coordinator.pid,
            '"AuthSession"',
            deadline,
          );

          // Record the first transaction's actual PostgreSQL
          // transaction ID while it owns the User row lock.
          const firstActivity = await prisma.$queryRaw<
            Array<{ xid: string | null }>
          >`
            SELECT backend_xid::text AS xid
            FROM pg_stat_activity
            WHERE pid = ${firstPid}::integer
              AND datname = current_database()
          `;

          expect(firstActivity).toHaveLength(1);

          const xid = firstActivity[0].xid;

          if (
            typeof xid !== 'string' ||
            !/^[1-9][0-9]*$/.test(xid)
          ) {
            throw new Error(
              'First revocation transaction ID unavailable.',
            );
          }

          firstTransactionId = xid;

          second = settle<RevocationResult>(revoke())
            .then(result => {
              secondCompleted = true;
              return result;
            });

          const secondPid = await observeWaiter(
            firstPid,
            '"User"',
            deadline,
          );

          expect(secondPid).not.toBe(firstPid);

          expect(secondPid).not.toBe(coordinator.pid);

          console.log(
            `PASS: Repeated ${mode} revocation waits for first User lock.`,
          );

          expect(firstCompleted).toBe(false);

          expect(secondCompleted).toBe(false);

          expect(await snapshotSession(rotated))
            .toEqual(targetBefore);

          expect(await snapshotSession(sibling))
            .toEqual(siblingBefore);

          expect(await snapshotSession(previouslyRevoked))
            .toEqual(revokedBefore);

          expect(await snapshotSession(unrelated))
            .toEqual(unrelatedBefore);

          expect(await prisma.authSession.count())
            .toBe(sessionCount);

          expect(await prisma.authRefreshTokenHistory.count())
            .toBe(historyCount);

        }, SESSION_TRANSACTION_OPTIONS);

        if (!first || !second || !firstTransactionId) {
          throw new Error(
            'Concurrent revocation requests were not started.',
          );
        }

        const firstResult = fulfilled(await first);

        const secondResult = fulfilled(await second);

        if (mode === 'SINGLE') {
          expect(firstResult).toEqual({
            kind: 'REVOKED',
          });

          expect(secondResult).toEqual({
            kind: 'ALREADY_REVOKED',
          });
        } else {
          expect(firstResult).toEqual({
            kind: 'ACCOUNT_SESSIONS_REVOKED',
            revokedCount: 2,
          });

          expect(secondResult).toEqual({
            kind: 'ACCOUNT_SESSIONS_REVOKED',
            revokedCount: 0,
          });
        }

        const targetAfter = await snapshotSession(rotated);

        const siblingAfter = await snapshotSession(sibling);

        expectRevocationOnly(
          targetBefore.session,
          targetAfter.session,
        );

        expect(targetAfter.history)
          .toEqual(targetBefore.history);

        expect(targetAfter.account)
          .toEqual(targetBefore.account);

        if (mode === 'SINGLE') {
          expect(siblingAfter).toEqual(siblingBefore);

          expect(await lookup.findActiveSession(
            sibling.userId,
            sibling.sessionId,
          )).toMatchObject({
            userId: sibling.userId,
            sessionId: sibling.sessionId,
          });
        } else {
          expectRevocationOnly(
            siblingBefore.session,
            siblingAfter.session,
          );

          expect(siblingAfter.session.revokedAt)
            .toEqual(targetAfter.session.revokedAt);

          expect(siblingAfter.history)
            .toEqual(siblingBefore.history);

          expect(siblingAfter.account)
            .toEqual(siblingBefore.account);

          await expectUnauthorized(
            lookup.findActiveSession(
              sibling.userId,
              sibling.sessionId,
            ),
          );

          await expectRotationRejection(
            sibling.refreshToken,
            401,
            'Invalid authentication credentials.',
          );
        }

        // PostgreSQL xmin identifies the transaction that
        // created the currently visible row version.
        // Both concurrent requests have completed. The
        // revoked row must still belong to the FIRST
        // revocation transaction, proving the second
        // request did not rewrite its timestamp.
        async function rowVersion(sessionId: string) {
          const rows = await prisma.$queryRaw<
            Array<{ xid: string }>
          >`
            SELECT xmin::text AS xid
            FROM "AuthSession"
            WHERE "id" = ${sessionId}::uuid
          `;

          expect(rows).toHaveLength(1);

          return rows[0].xid;
        }

        expect(await rowVersion(rotated.sessionId))
          .toBe(firstTransactionId);

        if (mode === 'ALL') {
          expect(await rowVersion(sibling.sessionId))
            .toBe(firstTransactionId);
        }

        console.log(
          `PASS: Repeated ${mode} revocation preserves first transaction row version.`,
        );

        await expectUnauthorized(
          lookup.findActiveSession(
            rotated.userId,
            rotated.sessionId,
          ),
        );

        await expectRotationRejection(
          rotated.refreshToken,
          401,
          'Invalid authentication credentials.',
        );

        await expectRotationRejection(
          credentials.refreshToken,
          401,
          'Invalid authentication credentials.',
        );

        // A later repeated request must also be idempotent.
        const repeated = await revoke();

        expect(repeated).toEqual(
          mode === 'SINGLE'
            ? { kind: 'ALREADY_REVOKED' }
            : {
                kind: 'ACCOUNT_SESSIONS_REVOKED',
                revokedCount: 0,
              },
        );

        expect(await snapshotSession(rotated))
          .toEqual(targetAfter);

        expect(await snapshotSession(sibling))
          .toEqual(siblingAfter);

        expect(await snapshotSession(previouslyRevoked))
          .toEqual(revokedBefore);

        expect(await snapshotSession(unrelated))
          .toEqual(unrelatedBefore);

        expect(await rowVersion(rotated.sessionId))
          .toBe(firstTransactionId);

        if (mode === 'ALL') {
          expect(await rowVersion(sibling.sessionId))
            .toBe(firstTransactionId);
        }

        expect(await prisma.authSession.count())
          .toBe(sessionCount);

        expect(await prisma.authRefreshTokenHistory.count())
          .toBe(historyCount);

        console.log(
          `PASS: REPEATED|${mode} final state verified.`,
        );

      } finally {
        await Promise.all([first, second]);
      }
    },
    20000,
  );



  it.each([
    ['SINGLE', 'USER'],
    ['SINGLE', 'SESSION'],
    ['ALL', 'USER'],
    ['ALL', 'SESSION'],
  ] as const)(
    'rejects %s revocation after PostgreSQL %s lock timeout and permits retry',
    async (mode, lockKind) => {
      requireVerifiedDatabase();

      const { account, credentials } = await createSession();

      const sibling = await createAdditionalSession(account);

      const previouslyRevoked =
        await createAdditionalSession(account);

      const unrelated = (await createSession()).credentials;

      // Establish real refresh-token history before testing.
      const rotated = await rotation.rotate(
        credentials.refreshToken,
      );

      await revocation.revokeSession(
        account.userId,
        previouslyRevoked.sessionId,
      );

      const targetBefore = await snapshotSession(rotated);
      const siblingBefore = await snapshotSession(sibling);
      const revokedBefore = await snapshotSession(previouslyRevoked);
      const unrelatedBefore = await snapshotSession(unrelated);

      expect(targetBefore.history).toHaveLength(1);
      expect(targetBefore.session.revokedAt).toBeNull();
      expect(siblingBefore.session.revokedAt).toBeNull();
      expect(revokedBefore.session.revokedAt).toBeInstanceOf(Date);

      const sessionCount = await prisma.authSession.count();
      const historyCount = await prisma.authRefreshTokenHistory.count();
      const userCount = await prisma.user.count();

      function revoke() {
        return mode === 'SINGLE'
          ? revocation.revokeSession(
              account.userId,
              rotated.sessionId,
            )
          : revocation.revokeAllSessions(account.userId);
      }

      type RevocationResult = Awaited<ReturnType<typeof revoke>>;

      let pending:
        | Promise<PromiseSettledResult<RevocationResult>>
        | undefined;

      async function verifyUnchanged() {
        expect(await snapshotSession(rotated))
          .toEqual(targetBefore);

        expect(await snapshotSession(sibling))
          .toEqual(siblingBefore);

        expect(await snapshotSession(previouslyRevoked))
          .toEqual(revokedBefore);

        expect(await snapshotSession(unrelated))
          .toEqual(unrelatedBefore);

        expect(await prisma.authSession.count())
          .toBe(sessionCount);

        expect(await prisma.authRefreshTokenHistory.count())
          .toBe(historyCount);

        expect(await prisma.user.count())
          .toBe(userCount);
      }

      try {
        await prisma.$transaction(async tx => {
          await configureSessionTransaction(tx);

          const [coordinator] = await tx.$queryRaw<
            Array<{ pid: number }>
          >`SELECT pg_backend_pid() AS pid`;

          if (lockKind === 'USER') {
            const rows = await tx.$queryRaw<
              Array<{ id: string }>
            >`
              SELECT "id"
              FROM "User"
              WHERE "id" = ${account.userId}::uuid
              FOR UPDATE
            `;

            expect(rows).toEqual([
              { id: account.userId },
            ]);
          } else {
            // Test-only coordinator deliberately holds the
            // session row without acquiring the User row.
            expect(await lockAuthSession(
              tx,
              account.userId,
              rotated.sessionId,
            )).toBe(true);
          }

          const startedAt = performance.now();

          pending = settle<RevocationResult>(revoke());

          const waiterPid = await observeWaiter(
            coordinator.pid,
            lockKind === 'USER'
              ? '"User"'
              : '"AuthSession"',
            startedAt + 2000,
          );

          expect(waiterPid).not.toBe(coordinator.pid);

          console.log(
            `PASS: ${mode}|${lockKind} actual PostgreSQL lock contention observed.`,
          );

          // Keep the coordinator lock until the real service
          // fails through PostgreSQL's configured lock timeout.
          const result = await pending;

          const elapsedMs = performance.now() - startedAt;

          expect(result.status).toBe('rejected');

          if (result.status !== 'rejected') {
            throw new Error(
              'Revocation unexpectedly succeeded during lock contention.',
            );
          }

          expect(elapsedMs).toBeGreaterThanOrEqual(2800);
          expect(elapsedMs).toBeLessThan(8000);

          expect(result.reason).toBeInstanceOf(HttpException);

          if (!(result.reason instanceof HttpException)) {
            throw new Error('Unexpected revocation exception type.');
          }

          expect(result.reason.getStatus()).toBe(503);

          expect(result.reason.message).toBe(
            'Authentication temporarily unavailable. Please try again.',
          );

          expect(result.reason.getResponse()).toEqual({
            statusCode: 503,
            message:
              'Authentication temporarily unavailable. Please try again.',
            error: 'Service Unavailable',
          });

          const response = JSON.stringify(
            result.reason.getResponse(),
          );

          for (const sensitive of [
            account.userId,
            rotated.sessionId,
            rotated.refreshToken,
            credentials.refreshToken,
            targetBefore.session.refreshTokenHash,
            account.passwordHash,
            '55P03',
            'lock_timeout',
            'AuthSession',
          ]) {
            expect(response).not.toContain(sensitive);
          }

          await verifyUnchanged();

          console.log(
            `PASS: ${mode}|${lockKind} sanitized 503 after ${Math.round(elapsedMs)}ms; persisted state unchanged.`,
          );

          // Release the coordinator lock only after the
          // failed revocation transaction has settled.
        }, SESSION_TRANSACTION_OPTIONS);

        await verifyUnchanged();

        // A timeout must not invalidate an active session.
        expect(await lookup.findActiveSession(
          rotated.userId,
          rotated.sessionId,
        )).toMatchObject({
          userId: rotated.userId,
          sessionId: rotated.sessionId,
        });

        expect(await lookup.findActiveSession(
          sibling.userId,
          sibling.sessionId,
        )).toMatchObject({
          userId: sibling.userId,
          sessionId: sibling.sessionId,
        });

        // Retry the identical operation after lock release.
        const retry = await revoke();

        expect(retry).toEqual(
          mode === 'SINGLE'
            ? { kind: 'REVOKED' }
            : {
                kind: 'ACCOUNT_SESSIONS_REVOKED',
                revokedCount: 2,
              },
        );

        const targetAfter = await snapshotSession(rotated);
        const siblingAfter = await snapshotSession(sibling);

        expectRevocationOnly(
          targetBefore.session,
          targetAfter.session,
        );

        expect(targetAfter.history)
          .toEqual(targetBefore.history);

        expect(targetAfter.account)
          .toEqual(targetBefore.account);

        if (mode === 'SINGLE') {
          expect(siblingAfter).toEqual(siblingBefore);

          expect(await lookup.findActiveSession(
            sibling.userId,
            sibling.sessionId,
          )).toMatchObject({
            userId: sibling.userId,
            sessionId: sibling.sessionId,
          });
        } else {
          expectRevocationOnly(
            siblingBefore.session,
            siblingAfter.session,
          );

          expect(siblingAfter.session.revokedAt)
            .toEqual(targetAfter.session.revokedAt);

          expect(siblingAfter.history)
            .toEqual(siblingBefore.history);

          expect(siblingAfter.account)
            .toEqual(siblingBefore.account);

          await expectUnauthorized(
            lookup.findActiveSession(
              sibling.userId,
              sibling.sessionId,
            ),
          );

          await expectRotationRejection(
            sibling.refreshToken,
            401,
            'Invalid authentication credentials.',
          );
        }

        await expectUnauthorized(
          lookup.findActiveSession(
            rotated.userId,
            rotated.sessionId,
          ),
        );

        await expectRotationRejection(
          rotated.refreshToken,
          401,
          'Invalid authentication credentials.',
        );

        await expectRotationRejection(
          credentials.refreshToken,
          401,
          'Invalid authentication credentials.',
        );

        const repeated = await revoke();

        expect(repeated).toEqual(
          mode === 'SINGLE'
            ? { kind: 'ALREADY_REVOKED' }
            : {
                kind: 'ACCOUNT_SESSIONS_REVOKED',
                revokedCount: 0,
              },
        );

        expect(await snapshotSession(rotated))
          .toEqual(targetAfter);

        expect(await snapshotSession(sibling))
          .toEqual(siblingAfter);

        expect(await snapshotSession(previouslyRevoked))
          .toEqual(revokedBefore);

        expect(await snapshotSession(unrelated))
          .toEqual(unrelatedBefore);

        expect(await prisma.authSession.count())
          .toBe(sessionCount);

        expect(await prisma.authRefreshTokenHistory.count())
          .toBe(historyCount);

        expect(await prisma.user.count())
          .toBe(userCount);

        console.log(
          `PASS: TIMEOUT|${mode}|${lockKind} retry and final state verified.`,
        );
      } finally {
        await pending;
      }
    },
    20000,
  );



  it.each(['SINGLE', 'ALL'] as const)(
    'rolls back controlled PostgreSQL revocation failure %s',
    async (mode) => {
      requireVerifiedDatabase();

      const { account, credentials } = await createSession();

      const sibling = await createAdditionalSession(account);

      const previouslyRevoked =
        await createAdditionalSession(account);

      const { credentials: unrelated } =
        await createSession();

      const rotated = await rotation.rotate(
        credentials.refreshToken,
      );

      await revocation.revokeSession(
        account.userId,
        previouslyRevoked.sessionId,
      );

      const targetBefore = await snapshotSession(rotated);

      const siblingBefore = await snapshotSession(sibling);

      const revokedBefore =
        await snapshotSession(previouslyRevoked);

      const unrelatedBefore =
        await snapshotSession(unrelated);

      expect(targetBefore.history).toHaveLength(1);

      expect(targetBefore.session.revokedAt).toBeNull();
      expect(siblingBefore.session.revokedAt).toBeNull();

      expect(revokedBefore.session.revokedAt)
        .toBeInstanceOf(Date);

      const userCount = await prisma.user.count();

      const sessionCount =
        await prisma.authSession.count();

      const historyCount =
        await prisma.authRefreshTokenHistory.count();

      const targetId = rotated.sessionId;
      const userId = account.userId;

      const uuidPattern =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

      if (
        !uuidPattern.test(targetId) ||
        !uuidPattern.test(userId)
      ) {
        throw new Error('Invalid synthetic identifiers.');
      }

      async function countTemporaryObjects() {
        return prisma.$queryRaw<Array<{ count: number }>>`
          SELECT (
            (SELECT count(*) FROM pg_trigger
              WHERE tgname = 'revocation_test_failure'
                AND NOT tgisinternal)
            +
            (SELECT count(*) FROM pg_proc p
              JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public'
                AND p.proname = 'revocation_test_failure_fn')
            +
            (SELECT count(*) FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = 'public'
                AND c.relname = 'revocation_test_failure_seq')
          )::integer AS count
        `;
      }

      async function verifyUnchanged() {
        expect(await snapshotSession(rotated))
          .toEqual(targetBefore);

        expect(await snapshotSession(sibling))
          .toEqual(siblingBefore);

        expect(await snapshotSession(previouslyRevoked))
          .toEqual(revokedBefore);

        expect(await snapshotSession(unrelated))
          .toEqual(unrelatedBefore);

        expect(await prisma.user.count())
          .toBe(userCount);

        expect(await prisma.authSession.count())
          .toBe(sessionCount);

        expect(await prisma.authRefreshTokenHistory.count())
          .toBe(historyCount);
      }

      function revoke() {
        return mode === 'SINGLE'
          ? revocation.revokeSession(userId, targetId)
          : revocation.revokeAllSessions(userId);
      }

      expect(await countTemporaryObjects())
        .toEqual([{ count: 0 }]);

      const failureThreshold =
        mode === 'SINGLE' ? 1 : 2;

      const targetCondition =
        mode === 'SINGLE'
          ? `NEW."id" = '${targetId}'::uuid`
          : `NEW."userId" = '${userId}'::uuid`;

      let installed = false;

      try {
        await prisma.$transaction(async tx => {
          await configureSessionTransaction(tx);

          await tx.$executeRawUnsafe(`
            CREATE SEQUENCE public.revocation_test_failure_seq
            START WITH 1
            INCREMENT BY 1
          `);

          await tx.$executeRawUnsafe(`
            CREATE FUNCTION public.revocation_test_failure_fn()
            RETURNS trigger
            LANGUAGE plpgsql
            AS $body$
            BEGIN
              IF nextval(
                'public.revocation_test_failure_seq'::regclass
              ) >= ${failureThreshold} THEN
                RAISE EXCEPTION
                  'Synthetic revocation mutation failure'
                  USING ERRCODE = 'P0001';
              END IF;

              RETURN NEW;
            END;
            $body$
          `);

          await tx.$executeRawUnsafe(`
            CREATE TRIGGER revocation_test_failure
            AFTER UPDATE ON public."AuthSession"
            FOR EACH ROW
            WHEN (
              (${targetCondition})
              AND OLD."revokedAt" IS NULL
              AND NEW."revokedAt" IS NOT NULL
            )
            EXECUTE FUNCTION
              public.revocation_test_failure_fn()
          `);
        }, SESSION_TRANSACTION_OPTIONS);

        installed = true;

        const sequenceBefore = await prisma.$queryRaw<
          Array<{ value: number; called: boolean }>
        >`
          SELECT
            last_value::integer AS value,
            is_called AS called
          FROM public.revocation_test_failure_seq
        `;

        expect(sequenceBefore).toEqual([
          { value: 1, called: false },
        ]);

        const result = await settle<unknown>(revoke());

        expect(result.status).toBe('rejected');

        if (result.status !== 'rejected') {
          throw new Error(
            'Failed revocation unexpectedly reported success.',
          );
        }

        expect(result.reason).toBeInstanceOf(HttpException);

        if (!(result.reason instanceof HttpException)) {
          throw result.reason;
        }

        expect(result.reason.getStatus()).toBe(503);

        expect(result.reason.message).toBe(
          'Authentication temporarily unavailable. Please try again.',
        );

        const response = JSON.stringify(
          result.reason.getResponse(),
        );

        for (const sensitive of [
          'Synthetic revocation mutation failure',
          'revocation_test_failure',
          'P0001',
          userId,
          targetId,
          rotated.refreshToken,
          credentials.refreshToken,
          targetBefore.session.refreshTokenHash,
          account.passwordHash,
        ]) {
          expect(response).not.toContain(sensitive);
        }

        const sequenceAfter = await prisma.$queryRaw<
          Array<{ value: number; called: boolean }>
        >`
          SELECT
            last_value::integer AS value,
            is_called AS called
          FROM public.revocation_test_failure_seq
        `;

        expect(sequenceAfter).toEqual([
          { value: failureThreshold, called: true },
        ]);

        console.log(
          `PASS: ROLLBACK|${mode} actual PostgreSQL failure after ${failureThreshold} row mutation(s).`,
        );

        await verifyUnchanged();

        await expect(
          lookup.findActiveSession(userId, targetId),
        ).resolves.toMatchObject({
          sessionId: targetId,
          userId,
        });

        await expect(
          lookup.findActiveSession(
            userId,
            sibling.sessionId,
          ),
        ).resolves.toMatchObject({
          sessionId: sibling.sessionId,
          userId,
        });

        await verifyUnchanged();

        console.log(
          `PASS: ROLLBACK|${mode} sanitized 503 and complete persisted rollback verified.`,
        );
      } finally {
        if (installed) {
          await prisma.$transaction(async tx => {
            await configureSessionTransaction(tx);

            await tx.$executeRawUnsafe(`
              DROP TRIGGER revocation_test_failure
              ON public."AuthSession"
            `);

            await tx.$executeRawUnsafe(`
              DROP FUNCTION public.revocation_test_failure_fn()
            `);

            await tx.$executeRawUnsafe(`
              DROP SEQUENCE public.revocation_test_failure_seq
            `);
          }, SESSION_TRANSACTION_OPTIONS);
        }
      }

      expect(await countTemporaryObjects())
        .toEqual([{ count: 0 }]);

      console.log(
        `PASS: ROLLBACK|${mode} temporary PostgreSQL objects removed.`,
      );

      await verifyUnchanged();

      const retry = await revoke();

      if (mode === 'SINGLE') {
        expect(retry).toEqual({
          kind: 'REVOKED',
        });
      } else {
        expect(retry).toEqual({
          kind: 'ACCOUNT_SESSIONS_REVOKED',
          revokedCount: 2,
        });
      }

      const targetAfter = await snapshotSession(rotated);

      expectRevocationOnly(
        targetBefore.session,
        targetAfter.session,
      );

      expect(targetAfter.history)
        .toEqual(targetBefore.history);

      expect(targetAfter.account)
        .toEqual(targetBefore.account);

      const siblingAfter = await snapshotSession(sibling);

      if (mode === 'ALL') {
        expectRevocationOnly(
          siblingBefore.session,
          siblingAfter.session,
        );

        expect(siblingAfter.session.revokedAt)
          .toEqual(targetAfter.session.revokedAt);

        expect(siblingAfter.history)
          .toEqual(siblingBefore.history);

        expect(siblingAfter.account)
          .toEqual(siblingBefore.account);

        await expectUnauthorized(
          lookup.findActiveSession(
            userId,
            sibling.sessionId,
          ),
        );

        await expectRotationRejection(
          sibling.refreshToken,
          401,
          'Invalid authentication credentials.',
        );
      } else {
        expect(siblingAfter).toEqual(siblingBefore);

        await expect(
          lookup.findActiveSession(
            userId,
            sibling.sessionId,
          ),
        ).resolves.toMatchObject({
          sessionId: sibling.sessionId,
          userId,
        });
      }

      await expectUnauthorized(
        lookup.findActiveSession(userId, targetId),
      );

      await expectRotationRejection(
        rotated.refreshToken,
        401,
        'Invalid authentication credentials.',
      );

      await expectRotationRejection(
        credentials.refreshToken,
        401,
        'Invalid authentication credentials.',
      );

      expect(await snapshotSession(rotated))
        .toEqual(targetAfter);

      expect(await snapshotSession(sibling))
        .toEqual(siblingAfter);

      expect(await snapshotSession(previouslyRevoked))
        .toEqual(revokedBefore);

      expect(await snapshotSession(unrelated))
        .toEqual(unrelatedBefore);

      expect(await prisma.user.count())
        .toBe(userCount);

      expect(await prisma.authSession.count())
        .toBe(sessionCount);

      expect(await prisma.authRefreshTokenHistory.count())
        .toBe(historyCount);

      console.log(
        `PASS: ROLLBACK|${mode} successful retry and final state verified.`,
      );
    },
    20000,
  );


  it.each(['COMMIT', 'ROLLBACK'] as const)(
    'verifies password reset helper atomicity %s',
    async (mode) => {
      requireVerifiedDatabase();

      const { account, credentials } = await createSession();

      const sibling = await createAdditionalSession(account);

      const expired = await createAdditionalSession(account);

      const previouslyRevoked =
        await createAdditionalSession(account);

      const { credentials: unrelated } =
        await createSession();

      const rotated = await rotation.rotate(
        credentials.refreshToken,
      );

      await makeExpired(expired);

      await revocation.revokeSession(
        account.userId,
        previouslyRevoked.sessionId,
      );

      const fixtures = [
        rotated,
        sibling,
        expired,
        previouslyRevoked,
        unrelated,
      ];

      const before = await Promise.all(
        fixtures.map(snapshotSession),
      );

      const replacementPassword =
        ' SyntheticResetCompatibilityPassword987! ';

      const replacementHash = await passwords.hashPassword(
        replacementPassword,
      );

      expect(replacementHash).not.toBe(account.passwordHash);

      const userCount = await prisma.user.count();

      const sessionCount = await prisma.authSession.count();

      const historyCount =
        await prisma.authRefreshTokenHistory.count();

      const controlledFailure = new Error(
        'Controlled password reset rollback',
      );

      let helperCompleted = false;

      async function reset(shouldRollback: boolean) {
        return prisma.$transaction(async tx => {
          await configureSessionTransaction(tx);

          expect(await lockSessionUser(
            tx,
            account.userId,
          )).toBe(true);

          await tx.user.update({
            where: { id: account.userId },
            data: { passwordHash: replacementHash },
          });

          const result = await revokeAccountSessionsLocked(
            tx,
            account.userId,
          );

          expect(result).toEqual({
            kind: 'ACCOUNT_SESSIONS_REVOKED',
            revokedCount: 3,
          });

          const internalUser =
            await tx.user.findUniqueOrThrow({
              where: { id: account.userId },
            });

          expect(internalUser.passwordHash)
            .toBe(replacementHash);

          const internalSessions =
            await tx.authSession.findMany({
              where: { userId: account.userId },
            });

          expect(internalSessions).toHaveLength(4);

          expect(internalSessions.every(
            row => row.revokedAt !== null,
          )).toBe(true);

          // Neither mutation may become visible externally
          // before the enclosing transaction commits.

          expect(await Promise.all(
            fixtures.map(snapshotSession),
          )).toEqual(before);

          helperCompleted = true;

          if (shouldRollback) {
            throw controlledFailure;
          }

          return result;
        }, SESSION_TRANSACTION_OPTIONS);
      }

      if (mode === 'ROLLBACK') {
        await expect(reset(true))
          .rejects.toBe(controlledFailure);

        expect(helperCompleted).toBe(true);

        expect(await Promise.all(
          fixtures.map(snapshotSession),
        )).toEqual(before);

        await expect(
          lookup.findActiveSession(
            account.userId,
            rotated.sessionId,
          ),
        ).resolves.toMatchObject({
          sessionId: rotated.sessionId,
        });

        expect(await passwords.verifyPassword(
          password,
          before[0].account.passwordHash!,
        )).toBe(true);

        console.log(
          'PASS: RESET|ROLLBACK password and session mutations rolled back together.',
        );
      }

      const result = await reset(false);

      expect(result).toEqual({
        kind: 'ACCOUNT_SESSIONS_REVOKED',
        revokedCount: 3,
      });

      const after = await Promise.all(
        fixtures.map(snapshotSession),
      );

      for (let index = 0; index < 3; index++) {
        expectRevocationOnly(
          before[index].session,
          after[index].session,
        );

        expect(after[index].session.revokedAt)
          .toEqual(after[0].session.revokedAt);

        expect(after[index].history)
          .toEqual(before[index].history);
      }

      for (let index = 0; index < 4; index++) {
        expect(after[index].account).toEqual({
          ...before[index].account,
          passwordHash: replacementHash,
          updatedAt: after[index].account.updatedAt,
        });
      }

      expect(after[3].session)
        .toEqual(before[3].session);

      expect(after[3].history)
        .toEqual(before[3].history);

      expect(after[4]).toEqual(before[4]);

      expect(await passwords.verifyPassword(
        replacementPassword,
        after[0].account.passwordHash!,
      )).toBe(true);

      expect(await passwords.verifyPassword(
        password,
        after[0].account.passwordHash!,
      )).toBe(false);

      for (const item of fixtures.slice(0, 4)) {
        await expectUnauthorized(
          lookup.findActiveSession(
            account.userId,
            item.sessionId,
          ),
        );

        await expectRotationRejection(
          item.refreshToken,
          401,
          'Invalid authentication credentials.',
        );
      }

      await expectRotationRejection(
        credentials.refreshToken,
        401,
        'Invalid authentication credentials.',
      );

      await expectUnauthorized(
        sessions.createForVerifiedPassword(
          account.userId,
          account.passwordHash,
        ),
      );

      expect(await prisma.user.count()).toBe(userCount);

      expect(await prisma.authSession.count())
        .toBe(sessionCount);

      expect(await prisma.authRefreshTokenHistory.count())
        .toBe(historyCount);

      expect(await Promise.all(
        fixtures.map(snapshotSession),
      )).toEqual(after);

      const fresh = await sessions.createForVerifiedPassword(
        account.userId,
        replacementHash,
      );

      await expect(
        lookup.findActiveSession(
          account.userId,
          fresh.sessionId,
        ),
      ).resolves.toMatchObject({
        sessionId: fresh.sessionId,
        userId: account.userId,
      });

      expect(await prisma.authSession.count())
        .toBe(sessionCount + 1);

      console.log(
        `PASS: RESET|${mode} atomic commit, preserved history and fresh authentication verified.`,
      );
    },
    20000,
  );

  it.each(['RESET_FIRST', 'CREATION_FIRST'] as const)(
    'verifies password reset helper concurrency %s',
    async (order) => {
      requireVerifiedDatabase();

      const { account, credentials } = await createSession();

      const previouslyRevoked =
        await createAdditionalSession(account);

      const { credentials: unrelated } =
        await createSession();

      await revocation.revokeSession(
        account.userId,
        previouslyRevoked.sessionId,
      );

      const fixtures = [
        credentials,
        previouslyRevoked,
        unrelated,
      ];

      const before = await Promise.all(
        fixtures.map(snapshotSession),
      );

      const replacementHash = await passwords.hashPassword(
        ' SyntheticConcurrentResetPassword987! ',
      );

      expect(replacementHash).not.toBe(account.passwordHash);

      const generated = refreshTokens.generate();

      const controlledTokens = Object.assign(
        Object.create(refreshTokens) as RefreshTokenService,
        {
          generate: () => generated,
        },
      );

      const config = parseAuthConfig({
        NODE_ENV: 'test',
        FRONTEND_URL: 'http://localhost:4200',
        AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
        AUTH_COOKIE_SECURE: 'false',
        AUTH_REFRESH_TOKEN_TTL_SECONDS: '2592000',
      });

      const controlledCreation = new SessionCreationService(
        prisma,
        controlledTokens,
        config,
      );

      const userCount = await prisma.user.count();

      const sessionCount = await prisma.authSession.count();

      const historyCount =
        await prisma.authRefreshTokenHistory.count();

      async function reset() {
        return prisma.$transaction(async tx => {
          await configureSessionTransaction(tx);

          expect(await lockSessionUser(
            tx,
            account.userId,
          )).toBe(true);

          await tx.user.update({
            where: { id: account.userId },
            data: { passwordHash: replacementHash },
          });

          return revokeAccountSessionsLocked(
            tx,
            account.userId,
          );
        }, SESSION_TRANSACTION_OPTIONS);
      }

      function create() {
        return controlledCreation.createForVerifiedPassword(
          account.userId,
          account.passwordHash,
        );
      }

      let creating:
        | Promise<PromiseSettledResult<CreatedSessionCredentials>>
        | undefined;

      let resetting:
        | Promise<PromiseSettledResult<
            Awaited<ReturnType<typeof reset>>
          >>
        | undefined;

      let created: CreatedSessionCredentials | undefined;

      try {
        if (order === 'RESET_FIRST') {
          await prisma.$transaction(async tx => {
            await configureSessionTransaction(tx);

            expect(await lockSessionUser(
              tx,
              account.userId,
            )).toBe(true);

            const [coordinator] = await tx.$queryRaw<
              Array<{ pid: number }>
            >`SELECT pg_backend_pid() AS pid`;

            await tx.user.update({
              where: { id: account.userId },
              data: { passwordHash: replacementHash },
            });

            expect(await revokeAccountSessionsLocked(
              tx,
              account.userId,
            )).toEqual({
              kind: 'ACCOUNT_SESSIONS_REVOKED',
              revokedCount: 1,
            });

            creating = settle(create());

            await observeWaiter(
              coordinator.pid,
              '"User"',
              performance.now() + 2000,
            );

            expect(await Promise.all(
              fixtures.map(snapshotSession),
            )).toEqual(before);

            console.log(
              'PASS: RESET|RESET_FIRST actual creation waits for reset User lock.',
            );
          }, SESSION_TRANSACTION_OPTIONS);

          if (!creating) {
            throw new Error('Session creation was not started.');
          }

          const result = await creating;

          expect(result.status).toBe('rejected');

          if (result.status !== 'rejected') {
            throw new Error('Stale password created a session.');
          }

          expect(result.reason).toMatchObject({
            status: 401,
            message: 'Invalid authentication credentials.',
          });

          expect(await prisma.authSession.count())
            .toBe(sessionCount);

          await prisma.$transaction(async tx => {
            await configureSessionTransaction(tx);

            await lockRefreshTokenHash(
              tx,
              generated.tokenHash,
            );

            expect(await isRefreshTokenHashAvailable(
              tx,
              generated.tokenHash,
            )).toBe(true);
          }, SESSION_TRANSACTION_OPTIONS);

        } else {
          await prisma.$transaction(async tx => {
            await configureSessionTransaction(tx);

            await lockRefreshTokenHash(
              tx,
              generated.tokenHash,
            );

            expect(await isRefreshTokenHashAvailable(
              tx,
              generated.tokenHash,
            )).toBe(true);

            const [coordinator] = await tx.$queryRaw<
              Array<{ pid: number }>
            >`SELECT pg_backend_pid() AS pid`;

            const deadline = performance.now() + 2000;

            creating = settle(create());

            const creationPid = await observeWaiter(
              coordinator.pid,
              'pg_advisory_xact_lock',
              deadline,
            );

            resetting = settle(reset());

            const resetPid = await observeWaiter(
              creationPid,
              '"User"',
              deadline,
            );

            expect(resetPid).not.toBe(coordinator.pid);

            expect(await Promise.all(
              fixtures.map(snapshotSession),
            )).toEqual(before);

            expect(await prisma.authSession.count())
              .toBe(sessionCount);

            console.log(
              'PASS: RESET|CREATION_FIRST actual reset waits for creation User lock.',
            );
          }, SESSION_TRANSACTION_OPTIONS);

          if (!creating || !resetting) {
            throw new Error('Concurrent operations not started.');
          }

          created = fulfilled(await creating);

          expect(fulfilled(await resetting)).toEqual({
            kind: 'ACCOUNT_SESSIONS_REVOKED',
            revokedCount: 2,
          });

          expect(created.refreshToken).toBe(generated.token);

          expect(created.userId).toBe(account.userId);

          const stored = await snapshotSession(created);

          expect(stored.session.refreshTokenHash)
            .toBe(generated.tokenHash);

          expect(stored.session.revokedAt)
            .toBeInstanceOf(Date);

          expect(stored.session.updatedAt)
            .toEqual(stored.session.revokedAt);

          expect(stored.session.createdAt.toISOString())
            .toBe(created.createdAt);

          expect(stored.session.expiresAt.toISOString())
            .toBe(created.expiresAt);

          expect(stored.session.expiresAt.getTime() -
            stored.session.createdAt.getTime())
            .toBe(thirtyDaysMs);

          expect(stored.history).toEqual([]);

          await expectUnauthorized(
            lookup.findActiveSession(
              account.userId,
              created.sessionId,
            ),
          );

          await expectRotationRejection(
            created.refreshToken,
            401,
            'Invalid authentication credentials.',
          );

          expect(await snapshotSession(created))
            .toEqual(stored);
        }

        const after = await Promise.all(
          fixtures.map(snapshotSession),
        );

        expectRevocationOnly(
          before[0].session,
          after[0].session,
        );

        expect(after[0].history)
          .toEqual(before[0].history);

        expect(after[1].session)
          .toEqual(before[1].session);

        expect(after[1].history)
          .toEqual(before[1].history);

        expect(after[2]).toEqual(before[2]);

        for (let index = 0; index < 2; index++) {
          expect(after[index].account).toEqual({
            ...before[index].account,
            passwordHash: replacementHash,
            updatedAt: after[index].account.updatedAt,
          });
        }

        if (created) {
          const stored = await snapshotSession(created);

          expect(stored.session.revokedAt)
            .toEqual(after[0].session.revokedAt);

          expect(stored.account).toEqual(after[0].account);
        }

        await expectUnauthorized(
          lookup.findActiveSession(
            account.userId,
            credentials.sessionId,
          ),
        );

        await expectRotationRejection(
          credentials.refreshToken,
          401,
          'Invalid authentication credentials.',
        );

        await expectUnauthorized(
          sessions.createForVerifiedPassword(
            account.userId,
            account.passwordHash,
          ),
        );

        expect(await prisma.user.count()).toBe(userCount);

        expect(await prisma.authSession.count())
          .toBe(sessionCount + (created ? 1 : 0));

        expect(await prisma.authRefreshTokenHistory.count())
          .toBe(historyCount);

        expect(await Promise.all(
          fixtures.map(snapshotSession),
        )).toEqual(after);

        console.log(
          `PASS: RESET|${order} stale credentials rejected and final state verified.`,
        );
      } finally {
        await Promise.all([creating, resetting]);
      }
    },
    20000,
  );


  describe('Restricted logout controlled rotation races', () => {
    it.each([
      'ROTATION_FIRST',
      'LOGOUT_FIRST',
    ] as const)(
      'enforces current refresh ownership when %s',
      async order => {
        const { account, credentials } = await createSession();

        const sibling = await createAdditionalSession(account);

        const { credentials: unrelated } = await createSession();

        const targetBefore = await snapshotSession(credentials);
        const siblingBefore = await snapshotSession(sibling);
        const unrelatedBefore = await snapshotSession(unrelated);

        const presentedHash =
          targetBefore.session.refreshTokenHash;

        const generated =
          new RefreshTokenService().generate();

        class ControlledRefreshTokenService
          extends RefreshTokenService {
          override generate() {
            return generated;
          }
        }

        const controlledRotation =
          new SessionRotationService(
            prisma,
            new ControlledRefreshTokenService(),
            module!.get(SessionRefreshRateLimitService),
          );

        function revoke() {
          return revocation.revokeSessionWithCurrentRefreshHash(
            credentials.userId,
            credentials.sessionId,
            presentedHash,
          );
        }

        type RotationResult =
          Awaited<ReturnType<typeof controlledRotation.rotate>>;

        type RevocationResult =
          Awaited<ReturnType<typeof revoke>>;

        let rotating:
          | Promise<PromiseSettledResult<RotationResult>>
          | undefined;

        let revoking:
          | Promise<PromiseSettledResult<RevocationResult>>
          | undefined;

        try {
          await prisma.$transaction(async tx => {
            await configureSessionTransaction(tx);

            const [coordinator] = await tx.$queryRaw<
              Array<{ pid: number }>
            >`SELECT pg_backend_pid() AS pid`;

            const deadline = performance.now() + 2000;

            if (order === 'ROTATION_FIRST') {
              await lockRefreshTokenHash(
                tx,
                generated.tokenHash,
              );

              expect(await isRefreshTokenHashAvailable(
                tx,
                generated.tokenHash,
              )).toBe(true);

              rotating = settle(
                controlledRotation.rotate(
                  credentials.refreshToken,
                ),
              );

              const rotationPid = await observeWaiter(
                coordinator.pid,
                'pg_advisory_xact_lock',
                deadline,
              );

              revoking = settle(revoke());

              const revocationPid = await observeWaiter(
                rotationPid,
                '"User"',
                deadline,
              );

              expect(revocationPid)
                .not.toBe(rotationPid);

              expect(revocationPid)
                .not.toBe(coordinator.pid);
            } else {
              expect(await lockAuthSession(
                tx,
                credentials.userId,
                credentials.sessionId,
              )).toBe(true);

              revoking = settle(revoke());

              const revocationPid = await observeWaiter(
                coordinator.pid,
                '"AuthSession"',
                deadline,
              );

              rotating = settle(
                controlledRotation.rotate(
                  credentials.refreshToken,
                ),
              );

              const rotationPid = await observeWaiter(
                revocationPid,
                '"User"',
                deadline,
              );

              expect(rotationPid)
                .not.toBe(revocationPid);

              expect(rotationPid)
                .not.toBe(coordinator.pid);
            }

            expect(await snapshotSession(credentials))
              .toEqual(targetBefore);

            expect(await snapshotSession(sibling))
              .toEqual(siblingBefore);

            expect(await snapshotSession(unrelated))
              .toEqual(unrelatedBefore);

          }, SESSION_TRANSACTION_OPTIONS);

          if (!rotating || !revoking) {
            throw new Error(
              'Controlled operations were not started.',
            );
          }

          const rotationResult = await rotating;
          const revocationResult = await revoking;

          const targetAfter =
            await snapshotSession(credentials);

          expect(targetAfter.account)
            .toEqual(targetBefore.account);

          if (order === 'ROTATION_FIRST') {
            const rotated = fulfilled(rotationResult);

            expect(rotated.refreshToken)
              .toBe(generated.token);

            expect(rotated.sessionId)
              .toBe(credentials.sessionId);

            expect(revocationResult).toMatchObject({
              status: 'rejected',
              reason: {
                status: 401,
              },
            });

            expect(targetAfter.session.revokedAt)
              .toBeNull();

            expect(targetAfter.session).toEqual({
              ...targetBefore.session,
              refreshTokenHash: generated.tokenHash,
              lastUsedAt: targetAfter.session.lastUsedAt,
              updatedAt: targetAfter.session.updatedAt,
            });

            expect(targetAfter.history).toHaveLength(1);

            expect(targetAfter.history[0].tokenHash)
              .toBe(presentedHash);

            expect(targetAfter.history[0].consumedAt)
              .toEqual(targetAfter.session.lastUsedAt);
          } else {
            expect(fulfilled(revocationResult))
              .toEqual({ kind: 'REVOKED' });

            expect(rotationResult).toMatchObject({
              status: 'rejected',
              reason: {
                status: 401,
              },
            });

            expectRevocationOnly(
              targetBefore.session,
              targetAfter.session,
            );

            expect(targetAfter.history)
              .toEqual(targetBefore.history);
          }

          expect(await snapshotSession(sibling))
            .toEqual(siblingBefore);

          expect(await snapshotSession(unrelated))
            .toEqual(unrelatedBefore);

        } finally {
          await Promise.allSettled([
            rotating,
            revoking,
          ]);
        }
      },
    );
  });

});
