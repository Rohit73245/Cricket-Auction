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

describe('Session revocation PostgreSQL integration', () => {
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

  it('verifies the intended isolated PostgreSQL database', () => {
    expect(databaseVerified).toBe(true);
  });

  it('returns safe active-session metadata without modifying persisted state', async () => {
    const { credentials } = await createSession();

    const before = await snapshotSession(credentials);

    const metadata = await lookup.findActiveSession(
      credentials.userId.toUpperCase(),
      credentials.sessionId.toUpperCase(),
    );

    expect(metadata).toEqual({
      sessionId: credentials.sessionId,
      userId: credentials.userId,
      createdAt: before.session.createdAt.toISOString(),
      expiresAt: before.session.expiresAt.toISOString(),
      lastUsedAt: before.session.lastUsedAt.toISOString(),
    });

    expect(Object.isFrozen(metadata)).toBe(true);

    expect(JSON.stringify(metadata))
      .not.toContain(credentials.refreshToken);

    expect(JSON.stringify(metadata))
      .not.toContain(before.session.refreshTokenHash);

    expect(await snapshotSession(credentials))
      .toEqual(before);
  });

  it('persists single-session revocation and preserves the original timestamp on repeated logout', async () => {
    const { account, credentials } = await createSession();

    const other = await createAdditionalSession(account);

    const before = await snapshotSession(credentials);
    const otherBefore = await snapshotSession(other);

    const result = await revocation.revokeSession(
      credentials.userId,
      credentials.sessionId,
    );

    expect(result).toEqual({ kind: 'REVOKED' });
    expect(Object.isFrozen(result)).toBe(true);

    const after = await snapshotSession(credentials);

    expectRevocationOnly(before.session, after.session);

    expect(after.account).toEqual(before.account);
    expect(after.history).toEqual(before.history);

    expect(await revocation.revokeSession(
      credentials.userId,
      credentials.sessionId,
    )).toEqual({ kind: 'ALREADY_REVOKED' });

    expect(await snapshotSession(credentials))
      .toEqual(after);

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
      .toEqual(after);

    expect(await snapshotSession(other))
      .toEqual(otherBefore);
  });

  it('rejects cross-account lookup and revocation without modifying either account', async () => {
    const first = await createSession();
    const second = await createSession();

    const firstBefore = await snapshotSession(
      first.credentials,
    );

    const secondBefore = await snapshotSession(
      second.credentials,
    );

    await expectUnauthorized(
      lookup.findActiveSession(
        first.account.userId,
        second.credentials.sessionId,
      ),
    );

    await expectUnauthorized(
      revocation.revokeSession(
        first.account.userId,
        second.credentials.sessionId,
      ),
    );

    const unknownUser = randomUUID();
    const unknownSession = randomUUID();

    await expectUnauthorized(
      lookup.findActiveSession(
        unknownUser,
        first.credentials.sessionId,
      ),
    );

    await expectUnauthorized(
      revocation.revokeSession(
        first.account.userId,
        unknownSession,
      ),
    );

    await expectUnauthorized(
      revocation.revokeAllSessions(unknownUser),
    );

    expect(await snapshotSession(first.credentials))
      .toEqual(firstBefore);

    expect(await snapshotSession(second.credentials))
      .toEqual(secondBefore);
  });

  it('rejects expired lookup but permits expired-session revocation', async () => {
    const { credentials } = await createSession();

    await makeExpired(credentials);

    const before = await snapshotSession(credentials);

    expect(before.session.expiresAt.getTime())
      .toBeLessThan(Date.now());

    await expectUnauthorized(
      lookup.findActiveSession(
        credentials.userId,
        credentials.sessionId,
      ),
    );

    expect(await snapshotSession(credentials))
      .toEqual(before);

    expect(await revocation.revokeSession(
      credentials.userId,
      credentials.sessionId,
    )).toEqual({ kind: 'REVOKED' });

    const after = await snapshotSession(credentials);

    expectRevocationOnly(before.session, after.session);

    expect(after.account).toEqual(before.account);
    expect(after.history).toEqual(before.history);

    expect(await revocation.revokeSession(
      credentials.userId,
      credentials.sessionId,
    )).toEqual({ kind: 'ALREADY_REVOKED' });

    expect(await snapshotSession(credentials))
      .toEqual(after);
  });

  it('revokes all existing nonrevoked sessions including expired sessions and preserves unrelated records', async () => {
    const { account, credentials } = await createSession();

    const expired = await createAdditionalSession(account);
    const previous = await createAdditionalSession(account);
    const unrelated = await createSession();

    await makeExpired(expired);

    expect(await revocation.revokeSession(
      account.userId,
      previous.sessionId,
    )).toEqual({ kind: 'REVOKED' });

    const activeBefore = await snapshotSession(credentials);
    const expiredBefore = await snapshotSession(expired);
    const previousBefore = await snapshotSession(previous);

    const unrelatedBefore = await snapshotSession(
      unrelated.credentials,
    );

    const outcome = await revocation.revokeAllSessions(
      account.userId.toUpperCase(),
    );

    expect(outcome).toEqual({
      kind: 'ACCOUNT_SESSIONS_REVOKED',
      revokedCount: 2,
    });

    expect(Object.isFrozen(outcome)).toBe(true);

    const activeAfter = await snapshotSession(credentials);
    const expiredAfter = await snapshotSession(expired);

    expectRevocationOnly(
      activeBefore.session,
      activeAfter.session,
    );

    expectRevocationOnly(
      expiredBefore.session,
      expiredAfter.session,
    );

    expect(activeAfter.session.revokedAt)
      .toEqual(expiredAfter.session.revokedAt);

    expect(activeAfter.account).toEqual(activeBefore.account);
    expect(activeAfter.history).toEqual(activeBefore.history);

    expect(expiredAfter.account).toEqual(expiredBefore.account);
    expect(expiredAfter.history).toEqual(expiredBefore.history);

    expect(await snapshotSession(previous))
      .toEqual(previousBefore);

    expect(await snapshotSession(unrelated.credentials))
      .toEqual(unrelatedBefore);

    expect(await revocation.revokeAllSessions(account.userId))
      .toEqual({
        kind: 'ACCOUNT_SESSIONS_REVOKED',
        revokedCount: 0,
      });

    expect(await snapshotSession(credentials))
      .toEqual(activeAfter);

    expect(await snapshotSession(expired))
      .toEqual(expiredAfter);

    expect(await snapshotSession(previous))
      .toEqual(previousBefore);

    for (const item of [credentials, expired, previous]) {
      await expectUnauthorized(
        lookup.findActiveSession(
          item.userId,
          item.sessionId,
        ),
      );
    }

    expect(await lookup.findActiveSession(
      unrelated.credentials.userId,
      unrelated.credentials.sessionId,
    )).toMatchObject({
      sessionId: unrelated.credentials.sessionId,
    });
  });

  it('preserves refresh-token history during single and account-wide revocation', async () => {
    const { account, credentials } = await createSession();

    const second = await createAdditionalSession(account);

    const rotated = await rotation.rotate(
      credentials.refreshToken,
    );

    const rotatedSecond = await rotation.rotate(
      second.refreshToken,
    );

    const firstBefore = await snapshotSession(credentials);
    const secondBefore = await snapshotSession(second);

    expect(firstBefore.history).toHaveLength(1);
    expect(secondBefore.history).toHaveLength(1);

    expect(await revocation.revokeSession(
      account.userId,
      credentials.sessionId,
    )).toEqual({ kind: 'REVOKED' });

    const firstAfter = await snapshotSession(credentials);

    expectRevocationOnly(
      firstBefore.session,
      firstAfter.session,
    );

    expect(firstAfter.history).toEqual(firstBefore.history);
    expect(firstAfter.account).toEqual(firstBefore.account);

    expect(await revocation.revokeAllSessions(account.userId))
      .toEqual({
        kind: 'ACCOUNT_SESSIONS_REVOKED',
        revokedCount: 1,
      });

    const secondAfter = await snapshotSession(second);

    expectRevocationOnly(
      secondBefore.session,
      secondAfter.session,
    );

    expect(secondAfter.history).toEqual(secondBefore.history);
    expect(secondAfter.account).toEqual(secondBefore.account);

    expect(await snapshotSession(credentials))
      .toEqual(firstAfter);

    for (const token of [
      rotated.refreshToken,
      rotatedSecond.refreshToken,
    ]) {
      await expectRotationRejection(
        token,
        401,
        'Invalid authentication credentials.',
      );
    }

    expect(await snapshotSession(credentials))
      .toEqual(firstAfter);

    expect(await snapshotSession(second))
      .toEqual(secondAfter);
  });

  it('permits a later authenticated session after logout-all without reactivating revoked sessions', async () => {
    const { account, credentials } = await createSession();

    expect(await revocation.revokeAllSessions(account.userId))
      .toEqual({
        kind: 'ACCOUNT_SESSIONS_REVOKED',
        revokedCount: 1,
      });

    const revokedBefore = await snapshotSession(credentials);

    const fresh = await createAdditionalSession(account);

    expect(fresh.sessionId).not.toBe(credentials.sessionId);

    expect(fresh.refreshToken)
      .not.toBe(credentials.refreshToken);

    expect(await lookup.findActiveSession(
      fresh.userId,
      fresh.sessionId,
    )).toMatchObject({
      userId: account.userId,
      sessionId: fresh.sessionId,
    });

    await expectUnauthorized(
      lookup.findActiveSession(
        credentials.userId,
        credentials.sessionId,
      ),
    );

    expect(await snapshotSession(credentials))
      .toEqual(revokedBefore);

    expect((await findStoredSession(fresh)).revokedAt)
      .toBeNull();
  });
});
