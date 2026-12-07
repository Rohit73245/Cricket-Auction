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

describe('Actual PostgreSQL session creation', () => {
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

    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.authSession.count()).toBe(0);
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

  it('verifies the intended PostgreSQL database', () => {
    expect(databaseVerified).toBe(true);
  });

  it('creates a session for a verified password account', async () => {
    const before = await prisma.authSession.count();

    const { account, credentials } =
      await createSession();

    expect(credentials.userId).toBe(account.userId);

    expect(
      isCanonicalRefreshToken(credentials.refreshToken),
    ).toBe(true);

    expect(await prisma.authSession.count())
      .toBe(before + 1);
  });

  it('returns credentials matching a committed session', async () => {
    const { credentials } = await createSession();

    const stored = await findStoredSession(credentials);

    expect(stored.id).toBe(credentials.sessionId);
    expect(stored.userId).toBe(credentials.userId);

    expect(stored.createdAt.toISOString())
      .toBe(credentials.createdAt);

    expect(stored.expiresAt.toISOString())
      .toBe(credentials.expiresAt);

    expect(Object.keys(credentials).sort()).toEqual([
      'createdAt',
      'expiresAt',
      'refreshToken',
      'sessionId',
      'userId',
    ]);

    expect(Object.isFrozen(credentials)).toBe(true);
  });

  it('persists the exact SHA-256 refresh token hash', async () => {
    const { credentials } = await createSession();

    const stored = await findStoredSession(credentials);

    const independentHash = createHash('sha256')
      .update(credentials.refreshToken, 'utf8')
      .digest('hex');

    expect(stored.refreshTokenHash)
      .toBe(independentHash);

    expect(
      isCanonicalRefreshTokenHash(stored.refreshTokenHash),
    ).toBe(true);

    expect(
      refreshTokens.hashPresentedToken(
        credentials.refreshToken,
      ),
    ).toBe(stored.refreshTokenHash);
  });

  it('does not persist the plaintext refresh token', async () => {
    const { credentials } = await createSession();

    const stored = await findStoredSession(credentials);

    expect(stored.refreshTokenHash)
      .not.toBe(credentials.refreshToken);

    const matches = await prisma.$queryRaw<
      Array<{ matches: number }>
    >`
      SELECT COUNT(*)::integer AS matches
      FROM "AuthSession" AS s
      WHERE strpos(
        row_to_json(s)::text,
        ${credentials.refreshToken}
      ) > 0
    `;

    expect(matches).toEqual([{ matches: 0 }]);
  });

  it('enforces a fixed thirty-day session lifetime', async () => {
    const { credentials } = await createSession();

    const stored = await findStoredSession(credentials);

    expect(
      stored.expiresAt.getTime() -
      stored.createdAt.getTime(),
    ).toBe(thirtyDaysMs);
  });

  it('persists consistent initial session timestamps', async () => {
    const before = Date.now();

    const { credentials } = await createSession();

    const after = Date.now();

    const stored = await findStoredSession(credentials);

    expect(stored.createdAt.getTime())
      .toBeGreaterThanOrEqual(before);

    expect(stored.createdAt.getTime())
      .toBeLessThanOrEqual(after);

    expect(stored.lastUsedAt.getTime())
      .toBe(stored.createdAt.getTime());

    expect(stored.updatedAt.getTime())
      .toBe(stored.createdAt.getTime());
  });

  it('creates an initially non-revoked session', async () => {
    const { credentials } = await createSession();

    const stored = await findStoredSession(credentials);

    expect(stored.revokedAt).toBeNull();

    expect(stored.expiresAt.getTime())
      .toBeGreaterThan(Date.now());
  });

  it('supports independent sessions for the same account', async () => {
    const account = await createVerifiedAccount();

    const first =
      await sessions.createForVerifiedPassword(
        account.userId,
        account.passwordHash,
      );

    const second =
      await sessions.createForVerifiedPassword(
        account.userId.toUpperCase(),
        account.passwordHash,
      );

    expect(first.sessionId).not.toBe(second.sessionId);

    expect(first.refreshToken)
      .not.toBe(second.refreshToken);

    const stored = await prisma.authSession.findMany({
      where: { userId: account.userId },
    });

    expect(stored).toHaveLength(2);

    expect(
      new Set(stored.map(s => s.refreshTokenHash)).size,
    ).toBe(2);

    expect(
      stored.every(s => s.revokedAt === null),
    ).toBe(true);
  });

  it('isolates sessions belonging to different accounts', async () => {
    const first = await createSession();
    const second = await createSession();

    expect(first.account.userId)
      .not.toBe(second.account.userId);

    expect(first.credentials.sessionId)
      .not.toBe(second.credentials.sessionId);

    const firstStored =
      await findStoredSession(first.credentials);

    const secondStored =
      await findStoredSession(second.credentials);

    expect(firstStored.userId)
      .toBe(first.account.userId);

    expect(secondStored.userId)
      .toBe(second.account.userId);

    expect(firstStored.refreshTokenHash)
      .not.toBe(secondStored.refreshTokenHash);
  });

  it('rejects an unknown user without creating a session', async () => {
    const account = await createVerifiedAccount();

    const before = await prisma.authSession.count();

    await expect(
      sessions.createForVerifiedPassword(
        randomUUID(),
        account.passwordHash,
      ),
    ).rejects.toMatchObject({ status: 401 });

    expect(await prisma.authSession.count())
      .toBe(before);
  });

  it('rejects a passwordless account', async () => {
    const account = await createVerifiedAccount();

    const input = registration();

    const passwordless = await prisma.user.create({
      data: {
        fullName: input.fullName,
        username: input.username,
        usernameNormalized: input.username.toLowerCase(),
        email: input.email,
        passwordHash: null,
      },
    });

    const before = await prisma.authSession.count();

    await expect(
      sessions.createForVerifiedPassword(
        passwordless.id,
        account.passwordHash,
      ),
    ).rejects.toMatchObject({ status: 401 });

    expect(await prisma.authSession.count())
      .toBe(before);
  });

  it('rejects an outdated verified password hash', async () => {
    const account = await createVerifiedAccount();

    const replacement = await passwords.hashPassword(
      ' ReplacementSyntheticPassword456! ',
    );

    await prisma.user.update({
      where: { id: account.userId },
      data: { passwordHash: replacement },
    });

    const before = await prisma.authSession.count();

    await expect(
      sessions.createForVerifiedPassword(
        account.userId,
        account.passwordHash,
      ),
    ).rejects.toMatchObject({ status: 401 });

    expect(await prisma.authSession.count())
      .toBe(before);
  });

  it('preserves account information and credentials', async () => {
    const account = await createVerifiedAccount();

    const before = await prisma.user.findUniqueOrThrow({
      where: { id: account.userId },
    });

    await sessions.createForVerifiedPassword(
      account.userId,
      account.passwordHash,
    );

    const after = await prisma.user.findUniqueOrThrow({
      where: { id: account.userId },
    });

    expect(after).toEqual(before);
  });

  it('does not implicitly create other authentication records', async () => {
    await createSession();

    expect(await prisma.authIdentity.count()).toBe(0);
    expect(await prisma.authToken.count()).toBe(0);

    expect(
      await prisma.authRefreshTokenHistory.count(),
    ).toBe(0);
  });

  it('respects a shorter configured session lifetime', async () => {
    const account = await createVerifiedAccount();

    const shorterConfig = parseAuthConfig({
      NODE_ENV: 'test',
      FRONTEND_URL: 'http://localhost:4200',
      AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
      AUTH_COOKIE_SECURE: 'false',
      AUTH_REFRESH_TOKEN_TTL_SECONDS: '3600',
    });

    const shorterService = new SessionCreationService(
      prisma,
      refreshTokens,
      shorterConfig,
    );

    const credentials =
      await shorterService.createForVerifiedPassword(
        account.userId,
        account.passwordHash,
      );

    const stored = await findStoredSession(credentials);

    expect(
      stored.expiresAt.getTime() -
      stored.createdAt.getTime(),
    ).toBe(3600000);
  });
});
