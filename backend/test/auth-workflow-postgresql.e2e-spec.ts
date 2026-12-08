import 'reflect-metadata';

import { createHash, randomBytes } from 'node:crypto';

import { Test, type TestingModule } from '@nestjs/testing';

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { PrismaService } from '../src/prisma.service.js';

import {
  AuthWorkflowModule,
} from '../src/auth/workflow/auth-workflow.module.js';

import {
  RegistrationWorkflowService,
} from '../src/auth/workflow/registration-workflow.service.js';

import {
  LoginWorkflowService,
} from '../src/auth/workflow/login-workflow.service.js';

import { AUTH_CONFIG } from '../src/config/auth-config.module.js';
import { parseAuthConfig } from '../src/config/auth.config.js';
import { AccessTokenService } from '../src/auth/jwt/access-token.service.js';
import { PasswordHashService } from '../src/auth/password/password-hash.service.js';
import { isSupportedPasswordHash } from '../src/auth/password/password-hash.policy.js';

const expectedDatabase =
  process.env['SESSION_TEST_DATABASE'];

const expectedOid =
  process.env['SESSION_TEST_DATABASE_OID'];

const databaseUrl =
  process.env['DATABASE_URL'];

const password = ' SyntheticWorkflowPassword123! ';

let databaseVerified = false;

function validateConnectionConfiguration(): void {
  if (
    typeof expectedDatabase !== 'string' ||
    !/^cricket_session_test_[a-f0-9]{16}$/.test(expectedDatabase)
  ) {
    throw new Error('An isolated session test database is required.');
  }

  if (
    typeof expectedOid !== 'string' ||
    !/^[1-9][0-9]*$/.test(expectedOid) ||
    expectedOid === '25368'
  ) {
    throw new Error('A valid isolated database OID is required.');
  }

  if (typeof databaseUrl !== 'string') {
    throw new Error('An explicit test DATABASE_URL is required.');
  }

  let url: URL;

  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error('Invalid isolated database URL.');
  }

  if (
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    url.hostname !== 'localhost' ||
    url.port !== '5432' ||
    url.pathname !== '/' + expectedDatabase ||
    url.searchParams.getAll('schema').length !== 1 ||
    url.searchParams.get('schema') !== 'public' ||
    [...url.searchParams.keys()].some(key => key !== 'schema') ||
    url.hash !== ''
  ) {
    throw new Error('Unsafe PostgreSQL test connection configuration.');
  }
}

function requireVerifiedDatabase(): void {
  if (!databaseVerified) {
    throw new Error('Database identity has not been verified.');
  }
}

type DatabaseIdentity = {
  database: string;
  schema: string;
  oid: string;
  port: number;
};

async function verifyDatabaseIdentity(
  prisma: PrismaService,
): Promise<void> {
  validateConnectionConfiguration();

  const rows = await prisma.$queryRaw<DatabaseIdentity[]>`
    SELECT
      current_database() AS database,
      current_schema() AS schema,
      oid::text AS oid,
      inet_server_port() AS port
    FROM pg_database
    WHERE datname = current_database()
  `;

  if (
    rows.length !== 1 ||
    rows[0].database !== expectedDatabase ||
    rows[0].schema !== 'public' ||
    rows[0].oid !== expectedOid ||
    rows[0].oid === '25368' ||
    rows[0].port !== 5432
  ) {
    throw new Error('Actual PostgreSQL database identity mismatch.');
  }
}

async function verifyEmptyAuthenticationTables(
  prisma: PrismaService,
): Promise<void> {
  const counts = await prisma.$queryRaw<Array<{
    users: bigint;
    sessions: bigint;
    identities: bigint;
    tokens: bigint;
    history: bigint;
  }>>`
    SELECT
      (SELECT count(*) FROM public."User") AS users,
      (SELECT count(*) FROM public."AuthSession") AS sessions,
      (SELECT count(*) FROM public."AuthIdentity") AS identities,
      (SELECT count(*) FROM public."AuthToken") AS tokens,
      (SELECT count(*) FROM public."AuthRefreshTokenHistory") AS history
  `;

  if (
    counts.length !== 1 ||
    Object.values(counts[0]).some(count => count !== 0n)
  ) {
    throw new Error('Authentication test database must initially be empty.');
  }
}

function registration() {
  const suffix = randomBytes(6).toString('hex');

  return {
    fullName: 'Synthetic Workflow Account',
    username: 'Flow_' + suffix,
    email: suffix + '@example.com',
    password,
    confirmPassword: password,
  };
}

function refreshTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}


const CONFIG = parseAuthConfig({
  NODE_ENV: 'test',
  FRONTEND_URL: 'http://localhost:4200',
  AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
  AUTH_COOKIE_SECURE: 'false',
});

let moduleRef: TestingModule | undefined;
let prisma: PrismaService;
let registrations: RegistrationWorkflowService;
let logins: LoginWorkflowService;
let passwords: PasswordHashService;
let accessTokens: AccessTokenService;

async function createAccount(
  input = registration(),
) {
  requireVerifiedDatabase();

  const account = await registrations.register(input);

  return { input, account };
}

async function login(
  identifier: string,
  suppliedPassword = password,
) {
  requireVerifiedDatabase();

  return logins.login({
    identifier,
    password: suppliedPassword,
  });
}

async function sessionsFor(userId: string) {
  requireVerifiedDatabase();

  return prisma.authSession.findMany({
    where: { userId },
  });
}

describe('Actual PostgreSQL authentication workflow', () => {
  beforeAll(async () => {
    validateConnectionConfiguration();

    if (process.env['DATABASE_URL'] !== databaseUrl) {
      throw new Error('Database configuration changed.');
    }

    moduleRef = await Test.createTestingModule({
      imports: [AuthWorkflowModule],
    })
      .overrideProvider(AUTH_CONFIG)
      .useValue(CONFIG)
      .compile();

    prisma = moduleRef.get(PrismaService);

    await prisma.$connect();

    // No workflow writes are permitted before these checks.
    await verifyDatabaseIdentity(prisma);
    await verifyEmptyAuthenticationTables(prisma);

    await moduleRef.init();

    await verifyDatabaseIdentity(prisma);
    await verifyEmptyAuthenticationTables(prisma);

    registrations = moduleRef.get(RegistrationWorkflowService);
    logins = moduleRef.get(LoginWorkflowService);
    passwords = moduleRef.get(PasswordHashService);
    accessTokens = moduleRef.get(AccessTokenService);

    databaseVerified = true;
  }, 30000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    databaseVerified = false;

    if (moduleRef) {
      await moduleRef.close();
    }
  }, 30000);

  it('persists an actual registered account', async () => {
    const { account } = await createAccount();

    const row = await prisma.user.findUniqueOrThrow({
      where: { id: account.id },
    });

    expect(row.id).toBe(account.id);
    expect(row.fullName).toBe(account.fullName);
    expect(row.email).toBe(account.email);
  });

  it('persists normalized username and email', async () => {
    const input = registration();
    input.email = ' ' + input.email.toUpperCase() + ' ';

    const { account } = await createAccount(input);

    const row = await prisma.user.findUniqueOrThrow({
      where: { id: account.id },
    });

    expect(row.username).toBe(input.username);
    expect(row.usernameNormalized).toBe(
      input.username.toLowerCase(),
    );
    expect(row.email).toBe(input.email.trim().toLowerCase());
  });

  it('persists a genuine native Argon2id password hash', async () => {
    const { account } = await createAccount();

    const row = await prisma.user.findUniqueOrThrow({
      where: { id: account.id },
    });

    expect(isSupportedPasswordHash(row.passwordHash)).toBe(true);
    expect(row.passwordHash).not.toBe(password);

    expect(
      await passwords.verifyPassword(password, row.passwordHash),
    ).toBe(true);

    expect(
      await passwords.verifyPassword(password.trim(), row.passwordHash),
    ).toBe(false);
  });

  it('preserves unverified email status and safe response', async () => {
    const { account } = await createAccount();

    const row = await prisma.user.findUniqueOrThrow({
      where: { id: account.id },
    });

    expect(row.emailVerifiedAt).toBeNull();
    expect(account.emailVerified).toBe(false);

    expect(Object.keys(account).sort()).toEqual([
      'id',
      'fullName',
      'username',
      'email',
      'emailVerified',
      'createdAt',
      'updatedAt',
    ].sort());

    expect(JSON.stringify(account)).not.toContain(password);
    expect(JSON.stringify(account)).not.toContain(row.passwordHash!);
  });

  it('does not create sessions during registration', async () => {
    const { account } = await createAccount();

    expect(await sessionsFor(account.id)).toEqual([]);
  });

  it('rejects duplicate normalized usernames', async () => {
    const { input, account } = await createAccount();

    const duplicate = registration();
    duplicate.username = input.username.toUpperCase();

    await expect(
      registrations.register(duplicate),
    ).rejects.toMatchObject({ status: 409 });

    expect(await prisma.user.count({
      where: {
        usernameNormalized: input.username.toLowerCase(),
      },
    })).toBe(1);

    expect(await sessionsFor(account.id)).toEqual([]);
  });

  it('rejects duplicate normalized email addresses', async () => {
    const { input } = await createAccount();

    const duplicate = registration();
    duplicate.email = input.email.toUpperCase();

    await expect(
      registrations.register(duplicate),
    ).rejects.toMatchObject({ status: 409 });

    expect(await prisma.user.count({
      where: { email: input.email },
    })).toBe(1);
  });

  it('authenticates using the registered username', async () => {
    const { input, account } = await createAccount();

    const result = await login(
      ' ' + input.username.toUpperCase() + ' ',
    );

    expect(result.userId).toBe(account.id);
    expect(result.tokenType).toBe('Bearer');
    expect(await sessionsFor(account.id)).toHaveLength(1);
  });

  it('authenticates using the registered email', async () => {
    const { input, account } = await createAccount();

    const result = await login(input.email.toUpperCase());

    expect(result.userId).toBe(account.id);
    expect(await sessionsFor(account.id)).toHaveLength(1);
  });

  it('rejects incorrect passwords without creating sessions', async () => {
    const { input, account } = await createAccount();

    await expect(
      login(input.username, 'IncorrectSyntheticPassword456!'),
    ).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });

    expect(await sessionsFor(account.id)).toEqual([]);
  });

  it('rejects unknown accounts without creating sessions', async () => {
    const countBefore = await prisma.authSession.count();

    await expect(
      login(registration().email),
    ).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });

    expect(await prisma.authSession.count()).toBe(countBefore);
  });

  it('persists the committed session returned by login', async () => {
    const { input, account } = await createAccount();

    const result = await login(input.username);

    const row = await prisma.authSession.findUniqueOrThrow({
      where: { id: result.sessionId },
    });

    expect(row.userId).toBe(account.id);
    expect(row.revokedAt).toBeNull();
    expect(row.createdAt.toISOString()).toBe(result.sessionCreatedAt);
    expect(row.expiresAt.toISOString()).toBe(result.sessionExpiresAt);
  });

  it('stores only the refresh token hash in the session', async () => {
    const { input } = await createAccount();

    const result = await login(input.username);

    const row = await prisma.authSession.findUniqueOrThrow({
      where: { id: result.sessionId },
    });

    expect(row.refreshTokenHash).toBe(
      refreshTokenHash(result.refreshToken),
    );

    expect(JSON.stringify(row)).not.toContain(result.refreshToken);
    expect(JSON.stringify(row)).not.toContain(result.accessToken);
  });

  it('creates independent sessions for repeated logins', async () => {
    const { input, account } = await createAccount();

    const first = await login(input.username);
    const second = await login(input.email);

    expect(first.sessionId).not.toBe(second.sessionId);
    expect(first.refreshToken).not.toBe(second.refreshToken);

    const rows = await sessionsFor(account.id);

    expect(rows).toHaveLength(2);
    expect(rows.every(row => row.revokedAt === null)).toBe(true);
  });

  it('issues a valid JWT bound to the persisted account and session', async () => {
    const { input, account } = await createAccount();

    const result = await login(input.username);

    const verified = await accessTokens.verify(result.accessToken);

    expect(verified).toMatchObject({
      userId: account.id,
      sessionId: result.sessionId,
    });

    const row = await prisma.authSession.findUniqueOrThrow({
      where: { id: result.sessionId },
    });

    expect(row.userId).toBe(account.id);
  });

  it('isolates credentials between registered accounts', async () => {
    const first = await createAccount();

    const other = registration();
    other.password = ' DifferentSyntheticPassword456! ';
    other.confirmPassword = other.password;

    const second = await createAccount(other);

    await expect(
      login(second.input.username, first.input.password),
    ).rejects.toMatchObject({ status: 401 });

    expect(await sessionsFor(second.account.id)).toEqual([]);

    const result = await login(
      second.input.username,
      other.password,
    );

    expect(result.userId).toBe(second.account.id);
    expect(await sessionsFor(first.account.id)).toEqual([]);
  });

  it('allows only one concurrent duplicate registration', async () => {
    const input = registration();

    requireVerifiedDatabase();

    const outcomes = await Promise.allSettled([
      registrations.register(input),
      registrations.register({ ...input }),
    ]);

    expect(outcomes.filter(
      outcome => outcome.status === 'fulfilled',
    )).toHaveLength(1);

    const rejected = outcomes.filter(
      outcome => outcome.status === 'rejected',
    );

    expect(rejected).toHaveLength(1);

    expect(rejected[0]).toMatchObject({
      reason: { status: 409 },
    });

    expect(await prisma.user.count({
      where: { email: input.email },
    })).toBe(1);
  });

  it('persists independent concurrent successful logins', async () => {
    const { input, account } = await createAccount();

    const results = await Promise.all([
      login(input.username),
      login(input.email),
    ]);

    expect(new Set(
      results.map(result => result.sessionId),
    ).size).toBe(2);

    expect(new Set(
      results.map(result => result.refreshToken),
    ).size).toBe(2);

    expect(await sessionsFor(account.id)).toHaveLength(2);
  });

  it('compensates JWT issuance failure by revoking only the new session', async () => {
    const { input, account } = await createAccount();

    const existing = await login(input.username);

    const issue = vi.spyOn(accessTokens, 'issue')
      .mockRejectedValueOnce(
        new Error('Synthetic JWT issuance failure'),
      );

    await expect(
      login(input.email),
    ).rejects.toMatchObject({
      status: 503,
      message: 'Authentication temporarily unavailable. Please try again.',
    });

    expect(issue).toHaveBeenCalledTimes(1);

    const rows = await sessionsFor(account.id);

    expect(rows).toHaveLength(2);

    const previous = rows.find(
      row => row.id === existing.sessionId,
    );

    const compensated = rows.find(
      row => row.id !== existing.sessionId,
    );

    expect(previous).toBeDefined();
    expect(previous!.revokedAt).toBeNull();

    expect(compensated).toBeDefined();
    expect(compensated!.revokedAt).toBeInstanceOf(Date);
  });

  it('allows successful login after compensated failure', async () => {
    const { input, account } = await createAccount();

    vi.spyOn(accessTokens, 'issue')
      .mockRejectedValueOnce(
        new Error('Synthetic JWT issuance failure'),
      );

    await expect(
      login(input.username),
    ).rejects.toMatchObject({ status: 503 });

    const failedRows = await sessionsFor(account.id);

    expect(failedRows).toHaveLength(1);
    expect(failedRows[0].revokedAt).toBeInstanceOf(Date);

    const result = await login(input.email);

    expect(result.userId).toBe(account.id);

    const rows = await sessionsFor(account.id);

    expect(rows).toHaveLength(2);

    expect(rows.find(
      row => row.id === result.sessionId,
    )?.revokedAt).toBeNull();

    expect(rows.find(
      row => row.id === failedRows[0].id,
    )?.revokedAt).toBeInstanceOf(Date);
  });
});
