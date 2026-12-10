import 'reflect-metadata';

import { Test, type TestingModule } from '@nestjs/testing';
import { randomBytes } from 'node:crypto';

import { AUTH_CONFIG } from '../src/config/auth-config.module.js';
import { parseAuthConfig } from '../src/config/auth.config.js';

import { AccountModule } from '../src/auth/account/account.module.js';
import { AccountCreationService } from '../src/auth/account/account-creation.service.js';
import { PasswordHashService } from '../src/auth/password/password-hash.service.js';

import { SessionModule } from '../src/auth/session/session.module.js';
import { SessionCreationService } from '../src/auth/session/session-creation.service.js';

import { AccountLoginReservationService } from '../src/auth/rate-limit/account-login-reservation.service.js';
import { AccountLoginFailureService } from '../src/auth/rate-limit/account-login-failure.service.js';
import { AccountLoginReleaseService } from '../src/auth/rate-limit/account-login-release.service.js';


import { randomUUID } from 'node:crypto';

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { PrismaService } from '../src/prisma.service.js';

import {
  AccountLoginCleanupService,
  ACCOUNT_LOGIN_CLEANUP_BATCH_SIZE,
} from '../src/auth/rate-limit/account-login-cleanup.service.js';

import {
  createAccountLoginThrottleKey,
  getLoginReservationExpiry,
  getLoginFailureExpiry,
} from '../src/auth/rate-limit/account-login-rate-limit.policy.js';

import {
  readAccountLoginDatabaseTime,
} from '../src/auth/rate-limit/account-login-transaction.policy.js';

const expectedDatabase =
  process.env['LOGIN_TEST_DATABASE'];

const expectedOid =
  process.env['LOGIN_TEST_DATABASE_OID'];

const databaseUrl =
  process.env['DATABASE_URL'];

let prisma: PrismaService | undefined;

let cleanup: AccountLoginCleanupService;
let authModule: TestingModule | undefined;
let accounts: AccountCreationService;
let passwords: PasswordHashService;
let sessions: SessionCreationService;

let databaseVerified = false;

function validateConnectionConfiguration(): void {
  if (
    !expectedDatabase ||
    !/^cricket_login_test_[0-9a-f]{16}$/.test(expectedDatabase) ||
    !expectedOid ||
    !/^[1-9][0-9]*$/.test(expectedOid) ||
    !Number.isSafeInteger(Number(expectedOid)) ||
    Number(expectedOid) > 4294967295 ||
    expectedOid === '25368' ||
    !databaseUrl
  ) {
    throw new Error('Missing isolated login test configuration');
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
    throw new Error('Unsafe login test database connection');
  }
}

function db(): PrismaService {
  if (!databaseVerified || !prisma) {
    throw new Error('Isolated login database not verified');
  }

  return prisma;
}

async function databaseTime(): Promise<Date> {
  return db().$transaction(
    tx => readAccountLoginDatabaseTime(tx),
  );
}

async function createParent(sequence = 0n) {
  const userId = randomUUID();
  const key = createAccountLoginThrottleKey(userId);

  await db().authLoginThrottle.create({
    data: { key, sequence },
  });

  return { userId, key };
}

type Parent = {
  userId: string;
  key: string;
};

async function createReservation(
  parent: Parent,
  ageMs = 0,
) {
  const now = await databaseTime();

  const createdAt = new Date(
    now.getTime() - ageMs,
  );

  return db().authLoginAttempt.create({
    data: {
      id: randomUUID(),
      throttleKey: parent.key,
      status: 'RESERVED',
      createdAt,
      expiresAt: getLoginReservationExpiry(createdAt),
      failedAt: null,
      failureSequence: null,
    },
  });
}

async function createFailedAttempt(
  parent: Parent,
  sequence: bigint,
  ageMs = 0,
) {
  const now = await databaseTime();

  const failedAt = new Date(
    now.getTime() - ageMs,
  );

  const createdAt = new Date(
    failedAt.getTime() - 1000,
  );

  return db().authLoginAttempt.create({
    data: {
      id: randomUUID(),
      throttleKey: parent.key,
      status: 'FAILED',
      createdAt,
      failedAt,
      failureSequence: sequence,
      expiresAt: getLoginFailureExpiry(failedAt),
    },
  });
}

async function snapshot(parent: Parent) {
  return {
    parent: await db().authLoginThrottle.findUniqueOrThrow({
      where: { key: parent.key },
    }),

    attempts: await db().authLoginAttempt.findMany({
      where: { throttleKey: parent.key },
      orderBy: { id: 'asc' },
    }),
  };
}

describe('Account login cleanup PostgreSQL', () => {
  beforeAll(async () => {
    validateConnectionConfiguration();

    const config = parseAuthConfig({
      NODE_ENV: 'test',
      FRONTEND_URL: 'http://localhost:4200',
      AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
      AUTH_COOKIE_SECURE: 'false',
      AUTH_REFRESH_TOKEN_TTL_SECONDS: '2592000',
    });

    authModule = await Test.createTestingModule({
      imports: [AccountModule, SessionModule],
    })
      .overrideProvider(AUTH_CONFIG)
      .useValue(config)
      .compile();

    prisma = authModule.get<PrismaService>(PrismaService);

    await authModule.init();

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
      database: expectedDatabase,
      schema: 'public',
      oid: expectedOid,
    }]);

    const counts = await Promise.all([
      prisma.user.count(),
      prisma.authSession.count(),
      prisma.authIdentity.count(),
      prisma.authToken.count(),
      prisma.authRefreshTokenHistory.count(),
      prisma.authLoginThrottle.count(),
      prisma.authLoginAttempt.count(),
    ]);

    expect(counts).toEqual([0, 0, 0, 0, 0, 0, 0]);

    cleanup = new AccountLoginCleanupService(prisma);

    accounts = authModule.get(AccountCreationService);
    passwords = authModule.get(PasswordHashService);
    sessions = authModule.get(SessionCreationService);

    databaseVerified = true;

    console.log(
      `PASS: Isolated database verified: ${expectedDatabase}|public|${expectedOid}`,
    );
  }, 15000);

  afterAll(async () => {
    databaseVerified = false;
    await authModule?.close();
  }, 15000);

  // Cleanup scans the entire attempt table. Each test therefore
  // starts with independent fixtures in the verified isolated DB.
  beforeEach(async () => {
    const client = db();

    await client.$transaction(async tx => {
      await tx.authLoginAttempt.deleteMany();
      await tx.authLoginThrottle.deleteMany();
    });
  });

  function expectedResult(
    discoveredCandidates: number,
    processedAccounts: number,
    deletedAttempts: number,
    skippedAccounts = 0,
    failedAccounts = 0,
  ) {
    return {
      discoveredCandidates,
      processedAccounts,
      skippedAccounts,
      failedAccounts,
      deletedAttempts,
    };
  }

  async function createExpiredBatch(
    parent: Parent,
    count: number,
    baseAgeMs = 120000,
  ) {
    const now = await databaseTime();

    const rows = Array.from({ length: count }, (_, index) => {
      const createdAt = new Date(
        now.getTime() - baseAgeMs - index * 1000,
      );

      return {
        id: randomUUID(),
        throttleKey: parent.key,
        status: 'RESERVED' as const,
        createdAt,
        expiresAt: getLoginReservationExpiry(createdAt),
        failedAt: null,
        failureSequence: null,
      };
    });

    const result = await db().authLoginAttempt.createMany({
      data: rows,
    });

    expect(result.count).toBe(count);

    return rows;
  }

  it('returns zero counts for an empty attempt table', async () => {
    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(0, 0, 0),
    );

    expect(await db().authLoginAttempt.count()).toBe(0);
    expect(await db().authLoginThrottle.count()).toBe(0);
  });

  it('deletes an expired reservation', async () => {
    const parent = await createParent();

    await createReservation(parent, 120000);

    const before = await snapshot(parent);

    expect(before.attempts).toHaveLength(1);

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(1, 1, 1),
    );

    expect(await snapshot(parent)).toEqual({
      parent: before.parent,
      attempts: [],
    });
  });

  it('deletes an expired recorded failure', async () => {
    const parent = await createParent(7n);

    await createFailedAttempt(parent, 7n, 960000);

    const before = await snapshot(parent);

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(1, 1, 1),
    );

    expect(await snapshot(parent)).toEqual({
      parent: before.parent,
      attempts: [],
    });
  });

  it('preserves an active reservation', async () => {
    const parent = await createParent();

    await createReservation(parent);

    const before = await snapshot(parent);

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(0, 0, 0),
    );

    expect(await snapshot(parent)).toEqual(before);
  });

  it('preserves an active recorded failure', async () => {
    const parent = await createParent(3n);

    await createFailedAttempt(parent, 3n);

    const before = await snapshot(parent);

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(0, 0, 0),
    );

    expect(await snapshot(parent)).toEqual(before);
  });

  it('deletes only expired attempts from a mixed account', async () => {
    const parent = await createParent(9n);

    const expiredReservation =
      await createReservation(parent, 120000);

    const expiredFailure =
      await createFailedAttempt(parent, 8n, 960000);

    await createReservation(parent);
    await createFailedAttempt(parent, 9n);

    const before = await snapshot(parent);

    const expiredIds = new Set([
      expiredReservation.id,
      expiredFailure.id,
    ]);

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(2, 1, 2),
    );

    expect(await snapshot(parent)).toEqual({
      parent: before.parent,
      attempts: before.attempts.filter(
        row => !expiredIds.has(row.id),
      ),
    });
  });

  it('processes expired attempts across independent accounts', async () => {
    const a = await createParent(4n);
    const b = await createParent(6n);
    const c = await createParent(2n);

    await createReservation(a, 120000);
    await createFailedAttempt(a, 4n, 960000);

    await createFailedAttempt(b, 6n, 960000);

    await createReservation(c);
    await createFailedAttempt(c, 2n);

    const beforeA = await snapshot(a);
    const beforeB = await snapshot(b);
    const beforeC = await snapshot(c);

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(3, 2, 3),
    );

    expect(await snapshot(a)).toEqual({
      parent: beforeA.parent,
      attempts: [],
    });

    expect(await snapshot(b)).toEqual({
      parent: beforeB.parent,
      attempts: [],
    });

    expect(await snapshot(c)).toEqual(beforeC);
  });

  it('preserves the parent failure sequence after all attempts expire', async () => {
    const parent = await createParent(12345n);

    await createFailedAttempt(parent, 12344n, 960000);
    await createFailedAttempt(parent, 12345n, 960000);

    const before = await snapshot(parent);

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(2, 1, 2),
    );

    const after = await snapshot(parent);

    expect(after.parent).toEqual(before.parent);
    expect(after.parent.sequence).toBe(12345n);
    expect(after.attempts).toEqual([]);
  });

  it('preserves a throttle parent without attempts', async () => {
    const parent = await createParent(987n);

    const before = await snapshot(parent);

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(0, 0, 0),
    );

    expect(await snapshot(parent)).toEqual(before);
  });

  it('limits each execution to 500 discovered candidates', async () => {
    expect(ACCOUNT_LOGIN_CLEANUP_BATCH_SIZE).toBe(500);

    const parent = await createParent(11n);

    await createExpiredBatch(parent, 501);

    const before = await snapshot(parent);

    expect(before.attempts).toHaveLength(501);

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(500, 1, 500),
    );

    expect(await db().authLoginAttempt.count()).toBe(1);

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(1, 1, 1),
    );

    expect(await snapshot(parent)).toEqual({
      parent: before.parent,
      attempts: [],
    });
  }, 15000);

  it('processes the oldest expired candidates first', async () => {
    const parent = await createParent();

    const rows = await createExpiredBatch(parent, 503);

    const expectedRemainingIds = rows
      .slice(0, 3)
      .map(row => row.id)
      .sort();

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(500, 1, 500),
    );

    const remaining = await db().authLoginAttempt.findMany({
      where: { throttleKey: parent.key },
      select: { id: true },
    });

    expect(
      remaining.map(row => row.id).sort(),
    ).toEqual(expectedRemainingIds);
  }, 15000);

  it('is idempotent after expired attempts are removed', async () => {
    const parent = await createParent(17n);

    await createReservation(parent, 120000);
    await createFailedAttempt(parent, 17n, 960000);

    const active = await createReservation(parent);

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(2, 1, 2),
    );

    const afterFirst = await snapshot(parent);

    expect(afterFirst.attempts.map(row => row.id)).toEqual([
      active.id,
    ]);

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(0, 0, 0),
    );

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(0, 0, 0),
    );

    expect(await snapshot(parent)).toEqual(afterFirst);
  });


  // Hold a real PostgreSQL parent row lock while cleanup
  // executes through a separate transaction.
  async function withLockedParent<T>(
    parent: Parent,
    action: () => Promise<T>,
  ): Promise<T> {
    let signalLocked!: () => void;
    let signalFailure!: (reason: unknown) => void;
    let releaseLock!: () => void;

    const locked = new Promise<void>((resolve, reject) => {
      signalLocked = resolve;
      signalFailure = reject;
    });

    const release = new Promise<void>(resolve => {
      releaseLock = resolve;
    });

    const holder = db().$transaction(
      async tx => {
        const rows = await tx.$queryRaw<
          Array<{ key: string }>
        >`
          SELECT "key"
          FROM "AuthLoginThrottle"
          WHERE "key" = ${parent.key}
          FOR UPDATE
        `;

        expect(rows).toEqual([{ key: parent.key }]);

        signalLocked();

        await release;
      },
      {
        maxWait: 5000,
        timeout: 15000,
      },
    );

    // Observe early transaction failures immediately.
    const observedHolder = holder.catch(error => {
      signalFailure(error);
      return { error };
    });

    try {
      await locked;

      return await action();
    } finally {
      releaseLock();

      const outcome = await observedHolder;

      if (outcome && 'error' in outcome) {
        throw outcome.error;
      }
    }
  }

  it('skips a parent locked by another PostgreSQL transaction', async () => {
    const parent = await createParent(4n);

    await createReservation(parent, 120000);
    await createFailedAttempt(parent, 4n, 960000);

    const before = await snapshot(parent);

    await withLockedParent(parent, async () => {
      expect(await cleanup.cleanupExpiredAttempts()).toEqual(
        expectedResult(2, 0, 0, 1),
      );

      expect(await snapshot(parent)).toEqual(before);
    });

    expect(await snapshot(parent)).toEqual(before);
  }, 25000);

  it('continues cleaning unlocked accounts while another parent is locked', async () => {
    const busy = await createParent(3n);
    const available = await createParent(5n);

    await createReservation(busy, 120000);
    await createFailedAttempt(busy, 3n, 960000);

    await createReservation(available, 120000);
    await createFailedAttempt(available, 5n, 960000);

    const busyBefore = await snapshot(busy);
    const availableBefore = await snapshot(available);

    await withLockedParent(busy, async () => {
      expect(await cleanup.cleanupExpiredAttempts()).toEqual(
        expectedResult(4, 1, 2, 1),
      );

      expect(await snapshot(busy)).toEqual(busyBefore);

      expect(await snapshot(available)).toEqual({
        parent: availableBefore.parent,
        attempts: [],
      });
    });

    expect(await snapshot(busy)).toEqual(busyBefore);
  }, 25000);

  it('cleans previously skipped attempts after the parent lock is released', async () => {
    const parent = await createParent(8n);

    await createReservation(parent, 120000);
    await createFailedAttempt(parent, 8n, 960000);

    const before = await snapshot(parent);

    await withLockedParent(parent, async () => {
      expect(await cleanup.cleanupExpiredAttempts()).toEqual(
        expectedResult(2, 0, 0, 1),
      );
    });

    expect(await snapshot(parent)).toEqual(before);

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(2, 1, 2),
    );

    expect(await snapshot(parent)).toEqual({
      parent: before.parent,
      attempts: [],
    });
  }, 25000);

  it('never double-counts deletions across concurrent cleanup executions', async () => {
    const a = await createParent(7n);
    const b = await createParent(9n);

    await createExpiredBatch(a, 20);
    await createExpiredBatch(b, 20);

    const activeA = await createReservation(a);
    const activeB = await createFailedAttempt(b, 9n);

    const beforeA = await snapshot(a);
    const beforeB = await snapshot(b);

    const secondCleanup = new AccountLoginCleanupService(db());

    const results = await Promise.all([
      cleanup.cleanupExpiredAttempts(),
      secondCleanup.cleanupExpiredAttempts(),
    ]);

    expect(
      results.reduce(
        (total, result) => total + result.deletedAttempts,
        0,
      ),
    ).toBe(40);

    for (const result of results) {
      expect(result.failedAccounts).toBe(0);
      expect(result.discoveredCandidates).toBeLessThanOrEqual(40);
      expect(result.deletedAttempts).toBeLessThanOrEqual(
        result.discoveredCandidates,
      );
    }

    expect(await snapshot(a)).toEqual({
      parent: beforeA.parent,
      attempts: beforeA.attempts.filter(
        row => row.id === activeA.id,
      ),
    });

    expect(await snapshot(b)).toEqual({
      parent: beforeB.parent,
      attempts: beforeB.attempts.filter(
        row => row.id === activeB.id,
      ),
    });

    expect(await db().authLoginAttempt.count()).toBe(2);

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(0, 0, 0),
    );
  }, 25000);


  // Intercept only the test instance, leaving production
  // source and actual PostgreSQL transactions unchanged.
  type CleanupInternals = {
    discoverCandidates(): Promise<
      Array<{ id: string; throttleKey: string }>
    >;
  };

  function interceptDiscovery(
    instance: AccountLoginCleanupService,
    action: () => Promise<void>,
  ) {
    const internal =
      instance as unknown as CleanupInternals;

    const original =
      internal.discoverCandidates.bind(instance);

    internal.discoverCandidates = async () => {
      const candidates = await original();

      await action();

      return candidates;
    };
  }

  it('defers attempts that expire after candidate discovery', async () => {
    const parent = await createParent();

    await createReservation(parent, 120000);

    const active = await createReservation(parent);

    const instance = new AccountLoginCleanupService(db());

    interceptDiscovery(instance, async () => {
      const now = await databaseTime();

      const createdAt = new Date(
        now.getTime() - 120000,
      );

      await db().authLoginAttempt.update({
        where: { id: active.id },
        data: {
          createdAt,
          expiresAt: getLoginReservationExpiry(createdAt),
        },
      });
    });

    expect(await instance.cleanupExpiredAttempts()).toEqual(
      expectedResult(1, 1, 1),
    );

    const remaining = await snapshot(parent);

    expect(remaining.attempts.map(row => row.id)).toEqual([
      active.id,
    ]);

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(1, 1, 1),
    );

    expect((await snapshot(parent)).attempts).toEqual([]);
  });

  it('revalidates expiry after discovery before deleting an attempt', async () => {
    const parent = await createParent(1n);

    const expired = await createReservation(parent, 120000);

    const instance = new AccountLoginCleanupService(db());

    interceptDiscovery(instance, async () => {
      const now = await databaseTime();

      await db().authLoginAttempt.update({
        where: { id: expired.id },
        data: {
          createdAt: now,
          expiresAt: getLoginReservationExpiry(now),
        },
      });
    });

    expect(await instance.cleanupExpiredAttempts()).toEqual(
      expectedResult(1, 1, 0),
    );

    const remaining = await snapshot(parent);

    expect(remaining.parent.sequence).toBe(1n);
    expect(remaining.attempts).toHaveLength(1);
    expect(remaining.attempts[0]?.id).toBe(expired.id);

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(0, 0, 0),
    );

    expect(await snapshot(parent)).toEqual(remaining);
  });

  async function createExcludedParent(key: string): Promise<Parent> {
    const parent = {
      userId: randomUUID(),
      key,
    };

    await db().authLoginThrottle.create({
      data: {
        key,
        sequence: 0n,
      },
    });

    return parent;
  }

  it('cleans valid expired attempts while preserving unsupported namespaces', async () => {
    const valid = await createParent();
    const expired = await createReservation(valid, 120000);
    const active = await createReservation(valid);

    const unsupported = await createExcludedParent(
      'unknown:' + 'a'.repeat(64),
    );

    await createReservation(unsupported, 180000);
    await createReservation(unsupported);

    const beforeUnsupported = await snapshot(unsupported);
    const beforeValid = await snapshot(valid);

    const result = await cleanup.cleanupExpiredAttempts();

    expect(result).toEqual({
      discoveredCandidates: 1,
      processedAccounts: 1,
      skippedAccounts: 0,
      failedAccounts: 0,
      deletedAttempts: 1,
    });

    expect(await snapshot(unsupported)).toEqual(beforeUnsupported);

    const afterValid = await snapshot(valid);

    expect(afterValid.parent).toEqual(beforeValid.parent);
    expect(afterValid.attempts).toEqual(
      beforeValid.attempts.filter(
        (attempt) => attempt.id !== expired.id,
      ),
    );
    expect(afterValid.attempts.map((attempt) => attempt.id))
      .toEqual([active.id]);
  });

  it('rejects malformed account keys while cleaning canonical account keys', async () => {
    const valid = await createParent();
    await createReservation(valid, 120000);

    const canonical = 'abcdefab-cdef-4abc-8abc-abcdefabcdef';

    const malformedKeys = [
      'account:' + canonical.toUpperCase(),
      'account:' + canonical + 'x',
      'account:' + canonical.slice(0, -1),
      'account:' + canonical + '\\n',
      'account:not-a-uuid',
      'Account:' + canonical,
      'account:abcdefab-cdef-1abc-8abc-abcdefabcdef',
      'account:abcdefab-cdef-4abc-7abc-abcdefabcdef',
    ];

    // The migrated schema must reject malformed account keys.
    // Verify the actual PostgreSQL constraint without weakening it.
    for (const key of malformedKeys) {
      await expect(createExcludedParent(key)).rejects.toMatchObject({
        code: 'P2039',
        meta: {
          modelName: 'AuthLoginThrottle',
          driverAdapterError: {
            cause: {
              originalCode: '23514',
              originalMessage: expect.stringContaining(
                'AuthLoginThrottle_key_format_check',
              ),
            },
          },
        },
      });

      expect(await db().authLoginThrottle.findUnique({
        where: { key },
      })).toBeNull();
    }

    expect(await db().authLoginThrottle.count()).toBe(1);
    expect(await db().authLoginAttempt.count()).toBe(1);

    const result = await cleanup.cleanupExpiredAttempts();

    expect(result.discoveredCandidates).toBe(1);
    expect(result.processedAccounts).toBe(1);
    expect(result.deletedAttempts).toBe(1);
    expect(result.failedAccounts).toBe(0);
    expect((await snapshot(valid)).attempts).toEqual([]);

    expect(await db().authLoginThrottle.count()).toBe(1);
    expect(await db().authLoginAttempt.count()).toBe(0);
  });

  it('returns an empty cleanup result when only excluded attempts are expired', async () => {
    const unsupported = await createExcludedParent(
      'unknown:' + 'b'.repeat(64),
    );
    const secondUnsupported = await createExcludedParent(
      'unknown:' + 'e'.repeat(64),
    );
    const valid = await createParent();

    await createReservation(unsupported, 180000);
    await createReservation(secondUnsupported, 180000);
    await createReservation(valid);

    const parents = [unsupported, secondUnsupported, valid];

    const before = await Promise.all(
      parents.map((parent) => snapshot(parent)),
    );

    expect(await cleanup.cleanupExpiredAttempts()).toEqual({
      discoveredCandidates: 0,
      processedAccounts: 0,
      skippedAccounts: 0,
      failedAccounts: 0,
      deletedAttempts: 0,
    });

    expect(await Promise.all(
      parents.map((parent) => snapshot(parent)),
    )).toEqual(before);
  });

  it('does not starve valid cleanup behind more than 500 older unsupported attempts', async () => {
    const unsupported = await createExcludedParent(
      'unknown:' + 'c'.repeat(64),
    );

    await createExpiredBatch(unsupported, 501, 3600000);

    const valid = await createParent();
    await createReservation(valid, 120000);

    const beforeUnsupported = await snapshot(unsupported);

    const result = await cleanup.cleanupExpiredAttempts();

    expect(result.discoveredCandidates).toBe(1);
    expect(result.processedAccounts).toBe(1);
    expect(result.deletedAttempts).toBe(1);
    expect(result.failedAccounts).toBe(0);
    expect((await snapshot(valid)).attempts).toEqual([]);
    expect(await snapshot(unsupported)).toEqual(beforeUnsupported);
  });

  it('applies the maximum cleanup batch only to eligible account attempts', async () => {
    const unsupported = await createExcludedParent(
      'unknown:' + 'd'.repeat(64),
    );
    const secondUnsupported = await createExcludedParent(
      'unknown:' + 'f'.repeat(64),
    );

    await createExpiredBatch(unsupported, 501, 3600000);
    await createExpiredBatch(secondUnsupported, 5, 3600000);

    const valid = await createParent();
    const eligible = await createExpiredBatch(valid, 503);
    const active = await createReservation(valid);

    const beforeUnsupported = await snapshot(unsupported);
    const beforeSecondUnsupported = await snapshot(secondUnsupported);
    const beforeValid = await snapshot(valid);

    const first = await cleanup.cleanupExpiredAttempts();

    expect(first.discoveredCandidates).toBe(500);
    expect(first.processedAccounts).toBe(1);
    expect(first.deletedAttempts).toBe(500);
    expect(first.failedAccounts).toBe(0);

    const remaining = await snapshot(valid);

    expect(remaining.parent).toEqual(beforeValid.parent);
    expect(remaining.attempts.map((attempt) => attempt.id).sort())
      .toEqual([
        ...eligible.slice(0, 3).map((attempt) => attempt.id),
        active.id,
      ].sort());

    const second = await cleanup.cleanupExpiredAttempts();

    expect(second.discoveredCandidates).toBe(3);
    expect(second.processedAccounts).toBe(1);
    expect(second.deletedAttempts).toBe(3);
    expect(second.failedAccounts).toBe(0);

    const final = await snapshot(valid);

    expect(final.parent).toEqual(beforeValid.parent);
    expect(final.attempts.map((attempt) => attempt.id))
      .toEqual([active.id]);

    expect(await snapshot(unsupported)).toEqual(beforeUnsupported);
    expect(await snapshot(secondUnsupported)).toEqual(beforeSecondUnsupported);
  });

  // Install a test-only database trigger that raises an error
  // for a selected account during deletion.
  async function withDeleteFailure<T>(
    parent: Parent,
    action: () => Promise<T>,
  ): Promise<T> {
    const client = db();

    // UUID-derived keys contain no SQL quoting characters.
    expect(parent.key).toMatch(
      /^account:[0-9a-f-]{36}$/,
    );

    await client.$executeRawUnsafe(`
      CREATE FUNCTION cleanup_test_delete_failure()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $function$
      BEGIN
        IF OLD."throttleKey" = '${parent.key}' THEN
          RAISE EXCEPTION 'controlled cleanup test failure';
        END IF;
        RETURN OLD;
      END;
      $function$
    `);

    try {
      await client.$executeRawUnsafe(`
        CREATE TRIGGER cleanup_test_delete_failure_trigger
        BEFORE DELETE ON "AuthLoginAttempt"
        FOR EACH ROW
        EXECUTE FUNCTION cleanup_test_delete_failure()
      `);

      try {
        return await action();
      } finally {
        await client.$executeRawUnsafe(`
          DROP TRIGGER cleanup_test_delete_failure_trigger
          ON "AuthLoginAttempt"
        `);
      }
    } finally {
      await client.$executeRawUnsafe(`
        DROP FUNCTION cleanup_test_delete_failure()
      `);
    }
  }

  it('preserves attempts when an account deletion transaction fails', async () => {
    const parent = await createParent(6n);

    await createReservation(parent, 120000);
    await createFailedAttempt(parent, 6n, 960000);

    const before = await snapshot(parent);

    await withDeleteFailure(parent, async () => {
      expect(await cleanup.cleanupExpiredAttempts()).toEqual(
        expectedResult(2, 0, 0, 0, 1),
      );

      expect(await snapshot(parent)).toEqual(before);
    });

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(2, 1, 2),
    );

    expect(await snapshot(parent)).toEqual({
      parent: before.parent,
      attempts: [],
    });
  }, 25000);

  it('continues processing independent accounts after a database deletion failure', async () => {
    const failing = await createParent(5n);
    const healthy = await createParent(8n);

    await createFailedAttempt(failing, 5n, 1800000);
    await createReservation(failing, 120000);

    await createFailedAttempt(healthy, 8n, 960000);
    await createReservation(healthy, 120000);

    const beforeFailing = await snapshot(failing);
    const beforeHealthy = await snapshot(healthy);

    await withDeleteFailure(failing, async () => {
      expect(await cleanup.cleanupExpiredAttempts()).toEqual(
        expectedResult(4, 1, 2, 0, 1),
      );

      expect(await snapshot(failing)).toEqual(beforeFailing);

      expect(await snapshot(healthy)).toEqual({
        parent: beforeHealthy.parent,
        attempts: [],
      });
    });

    expect(await cleanup.cleanupExpiredAttempts()).toEqual(
      expectedResult(2, 1, 2),
    );

    expect(await snapshot(failing)).toEqual({
      parent: beforeFailing.parent,
      attempts: [],
    });
  }, 25000);


  async function createAuthenticationAccount() {
    const client = db();
    const password = ' SyntheticCleanupPassword123! ';

    const account = await accounts.createPasswordAccount({
      fullName: 'Synthetic Cleanup Account',
      username: `Clean_${randomBytes(5).toString('hex')}`,
      email: `${randomUUID()}@example.com`,
      password,
      confirmPassword: password,
    });

    const stored = await client.user.findUniqueOrThrow({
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
      key: createAccountLoginThrottleKey(account.id),
      passwordHash: stored.passwordHash,
    };
  }

  async function reserveAuthenticationAttempt(userId: string) {
    const result =
      await new AccountLoginReservationService(db())
        .reserve(userId);

    if (result.status !== 'RESERVED') {
      throw new Error('Synthetic reservation not created');
    }

    return result;
  }

  async function findAttempt(id: string) {
    return db().authLoginAttempt.findUnique({
      where: { id },
    });
  }

  it('preserves new reservations during concurrent cleanup', async () => {
    const account = await createAuthenticationAccount();

    const existing =
      await reserveAuthenticationAttempt(account.userId);

    const expired = await createReservation(account, 120000);

    const [result, reservation] = await Promise.all([
      cleanup.cleanupExpiredAttempts(),
      reserveAuthenticationAttempt(account.userId),
    ]);

    expect(result.failedAccounts).toBe(0);
    expect(result.deletedAttempts).toBeLessThanOrEqual(1);

    expect(await findAttempt(expired.id)).toBeNull();

    expect(
      await findAttempt(existing.reservationId),
    ).toMatchObject({ status: 'RESERVED' });

    expect(
      await findAttempt(reservation.reservationId),
    ).toMatchObject({
      throttleKey: account.key,
      status: 'RESERVED',
    });

    const after = await snapshot(account);

    expect(after.parent.sequence).toBe(0n);
    expect(after.attempts).toHaveLength(2);
  }, 15000);

  it('preserves recorded failures during concurrent cleanup', async () => {
    const account = await createAuthenticationAccount();

    const reservation =
      await reserveAuthenticationAttempt(account.userId);

    const expired = await createReservation(account, 120000);

    const failure = new AccountLoginFailureService(db());

    const [result, recorded] = await Promise.all([
      cleanup.cleanupExpiredAttempts(),
      failure.recordFailure(
        account.userId,
        reservation.reservationId,
      ),
    ]);

    expect(recorded).toEqual({ status: 'RECORDED' });
    expect(result.failedAccounts).toBe(0);

    const retry = await cleanup.cleanupExpiredAttempts();

    expect(retry.failedAccounts).toBe(0);
    expect(result.deletedAttempts + retry.deletedAttempts).toBe(1);

    expect(await findAttempt(expired.id)).toBeNull();

    expect(
      await findAttempt(reservation.reservationId),
    ).toMatchObject({
      status: 'FAILED',
      failureSequence: 1n,
    });

    const after = await snapshot(account);

    expect(after.parent.sequence).toBe(1n);
    expect(after.attempts).toHaveLength(1);
  }, 15000);

  it('coordinates reservation release with concurrent cleanup', async () => {
    const account = await createAuthenticationAccount();

    const reservation =
      await reserveAuthenticationAttempt(account.userId);

    const expired = await createReservation(account, 120000);

    const release = new AccountLoginReleaseService(db());

    const [result, released] = await Promise.all([
      cleanup.cleanupExpiredAttempts(),
      release.releaseReservation(
        account.userId,
        reservation.reservationId,
      ),
    ]);

    expect(released).toEqual({ status: 'RELEASED' });
    expect(result.failedAccounts).toBe(0);

    const retry = await cleanup.cleanupExpiredAttempts();

    expect(retry.failedAccounts).toBe(0);
    expect(result.deletedAttempts + retry.deletedAttempts).toBe(1);

    expect(await findAttempt(expired.id)).toBeNull();
    expect(await findAttempt(reservation.reservationId)).toBeNull();

    const after = await snapshot(account);

    expect(after.parent.sequence).toBe(0n);
    expect(after.attempts).toEqual([]);
  }, 15000);

  it('preserves successful session creation during concurrent cleanup', async () => {
    const account = await createAuthenticationAccount();

    const reservation =
      await reserveAuthenticationAttempt(account.userId);

    const expired = await createReservation(account, 120000);

    const [result, credentials] = await Promise.all([
      cleanup.cleanupExpiredAttempts(),
      sessions.createForVerifiedPasswordWithReservation(
        account.userId,
        account.passwordHash,
        reservation.reservationId,
      ),
    ]);

    expect(result.failedAccounts).toBe(0);
    expect(credentials.userId).toBe(account.userId);

    const retry = await cleanup.cleanupExpiredAttempts();

    expect(retry.failedAccounts).toBe(0);
    expect(result.deletedAttempts + retry.deletedAttempts).toBe(1);

    expect(await findAttempt(expired.id)).toBeNull();
    expect(await findAttempt(reservation.reservationId)).toBeNull();

    const persisted = await db().authSession.findMany({
      where: { userId: account.userId },
    });

    expect(persisted).toHaveLength(1);
    expect(persisted[0].id).toBe(credentials.sessionId);

    const after = await snapshot(account);

    expect(after.parent.sequence).toBe(0n);
    expect(after.attempts).toEqual([]);
  }, 15000);

  it('preserves complete user and existing session records', async () => {
    const account = await createAuthenticationAccount();

    const reservation =
      await reserveAuthenticationAttempt(account.userId);

    await sessions.createForVerifiedPasswordWithReservation(
      account.userId,
      account.passwordHash,
      reservation.reservationId,
    );

    // Synthetic fixtures only, using the verified isolated database.
    const client = db();

    const storedSession = await client.authSession.findFirstOrThrow({
      where: { userId: account.userId },
    });

    const now = await databaseTime();

    const identity = await client.authIdentity.create({
      data: {
        userId: account.userId,
        provider: 'GOOGLE',
        providerUserId: `synthetic-cleanup-${randomUUID()}`,
      },
    });

    const activeToken = await client.authToken.create({
      data: {
        userId: account.userId,
        tokenHash: randomBytes(32).toString('hex'),
        purpose: 'EMAIL_VERIFICATION',
        expiresAt: new Date(now.getTime() + 3600000),
        usedAt: null,
      },
    });

    const expiredToken = await client.authToken.create({
      data: {
        userId: account.userId,
        tokenHash: randomBytes(32).toString('hex'),
        purpose: 'PASSWORD_RESET',
        createdAt: new Date(now.getTime() - 120000),
        expiresAt: new Date(now.getTime() - 60000),
        usedAt: null,
      },
    });

    const consumedToken = await client.authToken.create({
      data: {
        userId: account.userId,
        tokenHash: randomBytes(32).toString('hex'),
        purpose: 'PASSWORD_RESET',
        createdAt: new Date(now.getTime() - 120000),
        expiresAt: new Date(now.getTime() + 3600000),
        usedAt: new Date(now.getTime() - 60000),
      },
    });

    const historyHash = randomBytes(32).toString('hex');

    expect(await client.authSession.count({
      where: { refreshTokenHash: historyHash },
    })).toBe(0);

    const history = await client.authRefreshTokenHistory.create({
      data: {
        sessionId: storedSession.id,
        tokenHash: historyHash,
        consumedAt: now,
      },
    });

    const expired = await createReservation(account, 120000);

    const readAuthenticationRecords = async () => ({
      users: await db().user.findMany({
        orderBy: { id: 'asc' },
      }),
      sessions: await db().authSession.findMany({
        orderBy: { id: 'asc' },
      }),
      identities: await db().authIdentity.findMany({
        orderBy: { id: 'asc' },
      }),
      tokens: await db().authToken.findMany({
        orderBy: { id: 'asc' },
      }),
      refreshHistory: await db().authRefreshTokenHistory.findMany({
        orderBy: { id: 'asc' },
      }),
    });

    const before = await readAuthenticationRecords();

    expect(before.users.some(
      row => row.id === account.userId,
    )).toBe(true);

    expect(before.sessions).toContainEqual(storedSession);
    expect(before.identities).toContainEqual(identity);
    expect(before.tokens).toContainEqual(activeToken);
    expect(before.tokens).toContainEqual(expiredToken);
    expect(before.tokens).toContainEqual(consumedToken);
    expect(before.refreshHistory).toContainEqual(history);

    expect(activeToken.expiresAt.getTime())
      .toBeGreaterThan(now.getTime());

    expect(expiredToken.expiresAt.getTime())
      .toBeLessThan(now.getTime());

    expect(expiredToken.usedAt).toBeNull();
    expect(consumedToken.usedAt).not.toBeNull();

    const throttleBefore = await snapshot(account);


    expect(
      before.sessions.some(
        row => row.userId === account.userId,
      ),
    ).toBe(true);

    expect(
      await cleanup.cleanupExpiredAttempts(),
    ).toEqual(expectedResult(1, 1, 1));

    expect(await findAttempt(expired.id)).toBeNull();

    expect(
      await readAuthenticationRecords(),
    ).toEqual(before);

    expect(await client.authIdentity.findUniqueOrThrow({
      where: { id: identity.id },
    })).toEqual(identity);

    for (const token of [
      activeToken,
      expiredToken,
      consumedToken,
    ]) {
      expect(await client.authToken.findUniqueOrThrow({
        where: { id: token.id },
      })).toEqual(token);
    }

    expect(await client.authRefreshTokenHistory.findUniqueOrThrow({
      where: { id: history.id },
    })).toEqual(history);

    expect(await snapshot(account)).toEqual({
      parent: throttleBefore.parent,
      attempts: throttleBefore.attempts.filter(
        row => row.id !== expired.id,
      ),
    });

  }, 15000);

  it('does not double-count candidates removed by reservation creation after discovery', async () => {
    const account = await createAuthenticationAccount();

    const active =
      await reserveAuthenticationAttempt(account.userId);

    const expired = await createReservation(account, 120000);

    const controlled = new AccountLoginCleanupService(db());

    // Test-only interception of the discovery boundary.
    // The original discovery and deletion use actual PostgreSQL.
    const internal = controlled as unknown as {
      discoverCandidates: () => Promise<readonly unknown[]>;
    };

    const discover = internal.discoverCandidates.bind(controlled);

    let intercepted = false;
    let newReservationId: string | undefined;

    internal.discoverCandidates = async () => {
      const candidates = await discover();

      expect(candidates).toHaveLength(1);

      const reservation =
        await reserveAuthenticationAttempt(account.userId);

      newReservationId = reservation.reservationId;
      intercepted = true;

      expect(await findAttempt(expired.id)).toBeNull();

      return candidates;
    };

    try {
      expect(
        await controlled.cleanupExpiredAttempts(),
      ).toEqual(expectedResult(1, 1, 0));
    } finally {
      internal.discoverCandidates = discover;
    }

    expect(intercepted).toBe(true);
    expect(newReservationId).toBeDefined();

    expect(
      await findAttempt(active.reservationId),
    ).toMatchObject({ status: 'RESERVED' });

    expect(
      await findAttempt(newReservationId!),
    ).toMatchObject({ status: 'RESERVED' });

    const after = await snapshot(account);

    expect(after.parent.sequence).toBe(0n);
    expect(after.attempts).toHaveLength(2);
  }, 15000);



  // Control only the clock result for this test-local service.
  // All queries, transactions, locks and deletes still use PostgreSQL.
  function cleanupWithControlledClock(
    cutoffs: readonly Date[],
  ) {
    const client = db();
    let clockReads = 0;

    const controlled = {
      $transaction: async (
        action: (
          tx: import('../generated/prisma/client.js').Prisma.TransactionClient
        ) => Promise<unknown>,
        options: typeof import(
          '../src/auth/rate-limit/account-login-transaction.policy.js'
        ).ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
      ) => client.$transaction(async tx => {
        const wrapped = new Proxy(tx, {
          get(actual, property) {
            if (property === '$queryRaw') {
              return async (
                strings: TemplateStringsArray,
                ...values: unknown[]
              ) => {
                const result = await actual.$queryRaw(
                  strings,
                  ...values,
                );

                if (
                  Array.isArray(strings)
                  && strings.join('?').includes('clock_timestamp()')
                ) {
                  const cutoff = cutoffs[clockReads];

                  expect(cutoff).toBeDefined();
                  expect(Array.isArray(result)).toBe(true);

                  const rows = result as Array<{
                    epochMs: unknown;
                  }>;

                  expect(rows).toHaveLength(1);
                  expect(typeof rows[0]?.epochMs).toBe('bigint');

                  clockReads += 1;

                  return [{
                    epochMs: BigInt(cutoff!.getTime()),
                  }];
                }

                return result;
              };
            }

            const value = Reflect.get(
              actual,
              property,
              actual,
            );

            return typeof value === 'function'
              ? value.bind(actual)
              : value;
          },
        });

        return action(wrapped);
      }, options),
    };

    return {
      service: new AccountLoginCleanupService(
        controlled as unknown as PrismaService,
      ),
      clockReads: () => clockReads,
    };
  }

  async function createBoundaryReservation(
    parent: Parent,
    expiresAt: Date,
  ) {
    const createdAt = new Date(
      expiresAt.getTime() - 60000,
    );

    expect(getLoginReservationExpiry(createdAt)).toEqual(
      expiresAt,
    );

    return db().authLoginAttempt.create({
      data: {
        id: randomUUID(),
        throttleKey: parent.key,
        status: 'RESERVED',
        createdAt,
        expiresAt,
        failedAt: null,
        failureSequence: null,
      },
    });
  }

  async function createBoundaryFailure(
    parent: Parent,
    sequence: bigint,
    expiresAt: Date,
  ) {
    const failedAt = new Date(
      expiresAt.getTime() - 900000,
    );

    const createdAt = new Date(
      failedAt.getTime() - 1000,
    );

    expect(getLoginFailureExpiry(failedAt)).toEqual(
      expiresAt,
    );

    return db().authLoginAttempt.create({
      data: {
        id: randomUUID(),
        throttleKey: parent.key,
        status: 'FAILED',
        createdAt,
        failedAt,
        failureSequence: sequence,
        expiresAt,
      },
    });
  }

  it('includes exact expiry and excludes one millisecond later during discovery', async () => {
    const parent = await createParent(3n);

    const cutoff = await databaseTime();

    const earlier = new Date(cutoff.getTime() - 1);
    const later = new Date(cutoff.getTime() + 1);

    await createBoundaryReservation(parent, earlier);
    await createBoundaryReservation(parent, cutoff);

    const futureReservation =
      await createBoundaryReservation(parent, later);

    await createBoundaryFailure(parent, 1n, earlier);
    await createBoundaryFailure(parent, 2n, cutoff);

    const futureFailure =
      await createBoundaryFailure(parent, 3n, later);

    const before = await snapshot(parent);

    // Discovery must exclude +1 ms even though deletion
    // uses a later cutoff that would otherwise include it.
    const controlled = cleanupWithControlledClock([
      cutoff,
      later,
    ]);

    expect(
      await controlled.service.cleanupExpiredAttempts(),
    ).toEqual(expectedResult(4, 1, 4));

    expect(controlled.clockReads()).toBe(2);

    expect(await snapshot(parent)).toEqual({
      parent: before.parent,
      attempts: before.attempts.filter(
        row => row.id === futureReservation.id
          || row.id === futureFailure.id,
      ),
    });
  });

  it('revalidates exact expiry inclusively after locking the parent', async () => {
    const parent = await createParent(3n);

    const cutoff = await databaseTime();

    const earlier = new Date(cutoff.getTime() - 1);
    const later = new Date(cutoff.getTime() + 1);

    await createBoundaryReservation(parent, earlier);
    await createBoundaryReservation(parent, cutoff);

    const futureReservation =
      await createBoundaryReservation(parent, later);

    await createBoundaryFailure(parent, 1n, earlier);
    await createBoundaryFailure(parent, 2n, cutoff);

    const futureFailure =
      await createBoundaryFailure(parent, 3n, later);

    const before = await snapshot(parent);

    // Deliberately simulate a one-millisecond backward
    // clock adjustment between discovery and deletion.
    // All six candidates are discovered, but only four
    // are eligible at the fresh locked-account cutoff.
    const controlled = cleanupWithControlledClock([
      later,
      cutoff,
    ]);

    expect(
      await controlled.service.cleanupExpiredAttempts(),
    ).toEqual(expectedResult(6, 1, 4));

    expect(controlled.clockReads()).toBe(2);

    expect(await snapshot(parent)).toEqual({
      parent: before.parent,
      attempts: before.attempts.filter(
        row => row.id === futureReservation.id
          || row.id === futureFailure.id,
      ),
    });
  });



  // Cooperative cancellation uses real PostgreSQL transactions.
  // Only the cancellation timing and deliberate rollback trigger
  // are controlled by this test-local wrapper.
  function cancellationTransactionHarness(
    controller: AbortController,
    phase: 'before' | 'discovery' | 'account' | 'rollback',
  ) {
    const client = db();

    let started = 0;
    let committed = 0;
    let rolledBack = 0;
    let cancellationTriggered = false;
    let completedAccountAction = false;

    const controlled = {
      $transaction: async (
        action: (
          tx: import('../generated/prisma/client.js').Prisma.TransactionClient
        ) => Promise<unknown>,
        options: typeof import(
          '../src/auth/rate-limit/account-login-transaction.policy.js'
        ).ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
      ) => {
        const transactionNumber = ++started;

        try {
          const result = await client.$transaction(async tx => {
            const value = await action(tx);

            if (
              phase === 'discovery'
              && transactionNumber === 1
            ) {
              controller.abort();
              cancellationTriggered = true;
            }

            if (
              transactionNumber === 2
              && (phase === 'account' || phase === 'rollback')
            ) {
              completedAccountAction = true;
              controller.abort();
              cancellationTriggered = true;

              if (phase === 'rollback') {
                throw new Error(
                  'Intentional cancellation test rollback.',
                );
              }
            }

            return value;
          }, options);

          committed += 1;
          return result;
        } catch (error) {
          rolledBack += 1;
          throw error;
        }
      },
    };

    return {
      service: new AccountLoginCleanupService(
        controlled as unknown as PrismaService,
      ),
      state: () => ({
        started,
        committed,
        rolledBack,
        cancellationTriggered,
        completedAccountAction,
      }),
    };
  }

  async function createCancellationAccounts() {
    const first = await createParent(7n);
    const second = await createParent(11n);

    // Distinct expiry times make discovery order deterministic.
    await createReservation(first, 300000);
    await createReservation(second, 120000);

    // Keep active recorded failures in both accounts.
    await createFailedAttempt(first, 7n);
    await createFailedAttempt(second, 11n);

    return {
      first,
      second,
      beforeFirst: await snapshot(first),
      beforeSecond: await snapshot(second),
    };
  }

  it('does not open a PostgreSQL transaction for a pre-aborted cleanup', async () => {
    const parent = await createParent(3n);

    await createReservation(parent, 120000);

    const before = await snapshot(parent);
    const controller = new AbortController();

    controller.abort();

    const harness = cancellationTransactionHarness(
      controller,
      'before',
    );

    const result = await harness.service.cleanupExpiredAttempts(
      controller.signal,
    );

    expect(result).toEqual(expectedResult(0, 0, 0));
    expect(Object.isFrozen(result)).toBe(true);

    expect(harness.state()).toEqual({
      started: 0,
      committed: 0,
      rolledBack: 0,
      cancellationTriggered: false,
      completedAccountAction: false,
    });

    expect(await snapshot(parent)).toEqual(before);
  });

  it('settles PostgreSQL discovery without opening account transactions after cancellation', async () => {
    const fixtures = await createCancellationAccounts();
    const controller = new AbortController();

    const harness = cancellationTransactionHarness(
      controller,
      'discovery',
    );

    const result = await harness.service.cleanupExpiredAttempts(
      controller.signal,
    );

    expect(result).toEqual(expectedResult(2, 0, 0));
    expect(Object.isFrozen(result)).toBe(true);
    expect(controller.signal.aborted).toBe(true);

    expect(harness.state()).toEqual({
      started: 1,
      committed: 1,
      rolledBack: 0,
      cancellationTriggered: true,
      completedAccountAction: false,
    });

    expect(await snapshot(fixtures.first)).toEqual(
      fixtures.beforeFirst,
    );

    expect(await snapshot(fixtures.second)).toEqual(
      fixtures.beforeSecond,
    );
  });

  it('commits an active PostgreSQL account transaction despite cancellation', async () => {
    const parent = await createParent(9n);

    await createReservation(parent, 120000);
    await createFailedAttempt(parent, 8n, 960000);
    await createFailedAttempt(parent, 9n);

    const before = await snapshot(parent);
    const controller = new AbortController();

    const harness = cancellationTransactionHarness(
      controller,
      'account',
    );

    const result = await harness.service.cleanupExpiredAttempts(
      controller.signal,
    );

    expect(result).toEqual(expectedResult(2, 1, 2));
    expect(Object.isFrozen(result)).toBe(true);
    expect(controller.signal.aborted).toBe(true);

    expect(harness.state()).toEqual({
      started: 2,
      committed: 2,
      rolledBack: 0,
      cancellationTriggered: true,
      completedAccountAction: true,
    });

    expect(await snapshot(parent)).toEqual({
      parent: before.parent,
      attempts: before.attempts.filter(
        row => row.failureSequence === 9n,
      ),
    });
  });

  it('leaves subsequent PostgreSQL accounts untouched after cancellation', async () => {
    const fixtures = await createCancellationAccounts();
    const controller = new AbortController();

    const harness = cancellationTransactionHarness(
      controller,
      'account',
    );

    expect(
      await harness.service.cleanupExpiredAttempts(
        controller.signal,
      ),
    ).toEqual(expectedResult(2, 1, 1));

    expect(harness.state()).toEqual({
      started: 2,
      committed: 2,
      rolledBack: 0,
      cancellationTriggered: true,
      completedAccountAction: true,
    });

    expect(await snapshot(fixtures.first)).toEqual({
      parent: fixtures.beforeFirst.parent,
      attempts: fixtures.beforeFirst.attempts.filter(
        row => row.status === 'FAILED',
      ),
    });

    expect(await snapshot(fixtures.second)).toEqual(
      fixtures.beforeSecond,
    );
  });

  it('preserves PostgreSQL rollback and stops later accounts after cancellation', async () => {
    const fixtures = await createCancellationAccounts();
    const controller = new AbortController();

    const harness = cancellationTransactionHarness(
      controller,
      'rollback',
    );

    const result = await harness.service.cleanupExpiredAttempts(
      controller.signal,
    );

    expect(result).toEqual(expectedResult(2, 0, 0, 0, 1));
    expect(Object.isFrozen(result)).toBe(true);
    expect(controller.signal.aborted).toBe(true);

    expect(harness.state()).toEqual({
      started: 2,
      committed: 1,
      rolledBack: 1,
      cancellationTriggered: true,
      completedAccountAction: true,
    });

    expect(await snapshot(fixtures.first)).toEqual(
      fixtures.beforeFirst,
    );

    expect(await snapshot(fixtures.second)).toEqual(
      fixtures.beforeSecond,
    );
  });

  it('allows a later independent PostgreSQL cleanup to process cancelled remaining work', async () => {
    const fixtures = await createCancellationAccounts();
    const controller = new AbortController();

    const harness = cancellationTransactionHarness(
      controller,
      'account',
    );

    expect(
      await harness.service.cleanupExpiredAttempts(
        controller.signal,
      ),
    ).toEqual(expectedResult(2, 1, 1));

    expect(harness.state().started).toBe(2);
    expect(controller.signal.aborted).toBe(true);

    expect(await snapshot(fixtures.second)).toEqual(
      fixtures.beforeSecond,
    );

    const independentController = new AbortController();

    expect(
      await cleanup.cleanupExpiredAttempts(
        independentController.signal,
      ),
    ).toEqual(expectedResult(1, 1, 1));

    expect(independentController.signal.aborted).toBe(false);

    expect(await snapshot(fixtures.first)).toEqual({
      parent: fixtures.beforeFirst.parent,
      attempts: fixtures.beforeFirst.attempts.filter(
        row => row.status === 'FAILED',
      ),
    });

    expect(await snapshot(fixtures.second)).toEqual({
      parent: fixtures.beforeSecond.parent,
      attempts: fixtures.beforeSecond.attempts.filter(
        row => row.status === 'FAILED',
      ),
    });

    expect(
      await cleanup.cleanupExpiredAttempts(),
    ).toEqual(expectedResult(0, 0, 0));
  });

});
