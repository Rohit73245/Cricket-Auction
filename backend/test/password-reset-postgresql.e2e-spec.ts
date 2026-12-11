import { randomBytes, randomUUID } from 'node:crypto';

import {
  PasswordHashService,
} from '../src/auth/password/password-hash.service.js';

import {
  PasswordOperationQueueService,
} from '../src/auth/password/password-operation-queue.service.js';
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
  PasswordResetIssuanceService,
} from '../src/auth/token/password-reset-issuance.service.js';

import {
  PasswordResetConsumptionService,
} from '../src/auth/token/password-reset-consumption.service.js';

import {
  AccountEmailRateLimitService,
} from '../src/auth/rate-limit/account-email-rate-limit.service.js';

describe('Password reset - actual PostgreSQL', () => {
  let prisma: PrismaService | undefined;
  let verified = false;

  let issuance: PasswordResetIssuanceService;
  let consumption: PasswordResetConsumptionService;

  const tokens = new OneTimeTokenService();

  const purpose = 'PASSWORD_RESET' as const;

  const oldPassword = 'Synthetic-old-password-2026!';
  const newPassword = 'Synthetic-new-password-2026!';

  const passwords = new PasswordHashService(
    new PasswordOperationQueueService(),
  );

  function consume(token: string) {
    return consumption.consume(
      token,
      newPassword,
      newPassword,
    );
  }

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
      AUTH_PASSWORD_RESET_TTL_SECONDS: '900',
    });

    // Rate limiting has its own integration suite.
    // This suite isolates actual database behavior.
    const limiter = {
      assertAllowed: async () => undefined,
    } as unknown as AccountEmailRateLimitService;

    issuance = new PasswordResetIssuanceService(
      prisma,
      tokens,
      config,
    );

    consumption = new PasswordResetConsumptionService(
      prisma,
      tokens,
      passwords,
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

  async function createAccount(passwordBacked = true) {
    const suffix = randomBytes(7).toString('hex');
    const username = 'prt_' + suffix;

    return database().user.create({
      data: {
        id: randomUUID(),
        fullName: 'Synthetic Password Reset Test',
        username,
        usernameNormalized: username,
        email: username + '@example.invalid',
        emailVerifiedAt: null,
        passwordHash: passwordBacked
          ? await passwords.hashPassword(oldPassword)
          : null,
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
    ).toBe(900000);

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

    await expect(consume(first.token))
      .rejects.toMatchObject({ status: 400 });

    expect(await consume(second.token))
      .toEqual({ reset: true });
  });

  it('replaces the password once and rejects token replay', async () => {
    const account = await createAccount();
    const issued = await issue(account.id);

    const result = await consume(issued.token);

    expect(result).toEqual({ reset: true });
    expect(Object.isFrozen(result)).toBe(true);

    const updated = await database().user.findUniqueOrThrow({
      where: { id: account.id },
    });

    expect(updated.passwordHash).not.toBe(account.passwordHash);
    expect(await passwords.verifyPassword(
      newPassword, updated.passwordHash,
    )).toBe(true);

    expect(await passwords.verifyPassword(
      oldPassword, updated.passwordHash,
    )).toBe(false);

    expect(updated.emailVerifiedAt).toBeNull();
    expect(updated.email).toBe(account.email);
    expect(updated.username).toBe(account.username);

    const rows = await tokenRows(account.id);

    expect(rows).toHaveLength(1);
    expect(rows[0].usedAt).toBeInstanceOf(Date);

    await expect(consume(issued.token))
      .rejects.toMatchObject({ status: 400 });

    expect(await tokenRows(account.id)).toEqual(rows);

    expect(await database().user.findUniqueOrThrow({
      where: { id: account.id },
    })).toEqual(updated);
  }, 20000);

  it('rejects an expired token without modifying the account', async () => {
    const account = await createAccount();
    const issued = await issue(account.id);

    await database().authToken.updateMany({
      where: { userId: account.id, purpose },
      data: {
        createdAt: new Date(Date.now() - 901000),
        expiresAt: new Date(Date.now() - 1000),
      },
    });

    const before = await tokenRows(account.id);

    await expect(consume(issued.token))
      .rejects.toMatchObject({ status: 400 });

    expect(await database().user.findUniqueOrThrow({
      where: { id: account.id },
    })).toEqual(account);

    expect(await tokenRows(account.id)).toEqual(before);
  });

  it('revokes all target sessions and preserves unrelated records', async () => {
    const db = database();
    const account = await createAccount();
    const unrelated = await createAccount();
    const issued = await issue(account.id);

    const unrelatedIssued = await issue(unrelated.id);

    const emailToken = tokens.generate('EMAIL_VERIFICATION');

    const emailRow = await db.authToken.create({
      data: {
        userId: account.id,
        purpose: 'EMAIL_VERIFICATION',
        tokenHash: emailToken.tokenHash,
        expiresAt: new Date(Date.now() + 86400000),
      },
    });

    const sibling = tokens.generate(purpose);

    const siblingRow = await db.authToken.create({
      data: {
        userId: account.id,
        purpose,
        tokenHash: sibling.tokenHash,
        expiresAt: new Date(Date.now() + 900000),
      },
    });

    async function createSession(
      userId: string,
      expiresAt: Date,
      revokedAt: Date | null = null,
    ) {
      return db.authSession.create({
        data: {
          userId,
          refreshTokenHash: randomBytes(32).toString('hex'),
          expiresAt,
          revokedAt,
        },
      });
    }

    const active = await createSession(
      account.id,
      new Date(Date.now() + 2592000000),
    );

    const second = await createSession(
      account.id,
      new Date(Date.now() + 2592000000),
    );

    const expired = await createSession(
      account.id,
      new Date(Date.now() - 1000),
    );

    const revoked = await createSession(
      account.id,
      new Date(Date.now() + 2592000000),
      new Date(Date.now() - 1000),
    );

    const unrelatedSession = await createSession(
      unrelated.id,
      new Date(Date.now() + 2592000000),
    );

    const history = await db.authRefreshTokenHistory.create({
      data: {
        sessionId: active.id,
        tokenHash: randomBytes(32).toString('hex'),
        consumedAt: new Date(),
      },
    });

    const unrelatedTokens = await tokenRows(unrelated.id);

    await expect(consume(emailToken.token))
      .rejects.toMatchObject({ status: 400 });

    expect(await consume(issued.token))
      .toEqual({ reset: true });

    for (const original of [active, second, expired]) {
      const updated = await db.authSession.findUniqueOrThrow({
        where: { id: original.id },
      });

      expect(updated.revokedAt).toBeInstanceOf(Date);
      expect(updated).toEqual({
        ...original,
        revokedAt: updated.revokedAt,
        updatedAt: updated.revokedAt,
      });
    }

    for (const original of [revoked, unrelatedSession]) {
      expect(await db.authSession.findUniqueOrThrow({
        where: { id: original.id },
      })).toEqual(original);
    }

    expect(await db.authRefreshTokenHistory.findUniqueOrThrow({
      where: { id: history.id },
    })).toEqual(history);

    expect(await db.authToken.findUniqueOrThrow({
      where: { id: emailRow.id },
    })).toEqual(emailRow);

    expect((await db.authToken.findUniqueOrThrow({
      where: { id: siblingRow.id },
    })).usedAt).toBeInstanceOf(Date);

    await expect(consume(sibling.token))
      .rejects.toMatchObject({ status: 400 });

    expect(await db.user.findUniqueOrThrow({
      where: { id: unrelated.id },
    })).toEqual(unrelated);

    expect(await tokenRows(unrelated.id))
      .toEqual(unrelatedTokens);

    expect(unrelatedIssued.kind).toBe('ISSUED');

    expect(await db.authSession.count({
      where: { userId: account.id },
    })).toBe(4);
  }, 20000);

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
      consume(issued.token),
      consume(issued.token),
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
      value: { reset: true },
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
    expect(updated.emailVerifiedAt).toBeNull();
    expect(rows[0].usedAt).toBeInstanceOf(Date);
    expect(await passwords.verifyPassword(
      newPassword, updated.passwordHash,
    )).toBe(true);
  });

  it('rejects an unknown token without creating database records', async () => {
    const db = database();

    const before = await Promise.all([
      db.user.count(),
      db.authToken.count(),
      db.authSession.count(),
    ]);

    const unknown = tokens.generate(purpose);

    await expect(consume(unknown.token))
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
        expiresAt: new Date(Date.now() + 900000),
      },
    });

    const otherBefore = await tokenRows(other.id);

    collision.generate = () => generated;

    const config = parseAuthConfig({
      NODE_ENV: 'test',
      FRONTEND_URL: 'http://localhost:4200',
      AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
      AUTH_COOKIE_SECURE: 'false',
      AUTH_PASSWORD_RESET_TTL_SECONDS: '900',
    });

    const failing = new PasswordResetIssuanceService(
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

    const functionName = 'prt_fail_' + suffix;
    const triggerName = 'prt_trigger_' + suffix;

    // Names and account ID are generated internally.
    expect(functionName).toMatch(/^prt_fail_[0-9a-f]{16}$/);
    expect(triggerName).toMatch(/^prt_trigger_[0-9a-f]{16}$/);
    expect(account.id).toMatch(/^[0-9a-f-]{36}$/);

    await db.$executeRawUnsafe(
      'CREATE FUNCTION "' + functionName + '"() ' +
      'RETURNS trigger LANGUAGE plpgsql AS $$ ' +
      'BEGIN IF NEW.id = ' +
      "'" + account.id + "'::uuid " +
      'THEN RAISE EXCEPTION ' +
      "'Synthetic password reset rollback test'; " +
      'END IF; RETURN NEW; END; $$',
    );

    try {
      await db.$executeRawUnsafe(
        'CREATE TRIGGER "' + triggerName + '" ' +
        'BEFORE UPDATE OF "passwordHash" ON "User" ' +
        'FOR EACH ROW EXECUTE FUNCTION "' +
        functionName + '"()',
      );

      try {
        await expect(consume(issued.token))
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

    expect(await consume(issued.token))
      .toEqual({ reset: true });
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

      await expect(consume(issued.token))
        .rejects.toMatchObject({ status: 503 });

      expect(Date.now() - started)
        .toBeGreaterThanOrEqual(2500);

      expect(await tokenRows(account.id))
        .toEqual(before);

      expect(await database().user.findUniqueOrThrow({
        where: { id: account.id },
      })).toEqual(account);
    });

    expect(await consume(issued.token))
      .toEqual({ reset: true });
  }, 20000);

  it('does not issue password reset tokens for passwordless accounts', async () => {
    const account = await createAccount(false);

    expect(await issuance.issue(account.id))
      .toEqual({ kind: 'NOT_ELIGIBLE' });

    expect(await tokenRows(account.id)).toEqual([]);

    expect(await issuance.issue(randomUUID()))
      .toEqual({ kind: 'NOT_ELIGIBLE' });
  });

  it('does not mutate credentials for mismatched passwords', async () => {
    const db = database();
    const account = await createAccount();
    const issued = await issue(account.id);
    const before = await tokenRows(account.id);

    await expect(consumption.consume(
      issued.token,
      newPassword,
      oldPassword,
    )).rejects.toMatchObject({ status: 400 });

    expect(await tokenRows(account.id)).toEqual(before);

    expect(await db.user.findUniqueOrThrow({
      where: { id: account.id },
    })).toEqual(account);
  });

  it('preserves the verification status of a verified account', async () => {
    const db = database();
    const account = await createAccount();

    const verifiedAt = new Date(Date.now() - 10000);

    await db.user.update({
      where: { id: account.id },
      data: { emailVerifiedAt: verifiedAt },
    });

    const issued = await issue(account.id);

    expect(await consume(issued.token))
      .toEqual({ reset: true });

    const updated = await db.user.findUniqueOrThrow({
      where: { id: account.id },
    });

    expect(updated.emailVerifiedAt).toEqual(verifiedAt);

    expect(await passwords.verifyPassword(
      newPassword, updated.passwordHash,
    )).toBe(true);
  });

  it('rolls back the password and tokens if session revocation fails', async () => {
    const db = database();
    const account = await createAccount();
    const issued = await issue(account.id);

    const sibling = tokens.generate(purpose);

    await db.authToken.create({
      data: {
        userId: account.id,
        purpose,
        tokenHash: sibling.tokenHash,
        expiresAt: new Date(Date.now() + 900000),
      },
    });

    const session = await db.authSession.create({
      data: {
        userId: account.id,
        refreshTokenHash: randomBytes(32).toString('hex'),
        expiresAt: new Date(Date.now() + 2592000000),
      },
    });

    const before = await tokenRows(account.id);

    const suffix = randomBytes(8).toString('hex');
    const fn = 'prt_session_fail_' + suffix;
    const trigger = 'prt_session_trigger_' + suffix;

    expect(fn).toMatch(/^prt_session_fail_[0-9a-f]{16}$/);
    expect(trigger).toMatch(/^prt_session_trigger_[0-9a-f]{16}$/);
    expect(account.id).toMatch(/^[0-9a-f-]{36}$/);

    await db.$executeRawUnsafe(
      'CREATE FUNCTION "' + fn + '"() ' +
      'RETURNS trigger LANGUAGE plpgsql AS $$ ' +
      'BEGIN IF NEW."userId" = ' +
      "'" + account.id + "'::uuid " +
      "THEN RAISE EXCEPTION 'Synthetic session rollback test'; " +
      'END IF; RETURN NEW; END; $$',
    );

    try {
      await db.$executeRawUnsafe(
        'CREATE TRIGGER "' + trigger + '" ' +
        'BEFORE UPDATE OF "revokedAt" ON "AuthSession" ' +
        'FOR EACH ROW EXECUTE FUNCTION "' + fn + '"()',
      );

      try {
        await expect(consume(issued.token))
          .rejects.toMatchObject({ status: 503 });

        expect(await tokenRows(account.id)).toEqual(before);

        expect(await db.user.findUniqueOrThrow({
          where: { id: account.id },
        })).toEqual(account);

        expect(await db.authSession.findUniqueOrThrow({
          where: { id: session.id },
        })).toEqual(session);
      } finally {
        await db.$executeRawUnsafe(
          'DROP TRIGGER IF EXISTS "' + trigger +
          '" ON "AuthSession"',
        );
      }
    } finally {
      await db.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS "' + fn + '"()',
      );
    }

    expect(await consume(issued.token))
      .toEqual({ reset: true });

    expect((await db.authSession.findUniqueOrThrow({
      where: { id: session.id },
    })).revokedAt).toBeInstanceOf(Date);
  }, 20000);

});
