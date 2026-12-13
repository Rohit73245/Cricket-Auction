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

  describe('Dedicated recovery PostgreSQL persistence', () => {
    it('revokes only the target session and preserves sibling and unrelated sessions', async () => {
      const { account, credentials } = await createSession();

      const sibling = await createAdditionalSession(account);

      const { credentials: unrelated } = await createSession();

      const targetBefore = await snapshotSession(credentials);
      const siblingBefore = await snapshotSession(sibling);
      const unrelatedBefore = await snapshotSession(unrelated);

      const sessionCount = await prisma.authSession.count();

      const historyCount =
        await prisma.authRefreshTokenHistory.count();

      expect(targetBefore.session.revokedAt).toBeNull();

      await expect(
        revocation.revokeSession(
          credentials.userId,
          credentials.sessionId,
        ),
      ).resolves.toEqual({ kind: 'REVOKED' });

      const targetAfter = await snapshotSession(credentials);

      expect(targetAfter.session.revokedAt)
        .toBeInstanceOf(Date);

      expect(await snapshotSession(sibling))
        .toEqual(siblingBefore);

      expect(await snapshotSession(unrelated))
        .toEqual(unrelatedBefore);

      expect(await prisma.authSession.count())
        .toBe(sessionCount);

      expect(await prisma.authRefreshTokenHistory.count())
        .toBe(historyCount);

      expect(targetAfter.session.refreshTokenHash)
        .toBe(targetBefore.session.refreshTokenHash);

      expect(targetAfter.session.expiresAt)
        .toEqual(targetBefore.session.expiresAt);
    }, 15000);

    it('preserves confirmed revocation on repeated recovery', async () => {
      const { account, credentials } = await createSession();

      const sibling = await createAdditionalSession(account);

      const siblingBefore = await snapshotSession(sibling);

      await expect(
        revocation.revokeSession(
          credentials.userId,
          credentials.sessionId,
        ),
      ).resolves.toEqual({ kind: 'REVOKED' });

      const confirmed = await snapshotSession(credentials);

      expect(confirmed.session.revokedAt)
        .toBeInstanceOf(Date);

      await expect(
        revocation.revokeSession(
          credentials.userId,
          credentials.sessionId,
        ),
      ).resolves.toEqual({ kind: 'ALREADY_REVOKED' });

      expect(await snapshotSession(credentials))
        .toEqual(confirmed);

      expect(await snapshotSession(sibling))
        .toEqual(siblingBefore);
    }, 15000);

    it('does not revoke another account session when identity does not match', async () => {
      const { credentials } = await createSession();

      const { credentials: unrelated } = await createSession();

      const targetBefore = await snapshotSession(credentials);

      const unrelatedBefore = await snapshotSession(unrelated);

      await expect(
        revocation.revokeSession(
          credentials.userId,
          unrelated.sessionId,
        ),
      ).rejects.toBeInstanceOf(HttpException);

      expect(await snapshotSession(credentials))
        .toEqual(targetBefore);

      expect(await snapshotSession(unrelated))
        .toEqual(unrelatedBefore);
    }, 15000);
  });

  describe('Restricted logout PostgreSQL persistence', () => {
    function revokeWithToken(
      credentials: CreatedSessionCredentials,
      token: string,
    ) {
      return revocation.revokeSessionWithCurrentRefreshHash(
        credentials.userId,
        credentials.sessionId,
        createHash('sha256').update(token).digest('hex'),
      );
    }

    it('revokes only the session owning the current refresh credential', async () => {
      const { account, credentials } = await createSession();
      const other = await createAdditionalSession(account);

      const before = await snapshotSession(credentials);
      const otherBefore = await snapshotSession(other);

      const result = await revokeWithToken(
        credentials,
        credentials.refreshToken,
      );

      expect(result).toEqual({ kind: 'REVOKED' });

      const after = await snapshotSession(credentials);

      expectRevocationOnly(before.session, after.session);
      expect(after.account).toEqual(before.account);
      expect(after.history).toEqual(before.history);
      expect(await snapshotSession(other)).toEqual(otherBefore);
    });

    it('rejects an unknown refresh credential without modifying persistence', async () => {
      const { credentials } = await createSession();
      const before = await snapshotSession(credentials);

      await expectUnauthorized(
        revokeWithToken(
          credentials,
          randomBytes(32).toString('base64url'),
        ),
      );

      expect(await snapshotSession(credentials)).toEqual(before);
    });

    it('rejects a current credential belonging to another session of the same account', async () => {
      const { account, credentials } = await createSession();
      const other = await createAdditionalSession(account);

      const before = await snapshotSession(credentials);
      const otherBefore = await snapshotSession(other);

      await expectUnauthorized(
        revokeWithToken(credentials, other.refreshToken),
      );

      expect(await snapshotSession(credentials)).toEqual(before);
      expect(await snapshotSession(other)).toEqual(otherBefore);
    });

    it('rejects a credential belonging to another account', async () => {
      const { credentials } = await createSession();
      const { credentials: other } = await createSession();

      const before = await snapshotSession(credentials);
      const otherBefore = await snapshotSession(other);

      await expectUnauthorized(
        revokeWithToken(credentials, other.refreshToken),
      );

      expect(await snapshotSession(credentials)).toEqual(before);
      expect(await snapshotSession(other)).toEqual(otherBefore);
    });

    it('rejects a repeated restricted logout without changing the original revocation', async () => {
      const { credentials } = await createSession();

      expect(
        await revokeWithToken(
          credentials,
          credentials.refreshToken,
        ),
      ).toEqual({ kind: 'REVOKED' });

      const before = await snapshotSession(credentials);

      await expectUnauthorized(
        revokeWithToken(credentials, credentials.refreshToken),
      );

      expect(await snapshotSession(credentials)).toEqual(before);
    });

    it('allows exactly one successful concurrent restricted logout', async () => {
      const { account, credentials } = await createSession();
      const other = await createAdditionalSession(account);

      const before = await snapshotSession(credentials);
      const otherBefore = await snapshotSession(other);

      const results = await Promise.allSettled([
        revokeWithToken(credentials, credentials.refreshToken),
        revokeWithToken(credentials, credentials.refreshToken),
      ]);

      const fulfilled = results.filter(
        result => result.status === 'fulfilled',
      );

      const rejected = results.filter(
        result => result.status === 'rejected',
      );

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      expect(fulfilled[0]).toEqual({
        status: 'fulfilled',
        value: { kind: 'REVOKED' },
      });

      expect(rejected[0]).toMatchObject({
        status: 'rejected',
        reason: {
          status: 401,
          message: 'Invalid authentication credentials.',
        },
      });

      const after = await snapshotSession(credentials);

      expectRevocationOnly(before.session, after.session);
      expect(after.account).toEqual(before.account);
      expect(after.history).toEqual(before.history);
      expect(await snapshotSession(other)).toEqual(otherBefore);
    });
  });


  describe('Restricted logout historical credentials and expiry', () => {
    function revokeWithToken(
      credentials: CreatedSessionCredentials,
      token: string,
    ) {
      return revocation.revokeSessionWithCurrentRefreshHash(
        credentials.userId,
        credentials.sessionId,
        createHash('sha256').update(token).digest('hex'),
      );
    }

    it('rejects a consumed refresh credential without revoking the active session', async () => {
      const { account, credentials } = await createSession();
      const sibling = await createAdditionalSession(account);

      await rotation.rotate(credentials.refreshToken);

      const before = await snapshotSession(credentials);
      const siblingBefore = await snapshotSession(sibling);

      expect(before.history).toHaveLength(1);
      expect(before.session.revokedAt).toBeNull();

      expect(before.history[0].tokenHash).toBe(
        createHash('sha256')
          .update(credentials.refreshToken)
          .digest('hex'),
      );

      await expectUnauthorized(
        revokeWithToken(credentials, credentials.refreshToken),
      );

      expect(await snapshotSession(credentials)).toEqual(before);
      expect(await snapshotSession(sibling)).toEqual(siblingBefore);
    });

    it('accepts the current refresh hash after rotation and preserves history', async () => {
      const { account, credentials } = await createSession();
      const sibling = await createAdditionalSession(account);

      await rotation.rotate(credentials.refreshToken);

      const before = await snapshotSession(credentials);
      const siblingBefore = await snapshotSession(sibling);

      expect(before.history).toHaveLength(1);

      expect(before.session.refreshTokenHash).not.toBe(
        createHash('sha256')
          .update(credentials.refreshToken)
          .digest('hex'),
      );

      const result =
        await revocation.revokeSessionWithCurrentRefreshHash(
          credentials.userId,
          credentials.sessionId,
          before.session.refreshTokenHash,
        );

      expect(result).toEqual({ kind: 'REVOKED' });

      const after = await snapshotSession(credentials);

      expectRevocationOnly(before.session, after.session);
      expect(after.account).toEqual(before.account);
      expect(after.history).toEqual(before.history);
      expect(await snapshotSession(sibling)).toEqual(siblingBefore);
    });

    it('rejects the current refresh credential of an expired session', async () => {
      const { account, credentials } = await createSession();
      const sibling = await createAdditionalSession(account);

      await makeExpired(credentials);

      const before = await snapshotSession(credentials);
      const siblingBefore = await snapshotSession(sibling);

      expect(before.session.expiresAt.getTime())
        .toBeLessThan(Date.now());

      expect(before.session.revokedAt).toBeNull();

      await expectUnauthorized(
        revokeWithToken(credentials, credentials.refreshToken),
      );

      expect(await snapshotSession(credentials)).toEqual(before);
      expect(await snapshotSession(sibling)).toEqual(siblingBefore);
    });

    it('rejects a historical credential belonging to an expired session', async () => {
      const { account, credentials } = await createSession();
      const sibling = await createAdditionalSession(account);

      await rotation.rotate(credentials.refreshToken);
      await makeExpired(credentials);

      const before = await snapshotSession(credentials);
      const siblingBefore = await snapshotSession(sibling);

      expect(before.history).toHaveLength(1);

      expect(before.session.expiresAt.getTime())
        .toBeLessThan(Date.now());

      await expectUnauthorized(
        revokeWithToken(credentials, credentials.refreshToken),
      );

      expect(await snapshotSession(credentials)).toEqual(before);
      expect(await snapshotSession(sibling)).toEqual(siblingBefore);
    });
  });


  it(
    'Restricted logout rolls back after actual PostgreSQL mutation failure',
    async () => {
      requireVerifiedDatabase();

      const { account, credentials } = await createSession();

      const sibling = await createAdditionalSession(account);
      const unrelated = (await createSession()).credentials;

      const rotated = await rotation.rotate(
        credentials.refreshToken,
      );

      const hash = refreshTokens.hashPresentedToken(
        rotated.refreshToken,
      );

      const fixtures = [rotated, sibling, unrelated];

      const before = await Promise.all(
        fixtures.map(snapshotSession),
      );

      expect(before[0].history).toHaveLength(1);
      expect(before[0].session.revokedAt).toBeNull();

      const sessionCount = await prisma.authSession.count();

      const historyCount =
        await prisma.authRefreshTokenHistory.count();

      const suffix = randomBytes(8).toString('hex');

      const sequence = `restricted_logout_seq_${suffix}`;
      const fn = `restricted_logout_fn_${suffix}`;
      const trigger = `restricted_logout_trg_${suffix}`;

      const sessionId = rotated.sessionId;

      expect(sessionId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );

      let installed = false;

      try {
        await prisma.$transaction(async tx => {
          await tx.$executeRawUnsafe(`
            CREATE SEQUENCE public.${sequence}
            START WITH 1
          `);

          await tx.$executeRawUnsafe(`
            CREATE FUNCTION public.${fn}()
            RETURNS trigger
            LANGUAGE plpgsql
            AS $body$
            BEGIN
              PERFORM nextval(
                'public.${sequence}'::regclass
              );

              RAISE EXCEPTION
                'Synthetic restricted logout failure'
                USING ERRCODE = 'P0001';

              RETURN NEW;
            END;
            $body$
          `);

          await tx.$executeRawUnsafe(`
            CREATE TRIGGER ${trigger}
            AFTER UPDATE ON public."AuthSession"
            FOR EACH ROW
            WHEN (
              NEW."id" = '${sessionId}'::uuid
              AND OLD."revokedAt" IS NULL
              AND NEW."revokedAt" IS NOT NULL
            )
            EXECUTE FUNCTION public.${fn}()
          `);
        });

        installed = true;

        const sequenceBefore = await prisma.$queryRawUnsafe<
          Array<{ value: number; called: boolean }>
        >(`
          SELECT
            last_value::integer AS value,
            is_called AS called
          FROM public.${sequence}
        `);

        expect(sequenceBefore).toEqual([
          { value: 1, called: false },
        ]);

        let failure: unknown;

        try {
          await revocation.revokeSessionWithCurrentRefreshHash(
            rotated.userId,
            rotated.sessionId,
            hash,
          );
        } catch (error) {
          failure = error;
        }

        expect(failure).toBeInstanceOf(HttpException);

        if (!(failure instanceof HttpException)) {
          throw new Error(
            'Restricted logout did not reject as expected',
          );
        }

        expect(failure.getStatus()).toBe(503);

        expect(failure.message).toBe(
          'Authentication temporarily unavailable. Please try again.',
        );

        const response = JSON.stringify(failure.getResponse());

        expect(response).not.toContain(hash);
        expect(response).not.toContain(rotated.refreshToken);

        expect(response).not.toContain(
          'Synthetic restricted logout failure',
        );

        const sequenceAfter = await prisma.$queryRawUnsafe<
          Array<{ value: number; called: boolean }>
        >(`
          SELECT
            last_value::integer AS value,
            is_called AS called
          FROM public.${sequence}
        `);

        expect(sequenceAfter).toEqual([
          { value: 1, called: true },
        ]);

        expect(await Promise.all(
          fixtures.map(snapshotSession),
        )).toEqual(before);

        expect(await prisma.authSession.count())
          .toBe(sessionCount);

        expect(await prisma.authRefreshTokenHistory.count())
          .toBe(historyCount);

        await expect(
          lookup.findActiveSession(
            rotated.userId,
            rotated.sessionId,
          ),
        ).resolves.toMatchObject({
          sessionId: rotated.sessionId,
        });

        console.log(
          'PASS: Actual restricted logout mutation failed and rolled back.',
        );
      } finally {
        if (installed) {
          await prisma.$transaction(async tx => {
            await tx.$executeRawUnsafe(`
              DROP TRIGGER ${trigger}
              ON public."AuthSession"
            `);

            await tx.$executeRawUnsafe(`
              DROP FUNCTION public.${fn}()
            `);

            await tx.$executeRawUnsafe(`
              DROP SEQUENCE public.${sequence}
            `);
          });
        }
      }

      await expect(
        revocation.revokeSessionWithCurrentRefreshHash(
          rotated.userId,
          rotated.sessionId,
          hash,
        ),
      ).resolves.toEqual({
        kind: 'REVOKED',
      });

      const after = await Promise.all(
        fixtures.map(snapshotSession),
      );

      expect(after[0].session.revokedAt)
        .toBeInstanceOf(Date);

      expect(after[0].session).toEqual({
        ...before[0].session,
        revokedAt: after[0].session.revokedAt,
        updatedAt: after[0].session.updatedAt,
      });

      expect(after[0].history).toEqual(before[0].history);
      expect(after[0].account).toEqual(before[0].account);

      expect(after.slice(1)).toEqual(before.slice(1));

      expect(await prisma.authSession.count())
        .toBe(sessionCount);

      expect(await prisma.authRefreshTokenHistory.count())
        .toBe(historyCount);

      console.log(
        'PASS: Valid restricted logout succeeded after rollback recovery.',
      );
    },
    30000,
  );

});
