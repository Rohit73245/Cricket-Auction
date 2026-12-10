import { randomBytes, randomUUID } from 'node:crypto';
import {
  beforeAll,
  afterAll,
  describe,
  expect,
  it,
} from 'vitest';

import { PrismaService } from '../src/prisma.service.js';
import { parseAuthConfig } from '../src/config/auth.config.js';

import {
  OneTimeTokenService,
} from '../src/auth/token/one-time-token.service.js';

import {
  EmailVerificationIssuanceService,
} from '../src/auth/token/email-verification-issuance.service.js';

import {
  EmailVerificationConsumptionService,
} from '../src/auth/token/email-verification-consumption.service.js';

import {
  AccountEmailRateLimitService,
} from '../src/auth/rate-limit/account-email-rate-limit.service.js';

describe('Email verification - actual PostgreSQL', () => {
  let prisma: PrismaService | undefined;
  let verified = false;

  let issuance: EmailVerificationIssuanceService;
  let consumption: EmailVerificationConsumptionService;

  const tokens = new OneTimeTokenService();

  const purpose = 'EMAIL_VERIFICATION' as const;

  function database(): PrismaService {
    if (!verified || !prisma) {
      throw new Error('Isolated database not verified.');
    }

    return prisma;
  }

  beforeAll(async () => {
    const name = process.env.SESSION_TEST_DATABASE;
    const oid = process.env.SESSION_TEST_DATABASE_OID;
    const rawUrl = process.env.DATABASE_URL;

    if (
      !name ||
      !/^cricket_session_test_[0-9a-f]{16}$/.test(name) ||
      !oid ||
      !/^[1-9][0-9]*$/.test(oid) ||
      Number(oid) > 4294967295 ||
      oid === '25368' ||
      !rawUrl
    ) {
      throw new Error('Unsafe PostgreSQL test configuration.');
    }

    const url = new URL(rawUrl);

    if (
      url.protocol !== 'postgresql:' ||
      url.hostname !== 'localhost' ||
      url.port !== '5432' ||
      url.pathname !== '/' + name ||
      url.searchParams.get('schema') !== 'public'
    ) {
      throw new Error('Unsafe PostgreSQL test database URL.');
    }

    prisma = new PrismaService();

    await prisma.$connect();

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
      database: name,
      schema: 'public',
      oid,
    }]);

    const counts = await Promise.all([
      prisma.user.count(),
      prisma.authSession.count(),
      prisma.authToken.count(),
      prisma.authIdentity.count(),
      prisma.authRefreshTokenHistory.count(),
    ]);

    expect(counts).toEqual([0, 0, 0, 0, 0]);

    const config = parseAuthConfig({
      NODE_ENV: 'test',
      FRONTEND_URL: 'http://localhost:4200',
      AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
      AUTH_COOKIE_SECURE: 'false',
      AUTH_REFRESH_TOKEN_TTL_SECONDS: '2592000',
      AUTH_EMAIL_VERIFICATION_TTL_SECONDS: '86400',
    });

    // Rate limiting has its own integration suite.
    // This suite isolates actual database behavior.
    const limiter = {
      assertAllowed: async () => undefined,
    } as unknown as AccountEmailRateLimitService;

    issuance = new EmailVerificationIssuanceService(
      prisma,
      tokens,
      config,
    );

    consumption = new EmailVerificationConsumptionService(
      prisma,
      tokens,
      limiter,
    );

    verified = true;

    console.log('PASS: Empty isolated database verified.');
  }, 20000);

  afterAll(async () => {
    verified = false;

    if (prisma) {
      await prisma.$disconnect();
    }
  });

  async function createAccount() {
    const suffix = randomBytes(7).toString('hex');
    const username = 'evt_' + suffix;

    return database().user.create({
      data: {
        id: randomUUID(),
        fullName: 'Synthetic Email Verification Test',
        username,
        usernameNormalized: username,
        email: username + '@example.invalid',
        emailVerifiedAt: null,
      },
    });
  }

  async function issue(userId: string) {
    const result = await issuance.issue(userId);

    if (result.kind !== 'ISSUED') {
      throw new Error('Expected token issuance.');
    }

    return result;
  }

  async function tokenRows(userId: string) {
    return database().authToken.findMany({
      where: { userId },
      orderBy: { id: 'asc' },
    });
  }

  it('persists only a purpose-separated token hash', async () => {
    const account = await createAccount();
    const issued = await issue(account.id);

    const rows = await tokenRows(account.id);

    expect(rows).toHaveLength(1);
    expect(rows[0].purpose).toBe(purpose);
    expect(rows[0].usedAt).toBeNull();

    expect(rows[0].tokenHash).toBe(
      tokens.hashPresentedToken(purpose, issued.token),
    );

    expect(rows[0].tokenHash).toMatch(/^[0-9a-f]{64}$/);

    expect(JSON.stringify(rows))
      .not.toContain(issued.token);

    expect(
      rows[0].expiresAt.getTime() -
      rows[0].createdAt.getTime(),
    ).toBe(86400000);

    expect(issued.expiresAt)
      .toBe(rows[0].expiresAt.toISOString());
  });

  it('enforces the resend cooldown without changing tokens', async () => {
    const account = await createAccount();

    await issue(account.id);

    const before = await tokenRows(account.id);

    expect(await issuance.issue(account.id))
      .toEqual({ kind: 'COOLDOWN' });

    expect(await tokenRows(account.id)).toEqual(before);
  });

  it('replaces an older token and rejects its subsequent use', async () => {
    const account = await createAccount();

    const first = await issue(account.id);

    await database().authToken.updateMany({
      where: { userId: account.id, purpose },
      data: {
        createdAt: new Date(Date.now() - 61000),
      },
    });

    const second = await issue(account.id);

    const rows = await tokenRows(account.id);

    expect(rows).toHaveLength(2);

    const old = rows.find(row =>
      row.tokenHash ===
      tokens.hashPresentedToken(purpose, first.token),
    );

    const current = rows.find(row =>
      row.tokenHash ===
      tokens.hashPresentedToken(purpose, second.token),
    );

    expect(old?.usedAt).toBeInstanceOf(Date);
    expect(current?.usedAt).toBeNull();

    await expect(consumption.consume(first.token))
      .rejects.toMatchObject({ status: 400 });

    expect(await consumption.consume(second.token))
      .toEqual({ verified: true });
  });

  it('verifies an account once and rejects replay', async () => {
    const account = await createAccount();
    const issued = await issue(account.id);

    expect(await consumption.consume(issued.token))
      .toEqual({ verified: true });

    const updated = await database().user.findUniqueOrThrow({
      where: { id: account.id },
    });

    const rows = await tokenRows(account.id);

    expect(updated.emailVerifiedAt).toBeInstanceOf(Date);
    expect(rows[0].usedAt).toEqual(updated.emailVerifiedAt);

    await expect(consumption.consume(issued.token))
      .rejects.toMatchObject({ status: 400 });

    expect(await issuance.issue(account.id))
      .toEqual({ kind: 'NOT_ELIGIBLE' });

    expect(await tokenRows(account.id)).toEqual(rows);
  });

  it('rejects an expired token without modifying the account', async () => {
    const account = await createAccount();
    const issued = await issue(account.id);

    await database().authToken.updateMany({
      where: { userId: account.id, purpose },
      data: {
        createdAt: new Date(Date.now() - 86401000),
        expiresAt: new Date(Date.now() - 1000),
      },
    });

    const before = await tokenRows(account.id);

    await expect(consumption.consume(issued.token))
      .rejects.toMatchObject({ status: 400 });

    expect(await database().user.findUniqueOrThrow({
      where: { id: account.id },
    })).toEqual(account);

    expect(await tokenRows(account.id)).toEqual(before);
  });

  it('preserves unrelated accounts, reset tokens and sessions', async () => {
    const account = await createAccount();
    const unrelated = await createAccount();

    const issued = await issue(account.id);
    await issue(unrelated.id);

    const reset = tokens.generate('PASSWORD_RESET');

    const resetRow = await database().authToken.create({
      data: {
        userId: account.id,
        purpose: 'PASSWORD_RESET',
        tokenHash: reset.tokenHash,
        expiresAt: new Date(Date.now() + 900000),
      },
    });

    const session = await database().authSession.create({
      data: {
        userId: account.id,
        refreshTokenHash: randomBytes(32).toString('hex'),
        expiresAt: new Date(Date.now() + 2592000000),
      },
    });

    const unrelatedTokens = await tokenRows(unrelated.id);

    await expect(consumption.consume(reset.token))
      .rejects.toMatchObject({ status: 400 });

    expect(await consumption.consume(issued.token))
      .toEqual({ verified: true });

    expect(await database().authToken.findUniqueOrThrow({
      where: { id: resetRow.id },
    })).toEqual(resetRow);

    expect(await database().authSession.findUniqueOrThrow({
      where: { id: session.id },
    })).toEqual(session);

    expect(await database().user.findUniqueOrThrow({
      where: { id: unrelated.id },
    })).toEqual(unrelated);

    expect(await tokenRows(unrelated.id))
      .toEqual(unrelatedTokens);
  });

  it('permits only one concurrent token issuance', async () => {
    const account = await createAccount();

    const results = await Promise.all([
      issuance.issue(account.id),
      issuance.issue(account.id),
    ]);

    expect(results.map(result => result.kind).sort())
      .toEqual(['COOLDOWN', 'ISSUED']);

    expect(await tokenRows(account.id)).toHaveLength(1);
  });

  it('permits only one concurrent token consumption', async () => {
    const account = await createAccount();
    const issued = await issue(account.id);

    const results = await Promise.allSettled([
      consumption.consume(issued.token),
      consumption.consume(issued.token),
    ]);

    const fulfilled = results.filter(
      result => result.status === 'fulfilled',
    );

    const rejected = results.filter(
      result => result.status === 'rejected',
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    expect(fulfilled[0]).toMatchObject({
      status: 'fulfilled',
      value: { verified: true },
    });

    expect(rejected[0]).toMatchObject({
      status: 'rejected',
      reason: { status: 400 },
    });

    const updated = await database().user.findUniqueOrThrow({
      where: { id: account.id },
    });

    const rows = await tokenRows(account.id);

    expect(rows).toHaveLength(1);
    expect(updated.emailVerifiedAt).toBeInstanceOf(Date);
    expect(rows[0].usedAt).toEqual(updated.emailVerifiedAt);
  });

  it('rejects an unknown token without creating database records', async () => {
    const db = database();

    const before = await Promise.all([
      db.user.count(),
      db.authToken.count(),
      db.authSession.count(),
    ]);

    const unknown = tokens.generate(purpose);

    await expect(consumption.consume(unknown.token))
      .rejects.toMatchObject({ status: 400 });

    expect(await Promise.all([
      db.user.count(),
      db.authToken.count(),
      db.authSession.count(),
    ])).toEqual(before);
  });

  it('rolls back previous-token invalidation when insertion fails', async () => {
    const db = database();
    const account = await createAccount();

    await issue(account.id);

    await db.authToken.updateMany({
      where: { userId: account.id, purpose },
      data: {
        createdAt: new Date(Date.now() - 61000),
      },
    });

    const before = await tokenRows(account.id);

    const collision = new OneTimeTokenService();

    const generated = tokens.generate(purpose);

    const other = await createAccount();

    await db.authToken.create({
      data: {
        userId: other.id,
        purpose,
        tokenHash: generated.tokenHash,
        expiresAt: new Date(Date.now() + 86400000),
      },
    });

    const otherBefore = await tokenRows(other.id);

    collision.generate = () => generated;

    const config = parseAuthConfig({
      NODE_ENV: 'test',
      FRONTEND_URL: 'http://localhost:4200',
      AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
      AUTH_COOKIE_SECURE: 'false',
      AUTH_EMAIL_VERIFICATION_TTL_SECONDS: '86400',
    });

    const failing = new EmailVerificationIssuanceService(
      db,
      collision,
      config,
    );

    await expect(failing.issue(account.id))
      .rejects.toMatchObject({ status: 503 });

    expect(await tokenRows(account.id)).toEqual(before);

    expect(await tokenRows(other.id)).toEqual(otherBefore);

    expect((await tokenRows(account.id))[0].usedAt)
      .toBeNull();

    expect((await issue(account.id)).kind)
      .toBe('ISSUED');
  });

  it('rolls back token consumption when the account update fails', async () => {
    const db = database();
    const account = await createAccount();
    const issued = await issue(account.id);

    const before = await tokenRows(account.id);

    const suffix = randomBytes(8).toString('hex');

    const functionName = 'evt_fail_' + suffix;
    const triggerName = 'evt_trigger_' + suffix;

    // Names and account ID are generated internally.
    expect(functionName).toMatch(/^evt_fail_[0-9a-f]{16}$/);
    expect(triggerName).toMatch(/^evt_trigger_[0-9a-f]{16}$/);
    expect(account.id).toMatch(/^[0-9a-f-]{36}$/);

    await db.$executeRawUnsafe(
      'CREATE FUNCTION "' + functionName + '"() ' +
      'RETURNS trigger LANGUAGE plpgsql AS $$ ' +
      'BEGIN IF NEW.id = ' +
      "'" + account.id + "'::uuid " +
      'THEN RAISE EXCEPTION ' +
      "'Synthetic verification rollback test'; " +
      'END IF; RETURN NEW; END; $$',
    );

    try {
      await db.$executeRawUnsafe(
        'CREATE TRIGGER "' + triggerName + '" ' +
        'BEFORE UPDATE OF "emailVerifiedAt" ON "User" ' +
        'FOR EACH ROW EXECUTE FUNCTION "' +
        functionName + '"()',
      );

      try {
        await expect(consumption.consume(issued.token))
          .rejects.toMatchObject({ status: 503 });

        expect(await tokenRows(account.id))
          .toEqual(before);

        expect(await db.user.findUniqueOrThrow({
          where: { id: account.id },
        })).toEqual(account);
      } finally {
        await db.$executeRawUnsafe(
          'DROP TRIGGER IF EXISTS "' +
          triggerName + '" ON "User"',
        );
      }
    } finally {
      await db.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS "' +
        functionName + '"()',
      );
    }

    expect(await consumption.consume(issued.token))
      .toEqual({ verified: true });
  }, 20000);

  async function withLockedAccount(
    userId: string,
    operation: () => Promise<void>,
  ) {
    const db = database();

    let release!: () => void;
    let acquired!: () => void;

    const released = new Promise<void>(resolve => {
      release = resolve;
    });

    const ready = new Promise<void>(resolve => {
      acquired = resolve;
    });

    const holder = db.$transaction(async tx => {
      await tx.$queryRaw`
        SELECT id FROM "User"
        WHERE id = ${userId}::uuid
        FOR UPDATE
      `;

      acquired();

      await released;
    }, {
      maxWait: 5000,
      timeout: 15000,
    });

    try {
      await Promise.race([
        ready,
        holder.then(() => {
          throw new Error('Lock holder ended prematurely.');
        }),
      ]);

      await operation();
    } finally {
      release();
      await holder;
    }
  }

  it('recovers from an issuance row-lock timeout', async () => {
    const account = await createAccount();

    await withLockedAccount(account.id, async () => {
      const started = Date.now();

      await expect(issuance.issue(account.id))
        .rejects.toMatchObject({ status: 503 });

      expect(Date.now() - started)
        .toBeGreaterThanOrEqual(2500);

      expect(await tokenRows(account.id)).toEqual([]);
    });

    expect((await issue(account.id)).kind)
      .toBe('ISSUED');
  }, 20000);

  it('recovers from a consumption row-lock timeout', async () => {
    const account = await createAccount();
    const issued = await issue(account.id);

    const before = await tokenRows(account.id);

    await withLockedAccount(account.id, async () => {
      const started = Date.now();

      await expect(consumption.consume(issued.token))
        .rejects.toMatchObject({ status: 503 });

      expect(Date.now() - started)
        .toBeGreaterThanOrEqual(2500);

      expect(await tokenRows(account.id))
        .toEqual(before);

      expect(await database().user.findUniqueOrThrow({
        where: { id: account.id },
      })).toEqual(account);
    });

    expect(await consumption.consume(issued.token))
      .toEqual({ verified: true });
  }, 20000);
});
