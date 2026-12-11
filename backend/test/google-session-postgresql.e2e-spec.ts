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
    expectedOid === '50168' ||
    expectedOid === '50568' ||
    expectedOid === '50970' ||
    expectedOid === '51364' ||
    expectedOid === '51760' ||
    expectedOid === '52158' ||
    expectedOid === '52568' ||
    expectedOid === '52978' ||
    expectedOid === '53390' ||
    expectedOid === '53802' ||
    expectedOid === '54214' ||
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

describe('Actual PostgreSQL Google session creation', () => {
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

    const migrations = await prisma.$queryRaw<
      Array<{ count: bigint }>
    >`
      SELECT count(*) AS count
      FROM "_prisma_migrations"
      WHERE finished_at IS NOT NULL
        AND rolled_back_at IS NULL
    `;

    expect(migrations).toEqual([{ count: 31n }]);

    expect(await prisma.authGoogleChallenge.count()).toBe(0);
    expect(await prisma.authGoogleEnrollment.count()).toBe(0);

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


  async function googleAccount(verified = true) {
    requireVerifiedDatabase();

    const suffix = randomUUID().replace(/-/g, '');
    const username = 'g' + suffix.slice(0, 18);
    const subject = 'google-' + suffix;

    const user = await prisma.user.create({
      data: {
        fullName: 'Synthetic Google Account',
        username,
        usernameNormalized: username,
        email: suffix + '@example.com',
        passwordHash: null,
        emailVerifiedAt: verified ? new Date() : null,
      },
    });

    const identity = await prisma.authIdentity.create({
      data: {
        userId: user.id,
        provider: 'GOOGLE',
        providerUserId: subject,
      },
    });

    return {
      userId: user.id,
      subject,
      identityId: identity.id,
    };
  }

  async function googleSession(
    account: Awaited<ReturnType<typeof googleAccount>>,
  ) {
    requireVerifiedDatabase();

    return sessions.createForVerifiedGoogle(
      account.userId,
      account.subject,
    );
  }

  async function expectRejected(
    operation: () => Promise<unknown>,
    status: number,
  ) {
    const before = await prisma.authSession.count();

    await expect(operation()).rejects.toMatchObject({
      status,
    });

    expect(await prisma.authSession.count()).toBe(before);
  }

  it('creates a committed Google session', async () => {
    const account = await googleAccount();
    const before = await prisma.authSession.count();

    const credentials = await googleSession(account);
    const stored = await findStoredSession(credentials);

    expect(credentials.userId).toBe(account.userId);
    expect(stored.userId).toBe(account.userId);
    expect(stored.id).toBe(credentials.sessionId);
    expect(await prisma.authSession.count()).toBe(before + 1);
    expect(Object.isFrozen(credentials)).toBe(true);
  });

  it('stores only the canonical refresh token hash', async () => {
    const account = await googleAccount();
    const credentials = await googleSession(account);
    const stored = await findStoredSession(credentials);

    expect(isCanonicalRefreshToken(credentials.refreshToken))
      .toBe(true);

    expect(isCanonicalRefreshTokenHash(stored.refreshTokenHash))
      .toBe(true);

    expect(stored.refreshTokenHash).toBe(
      refreshTokens.hashPresentedToken(credentials.refreshToken),
    );

    expect(stored.refreshTokenHash)
      .not.toBe(credentials.refreshToken);

    expect(JSON.stringify(stored))
      .not.toContain(credentials.refreshToken);
  });

  it('preserves the fixed thirty-day absolute expiry', async () => {
    const account = await googleAccount();
    const credentials = await googleSession(account);
    const stored = await findStoredSession(credentials);

    expect(
      stored.expiresAt.getTime() - stored.createdAt.getTime(),
    ).toBe(thirtyDaysMs);

    expect(stored.createdAt.toISOString())
      .toBe(credentials.createdAt);

    expect(stored.expiresAt.toISOString())
      .toBe(credentials.expiresAt);

    expect(stored.lastUsedAt.getTime())
      .toBe(stored.createdAt.getTime());

    expect(stored.revokedAt).toBeNull();
  });

  it('rejects an unknown Google subject', async () => {
    const account = await googleAccount();

    await expectRejected(
      () => sessions.createForVerifiedGoogle(
        account.userId,
        'unknown-' + randomUUID(),
      ),
      401,
    );
  });

  it('rejects an unknown user', async () => {
    const account = await googleAccount();

    await expectRejected(
      () => sessions.createForVerifiedGoogle(
        randomUUID(),
        account.subject,
      ),
      401,
    );
  });

  it('rejects a subject belonging to another user', async () => {
    const first = await googleAccount();
    const second = await googleAccount();

    await expectRejected(
      () => sessions.createForVerifiedGoogle(
        first.userId,
        second.subject,
      ),
      401,
    );
  });

  it('rejects a removed Google identity', async () => {
    const account = await googleAccount();

    await prisma.authIdentity.delete({
      where: { id: account.identityId },
    });

    await expectRejected(
      () => googleSession(account),
      401,
    );
  });

  it('rejects a stale subject after identity replacement', async () => {
    const account = await googleAccount();

    const replacement = 'replacement-' + randomUUID();

    await prisma.authIdentity.update({
      where: { id: account.identityId },
      data: { providerUserId: replacement },
    });

    await expectRejected(
      () => googleSession(account),
      401,
    );

    const credentials = await sessions.createForVerifiedGoogle(
      account.userId,
      replacement,
    );

    expect(credentials.userId).toBe(account.userId);
  });

  it('does not use email as the Google identity', async () => {
    const account = await googleAccount();

    const user = await prisma.user.findUniqueOrThrow({
      where: { id: account.userId },
    });

    await expectRejected(
      () => sessions.createForVerifiedGoogle(
        account.userId,
        user.email,
      ),
      401,
    );
  });

  it('preserves local email verification requirements', async () => {
    const account = await googleAccount(false);

    const credentials = await googleSession(account);

    expect(credentials.userId).toBe(account.userId);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: account.userId },
    });

    expect(stored.emailVerifiedAt).toBeNull();
    expect(stored.passwordHash).toBeNull();
  });

  it('creates independent concurrent Google sessions', async () => {
    const account = await googleAccount();
    const before = await prisma.authSession.count();

    const results = await Promise.all(
      Array.from(
        { length: 5 },
        () => googleSession(account),
      ),
    );

    expect(new Set(results.map(r => r.sessionId)).size).toBe(5);
    expect(new Set(results.map(r => r.refreshToken)).size).toBe(5);

    expect(await prisma.authSession.count()).toBe(before + 5);

    for (const credentials of results) {
      const stored = await findStoredSession(credentials);
      expect(stored.userId).toBe(account.userId);
      expect(stored.refreshTokenHash).toBe(
        refreshTokens.hashPresentedToken(credentials.refreshToken),
      );
    }
  }, 20000);

  it('preserves verified password session creation', async () => {
    const { account, credentials } = await createSession();

    expect(credentials.userId).toBe(account.userId);

    const stored = await findStoredSession(credentials);

    expect(stored.userId).toBe(account.userId);
    expect(stored.revokedAt).toBeNull();
  });

  it('does not authorize a password-only account through Google', async () => {
    const account = await createVerifiedAccount();

    await expectRejected(
      () => sessions.createForVerifiedGoogle(
        account.userId,
        'unlinked-' + randomUUID(),
      ),
      401,
    );
  });

  it('does not create identities or alter account details during login', async () => {
    const account = await googleAccount();

    const before = await prisma.user.findUniqueOrThrow({
      where: { id: account.userId },
    });

    const identityCount = await prisma.authIdentity.count();
    const tokenCount = await prisma.authToken.count();

    await googleSession(account);

    expect(
      await prisma.user.findUniqueOrThrow({
        where: { id: account.userId },
      }),
    ).toEqual(before);

    expect(await prisma.authIdentity.count()).toBe(identityCount);
    expect(await prisma.authToken.count()).toBe(tokenCount);
  });

  async function withGoogleIdentityLock(
    identityId: string,
    operation: () => Promise<void>,
    removeIdentity = false,
  ) {
    requireVerifiedDatabase();

    let ready!: () => void;
    let release!: () => void;

    const acquired = new Promise<void>(resolve => {
      ready = resolve;
    });

    const released = new Promise<void>(resolve => {
      release = resolve;
    });

    const holder = prisma.$transaction(
      async tx => {
        await tx.$queryRaw`
          SELECT "id"
          FROM "AuthIdentity"
          WHERE "id" = ${identityId}::uuid
          FOR UPDATE
        `;

        if (removeIdentity) {
          await tx.authIdentity.delete({
            where: { id: identityId },
          });
        }

        ready();
        await released;
      },
      {
        maxWait: 5000,
        timeout: 15000,
      },
    );

    try {
      await Promise.race([
        acquired,
        holder.then(() => {
          throw new Error('Lock holder ended unexpectedly.');
        }),
      ]);

      await operation();
    } finally {
      release();
      await holder;
    }
  }

  it('recovers from a Google identity row-lock timeout', async () => {
    const account = await googleAccount();

    await withGoogleIdentityLock(
      account.identityId,
      async () => {
        const started = performance.now();

        await expectRejected(
          () => googleSession(account),
          503,
        );

        const elapsed = performance.now() - started;

        expect(elapsed).toBeGreaterThanOrEqual(2500);
        expect(elapsed).toBeLessThan(8000);
      },
    );

    const credentials = await googleSession(account);

    expect(credentials.userId).toBe(account.userId);
  }, 20000);

  it('rejects an identity removed by a concurrent transaction', async () => {
    const account = await googleAccount();
    const before = await prisma.authSession.count();

    let pending: Promise<unknown> | undefined;

    await withGoogleIdentityLock(
      account.identityId,
      async () => {
        pending = googleSession(account).then(
          value => ({ success: true, value }),
          error => ({ success: false, error }),
        );

        await new Promise(resolve => setTimeout(resolve, 300));
      },
      true,
    );

    expect(pending).toBeDefined();

    expect(await pending).toMatchObject({
      success: false,
      error: { status: 401 },
    });

    expect(await prisma.authSession.count()).toBe(before);

    expect(await prisma.authIdentity.findUnique({
      where: { id: account.identityId },
    })).toBeNull();
  }, 20000);

  it('does not persist a session when the database insert fails', async () => {
    requireVerifiedDatabase();

    const account = await googleAccount();
    const before = await prisma.authSession.count();

    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION google_session_test_reject_insert()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$
      BEGIN
        RAISE EXCEPTION 'Synthetic session insert failure';
      END;
      $$
    `);

    try {
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER google_session_test_reject_insert
        BEFORE INSERT ON "AuthSession"
        FOR EACH ROW
        EXECUTE FUNCTION google_session_test_reject_insert()
      `);

      try {
        await expectRejected(
          () => googleSession(account),
          503,
        );

        expect(await prisma.authSession.count()).toBe(before);
      } finally {
        await prisma.$executeRawUnsafe(`
          DROP TRIGGER google_session_test_reject_insert
          ON "AuthSession"
        `);
      }
    } finally {
      await prisma.$executeRawUnsafe(`
        DROP FUNCTION google_session_test_reject_insert()
      `);
    }

    const credentials = await googleSession(account);

    expect(credentials.userId).toBe(account.userId);
    expect(await prisma.authSession.count()).toBe(before + 1);
  }, 20000);

  it('preserves existing sessions when Google authentication fails', async () => {
    const account = await googleAccount();
    const credentials = await googleSession(account);
    const before = await findStoredSession(credentials);

    await expectRejected(
      () => sessions.createForVerifiedGoogle(
        account.userId,
        'invalid-' + randomUUID(),
      ),
      401,
    );

    expect(await findStoredSession(credentials)).toEqual(before);
  });


  async function withControlledGoogleToken(
    generated: ReturnType<typeof refreshTokens.generate>,
    operation: () => Promise<void>,
  ) {
    requireVerifiedDatabase();

    const { vi } = await import('vitest');

    const spy = vi.spyOn(refreshTokens, 'generate')
      .mockReturnValue(generated);

    try {
      await operation();
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  }

  it('rejects a Google collision with a current refresh-token hash', async () => {
    const owner = await googleAccount();
    const other = await googleAccount();

    const generated = refreshTokens.generate();

    await withControlledGoogleToken(generated, async () => {
      const credentials = await googleSession(owner);
      const stored = await findStoredSession(credentials);

      expect(stored.refreshTokenHash).toBe(generated.tokenHash);

      await expectRejected(
        () => googleSession(other),
        503,
      );

      expect(await findStoredSession(credentials)).toEqual(stored);

      expect(await prisma.authSession.count({
        where: { userId: other.userId },
      })).toBe(0);

      expect(await prisma.authSession.count({
        where: { refreshTokenHash: generated.tokenHash },
      })).toBe(1);
    });
  }, 15000);

  it('rejects a Google collision with a historical refresh-token hash', async () => {
    const owner = await googleAccount();
    const other = await googleAccount();

    const credentials = await googleSession(owner);
    const stored = await findStoredSession(credentials);

    const generated = refreshTokens.generate();

    const {
      configureSessionTransaction,
      lockRefreshTokenHash,
      isRefreshTokenHashAvailable,
      SESSION_TRANSACTION_OPTIONS,
    } = await import(
      '../src/auth/session/session-transaction.policy.js'
    );

    const history = await prisma.$transaction(async tx => {
      await configureSessionTransaction(tx);
      await lockRefreshTokenHash(tx, generated.tokenHash);

      expect(await isRefreshTokenHashAvailable(
        tx,
        generated.tokenHash,
      )).toBe(true);

      return tx.authRefreshTokenHistory.create({
        data: {
          sessionId: credentials.sessionId,
          tokenHash: generated.tokenHash,
          consumedAt: new Date(),
        },
      });
    }, SESSION_TRANSACTION_OPTIONS);

    await withControlledGoogleToken(generated, async () => {
      await expectRejected(
        () => googleSession(other),
        503,
      );
    });

    expect(await prisma.authSession.count({
      where: { refreshTokenHash: generated.tokenHash },
    })).toBe(0);

    expect(await prisma.authSession.count({
      where: { userId: other.userId },
    })).toBe(0);

    expect(await prisma.authRefreshTokenHistory.findUniqueOrThrow({
      where: { id: history.id },
    })).toEqual(history);

    expect(await findStoredSession(credentials)).toEqual(stored);
  }, 15000);

  it('allows only one concurrent Google allocation of an identical hash', async () => {
    const first = await googleAccount();
    const second = await googleAccount();

    const generated = refreshTokens.generate();
    const before = await prisma.authSession.count();

    await withControlledGoogleToken(generated, async () => {
      const results = await Promise.allSettled([
        googleSession(first),
        googleSession(second),
      ]);

      const successful = results.filter(
        result => result.status === 'fulfilled',
      );

      const rejected = results.filter(
        result => result.status === 'rejected',
      );

      expect(successful).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      expect(rejected[0].reason).toMatchObject({
        status: 503,
      });

      const credentials = successful[0].value;
      const stored = await findStoredSession(credentials);

      expect(stored.refreshTokenHash).toBe(generated.tokenHash);
      expect(credentials.refreshToken).toBe(generated.token);

      expect([
        first.userId,
        second.userId,
      ]).toContain(stored.userId);

      expect(await prisma.authSession.count({
        where: { refreshTokenHash: generated.tokenHash },
      })).toBe(1);

      expect(await prisma.authSession.count()).toBe(before + 1);
    });
  }, 20000);

});
