
import {
  SessionCookieOwnershipService,
} from '../src/auth/session/session-cookie-ownership.service.js';

import {
  SessionRevocationService,
} from '../src/auth/session/session-revocation.service.js';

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

describe('Session cookie ownership PostgreSQL integration', () => {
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


  it('recognizes current and historical ownership without mutations', async () => {
    const { credentials } = await createSession();

    const ownership = module!.get(
      SessionCookieOwnershipService,
    );

    const before = await snapshotSession(credentials);

    expect(await ownership.belongsToSession(
      credentials.refreshToken,
      credentials.userId,
      credentials.sessionId,
    )).toBe(true);

    expect(await snapshotSession(credentials))
      .toEqual(before);

    const rotated = await rotation.rotate(
      credentials.refreshToken,
    );

    const afterRotation = await snapshotSession(rotated);

    for (const token of [
      credentials.refreshToken,
      rotated.refreshToken,
    ]) {
      expect(await ownership.belongsToSession(
        token,
        credentials.userId,
        credentials.sessionId,
      )).toBe(true);
    }

    expect(await snapshotSession(rotated))
      .toEqual(afterRotation);
  });

  it('rejects unrelated sessions and unknown cookies without mutations', async () => {
    const first = (await createSession()).credentials;
    const second = (await createSession()).credentials;

    const ownership = module!.get(
      SessionCookieOwnershipService,
    );

    const sameUser = await sessions.createForVerifiedPassword(
      first.userId,
      (await prisma.user.findUniqueOrThrow({
        where: { id: first.userId },
      })).passwordHash!,
    );

    const credentials = [first, second, sameUser];

    const before = await Promise.all(
      credentials.map(snapshotSession),
    );

    for (const token of [
      second.refreshToken,
      sameUser.refreshToken,
      randomBytes(32).toString('base64url'),
      'malformed',
      null,
    ]) {
      expect(await ownership.belongsToSession(
        token,
        first.userId,
        first.sessionId,
      )).toBe(false);
    }

    expect(await Promise.all(
      credentials.map(snapshotSession),
    )).toEqual(before);
  });

  it('recognizes revoked-session ownership without reactivation', async () => {
    const { credentials } = await createSession();

    const ownership = module!.get(
      SessionCookieOwnershipService,
    );

    const revocations = module!.get(
      SessionRevocationService,
    );

    const rotated = await rotation.rotate(
      credentials.refreshToken,
    );

    await revocations.revokeSession(
      credentials.userId,
      credentials.sessionId,
    );

    const before = await snapshotSession(rotated);

    expect(before.session.revokedAt).not.toBeNull();

    for (const token of [
      credentials.refreshToken,
      rotated.refreshToken,
    ]) {
      expect(await ownership.belongsToSession(
        token,
        credentials.userId,
        credentials.sessionId,
      )).toBe(true);
    }

    expect(await snapshotSession(rotated))
      .toEqual(before);
  });

  it('preserves ownership during concurrent rotation', async () => {
    const { credentials } = await createSession();

    const ownership = module!.get(
      SessionCookieOwnershipService,
    );

    const [rotated, ...results] = await Promise.all([
      rotation.rotate(credentials.refreshToken),
      ...Array.from({ length: 12 }, () =>
        ownership.belongsToSession(
          credentials.refreshToken,
          credentials.userId,
          credentials.sessionId,
        ),
      ),
    ]);

    expect(results).toEqual(
      Array(12).fill(true),
    );

    expect(await ownership.belongsToSession(
      rotated.refreshToken,
      credentials.userId,
      credentials.sessionId,
    )).toBe(true);

    const stored = await snapshotSession(rotated);

    expect(stored.session.revokedAt).toBeNull();
    expect(stored.history).toHaveLength(1);
  });
});
