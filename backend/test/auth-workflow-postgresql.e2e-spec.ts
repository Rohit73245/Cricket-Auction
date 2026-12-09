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

import {
  createAccountLoginThrottleKey,
} from '../src/auth/rate-limit/account-login-rate-limit.policy.js';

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
    !Number.isSafeInteger(Number(expectedOid)) ||
    Number(expectedOid) > 4294967295 ||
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
    throttles: bigint;
    attempts: bigint;
  }>>`
    SELECT
      (SELECT count(*) FROM public."User") AS users,
      (SELECT count(*) FROM public."AuthSession") AS sessions,
      (SELECT count(*) FROM public."AuthIdentity") AS identities,
      (SELECT count(*) FROM public."AuthToken") AS tokens,
      (SELECT count(*) FROM public."AuthRefreshTokenHistory") AS history,
      (SELECT count(*) FROM public."AuthLoginThrottle") AS throttles,
      (SELECT count(*) FROM public."AuthLoginAttempt") AS attempts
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

async function throttleFor(userId: string) {
  requireVerifiedDatabase();

  return prisma.authLoginThrottle.findUnique({
    where: {
      key: createAccountLoginThrottleKey(userId),
    },
  });
}

async function attemptsFor(userId: string) {
  requireVerifiedDatabase();

  return prisma.authLoginAttempt.findMany({
    where: {
      throttleKey: createAccountLoginThrottleKey(userId),
    },
    orderBy: { id: 'asc' },
  });
}

async function expectNoReservations(userId: string) {
  const attempts = await attemptsFor(userId);

  expect(
    attempts.filter(attempt => attempt.status === 'RESERVED'),
  ).toEqual([]);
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

    console.log(
      `PASS: Actual Prisma identity verified: ${expectedDatabase}|public|${expectedOid}`,
    );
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

    expect(await throttleFor(account.id)).toBeNull();
    expect(await attemptsFor(account.id)).toEqual([]);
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

    expect(await throttleFor(account.id)).toMatchObject({
      sequence: 0n,
    });
    expect(await attemptsFor(account.id)).toEqual([]);
  });

  it('authenticates using the registered email', async () => {
    const { input, account } = await createAccount();

    const result = await login(input.email.toUpperCase());

    expect(result.userId).toBe(account.id);
    expect(await sessionsFor(account.id)).toHaveLength(1);

    expect(await throttleFor(account.id)).toMatchObject({
      sequence: 0n,
    });
    expect(await attemptsFor(account.id)).toEqual([]);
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

    const throttle = await throttleFor(account.id);
    const attempts = await attemptsFor(account.id);

    expect(throttle).toMatchObject({
      sequence: 1n,
    });

    expect(attempts).toHaveLength(1);

    const failure = attempts[0];

    expect(failure).toMatchObject({
      throttleKey: createAccountLoginThrottleKey(account.id),
      status: 'FAILED',
      failureSequence: 1n,
      failedAt: expect.any(Date),
    });

    expect(failure.failedAt!.getTime()).toBeGreaterThanOrEqual(
      failure.createdAt.getTime(),
    );

    expect(failure.failedAt!.getTime()).toBeLessThan(
      failure.createdAt.getTime() + 60000,
    );

    expect(
      failure.expiresAt.getTime() - failure.failedAt!.getTime(),
    ).toBe(15 * 60 * 1000);
  });

  it('rejects unknown accounts without creating sessions', async () => {
    const countBefore = await prisma.authSession.count();

    const throttleCountBefore =
      await prisma.authLoginThrottle.count();

    const attemptCountBefore =
      await prisma.authLoginAttempt.count();

    await expect(
      login(registration().email),
    ).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });

    expect(await prisma.authSession.count()).toBe(countBefore);

    expect(await prisma.authLoginThrottle.count()).toBe(
      throttleCountBefore,
    );

    expect(await prisma.authLoginAttempt.count()).toBe(
      attemptCountBefore,
    );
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

    expect(await attemptsFor(account.id)).toEqual([]);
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

    expect(await throttleFor(account.id)).toMatchObject({
      sequence: 0n,
    });
    expect(await attemptsFor(account.id)).toEqual([]);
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

    const failuresBefore =
      await attemptsFor(second.account.id);

    expect(failuresBefore).toHaveLength(1);
    expect(failuresBefore[0]).toMatchObject({
      status: 'FAILED',
      failureSequence: 1n,
    });

    const throttleBefore =
      await throttleFor(second.account.id);

    expect(throttleBefore).toMatchObject({
      sequence: 1n,
    });

    const result = await login(
      second.input.username,
      other.password,
    );

    expect(result.userId).toBe(second.account.id);
    expect(await sessionsFor(first.account.id)).toEqual([]);

    expect(await attemptsFor(second.account.id)).toEqual(
      failuresBefore,
    );

    expect(await throttleFor(second.account.id)).toEqual(
      throttleBefore,
    );

    expect(await throttleFor(first.account.id)).toBeNull();
    expect(await attemptsFor(first.account.id)).toEqual([]);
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

    expect(await throttleFor(account.id)).toMatchObject({
      sequence: 0n,
    });
    expect(await attemptsFor(account.id)).toEqual([]);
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

    await expectNoReservations(account.id);
    expect(await attemptsFor(account.id)).toEqual([]);
    expect(await throttleFor(account.id)).toMatchObject({
      sequence: 0n,
    });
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

    await expectNoReservations(account.id);
    expect(await attemptsFor(account.id)).toEqual([]);
    expect(await throttleFor(account.id)).toMatchObject({
      sequence: 0n,
    });
  });

  const securityInvalidCredentials = {
    status: 401,
    message: 'Invalid authentication credentials.',
  };

  const securityUnavailable = {
    status: 503,
    message: 'Authentication temporarily unavailable. Please try again.',
  };

  const incorrectSecurityPassword =
    ' IncorrectSyntheticSecurityPassword456! ';

  async function recordWorkflowFailures(
    identifier: string,
    count: number,
  ): Promise<void> {
    requireVerifiedDatabase();

    for (let index = 0; index < count; index++) {
      await expect(
        login(identifier, incorrectSecurityPassword),
      ).rejects.toMatchObject(securityInvalidCredentials);
    }
  }

  async function expectRecordedFailureBudget(
    userId: string,
    count: number,
  ) {
    requireVerifiedDatabase();

    const throttle = await throttleFor(userId);
    const attempts = await attemptsFor(userId);

    expect(throttle).toMatchObject({
      sequence: BigInt(count),
    });

    expect(attempts).toHaveLength(count);

    expect(
      attempts.every(attempt =>
        attempt.status === 'FAILED' &&
        attempt.failedAt instanceof Date &&
        attempt.failureSequence !== null,
      ),
    ).toBe(true);

    const sequences = attempts
      .map(attempt => attempt.failureSequence!)
      .sort((first, second) =>
        first < second ? -1 : first > second ? 1 : 0,
      );

    expect(sequences).toEqual(
      Array.from(
        { length: count },
        (_, index) => BigInt(index + 1),
      ),
    );

    await expectNoReservations(userId);

    return { throttle, attempts };
  }

  it('blocks correct credentials after ten recorded workflow failures', async () => {
    const { input, account } = await createAccount();

    await recordWorkflowFailures(input.username, 10);

    const before = await expectRecordedFailureBudget(
      account.id,
      10,
    );

    const issue = vi.spyOn(accessTokens, 'issue');

    await expect(
      login(input.username),
    ).rejects.toMatchObject(securityInvalidCredentials);

    expect(issue).not.toHaveBeenCalled();
    expect(await sessionsFor(account.id)).toEqual([]);

    expect(await throttleFor(account.id)).toEqual(
      before.throttle,
    );

    expect(await attemptsFor(account.id)).toEqual(
      before.attempts,
    );
  }, 30000);

  it('shares the account failure budget between normalized username and email aliases', async () => {
    const { input, account } = await createAccount();

    await recordWorkflowFailures(
      ' ' + input.username.toUpperCase() + ' ',
      5,
    );

    await recordWorkflowFailures(
      input.email.toUpperCase(),
      5,
    );

    const before = await expectRecordedFailureBudget(
      account.id,
      10,
    );

    await expect(
      login(input.username),
    ).rejects.toMatchObject(securityInvalidCredentials);

    await expect(
      login(input.email),
    ).rejects.toMatchObject(securityInvalidCredentials);

    expect(await sessionsFor(account.id)).toEqual([]);

    expect(await throttleFor(account.id)).toEqual(
      before.throttle,
    );

    expect(await attemptsFor(account.id)).toEqual(
      before.attempts,
    );
  }, 30000);

  it('does not perform real password verification for a blocked account', async () => {
    const { input, account } = await createAccount();

    await recordWorkflowFailures(input.username, 10);

    const before = await expectRecordedFailureBudget(
      account.id,
      10,
    );

    const verify = vi.spyOn(passwords, 'verifyPassword');
    const issue = vi.spyOn(accessTokens, 'issue');

    await expect(
      login(input.username),
    ).rejects.toMatchObject(securityInvalidCredentials);

    await expect(
      login(input.email, incorrectSecurityPassword),
    ).rejects.toMatchObject(securityInvalidCredentials);

    expect(verify).not.toHaveBeenCalled();
    expect(issue).not.toHaveBeenCalled();

    expect(await sessionsFor(account.id)).toEqual([]);

    expect(await throttleFor(account.id)).toEqual(
      before.throttle,
    );

    expect(await attemptsFor(account.id)).toEqual(
      before.attempts,
    );
  }, 30000);

  it('does not block an independent account when another account reaches its limit', async () => {
    const first = await createAccount();
    const second = await createAccount();

    await recordWorkflowFailures(first.input.username, 10);

    const blockedBefore = await expectRecordedFailureBudget(
      first.account.id,
      10,
    );

    expect(await throttleFor(second.account.id)).toBeNull();

    await expect(
      login(first.input.email),
    ).rejects.toMatchObject(securityInvalidCredentials);

    const result = await login(second.input.username);

    expect(result.userId).toBe(second.account.id);

    expect(await sessionsFor(first.account.id)).toEqual([]);

    expect(await sessionsFor(second.account.id)).toHaveLength(1);

    expect(await attemptsFor(second.account.id)).toEqual([]);

    expect(await throttleFor(second.account.id)).toMatchObject({
      sequence: 0n,
    });

    expect(await throttleFor(first.account.id)).toEqual(
      blockedBefore.throttle,
    );

    expect(await attemptsFor(first.account.id)).toEqual(
      blockedBefore.attempts,
    );
  }, 30000);

  it('releases the reservation after password verification infrastructure failure', async () => {
    const { input, account } = await createAccount();

    const verify = vi.spyOn(passwords, 'verifyPassword')
      .mockRejectedValueOnce(
        new Error('Synthetic password verification failure'),
      );

    const issue = vi.spyOn(accessTokens, 'issue');

    await expect(
      login(input.username),
    ).rejects.toMatchObject(securityUnavailable);

    expect(verify).toHaveBeenCalledTimes(1);
    expect(issue).not.toHaveBeenCalled();

    expect(await sessionsFor(account.id)).toEqual([]);
    expect(await attemptsFor(account.id)).toEqual([]);

    expect(await throttleFor(account.id)).toMatchObject({
      sequence: 0n,
    });

    verify.mockRestore();

    const result = await login(input.email);

    expect(result.userId).toBe(account.id);
    expect(await sessionsFor(account.id)).toHaveLength(1);
    expect(await attemptsFor(account.id)).toEqual([]);
  }, 30000);

  it('preserves recorded failures when password verification infrastructure fails', async () => {
    const { input, account } = await createAccount();

    await recordWorkflowFailures(input.username, 2);

    const before = await expectRecordedFailureBudget(
      account.id,
      2,
    );

    const verify = vi.spyOn(passwords, 'verifyPassword')
      .mockRejectedValueOnce(
        new Error('Synthetic password verification failure'),
      );

    const issue = vi.spyOn(accessTokens, 'issue');

    await expect(
      login(input.email),
    ).rejects.toMatchObject(securityUnavailable);

    expect(verify).toHaveBeenCalledTimes(1);
    expect(issue).not.toHaveBeenCalled();

    expect(await sessionsFor(account.id)).toEqual([]);

    expect(await throttleFor(account.id)).toEqual(
      before.throttle,
    );

    expect(await attemptsFor(account.id)).toEqual(
      before.attempts,
    );

    await expectNoReservations(account.id);

    verify.mockRestore();

    const result = await login(input.username);

    expect(result.userId).toBe(account.id);

    expect(await sessionsFor(account.id)).toHaveLength(1);

    expect(await attemptsFor(account.id)).toEqual(
      before.attempts,
    );
  }, 30000);

  it('retains the failure budget across successful authentication and blocks at the remaining limit', async () => {
    const { input, account } = await createAccount();

    await recordWorkflowFailures(input.username, 9);

    const before = await expectRecordedFailureBudget(
      account.id,
      9,
    );

    const successful = await login(input.email);

    expect(successful.userId).toBe(account.id);

    expect(await sessionsFor(account.id)).toHaveLength(1);

    expect(await throttleFor(account.id)).toEqual(
      before.throttle,
    );

    expect(await attemptsFor(account.id)).toEqual(
      before.attempts,
    );

    await recordWorkflowFailures(input.email, 1);

    const fullBudget = await expectRecordedFailureBudget(
      account.id,
      10,
    );

    await expect(
      login(input.username),
    ).rejects.toMatchObject(securityInvalidCredentials);

    const sessions = await sessionsFor(account.id);

    expect(sessions).toHaveLength(1);
    expect(sessions[0].id).toBe(successful.sessionId);
    expect(sessions[0].revokedAt).toBeNull();

    expect(await throttleFor(account.id)).toEqual(
      fullBudget.throttle,
    );

    expect(await attemptsFor(account.id)).toEqual(
      fullBudget.attempts,
    );
  }, 30000);
});
