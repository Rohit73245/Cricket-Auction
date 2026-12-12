import {
  SessionRefreshRateLimitService,
} from '../src/auth/rate-limit/session-refresh-rate-limit.service.js';

import 'reflect-metadata';

import { setTimeout as delay } from 'node:timers/promises';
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

async function waitBeyondReplayTolerance(
  credentials: CreatedSessionCredentials,
): Promise<void> {
  requireVerifiedDatabase();

  const consumed = await prisma.authRefreshTokenHistory
    .findUniqueOrThrow({
      where: {
        tokenHash: createHash('sha256')
          .update(credentials.refreshToken, 'utf8')
          .digest('hex'),
      },
    });

  expect(consumed.sessionId).toBe(credentials.sessionId);

  const target = consumed.consumedAt.getTime() + 5100;

  const remaining = target - Date.now();

  if (remaining > 0) {
    await delay(remaining);
  }

  expect(Date.now() - consumed.consumedAt.getTime())
    .toBeGreaterThan(5000);
}

async function createReplayRevokedSession() {
  const { credentials } = await createSession();

  const rotated = await rotation.rotate(
    credentials.refreshToken,
  );

  await waitBeyondReplayTolerance(credentials);

  await expectRotationRejection(
    credentials.refreshToken,
    401,
    'Invalid authentication credentials.',
  );

  const stored = await findStoredSession(rotated);

  expect(stored.revokedAt).not.toBeNull();

  return { credentials, rotated };
}

describe('Session rotation PostgreSQL integration', () => {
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

    databaseVerified = true;

    console.log(
      `PASS: Actual Prisma identity verified: ${expectedDatabase}|public|${expectedOid}`,
    );
  }, 15000);

  afterAll(async () => {
    databaseVerified = false;
    await module?.close();
  }, 15000);

  it('verifies the intended isolated PostgreSQL database', () => {
    expect(databaseVerified).toBe(true);
  });

  it('rotates a valid refresh token and returns exact credentials', async () => {
    const { credentials } = await createSession();

    const rotated = await rotation.rotate(credentials.refreshToken);

    expect(Object.isFrozen(rotated)).toBe(true);

    expect(Object.keys(rotated).sort()).toEqual([
      'createdAt',
      'expiresAt',
      'refreshToken',
      'sessionId',
      'userId',
    ]);

    expect(rotated.sessionId).toBe(credentials.sessionId);
    expect(rotated.userId).toBe(credentials.userId);
    expect(rotated.createdAt).toBe(credentials.createdAt);
    expect(rotated.expiresAt).toBe(credentials.expiresAt);

    expect(isCanonicalRefreshToken(rotated.refreshToken)).toBe(true);
    expect(rotated.refreshToken).not.toBe(credentials.refreshToken);
  });

  it('persists the new hash and preserves the consumed hash', async () => {
    const { credentials } = await createSession();

    const oldHash = createHash('sha256')
      .update(credentials.refreshToken, 'utf8')
      .digest('hex');

    const rotated = await rotation.rotate(credentials.refreshToken);

    const newHash = createHash('sha256')
      .update(rotated.refreshToken, 'utf8')
      .digest('hex');

    const stored = await findStoredSession(rotated);

    expect(stored.refreshTokenHash).toBe(newHash);
    expect(newHash).not.toBe(oldHash);
    expect(isCanonicalRefreshTokenHash(newHash)).toBe(true);

    const history = await prisma.authRefreshTokenHistory.findMany({
      where: { sessionId: credentials.sessionId },
    });

    expect(history).toHaveLength(1);
    expect(history[0].tokenHash).toBe(oldHash);
    expect(history[0].sessionId).toBe(credentials.sessionId);

    expect(await prisma.authSession.findUnique({
      where: { refreshTokenHash: oldHash },
    })).toBeNull();

    expect(await prisma.authRefreshTokenHistory.findUnique({
      where: { tokenHash: newHash },
    })).toBeNull();
  });

  it('preserves session identity and fixed expiry during rotation', async () => {
    const { credentials } = await createSession();

    const before = await findStoredSession(credentials);

    const rotated = await rotation.rotate(credentials.refreshToken);

    const after = await findStoredSession(rotated);

    expect(after.id).toBe(before.id);
    expect(after.userId).toBe(before.userId);
    expect(after.createdAt).toEqual(before.createdAt);
    expect(after.expiresAt).toEqual(before.expiresAt);
    expect(after.revokedAt).toBeNull();

    expect(
      after.expiresAt.getTime() - after.createdAt.getTime(),
    ).toBe(thirtyDaysMs);

    expect(after.lastUsedAt.getTime())
      .toBeGreaterThanOrEqual(before.lastUsedAt.getTime());

    expect(after.updatedAt).toEqual(after.lastUsedAt);

    const history = await prisma.authRefreshTokenHistory.findUniqueOrThrow({
      where: { tokenHash: before.refreshTokenHash },
    });

    expect(history.consumedAt).toEqual(after.lastUsedAt);
  });

  it('never persists plaintext refresh tokens in session or history rows', async () => {
    const { credentials } = await createSession();

    const rotated = await rotation.rotate(credentials.refreshToken);

    const stored = await findStoredSession(rotated);

    const history = await prisma.authRefreshTokenHistory.findMany({
      where: { sessionId: credentials.sessionId },
    });

    expect(history).toHaveLength(1);

    const persisted = JSON.stringify({ stored, history });

    expect(persisted).not.toContain(credentials.refreshToken);
    expect(persisted).not.toContain(rotated.refreshToken);

    expect(isCanonicalRefreshTokenHash(stored.refreshTokenHash)).toBe(true);
    expect(isCanonicalRefreshTokenHash(history[0].tokenHash)).toBe(true);
  });

  it('preserves the associated account during rotation', async () => {
    const { account, credentials } = await createSession();

    const before = await prisma.user.findUniqueOrThrow({
      where: { id: account.userId },
    });

    await rotation.rotate(credentials.refreshToken);

    const after = await prisma.user.findUniqueOrThrow({
      where: { id: account.userId },
    });

    expect(after).toEqual(before);

    expect(await prisma.authIdentity.count({
      where: { userId: account.userId },
    })).toBe(0);

    expect(await prisma.authToken.count({
      where: { userId: account.userId },
    })).toBe(0);
  });

  it('preserves complete hash history across successive rotations', async () => {
    const { credentials } = await createSession();

    let current = credentials;
    const consumedHashes: string[] = [];

    for (let index = 0; index < 3; index++) {
      consumedHashes.push(
        createHash('sha256')
          .update(current.refreshToken, 'utf8')
          .digest('hex'),
      );

      const next = await rotation.rotate(current.refreshToken);

      expect(next.refreshToken).not.toBe(current.refreshToken);
      expect(next.sessionId).toBe(credentials.sessionId);
      expect(next.userId).toBe(credentials.userId);
      expect(next.createdAt).toBe(credentials.createdAt);
      expect(next.expiresAt).toBe(credentials.expiresAt);

      current = next;
    }

    const stored = await findStoredSession(current);

    const history = await prisma.authRefreshTokenHistory.findMany({
      where: { sessionId: credentials.sessionId },
    });

    expect(history).toHaveLength(3);

    expect(history.map(row => row.tokenHash).sort())
      .toEqual([...consumedHashes].sort());

    expect(new Set(consumedHashes).size).toBe(3);

    expect(stored.refreshTokenHash).toBe(
      createHash('sha256')
        .update(current.refreshToken, 'utf8')
        .digest('hex'),
    );

    expect(consumedHashes).not.toContain(stored.refreshTokenHash);
    expect(stored.revokedAt).toBeNull();

    expect(await prisma.authSession.count({
      where: { userId: credentials.userId },
    })).toBe(1);
  });


  it('rejects a recent duplicate without changing persisted records', async () => {
    const { credentials } = await createSession();

    const rotated = await rotation.rotate(
      credentials.refreshToken,
    );

    const before = await snapshotSession(rotated);

    expect(before.history).toHaveLength(1);

    expect(
      Date.now() - before.history[0].consumedAt.getTime(),
    ).toBeLessThan(5000);

    await expectRotationRejection(
      credentials.refreshToken,
      409,
      'Refresh request already processed.',
    );

    expect(await snapshotSession(rotated)).toEqual(before);
    expect(before.session.revokedAt).toBeNull();
  });

  it('commits recognized replay revocation before rejecting credentials', async () => {
    const { credentials } = await createSession();

    const rotated = await rotation.rotate(
      credentials.refreshToken,
    );

    const before = await snapshotSession(rotated);

    expect(before.session.revokedAt).toBeNull();
    expect(before.history).toHaveLength(1);

    await waitBeyondReplayTolerance(credentials);

    const earliestRevocation = Date.now();

    await expectRotationRejection(
      credentials.refreshToken,
      401,
      'Invalid authentication credentials.',
    );

    const latestRevocation = Date.now();

    const after = await snapshotSession(rotated);

    expect(after.session.revokedAt).toBeInstanceOf(Date);

    const revokedAt = after.session.revokedAt!;

    expect(revokedAt.getTime())
      .toBeGreaterThanOrEqual(earliestRevocation);

    expect(revokedAt.getTime())
      .toBeLessThanOrEqual(latestRevocation);

    expect(after.session).toEqual({
      ...before.session,
      revokedAt,
      updatedAt: revokedAt,
    });

    expect(after.history).toEqual(before.history);
    expect(after.account).toEqual(before.account);

    expect(
      revokedAt.getTime() -
        before.history[0].consumedAt.getTime(),
    ).toBeGreaterThan(5000);
  }, 15000);

  it('rejects the current token after committed replay revocation', async () => {
    const { rotated } = await createReplayRevokedSession();

    const before = await snapshotSession(rotated);

    await expectRotationRejection(
      rotated.refreshToken,
      401,
      'Invalid authentication credentials.',
    );

    expect(await snapshotSession(rotated)).toEqual(before);
  }, 15000);

  it('rejects repeated historical replay without changing revocation', async () => {
    const { credentials, rotated } =
      await createReplayRevokedSession();

    const before = await snapshotSession(rotated);

    for (let index = 0; index < 3; index++) {
      await expectRotationRejection(
        credentials.refreshToken,
        401,
        'Invalid authentication credentials.',
      );
    }

    expect(await snapshotSession(rotated)).toEqual(before);
  }, 15000);


  it('allows exactly one rotation for simultaneous requests using the same token', async () => {
    requireVerifiedDatabase();

    const { credentials } = await createSession();
    const before = await snapshotSession(credentials);

    const results = await Promise.allSettled([
      rotation.rotate(credentials.refreshToken),
      rotation.rotate(credentials.refreshToken),
    ]);

    const successful = results.filter(
      result => result.status === 'fulfilled',
    );

    const rejected = results.filter(
      result => result.status === 'rejected',
    );

    expect(successful).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const winner = successful[0];
    const loser = rejected[0];

    if (
      winner.status !== 'fulfilled' ||
      loser.status !== 'rejected'
    ) {
      throw new Error('Unexpected concurrent rotation outcomes.');
    }

    expect(loser.reason).toBeInstanceOf(HttpException);

    expect(loser.reason.getStatus()).toBe(409);

    expect(loser.reason.message).toBe(
      'Refresh request already processed.',
    );

    const rotated = winner.value;

    expect(rotated.sessionId).toBe(credentials.sessionId);
    expect(rotated.userId).toBe(credentials.userId);
    expect(rotated.createdAt).toBe(credentials.createdAt);
    expect(rotated.expiresAt).toBe(credentials.expiresAt);

    expect(rotated.refreshToken).not.toBe(
      credentials.refreshToken,
    );

    const after = await snapshotSession(rotated);

    expect(after.session.revokedAt).toBeNull();

    expect(after.session.refreshTokenHash).toBe(
      refreshTokens.hashPresentedToken(rotated.refreshToken),
    );

    expect(after.history).toHaveLength(1);

    expect(after.history[0].tokenHash).toBe(
      before.session.refreshTokenHash,
    );

    expect(after.history[0].sessionId).toBe(
      credentials.sessionId,
    );

    expect(after.account).toEqual(before.account);

    expect(await prisma.authSession.count({
      where: { userId: credentials.userId },
    })).toBe(1);

    console.log(
      'PASS: Simultaneous refresh requests produced one rotation and one duplicate rejection.',
    );
  }, 15000);

  it('rotates independent sessions of the same account concurrently', async () => {
    requireVerifiedDatabase();

    const { account, credentials: first } =
      await createSession();

    const second =
      await sessions.createForVerifiedPassword(
        account.userId,
        account.passwordHash,
      );

    expect(first.sessionId).not.toBe(second.sessionId);

    const firstBefore = await snapshotSession(first);
    const secondBefore = await snapshotSession(second);

    const [firstRotated, secondRotated] =
      await Promise.all([
        rotation.rotate(first.refreshToken),
        rotation.rotate(second.refreshToken),
      ]);

    expect(firstRotated.sessionId).toBe(first.sessionId);
    expect(secondRotated.sessionId).toBe(second.sessionId);

    expect(firstRotated.userId).toBe(account.userId);
    expect(secondRotated.userId).toBe(account.userId);

    expect(firstRotated.expiresAt).toBe(first.expiresAt);
    expect(secondRotated.expiresAt).toBe(second.expiresAt);

    expect(firstRotated.refreshToken).not.toBe(
      first.refreshToken,
    );

    expect(secondRotated.refreshToken).not.toBe(
      second.refreshToken,
    );

    expect(firstRotated.refreshToken).not.toBe(
      secondRotated.refreshToken,
    );

    const firstAfter = await snapshotSession(firstRotated);
    const secondAfter = await snapshotSession(secondRotated);

    expect(firstAfter.session.revokedAt).toBeNull();
    expect(secondAfter.session.revokedAt).toBeNull();

    expect(firstAfter.history).toHaveLength(1);
    expect(secondAfter.history).toHaveLength(1);

    expect(firstAfter.history[0].tokenHash).toBe(
      firstBefore.session.refreshTokenHash,
    );

    expect(secondAfter.history[0].tokenHash).toBe(
      secondBefore.session.refreshTokenHash,
    );

    expect(firstAfter.session.refreshTokenHash).toBe(
      refreshTokens.hashPresentedToken(
        firstRotated.refreshToken,
      ),
    );

    expect(secondAfter.session.refreshTokenHash).toBe(
      refreshTokens.hashPresentedToken(
        secondRotated.refreshToken,
      ),
    );

    expect(firstAfter.account).toEqual(firstBefore.account);
    expect(secondAfter.account).toEqual(secondBefore.account);

    expect(await prisma.authSession.count({
      where: { userId: account.userId },
    })).toBe(2);

    console.log(
      'PASS: Independent sessions rotated without affecting each other.',
    );
  }, 15000);


  it.each([
    'USER',
    'SESSION',
    'ADVISORY',
  ] as const)(
    'rejects rotation after controlled PostgreSQL %s lock timeout and permits retry',
    async (lockKind) => {
      requireVerifiedDatabase();

      const {
        configureSessionTransaction,
        lockSessionUser,
        lockAuthSession,
        lockRefreshTokenHash,
        isRefreshTokenHashAvailable,
        SESSION_TRANSACTION_OPTIONS,
      } = await import(
        '../src/auth/session/session-transaction.policy.js'
      );

      const { credentials } = await createSession();

      const before = await snapshotSession(credentials);

      const sessionCountBefore =
        await prisma.authSession.count();

      const historyCountBefore =
        await prisma.authRefreshTokenHistory.count();

      const generated = refreshTokens.generate();

      class ControlledRefreshTokenService
        extends RefreshTokenService {
        override generate() {
          return generated;
        }
      }

      const service = new SessionRotationService(
        prisma,
        new ControlledRefreshTokenService(),
        module!.get(SessionRefreshRateLimitService),
      );

      let pending:
        | Promise<PromiseSettledResult<CreatedSessionCredentials>>
        | undefined;

      try {
        await prisma.$transaction(async tx => {
          await configureSessionTransaction(tx);

          if (lockKind === 'USER') {
            expect(
              await lockSessionUser(
                tx,
                credentials.userId,
              ),
            ).toBe(true);
          } else if (lockKind === 'SESSION') {
            // Deliberately hold only the target session row
            // to isolate contention at the second lock stage.
            expect(
              await lockAuthSession(
                tx,
                credentials.userId,
                credentials.sessionId,
              ),
            ).toBe(true);
          } else {
            await lockRefreshTokenHash(
              tx,
              generated.tokenHash,
            );

            expect(
              await isRefreshTokenHashAvailable(
                tx,
                generated.tokenHash,
              ),
            ).toBe(true);
          }

          const [connection] = await tx.$queryRaw<
            Array<{ pid: number }>
          >`SELECT pg_backend_pid() AS pid`;

          const startedAt = performance.now();

          pending = service.rotate(
            credentials.refreshToken,
          ).then(
            value => ({
              status: 'fulfilled',
              value,
            } as const),
            reason => ({
              status: 'rejected',
              reason,
            } as const),
          );

          const deadline = performance.now() + 2000;

          let observed = false;

          while (performance.now() < deadline) {
            const waiters = await prisma.$queryRaw<
              Array<{
                pid: number;
                waitEvent: string;
                query: string;
              }>
            >`
              SELECT
                activity.pid,
                activity.wait_event AS "waitEvent",
                activity.query
              FROM pg_stat_activity AS activity
              WHERE activity.datname = current_database()
                AND activity.wait_event_type = 'Lock'
                AND ${connection.pid}::integer =
                  ANY(pg_blocking_pids(activity.pid))
            `;

            if (waiters.length > 0) {
              expect(waiters).toHaveLength(1);

              const waiter = waiters[0];

              expect(waiter.pid).not.toBe(connection.pid);

              if (lockKind === 'ADVISORY') {
                expect(waiter.waitEvent).toBe('advisory');

                expect(waiter.query).toContain(
                  'pg_advisory_xact_lock',
                );
              } else {
                expect(waiter.query).toContain(
                  lockKind === 'USER'
                    ? '"User"'
                    : '"AuthSession"',
                );

                expect(waiter.query).toContain(
                  'FOR UPDATE',
                );
              }

              observed = true;
              break;
            }

            await delay(20);
          }

          expect(observed).toBe(true);

          console.log(
            `PASS: Actual PostgreSQL ${lockKind} lock contention observed.`,
          );

          const result = await pending;

          const elapsedMs =
            performance.now() - startedAt;

          expect(result.status).toBe('rejected');

          if (result.status !== 'rejected') {
            throw new Error(
              'Rotation unexpectedly succeeded during lock contention.',
            );
          }

          expect(result.reason).toBeInstanceOf(
            HttpException,
          );

          expect(result.reason.getStatus()).toBe(503);

          expect(result.reason.message).toBe(
            'Authentication temporarily unavailable. Please try again.',
          );

          expect(
            JSON.stringify(result.reason.getResponse()),
          ).not.toContain(credentials.refreshToken);

          expect(
            JSON.stringify(result.reason.getResponse()),
          ).not.toContain(generated.token);

          expect(elapsedMs)
            .toBeGreaterThanOrEqual(2800);

          expect(elapsedMs).toBeLessThan(9000);

          expect(
            await snapshotSession(credentials),
          ).toEqual(before);

          expect(await prisma.authSession.count())
            .toBe(sessionCountBefore);

          expect(
            await prisma.authRefreshTokenHistory.count(),
          ).toBe(historyCountBefore);

          console.log(
            `PASS: ${lockKind} timeout safely rejected after ${Math.round(elapsedMs)} ms.`,
          );

          console.log(
            'PASS: Session, history and account unchanged.',
          );
        }, SESSION_TRANSACTION_OPTIONS);
      } finally {
        await pending;
      }

      expect(
        await snapshotSession(credentials),
      ).toEqual(before);

      const rotated = await service.rotate(
        credentials.refreshToken,
      );

      expect(rotated.sessionId).toBe(
        credentials.sessionId,
      );

      expect(rotated.userId).toBe(
        credentials.userId,
      );

      expect(rotated.createdAt).toBe(
        credentials.createdAt,
      );

      expect(rotated.expiresAt).toBe(
        credentials.expiresAt,
      );

      expect(rotated.refreshToken).toBe(
        generated.token,
      );

      const after = await snapshotSession(rotated);

      expect(after.session.revokedAt).toBeNull();

      expect(after.session.refreshTokenHash).toBe(
        generated.tokenHash,
      );

      expect(after.history).toHaveLength(1);

      expect(after.history[0].tokenHash).toBe(
        before.session.refreshTokenHash,
      );

      expect(after.history[0].sessionId).toBe(
        credentials.sessionId,
      );

      expect(after.account).toEqual(before.account);

      expect(await prisma.authSession.count())
        .toBe(sessionCountBefore);

      expect(
        await prisma.authRefreshTokenHistory.count(),
      ).toBe(historyCountBefore + 1);

      console.log(
        `PASS: Rotation recovered after ${lockKind} lock release.`,
      );
    },
    20000,
  );


  function controlledRotationToken(
    generated: ReturnType<RefreshTokenService['generate']>,
  ) {
    class ControlledRefreshTokenService
      extends RefreshTokenService {
      override generate() {
        return generated;
      }
    }

    return new ControlledRefreshTokenService();
  }

  function settleRace(
    request: Promise<CreatedSessionCredentials>,
  ): Promise<PromiseSettledResult<CreatedSessionCredentials>> {
    return request.then(
      value => ({ status: 'fulfilled', value } as const),
      reason => ({ status: 'rejected', reason } as const),
    );
  }

  async function observeRaceWaiter(
    blockerPid: number,
    queryFragment: string,
    excludedPids: number[] = [],
  ): Promise<number> {
    const deadline = performance.now() + 2000;

    while (performance.now() < deadline) {
      const rows = await prisma.$queryRaw<
        Array<{
          pid: number;
          query: string;
        }>
      >`
        SELECT activity.pid, activity.query
        FROM pg_stat_activity AS activity
        WHERE activity.datname = current_database()
          AND activity.wait_event_type = 'Lock'
          AND ${blockerPid}::integer =
            ANY(pg_blocking_pids(activity.pid))
      `;

      const matching = rows.filter(row =>
        !excludedPids.includes(row.pid) &&
        row.query.includes(queryFragment),
      );

      if (matching.length === 1) {
        return matching[0].pid;
      }

      await delay(20);
    }

    throw new Error(
      'Expected controlled PostgreSQL race waiter not observed.',
    );
  }

  function expectRaceFailure(
    result: PromiseSettledResult<CreatedSessionCredentials>,
    status: number,
    message: string,
    sensitiveValues: string[],
  ): void {
    expect(result.status).toBe('rejected');

    if (result.status !== 'rejected') {
      throw new Error('Unexpected successful race request.');
    }

    expect(result.reason).toBeInstanceOf(HttpException);
    expect(result.reason.getStatus()).toBe(status);
    expect(result.reason.message).toBe(message);

    const response = JSON.stringify(
      result.reason.getResponse(),
    );

    for (const value of sensitiveValues) {
      expect(response).not.toContain(value);
    }
  }

  it('verifies the controlled current-to-history rotation race', async () => {
    requireVerifiedDatabase();

    const {
      configureSessionTransaction,
      lockRefreshTokenHash,
      isRefreshTokenHashAvailable,
      SESSION_TRANSACTION_OPTIONS,
    } = await import(
      '../src/auth/session/session-transaction.policy.js'
    );

    const { credentials } = await createSession();

    const before = await snapshotSession(credentials);

    const generated = refreshTokens.generate();

    const service = new SessionRotationService(
      prisma,
      controlledRotationToken(generated),
      module!.get(SessionRefreshRateLimitService),
    );

    const pending: Array<
      Promise<PromiseSettledResult<CreatedSessionCredentials>>
    > = [];

    try {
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

        pending.push(settleRace(
          service.rotate(credentials.refreshToken),
        ));

        const firstPid = await observeRaceWaiter(
          coordinator.pid,
          'pg_advisory_xact_lock',
        );

        pending.push(settleRace(
          rotation.rotate(credentials.refreshToken),
        ));

        const secondPid = await observeRaceWaiter(
          firstPid,
          '"User"',
        );

        expect(secondPid).not.toBe(firstPid);
        expect(secondPid).not.toBe(coordinator.pid);

        expect(
          await snapshotSession(credentials),
        ).toEqual(before);

        console.log(
          'PASS: First rotation holds row locks and waits for candidate hash.',
        );

        console.log(
          'PASS: Second rotation identified the current token and waits for the User lock.',
        );

        // Release the candidate hash lock by committing.
      }, SESSION_TRANSACTION_OPTIONS);

      const [first, second] = await Promise.all(pending);

      expect(first.status).toBe('fulfilled');

      if (first.status !== 'fulfilled') {
        throw new Error('First controlled rotation failed.');
      }

      expectRaceFailure(
        second,
        409,
        'Refresh request already processed.',
        [credentials.refreshToken, generated.token],
      );

      expect(first.value.refreshToken).toBe(generated.token);
      expect(first.value.sessionId).toBe(credentials.sessionId);
      expect(first.value.userId).toBe(credentials.userId);
      expect(first.value.createdAt).toBe(credentials.createdAt);
      expect(first.value.expiresAt).toBe(credentials.expiresAt);

      const after = await snapshotSession(first.value);

      expect(after.session.revokedAt).toBeNull();

      expect(after.session.refreshTokenHash).toBe(
        generated.tokenHash,
      );

      expect(after.history).toHaveLength(1);

      expect(after.history[0].tokenHash).toBe(
        before.session.refreshTokenHash,
      );

      expect(after.account).toEqual(before.account);

      console.log(
        'PASS: Current-to-history race resolved as one rotation and one duplicate rejection.',
      );
    } finally {
      await Promise.all(pending);
    }
  }, 15000);

  it.each([
    'CREATION_VS_ROTATION',
    'ROTATION_VS_ROTATION',
  ] as const)(
    'serializes controlled identical hash allocation %s',
    async (scenario) => {
      requireVerifiedDatabase();

      const {
        configureSessionTransaction,
        lockRefreshTokenHash,
        isRefreshTokenHashAvailable,
        SESSION_TRANSACTION_OPTIONS,
      } = await import(
        '../src/auth/session/session-transaction.policy.js'
      );

      const first = await createSession();

      const secondAccount = await createVerifiedAccount();

      const secondCredentials =
        scenario === 'ROTATION_VS_ROTATION'
          ? await sessions.createForVerifiedPassword(
              secondAccount.userId,
              secondAccount.passwordHash,
            )
          : undefined;

      const firstBefore = await snapshotSession(
        first.credentials,
      );

      const secondBefore = secondCredentials
        ? await snapshotSession(secondCredentials)
        : undefined;

      const secondUserBefore =
        await prisma.user.findUniqueOrThrow({
          where: { id: secondAccount.userId },
        });

      const sessionCountBefore =
        await prisma.authSession.count();

      const historyCountBefore =
        await prisma.authRefreshTokenHistory.count();

      const generated = refreshTokens.generate();

      const controlledTokens =
        controlledRotationToken(generated);

      const rotationService = new SessionRotationService(
        prisma,
        controlledTokens,
        module!.get(SessionRefreshRateLimitService),
      );

      const creationService = new SessionCreationService(
        prisma,
        controlledTokens,
        parseAuthConfig({
          NODE_ENV: 'test',
          FRONTEND_URL: 'http://localhost:4200',
          AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
          AUTH_COOKIE_SECURE: 'false',
          AUTH_REFRESH_TOKEN_TTL_SECONDS: '2592000',
        }),
      );

      const pending: Array<
        Promise<PromiseSettledResult<CreatedSessionCredentials>>
      > = [];

      try {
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

          pending.push(settleRace(
            rotationService.rotate(
              first.credentials.refreshToken,
            ),
          ));

          const firstPid = await observeRaceWaiter(
            coordinator.pid,
            'pg_advisory_xact_lock',
          );

          pending.push(settleRace(
            secondCredentials
              ? rotationService.rotate(
                  secondCredentials.refreshToken,
                )
              : creationService.createForVerifiedPassword(
                  secondAccount.userId,
                  secondAccount.passwordHash,
                ),
          ));

          // PostgreSQL may report the coordinating holder,
          // an earlier queued waiter, or both as blockers.
          const deadline = performance.now() + 1000;
          let secondObserved = false;

          while (performance.now() < deadline) {
            const waiters = await prisma.$queryRaw<
              Array<{ pid: number }>
            >`
              SELECT activity.pid
              FROM pg_stat_activity AS activity
              WHERE activity.datname = current_database()
                AND activity.wait_event_type = 'Lock'
                AND activity.wait_event = 'advisory'
                AND activity.pid <> ${firstPid}::integer
                AND (
                  ${coordinator.pid}::integer =
                    ANY(pg_blocking_pids(activity.pid))
                  OR ${firstPid}::integer =
                    ANY(pg_blocking_pids(activity.pid))
                )
            `;

            if (waiters.length === 1) {
              secondObserved = true;
              break;
            }

            await delay(20);
          }

          expect(secondObserved).toBe(true);

          expect(await prisma.authSession.count())
            .toBe(sessionCountBefore);

          expect(await prisma.authRefreshTokenHistory.count())
            .toBe(historyCountBefore);

          expect(await snapshotSession(first.credentials))
            .toEqual(firstBefore);

          if (secondCredentials) {
            expect(await snapshotSession(secondCredentials))
              .toEqual(secondBefore);
          }

          console.log(
            `PASS: Both ${scenario} requests observed waiting for identical hash allocation.`,
          );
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

        const winner = successes[0];

        if (winner.status !== 'fulfilled') {
          throw new Error('Missing allocation winner.');
        }

        expectRaceFailure(
          failures[0],
          503,
          'Authentication temporarily unavailable. Please try again.',
          [
            generated.token,
            first.credentials.refreshToken,
            ...(secondCredentials
              ? [secondCredentials.refreshToken]
              : []),
          ],
        );

        expect(winner.value.refreshToken).toBe(
          generated.token,
        );

        const firstWon =
          results[0].status === 'fulfilled';

        const storedWinner =
          await snapshotSession(winner.value);

        expect(storedWinner.session.refreshTokenHash)
          .toBe(generated.tokenHash);

        expect(storedWinner.session.revokedAt).toBeNull();

        expect(await prisma.authSession.count({
          where: {
            refreshTokenHash: generated.tokenHash,
          },
        })).toBe(1);

        expect(await prisma.authRefreshTokenHistory.count({
          where: {
            tokenHash: generated.tokenHash,
          },
        })).toBe(0);

        if (firstWon) {
          expect(winner.value.sessionId)
            .toBe(first.credentials.sessionId);

          expect(winner.value.expiresAt)
            .toBe(first.credentials.expiresAt);

          expect(storedWinner.history).toHaveLength(1);

          expect(storedWinner.history[0].tokenHash)
            .toBe(firstBefore.session.refreshTokenHash);

          if (secondCredentials) {
            expect(await snapshotSession(secondCredentials))
              .toEqual(secondBefore);
          } else {
            expect(await prisma.authSession.count({
              where: { userId: secondAccount.userId },
            })).toBe(0);
          }
        } else {
          expect(await snapshotSession(first.credentials))
            .toEqual(firstBefore);

          expect(winner.value.userId)
            .toBe(secondAccount.userId);

          if (secondCredentials && secondBefore) {
            expect(winner.value.sessionId)
              .toBe(secondCredentials.sessionId);

            expect(winner.value.expiresAt)
              .toBe(secondCredentials.expiresAt);

            expect(storedWinner.history).toHaveLength(1);

            expect(storedWinner.history[0].tokenHash)
              .toBe(secondBefore.session.refreshTokenHash);
          } else {
            expect(storedWinner.history).toHaveLength(0);
          }
        }

        const creationWon =
          !firstWon && !secondCredentials;

        expect(await prisma.authSession.count())
          .toBe(sessionCountBefore + (creationWon ? 1 : 0));

        expect(await prisma.authRefreshTokenHistory.count())
          .toBe(historyCountBefore + (creationWon ? 0 : 1));

        expect(await prisma.user.findUniqueOrThrow({
          where: { id: first.account.userId },
        })).toEqual(firstBefore.account);

        expect(await prisma.user.findUniqueOrThrow({
          where: { id: secondAccount.userId },
        })).toEqual(secondUserBefore);

        console.log(
          `PASS: ${scenario} produced exactly one allocation and preserved the losing workflow.`,
        );
      } finally {
        await Promise.all(pending);
      }
    },
    20000,
  );


  it.each([
    'HISTORY_INSERT',
    'SESSION_UPDATE',
  ] as const)(
    'rolls back controlled PostgreSQL rotation failure %s',
    async (scenario) => {
      requireVerifiedDatabase();

      const {
        configureSessionTransaction,
        lockRefreshTokenHash,
        isRefreshTokenHashAvailable,
        SESSION_TRANSACTION_OPTIONS,
      } = await import(
        '../src/auth/session/session-transaction.policy.js'
      );

      const { credentials } = await createSession();

      const before = await snapshotSession(credentials);

      const generated = refreshTokens.generate();

      const service = new SessionRotationService(
        prisma,
        controlledRotationToken(generated),
        module!.get(SessionRefreshRateLimitService),
      );

      const sessionId = credentials.sessionId;

      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
        throw new Error('Invalid synthetic session identifier.');
      }

      const historyCountBefore =
        await prisma.authRefreshTokenHistory.count();

      const sessionCountBefore =
        await prisma.authSession.count();

      const existingObjects = await prisma.$queryRaw<
        Array<{ count: number }>
      >`
        SELECT (
          (SELECT count(*) FROM pg_trigger
           WHERE tgname = 'rotation_test_failure'
             AND NOT tgisinternal)
          +
          (SELECT count(*) FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public'
             AND p.proname = 'rotation_test_failure_fn')
          +
          (SELECT count(*) FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public'
             AND c.relname = 'rotation_test_failure_seq')
        )::integer AS count
      `;

      expect(existingObjects).toEqual([{ count: 0 }]);

      const table =
        scenario === 'HISTORY_INSERT'
          ? 'AuthRefreshTokenHistory'
          : 'AuthSession';

      const event =
        scenario === 'HISTORY_INSERT'
          ? 'INSERT'
          : 'UPDATE';

      const targetColumn =
        scenario === 'HISTORY_INSERT'
          ? 'sessionId'
          : 'id';

      const verifyHistory =
        scenario === 'SESSION_UPDATE'
          ? `
            IF NOT EXISTS (
              SELECT 1
              FROM public."AuthRefreshTokenHistory"
              WHERE "sessionId" = NEW.id
                AND "tokenHash" = OLD."refreshTokenHash"
            ) THEN
              RAISE EXCEPTION
                'Expected intermediate history write missing';
            END IF;
          `
          : '';

      let installed = false;

      try {
        await prisma.$transaction(async tx => {
          await configureSessionTransaction(tx);

          await tx.$executeRawUnsafe(`
            CREATE SEQUENCE public.rotation_test_failure_seq
            START WITH 1
            INCREMENT BY 1
          `);

          await tx.$executeRawUnsafe(`
            CREATE FUNCTION public.rotation_test_failure_fn()
            RETURNS trigger
            LANGUAGE plpgsql
            AS $body$
            BEGIN
              ${verifyHistory}

              PERFORM nextval(
                'public.rotation_test_failure_seq'::regclass
              );

              RAISE EXCEPTION
                'Synthetic rotation mutation failure'
                USING ERRCODE = 'P0001';

              RETURN NEW;
            END;
            $body$
          `);

          await tx.$executeRawUnsafe(`
            CREATE TRIGGER rotation_test_failure
            AFTER ${event} ON public."${table}"
            FOR EACH ROW
            WHEN (
              NEW."${targetColumn}" = '${sessionId}'::uuid
            )
            EXECUTE FUNCTION
              public.rotation_test_failure_fn()
          `);
        }, SESSION_TRANSACTION_OPTIONS);

        installed = true;

        const sequenceBefore = await prisma.$queryRaw<
          Array<{ value: number; called: boolean }>
        >`
          SELECT
            last_value::integer AS value,
            is_called AS called
          FROM public.rotation_test_failure_seq
        `;

        expect(sequenceBefore).toEqual([
          { value: 1, called: false },
        ]);

        const result = await settleRace(
          service.rotate(credentials.refreshToken),
        );

        expectRaceFailure(
          result,
          503,
          'Authentication temporarily unavailable. Please try again.',
          [
            credentials.refreshToken,
            generated.token,
            generated.tokenHash,
            'Synthetic rotation mutation failure',
          ],
        );

        const sequenceAfter = await prisma.$queryRaw<
          Array<{ value: number; called: boolean }>
        >`
          SELECT
            last_value::integer AS value,
            is_called AS called
          FROM public.rotation_test_failure_seq
        `;

        expect(sequenceAfter).toEqual([
          { value: 1, called: true },
        ]);

        console.log(
          `PASS: Actual PostgreSQL ${scenario} failure executed.`,
        );

        if (scenario === 'SESSION_UPDATE') {
          console.log(
            'PASS: Intermediate history insertion observed before session update failure.',
          );
        }

        expect(
          await snapshotSession(credentials),
        ).toEqual(before);

        expect(await prisma.authSession.count())
          .toBe(sessionCountBefore);

        expect(await prisma.authRefreshTokenHistory.count())
          .toBe(historyCountBefore);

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

        console.log(
          `PASS: ${scenario} rolled back all mutations and preserved the original session.`,
        );
      } finally {
        if (installed) {
          await prisma.$transaction(async tx => {
            await configureSessionTransaction(tx);

            await tx.$executeRawUnsafe(`
              DROP TRIGGER rotation_test_failure
              ON public."${table}"
            `);

            await tx.$executeRawUnsafe(`
              DROP FUNCTION public.rotation_test_failure_fn()
            `);

            await tx.$executeRawUnsafe(`
              DROP SEQUENCE public.rotation_test_failure_seq
            `);
          }, SESSION_TRANSACTION_OPTIONS);
        }
      }

      const remainingObjects = await prisma.$queryRaw<
        Array<{ count: number }>
      >`
        SELECT (
          (SELECT count(*) FROM pg_trigger
           WHERE tgname = 'rotation_test_failure'
             AND NOT tgisinternal)
          +
          (SELECT count(*) FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public'
             AND p.proname = 'rotation_test_failure_fn')
          +
          (SELECT count(*) FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public'
             AND c.relname = 'rotation_test_failure_seq')
        )::integer AS count
      `;

      expect(remainingObjects).toEqual([{ count: 0 }]);

      const rotated = await service.rotate(
        credentials.refreshToken,
      );

      expect(rotated.refreshToken).toBe(generated.token);
      expect(rotated.sessionId).toBe(credentials.sessionId);
      expect(rotated.userId).toBe(credentials.userId);
      expect(rotated.createdAt).toBe(credentials.createdAt);
      expect(rotated.expiresAt).toBe(credentials.expiresAt);

      const after = await snapshotSession(rotated);

      expect(after.session.refreshTokenHash)
        .toBe(generated.tokenHash);

      expect(after.session.revokedAt).toBeNull();

      expect(after.history).toHaveLength(1);

      expect(after.history[0].tokenHash)
        .toBe(before.session.refreshTokenHash);

      expect(after.account).toEqual(before.account);

      expect(await prisma.authSession.count())
        .toBe(sessionCountBefore);

      expect(await prisma.authRefreshTokenHistory.count())
        .toBe(historyCountBefore + 1);

      console.log(
        `PASS: ${scenario} failure objects removed and identical candidate hash successfully reused.`,
      );
    },
    20000,
  );

  it.each([
    'USER',
    'ADVISORY',
  ] as const)(
    'rejects session expiration during controlled PostgreSQL %s lock wait',
    async (scenario) => {
      requireVerifiedDatabase();

      const {
        configureSessionTransaction,
        lockSessionUser,
        lockRefreshTokenHash,
        isRefreshTokenHashAvailable,
        SESSION_TRANSACTION_OPTIONS,
      } = await import(
        '../src/auth/session/session-transaction.policy.js'
      );

      const { credentials } = await createSession();

      const generated = refreshTokens.generate();

      const service = new SessionRotationService(
        prisma,
        controlledRotationToken(generated),
        module!.get(SessionRefreshRateLimitService),
      );

      // Shorten only this newly created synthetic session.
      const expiresAt = new Date(Date.now() + 1800);

      await prisma.authSession.update({
        where: { id: credentials.sessionId },
        data: { expiresAt },
      });

      const before = await snapshotSession(credentials);

      expect(before.session.expiresAt).toEqual(expiresAt);

      expect(before.session.lastUsedAt.getTime())
        .toBeLessThan(expiresAt.getTime());

      const historyCountBefore =
        await prisma.authRefreshTokenHistory.count();

      const sessionCountBefore =
        await prisma.authSession.count();

      const pending: Array<
        Promise<PromiseSettledResult<CreatedSessionCredentials>>
      > = [];

      try {
        await prisma.$transaction(async tx => {
          await configureSessionTransaction(tx);

          if (scenario === 'USER') {
            await lockSessionUser(
              tx,
              credentials.userId,
            );
          } else {
            await lockRefreshTokenHash(
              tx,
              generated.tokenHash,
            );

            expect(await isRefreshTokenHashAvailable(
              tx,
              generated.tokenHash,
            )).toBe(true);
          }

          const [coordinator] = await tx.$queryRaw<
            Array<{ pid: number }>
          >`SELECT pg_backend_pid() AS pid`;

          expect(Date.now())
            .toBeLessThan(expiresAt.getTime());

          pending.push(settleRace(
            service.rotate(credentials.refreshToken),
          ));

          await observeRaceWaiter(
            coordinator.pid,
            scenario === 'USER'
              ? '"User"'
              : 'pg_advisory_xact_lock',
          );

          expect(Date.now())
            .toBeLessThan(expiresAt.getTime());

          console.log(
            `PASS: Active session observed waiting for ${scenario} lock.`,
          );

          await delay(
            Math.max(
              0,
              expiresAt.getTime() - Date.now() + 50,
            ),
          );

          expect(Date.now())
            .toBeGreaterThanOrEqual(expiresAt.getTime());

          console.log(
            `PASS: Session expired before ${scenario} lock release.`,
          );

          // Commit and release the coordinating lock.
        }, SESSION_TRANSACTION_OPTIONS);

        const [result] = await Promise.all(pending);

        expectRaceFailure(
          result,
          401,
          'Invalid authentication credentials.',
          [
            credentials.refreshToken,
            generated.token,
            generated.tokenHash,
          ],
        );

        expect(
          await snapshotSession(credentials),
        ).toEqual(before);

        expect(await prisma.authSession.count())
          .toBe(sessionCountBefore);

        expect(await prisma.authRefreshTokenHistory.count())
          .toBe(historyCountBefore);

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

        console.log(
          `PASS: ${scenario} expiration safely rejected without mutation.`,
        );
      } finally {
        await Promise.all(pending);
      }
    },
    15000,
  );


  it('isolates older historical replay after successive rotations', async () => {
    requireVerifiedDatabase();

    const { account, credentials } = await createSession();

    const sibling = await sessions.createForVerifiedPassword(
      account.userId,
      account.passwordHash,
    );

    const { credentials: unrelated } = await createSession();

    // Give the unaffected sessions their own token history.
    const siblingCurrent = await rotation.rotate(
      sibling.refreshToken,
    );

    const unrelatedCurrent = await rotation.rotate(
      unrelated.refreshToken,
    );

    const consumedHashes: string[] = [];

    let current = credentials;

    for (let index = 0; index < 3; index++) {
      consumedHashes.push(
        refreshTokens.hashPresentedToken(current.refreshToken),
      );

      current = await rotation.rotate(current.refreshToken);

      expect(current.sessionId).toBe(credentials.sessionId);
      expect(current.userId).toBe(credentials.userId);
      expect(current.createdAt).toBe(credentials.createdAt);
      expect(current.expiresAt).toBe(credentials.expiresAt);
    }

    const targetBefore = await snapshotSession(current);
    const siblingBefore = await snapshotSession(siblingCurrent);
    const unrelatedBefore = await snapshotSession(unrelatedCurrent);

    expect(targetBefore.history).toHaveLength(3);

    expect(
      targetBefore.history.map(row => row.tokenHash).sort(),
    ).toEqual([...consumedHashes].sort());

    expect(siblingBefore.history).toHaveLength(1);
    expect(unrelatedBefore.history).toHaveLength(1);

    expect(targetBefore.session.revokedAt).toBeNull();
    expect(siblingBefore.session.revokedAt).toBeNull();
    expect(unrelatedBefore.session.revokedAt).toBeNull();

    const historyCount = await prisma.authRefreshTokenHistory.count();
    const sessionCount = await prisma.authSession.count();

    await waitBeyondReplayTolerance(credentials);

    const earliestRevocation = Date.now();

    await expectRotationRejection(
      credentials.refreshToken,
      401,
      'Invalid authentication credentials.',
    );

    const latestRevocation = Date.now();

    const targetAfter = await snapshotSession(current);

    expect(targetAfter.session.revokedAt).toBeInstanceOf(Date);

    const revokedAt = targetAfter.session.revokedAt!;

    expect(revokedAt.getTime())
      .toBeGreaterThanOrEqual(earliestRevocation);

    expect(revokedAt.getTime())
      .toBeLessThanOrEqual(latestRevocation);

    expect(targetAfter.session).toEqual({
      ...targetBefore.session,
      revokedAt,
      updatedAt: revokedAt,
    });

    expect(targetAfter.history).toEqual(targetBefore.history);
    expect(targetAfter.account).toEqual(targetBefore.account);

    expect(await snapshotSession(siblingCurrent))
      .toEqual(siblingBefore);

    expect(await snapshotSession(unrelatedCurrent))
      .toEqual(unrelatedBefore);

    expect(await prisma.authSession.count())
      .toBe(sessionCount);

    expect(await prisma.authRefreshTokenHistory.count())
      .toBe(historyCount);

    console.log(
      'PASS: Oldest historical replay revoked only the associated session.',
    );

    console.log(
      'PASS: Complete history and unaffected session records preserved.',
    );

    await expectRotationRejection(
      current.refreshToken,
      401,
      'Invalid authentication credentials.',
    );

    await expectRotationRejection(
      credentials.refreshToken,
      401,
      'Invalid authentication credentials.',
    );

    expect(await snapshotSession(current)).toEqual(targetAfter);

    // Prove unaffected sessions remain operational.
    const siblingNext = await rotation.rotate(
      siblingCurrent.refreshToken,
    );

    const unrelatedNext = await rotation.rotate(
      unrelatedCurrent.refreshToken,
    );

    expect(siblingNext.sessionId).toBe(sibling.sessionId);
    expect(unrelatedNext.sessionId).toBe(unrelated.sessionId);

    const siblingAfter = await snapshotSession(siblingNext);
    const unrelatedAfter = await snapshotSession(unrelatedNext);

    expect(siblingAfter.session.revokedAt).toBeNull();
    expect(unrelatedAfter.session.revokedAt).toBeNull();

    expect(siblingAfter.history).toHaveLength(2);
    expect(unrelatedAfter.history).toHaveLength(2);

    expect(siblingAfter.account).toEqual(siblingBefore.account);
    expect(unrelatedAfter.account).toEqual(unrelatedBefore.account);

    expect(await snapshotSession(current)).toEqual(targetAfter);

    expect(await prisma.authSession.count())
      .toBe(sessionCount);

    expect(await prisma.authRefreshTokenHistory.count())
      .toBe(historyCount + 2);

    console.log(
      'PASS: Same-account and unrelated sessions remain usable after replay.',
    );
  }, 15000);

  it.each([
    'RESET_FIRST',
    'ROTATION_FIRST',
  ] as const)(
    'serializes rotation with controlled simulated password reset %s',
    async (scenario) => {
      requireVerifiedDatabase();

      const {
        configureSessionTransaction,
        lockSessionUser,
        lockRefreshTokenHash,
        isRefreshTokenHashAvailable,
        SESSION_TRANSACTION_OPTIONS,
      } = await import(
        '../src/auth/session/session-transaction.policy.js'
      );

      const { account, credentials } = await createSession();

      const sibling = await sessions.createForVerifiedPassword(
        account.userId,
        account.passwordHash,
      );

      const { credentials: unrelated } = await createSession();

      const targetBefore = await snapshotSession(credentials);
      const siblingBefore = await snapshotSession(sibling);
      const unrelatedBefore = await snapshotSession(unrelated);

      const replacementPassword =
        ' SyntheticRotationResetPassword987! ';

      const replacementHash = await passwords.hashPassword(
        replacementPassword,
      );

      expect(replacementHash).not.toBe(account.passwordHash);

      const generated = refreshTokens.generate();

      const service = new SessionRotationService(
        prisma,
        controlledRotationToken(generated),
        module!.get(SessionRefreshRateLimitService),
      );

      const historyCount =
        await prisma.authRefreshTokenHistory.count();

      const sessionCount = await prisma.authSession.count();

      async function observeResetWaiter(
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
          'Expected password-reset lock contention not observed.',
        );
      }

      async function simulatedReset() {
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

          const revokedAt = new Date();

          const result = await tx.authSession.updateMany({
            where: {
              userId: account.userId,
              revokedAt: null,
            },
            data: {
              revokedAt,
              updatedAt: revokedAt,
            },
          });

          expect(result.count).toBe(2);

          return {
            revokedAt,
            revokedCount: result.count,
          };
        }, SESSION_TRANSACTION_OPTIONS);
      }

      let rotating:
        | Promise<PromiseSettledResult<CreatedSessionCredentials>>
        | undefined;

      let resetting:
        | Promise<PromiseSettledResult<{
            revokedAt: Date;
            revokedCount: number;
          }>>
        | undefined;

      let resetAt: Date | undefined;

      try {
        if (scenario === 'RESET_FIRST') {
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

            const revokedAt = new Date();

            resetAt = revokedAt;

            const revoked = await tx.authSession.updateMany({
              where: {
                userId: account.userId,
                revokedAt: null,
              },
              data: {
                revokedAt,
                updatedAt: revokedAt,
              },
            });

            expect(revoked.count).toBe(2);

            rotating = settleRace(
              service.rotate(credentials.refreshToken),
            );

            await observeResetWaiter(
              coordinator.pid,
              '"User"',
              performance.now() + 2000,
            );

            // Uncommitted reset must not be visible externally.
            expect(await snapshotSession(credentials))
              .toEqual(targetBefore);

            expect(await snapshotSession(sibling))
              .toEqual(siblingBefore);

            console.log(
              'PASS: Rotation waits for the simulated reset User lock.',
            );

            // Commit reset and release the User lock.
          }, SESSION_TRANSACTION_OPTIONS);

          if (!rotating) {
            throw new Error('Rotation was not started.');
          }

          const result = await rotating;

          expectRaceFailure(
            result,
            401,
            'Invalid authentication credentials.',
            [
              credentials.refreshToken,
              generated.token,
              generated.tokenHash,
            ],
          );

          console.log(
            'PASS: Reset-first rotation rejected without creating history.',
          );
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

            rotating = settleRace(
              service.rotate(credentials.refreshToken),
            );

            const rotationPid = await observeResetWaiter(
              coordinator.pid,
              'pg_advisory_xact_lock',
              deadline,
            );

            resetting = simulatedReset().then(
              value => ({ status: 'fulfilled', value } as const),
              reason => ({ status: 'rejected', reason } as const),
            );

            const resetPid = await observeResetWaiter(
              rotationPid,
              '"User"',
              deadline,
            );

            expect(resetPid).not.toBe(rotationPid);
            expect(resetPid).not.toBe(coordinator.pid);

            expect(await snapshotSession(credentials))
              .toEqual(targetBefore);

            expect(await snapshotSession(sibling))
              .toEqual(siblingBefore);

            console.log(
              'PASS: Rotation holds the User lock while simulated reset waits.',
            );

            // Release candidate hash lock so rotation commits first.
          }, SESSION_TRANSACTION_OPTIONS);

          if (!rotating || !resetting) {
            throw new Error('Concurrent operations were not started.');
          }

          const rotationResult = await rotating;
          const resetResult = await resetting;

          expect(rotationResult.status).toBe('fulfilled');
          expect(resetResult.status).toBe('fulfilled');

          if (
            rotationResult.status !== 'fulfilled' ||
            resetResult.status !== 'fulfilled'
          ) {
            throw new Error('Concurrent operations did not complete.');
          }

          const rotated = rotationResult.value;

          expect(rotated.refreshToken).toBe(generated.token);
          expect(rotated.sessionId).toBe(credentials.sessionId);
          expect(rotated.userId).toBe(credentials.userId);
          expect(rotated.createdAt).toBe(credentials.createdAt);
          expect(rotated.expiresAt).toBe(credentials.expiresAt);

          expect(resetResult.value.revokedCount).toBe(2);

          resetAt = resetResult.value.revokedAt;

          console.log(
            'PASS: Rotation committed before simulated password reset.',
          );
        }

        expect(resetAt).toBeInstanceOf(Date);

        const targetAfter = await snapshotSession(credentials);
        const siblingAfter = await snapshotSession(sibling);

        expect(targetAfter.session.revokedAt).toEqual(resetAt);

        expect(siblingAfter.session).toEqual({
          ...siblingBefore.session,
          revokedAt: resetAt,
          updatedAt: resetAt,
        });

        expect(siblingAfter.history).toEqual(siblingBefore.history);

        expect(targetAfter.account.passwordHash)
          .toBe(replacementHash);

        expect(targetAfter.account).toEqual({
          ...targetBefore.account,
          passwordHash: replacementHash,
          updatedAt: targetAfter.account.updatedAt,
        });

        expect(siblingAfter.account).toEqual(targetAfter.account);

        expect(await passwords.verifyPassword(
          replacementPassword,
          replacementHash,
        )).toBe(true);

        expect(await snapshotSession(unrelated))
          .toEqual(unrelatedBefore);

        if (scenario === 'RESET_FIRST') {
          expect(targetAfter.session).toEqual({
            ...targetBefore.session,
            revokedAt: resetAt,
            updatedAt: resetAt,
          });

          expect(targetAfter.history).toEqual(targetBefore.history);

          expect(await prisma.authRefreshTokenHistory.count())
            .toBe(historyCount);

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
          expect(targetAfter.session.refreshTokenHash)
            .toBe(generated.tokenHash);

          expect(targetAfter.session).toEqual({
            ...targetBefore.session,
            refreshTokenHash: generated.tokenHash,
            lastUsedAt: targetAfter.session.lastUsedAt,
            revokedAt: resetAt,
            updatedAt: resetAt,
          });

          expect(targetAfter.history).toHaveLength(1);

          expect(targetAfter.history[0].tokenHash)
            .toBe(targetBefore.session.refreshTokenHash);

          expect(targetAfter.history[0].consumedAt)
            .toEqual(targetAfter.session.lastUsedAt);

          expect(resetAt!.getTime()).toBeGreaterThanOrEqual(
            targetAfter.session.lastUsedAt.getTime(),
          );

          expect(await prisma.authRefreshTokenHistory.count())
            .toBe(historyCount + 1);

          await expectRotationRejection(
            generated.token,
            401,
            'Invalid authentication credentials.',
          );
        }

        await expectRotationRejection(
          credentials.refreshToken,
          401,
          'Invalid authentication credentials.',
        );

        await expectRotationRejection(
          sibling.refreshToken,
          401,
          'Invalid authentication credentials.',
        );

        expect(await snapshotSession(credentials))
          .toEqual(targetAfter);

        expect(await snapshotSession(sibling))
          .toEqual(siblingAfter);

        expect(await prisma.authSession.count())
          .toBe(sessionCount);

        expect(await snapshotSession(unrelated))
          .toEqual(unrelatedBefore);

        console.log(
          `PASS: ${scenario} revoked both account sessions and preserved unrelated records.`,
        );
      } finally {
        await Promise.all([rotating, resetting]);
      }
    },
    20000,
  );


  it.each([
    'LOGOUT_FIRST',
    'ROTATION_FIRST',
  ] as const)(
    'serializes actual single-session logout and rotation %s',
    async scenario => {
      requireVerifiedDatabase();

      const {
        SessionRevocationService,
      } = await import(
        '../src/auth/session/session-revocation.service.js'
      );

      const {
        configureSessionTransaction,
        lockSessionUser,
        lockRefreshTokenHash,
        SESSION_TRANSACTION_OPTIONS,
      } = await import(
        '../src/auth/session/session-transaction.policy.js'
      );

      const revocations = module!.get(SessionRevocationService);

      const { account, credentials } = await createSession();

      const sibling = await sessions.createForVerifiedPassword(
        account.userId,
        account.passwordHash,
      );

      const targetBefore = await snapshotSession(credentials);
      const siblingBefore = await snapshotSession(sibling);

      const generated = refreshTokens.generate();

      const service = new SessionRotationService(
        prisma,
        controlledRotationToken(generated),
        module!.get(SessionRefreshRateLimitService),
      );

      let rotating:
        | Promise<PromiseSettledResult<CreatedSessionCredentials>>
        | undefined;

      let loggingOut:
        | Promise<PromiseSettledResult<
            Awaited<ReturnType<
              InstanceType<typeof SessionRevocationService>['revokeSession']
            >>
          >>
        | undefined;

      function startLogout() {
        return revocations.revokeSession(
          credentials.userId,
          credentials.sessionId,
        ).then(
          value => ({ status: 'fulfilled', value } as const),
          reason => ({ status: 'rejected', reason } as const),
        );
      }

      try {
        await prisma.$transaction(async tx => {
          await configureSessionTransaction(tx);

          const [coordinator] = await tx.$queryRaw<
            Array<{ pid: number }>
          >`SELECT pg_backend_pid() AS pid`;

          if (scenario === 'LOGOUT_FIRST') {
            expect(await lockSessionUser(
              tx,
              credentials.userId,
            )).toBe(true);

            loggingOut = startLogout();

            const logoutPid = await observeRaceWaiter(
              coordinator.pid,
              '"User"',
            );

            rotating = settleRace(
              service.rotate(credentials.refreshToken),
            );

            // PostgreSQL can report either the lock holder
            // or the earlier queued waiter as the blocker.
            const deadline = performance.now() + 1000;
            let rotationPid: number | undefined;

            while (performance.now() < deadline) {
              const waiters = await prisma.$queryRaw<
                Array<{ pid: number; query: string }>
              >`
                SELECT activity.pid, activity.query
                FROM pg_stat_activity AS activity
                WHERE activity.datname = current_database()
                  AND activity.wait_event_type = 'Lock'
                  AND activity.pid <> ${logoutPid}::integer
                  AND (
                    ${coordinator.pid}::integer =
                      ANY(pg_blocking_pids(activity.pid))
                    OR ${logoutPid}::integer =
                      ANY(pg_blocking_pids(activity.pid))
                  )
              `;

              const matching = waiters.filter(
                row => row.query.includes('"User"'),
              );

              if (matching.length === 1) {
                rotationPid = matching[0].pid;
                break;
              }

              await delay(20);
            }

            if (rotationPid === undefined) {
              throw new Error(
                'Expected rotation waiter behind logout not observed.',
              );
            }

            expect(rotationPid).not.toBe(coordinator.pid);

            expect(rotationPid).not.toBe(logoutPid);

            console.log(
              'PASS: Logout queued before rotation.',
            );
          } else {
            await lockRefreshTokenHash(
              tx,
              generated.tokenHash,
            );

            rotating = settleRace(
              service.rotate(credentials.refreshToken),
            );

            const rotationPid = await observeRaceWaiter(
              coordinator.pid,
              'pg_advisory_xact_lock',
            );

            loggingOut = startLogout();

            const logoutPid = await observeRaceWaiter(
              rotationPid,
              '"User"',
            );

            expect(logoutPid).not.toBe(rotationPid);

            console.log(
              'PASS: Rotation holds User lock while logout waits.',
            );
          }

          expect(await snapshotSession(credentials))
            .toEqual(targetBefore);

          expect(await snapshotSession(sibling))
            .toEqual(siblingBefore);

        }, SESSION_TRANSACTION_OPTIONS);

        if (!rotating || !loggingOut) {
          throw new Error('Concurrent operations not started.');
        }

        const [rotationResult, logoutResult] =
          await Promise.all([rotating, loggingOut]);

        expect(logoutResult.status).toBe('fulfilled');

        if (logoutResult.status !== 'fulfilled') {
          throw new Error('Logout failed.');
        }

        expect(logoutResult.value).toEqual({
          kind: 'REVOKED',
        });

        const after = await snapshotSession(credentials);

        expect(after.session.revokedAt)
          .toBeInstanceOf(Date);

        expect(after.session.expiresAt)
          .toEqual(targetBefore.session.expiresAt);

        expect(after.account)
          .toEqual(targetBefore.account);

        if (scenario === 'LOGOUT_FIRST') {
          expectRaceFailure(
            rotationResult,
            401,
            'Invalid authentication credentials.',
            [credentials.refreshToken, generated.token],
          );

          expect(after.history)
            .toEqual(targetBefore.history);

          expect(after.session.refreshTokenHash)
            .toBe(targetBefore.session.refreshTokenHash);

        } else {
          expect(rotationResult.status).toBe('fulfilled');

          if (rotationResult.status !== 'fulfilled') {
            throw new Error('Rotation failed.');
          }

          expect(rotationResult.value.refreshToken)
            .toBe(generated.token);

          expect(after.session.refreshTokenHash)
            .toBe(generated.tokenHash);

          expect(after.history).toHaveLength(1);

          expect(after.history[0].tokenHash)
            .toBe(targetBefore.session.refreshTokenHash);

          await expectRotationRejection(
            generated.token,
            401,
            'Invalid authentication credentials.',
          );
        }

        await expectRotationRejection(
          credentials.refreshToken,
          401,
          'Invalid authentication credentials.',
        );

        expect(await revocations.revokeSession(
          credentials.userId,
          credentials.sessionId,
        )).toEqual({
          kind: 'ALREADY_REVOKED',
        });

        expect(await snapshotSession(credentials))
          .toEqual(after);

        expect(await snapshotSession(sibling))
          .toEqual(siblingBefore);

        console.log(
          `PASS: ${scenario} preserved permanent targeted revocation.`,
        );

      } finally {
        await Promise.all([rotating, loggingOut]);
      }
    },
    20000,
  );


  describe('Bound rotation PostgreSQL security', () => {
    async function rejectBound(
      token: string,
      userId: string,
      sessionId: string,
      expectedStatus: 401 | 409 = 401,
    ): Promise<void> {
      try {
        await rotation.rotateBound(token, userId, sessionId);
      } catch (error) {
        expect(error).toBeInstanceOf(HttpException);

        if (!(error instanceof HttpException)) {
          throw error;
        }

        expect(error.getStatus()).toBe(expectedStatus);
        expect(error.message).toBe(
          expectedStatus === 409
            ? 'Refresh request already processed.'
            : 'Invalid authentication credentials.',
        );
        expect(JSON.stringify(error.getResponse()))
          .not.toContain(token);
        return;
      }

      throw new Error(
        'Rejected bound rotation unexpectedly issued credentials.',
      );
    }

    async function createSibling(
      account: {
        userId: string;
        passwordHash: string;
      },
    ): Promise<CreatedSessionCredentials> {
      requireVerifiedDatabase();

      return sessions.createForVerifiedPassword(
        account.userId,
        account.passwordHash,
      );
    }

    it('rotates a matching current credential', async () => {
      const { credentials } = await createSession();
      const before = await snapshotSession(credentials);

      const rotated = await rotation.rotateBound(
        credentials.refreshToken,
        credentials.userId,
        credentials.sessionId,
      );

      expect(rotated.userId).toBe(credentials.userId);
      expect(rotated.sessionId).toBe(credentials.sessionId);
      expect(rotated.refreshToken)
        .not.toBe(credentials.refreshToken);

      const after = await snapshotSession(credentials);

      expect(after.session.refreshTokenHash).toBe(
        refreshTokens.hashPresentedToken(rotated.refreshToken),
      );
      expect(after.session.expiresAt)
        .toEqual(before.session.expiresAt);
      expect(after.session.revokedAt).toBeNull();
      expect(after.account).toEqual(before.account);
      expect(after.history).toHaveLength(1);
      expect(after.history[0].tokenHash)
        .toBe(before.session.refreshTokenHash);
    });

    it('rejects a current credential from another session of the same account', async () => {
      const { account, credentials } = await createSession();
      const sibling = await createSibling(account);

      const before = await snapshotSession(credentials);
      const siblingBefore = await snapshotSession(sibling);

      await rejectBound(
        sibling.refreshToken,
        credentials.userId,
        credentials.sessionId,
      );

      expect(await snapshotSession(credentials)).toEqual(before);
      expect(await snapshotSession(sibling)).toEqual(siblingBefore);
    });

    it('rejects a current credential from another account', async () => {
      const first = (await createSession()).credentials;
      const second = (await createSession()).credentials;

      const firstBefore = await snapshotSession(first);
      const secondBefore = await snapshotSession(second);

      await rejectBound(
        second.refreshToken,
        first.userId,
        first.sessionId,
      );

      expect(await snapshotSession(first)).toEqual(firstBefore);
      expect(await snapshotSession(second)).toEqual(secondBefore);
    });

    it('rejects mismatched historical credentials without replay revocation', async () => {
      const { account, credentials } = await createSession();
      const sibling = await createSibling(account);
      const unrelated = (await createSession()).credentials;

      await rotation.rotate(sibling.refreshToken);
      await rotation.rotate(unrelated.refreshToken);

      await waitBeyondReplayTolerance(sibling);
      await waitBeyondReplayTolerance(unrelated);

      const before = await snapshotSession(credentials);
      const siblingBefore = await snapshotSession(sibling);
      const unrelatedBefore = await snapshotSession(unrelated);

      await rejectBound(
        sibling.refreshToken,
        credentials.userId,
        credentials.sessionId,
      );

      await rejectBound(
        unrelated.refreshToken,
        credentials.userId,
        credentials.sessionId,
      );

      expect(await snapshotSession(credentials)).toEqual(before);
      expect(await snapshotSession(sibling)).toEqual(siblingBefore);
      expect(await snapshotSession(unrelated)).toEqual(unrelatedBefore);
    }, 20000);

    it('preserves the session for a matching recent duplicate', async () => {
      const { credentials } = await createSession();

      await rotation.rotateBound(
        credentials.refreshToken,
        credentials.userId,
        credentials.sessionId,
      );

      const before = await snapshotSession(credentials);

      expect(
        Date.now() - before.history[0].consumedAt.getTime(),
      ).toBeLessThanOrEqual(5000);

      await rejectBound(
        credentials.refreshToken,
        credentials.userId,
        credentials.sessionId,
        409,
      );

      expect(await snapshotSession(credentials)).toEqual(before);
    });

    it('revokes only the matching session for recognized historical replay', async () => {
      const { account, credentials } = await createSession();
      const sibling = await createSibling(account);
      const unrelated = (await createSession()).credentials;

      const rotated = await rotation.rotateBound(
        credentials.refreshToken,
        credentials.userId,
        credentials.sessionId,
      );

      await waitBeyondReplayTolerance(credentials);

      const before = await snapshotSession(credentials);
      const siblingBefore = await snapshotSession(sibling);
      const unrelatedBefore = await snapshotSession(unrelated);

      await rejectBound(
        credentials.refreshToken,
        credentials.userId,
        credentials.sessionId,
      );

      const after = await snapshotSession(credentials);

      expect(after.session.revokedAt).toBeInstanceOf(Date);
      expect(after.session).toEqual({
        ...before.session,
        revokedAt: after.session.revokedAt,
        updatedAt: after.session.updatedAt,
      });

      expect(after.history).toEqual(before.history);
      expect(after.account).toEqual(before.account);
      expect(await snapshotSession(sibling)).toEqual(siblingBefore);
      expect(await snapshotSession(unrelated)).toEqual(unrelatedBefore);

      await rejectBound(
        rotated.refreshToken,
        credentials.userId,
        credentials.sessionId,
      );

      expect(await snapshotSession(credentials)).toEqual(after);
    }, 20000);

    it('allows one matching concurrent rotation and rejects the duplicate', async () => {
      const { credentials } = await createSession();
      const before = await snapshotSession(credentials);

      const results = await Promise.allSettled([
        rotation.rotateBound(
          credentials.refreshToken,
          credentials.userId,
          credentials.sessionId,
        ),
        rotation.rotateBound(
          credentials.refreshToken,
          credentials.userId,
          credentials.sessionId,
        ),
      ]);

      const successful = results.filter(
        result => result.status === 'fulfilled',
      );
      const rejected = results.filter(
        result => result.status === 'rejected',
      );

      expect(successful).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      const winner = successful[0];
      const loser = rejected[0];

      if (
        winner.status !== 'fulfilled' ||
        loser.status !== 'rejected'
      ) {
        throw new Error('Unexpected concurrent rotation results.');
      }

      expect(loser.reason).toBeInstanceOf(HttpException);
      expect(loser.reason.getStatus()).toBe(409);
      expect(loser.reason.message)
        .toBe('Refresh request already processed.');

      expect(winner.value.userId).toBe(credentials.userId);
      expect(winner.value.sessionId).toBe(credentials.sessionId);

      const after = await snapshotSession(credentials);

      expect(after.session.revokedAt).toBeNull();
      expect(after.session.expiresAt)
        .toEqual(before.session.expiresAt);
      expect(after.session.refreshTokenHash).toBe(
        refreshTokens.hashPresentedToken(
          winner.value.refreshToken,
        ),
      );
      expect(after.history).toHaveLength(1);
      expect(after.history[0].tokenHash)
        .toBe(before.session.refreshTokenHash);
      expect(after.account).toEqual(before.account);
    }, 15000);

    it('preserves cookie-only rotation followed by bound rotation', async () => {
      const { credentials } = await createSession();

      const restored = await rotation.rotate(
        credentials.refreshToken,
      );

      const rotated = await rotation.rotateBound(
        restored.refreshToken,
        credentials.userId,
        credentials.sessionId,
      );

      expect(rotated.userId).toBe(credentials.userId);
      expect(rotated.sessionId).toBe(credentials.sessionId);

      const after = await snapshotSession(credentials);

      expect(after.session.revokedAt).toBeNull();
      expect(after.history).toHaveLength(2);
      expect(after.session.refreshTokenHash).toBe(
        refreshTokens.hashPresentedToken(rotated.refreshToken),
      );
    });
  });
});
