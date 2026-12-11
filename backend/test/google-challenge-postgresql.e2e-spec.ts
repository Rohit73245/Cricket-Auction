import { randomBytes, randomUUID } from 'node:crypto';

import {
  beforeAll,
  afterAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { PrismaService } from '../src/prisma.service.js';

import {
  GoogleChallengeSecretService,
} from '../src/auth/google/google-challenge-secret.service.js';

import {
  GoogleChallengeIssuanceService,
} from '../src/auth/google/google-challenge-issuance.service.js';

import {
  GoogleChallengeConsumptionService,
} from '../src/auth/google/google-challenge-consumption.service.js';

import {
  GoogleChallengeCleanupService,
} from '../src/auth/google/google-challenge-cleanup.service.js';

import {
  GoogleChallengePreflightService,
} from '../src/auth/google/google-challenge-preflight.service.js';

describe('Google challenges - actual PostgreSQL', () => {
  let prisma: PrismaService | undefined;
  let verified = false;

  const secrets = new GoogleChallengeSecretService();

  let issuance: GoogleChallengeIssuanceService;
  let consumption: GoogleChallengeConsumptionService;
  let cleanup: GoogleChallengeCleanupService;
  let preflight: GoogleChallengePreflightService;

  function database(): PrismaService {
    if (!verified || !prisma) {
      throw new Error('Isolated database not verified.');
    }

    return prisma;
  }

  async function accountCounts(db: PrismaService) {
    return Promise.all([
      db.user.count(),
      db.authSession.count(),
      db.authToken.count(),
      db.authIdentity.count(),
      db.authRefreshTokenHistory.count(),
    ]);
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
      oid === '52158' ||
      oid === '52568' ||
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

    const migrations = await prisma.$queryRaw<
      Array<{ count: number }>
    >`
      SELECT count(*)::int AS count
      FROM "_prisma_migrations"
      WHERE "finished_at" IS NOT NULL
        AND "rolled_back_at" IS NULL
    `;

    expect(migrations).toEqual([{ count: 30 }]);

    expect(await accountCounts(prisma))
      .toEqual([0, 0, 0, 0, 0]);

    expect(await prisma.authGoogleChallenge.count())
      .toBe(0);

    issuance = new GoogleChallengeIssuanceService(
      prisma, secrets,
    );

    consumption = new GoogleChallengeConsumptionService(
      prisma, secrets,
    );

    cleanup = new GoogleChallengeCleanupService(prisma);

    preflight = new GoogleChallengePreflightService(
      prisma, secrets,
    );

    verified = true;

    console.log('PASS: Empty isolated database verified.');
  }, 20000);

  afterAll(async () => {
    try {
      if (verified && prisma) {
        expect(await accountCounts(prisma))
          .toEqual([0, 0, 0, 0, 0]);
      }
    } finally {
      verified = false;

      if (prisma) {
        await prisma.$disconnect();
      }
    }
  });

  async function databaseTime(): Promise<Date> {
    const rows = await database().$queryRaw<
      Array<{ now: Date }>
    >`
      SELECT date_trunc(
        'milliseconds',
        clock_timestamp() AT TIME ZONE 'UTC'
      ) AS "now"
    `;

    return rows[0].now;
  }

  async function issue() {
    database();

    const issued = await issuance.issue();

    const row = await database()
      .authGoogleChallenge.findUniqueOrThrow({
        where: {
          nonceHash: secrets.hashNonce(issued.nonce),
        },
      });

    return { issued, row };
  }

  async function rowById(id: string) {
    return database().authGoogleChallenge.findUnique({
      where: { id },
    });
  }

  async function createFixture(
    expired = false,
    consumed = false,
  ) {
    const generated = secrets.generate();
    const now = await databaseTime();

    const createdAt = new Date(
      now.getTime() - (expired ? 301000 : 1000),
    );

    const expiresAt = new Date(
      createdAt.getTime() + 300000,
    );

    const row = await database().authGoogleChallenge.create({
      data: {
        nonceHash: generated.nonceHash,
        browserBindingHash: generated.browserBindingHash,
        createdAt,
        expiresAt,
        consumedAt: consumed ? createdAt : null,
      },
    });

    return { generated, row };
  }

  async function drainExpired() {
    for (let batch = 0; batch < 20; batch++) {
      const result = await cleanup.cleanupExpiredChallenges();

      if (result.deletedChallenges === 0) {
        return;
      }
    }

    throw new Error('Unexpected cleanup backlog.');
  }

  async function withLockedChallenge(
    id: string,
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
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "AuthGoogleChallenge"
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;

      expect(rows).toHaveLength(1);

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

  it('persists only independent challenge hashes', async () => {
    const { issued, row } = await issue();

    expect(Object.isFrozen(issued)).toBe(true);

    expect(Object.keys(issued).sort()).toEqual([
      'browserBinding',
      'expiresAt',
      'nonce',
      'timing',
    ]);

    expect(Object.isFrozen(issued.timing)).toBe(true);

    expect(Object.keys(issued.timing).sort()).toEqual([
      'observedAtMs',
      'remainingMs',
    ]);

    expect(
      Number.isSafeInteger(issued.timing.remainingMs),
    ).toBe(true);

    expect(issued.timing.remainingMs).toBeGreaterThan(0);

    expect(issued.timing.remainingMs)
      .toBeLessThanOrEqual(300000);

    expect(
      Number.isFinite(issued.timing.observedAtMs),
    ).toBe(true);

    expect(issued.timing.observedAtMs)
      .toBeGreaterThanOrEqual(0);

    expect(issued.nonce).not.toBe(issued.browserBinding);

    expect(row.nonceHash)
      .toBe(secrets.hashNonce(issued.nonce));

    expect(row.browserBindingHash)
      .toBe(secrets.hashBrowserBinding(issued.browserBinding));

    expect(row.nonceHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.browserBindingHash).toMatch(/^[0-9a-f]{64}$/);

    expect(JSON.stringify(row)).not.toContain(issued.nonce);
    expect(JSON.stringify(row)).not.toContain(
      issued.browserBinding,
    );

    expect(row.consumedAt).toBeNull();

    expect(
      row.expiresAt.getTime() - row.createdAt.getTime(),
    ).toBe(300000);

    expect(issued.expiresAt)
      .toBe(row.expiresAt.toISOString());
  });


  it.each([
    ['ahead', 600000],
    ['behind', -600000],
  ] as const)(
    'uses PostgreSQL issuance time with application clock %s',
    async (_direction, offset) => {
      const lower = await databaseTime();
      const realNow = Date.now.bind(Date);

      const clock = vi.spyOn(Date, 'now')
        .mockImplementation(() => realNow() + offset);

      let result: Awaited<ReturnType<typeof issue>>;

      try {
        result = await issue();
      } finally {
        clock.mockRestore();
      }

      const upper = await databaseTime();

      expect(result.row.createdAt.getTime())
        .toBeGreaterThanOrEqual(lower.getTime());

      expect(result.row.createdAt.getTime())
        .toBeLessThanOrEqual(upper.getTime());

      expect(
        result.row.expiresAt.getTime() -
          result.row.createdAt.getTime(),
      ).toBe(300000);

      expect(result.issued.expiresAt)
        .toBe(result.row.expiresAt.toISOString());

      expect(result.row.consumedAt).toBeNull();
    },
    20000,
  );

  it('consumes a valid challenge with application clock ahead', async () => {
    const { issued, row } = await issue();

    const realNow = Date.now.bind(Date);

    const clock = vi.spyOn(Date, 'now')
      .mockImplementation(() => realNow() + 600000);

    try {
      expect(await consumption.consume(
        issued.nonce,
        issued.browserBinding,
      )).toEqual({ consumed: true });
    } finally {
      clock.mockRestore();
    }

    const updated = await rowById(row.id);

    expect(updated?.consumedAt).toBeInstanceOf(Date);

    expect(updated!.consumedAt!.getTime())
      .toBeGreaterThanOrEqual(row.createdAt.getTime());

    expect(updated!.consumedAt!.getTime())
      .toBeLessThan(row.expiresAt.getTime());
  }, 20000);

  it('rejects an expired challenge with application clock behind', async () => {
    const { generated, row } = await createFixture(true);

    const realNow = Date.now.bind(Date);

    const clock = vi.spyOn(Date, 'now')
      .mockImplementation(() => realNow() - 600000);

    try {
      await expect(consumption.consume(
        generated.nonce,
        generated.browserBinding,
      )).rejects.toMatchObject({ status: 401 });
    } finally {
      clock.mockRestore();
    }

    expect(await rowById(row.id)).toEqual(row);
  }, 20000);

  it('creates independent concurrent challenges', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => issue()),
    );

    expect(new Set(results.map(x => x.row.id)).size).toBe(5);

    expect(new Set(
      results.map(x => x.row.nonceHash),
    ).size).toBe(5);

    expect(new Set(
      results.map(x => x.row.browserBindingHash),
    ).size).toBe(5);
  });

  it('consumes a valid challenge exactly once', async () => {
    const { issued, row } = await issue();

    const result = await consumption.consume(
      issued.nonce, issued.browserBinding,
    );

    expect(result).toEqual({ consumed: true });
    expect(Object.isFrozen(result)).toBe(true);

    const updated = await rowById(row.id);

    expect(updated?.consumedAt).toBeInstanceOf(Date);

    expect(updated!.consumedAt!.getTime())
      .toBeGreaterThanOrEqual(row.createdAt.getTime());

    expect(updated!.consumedAt!.getTime())
      .toBeLessThan(row.expiresAt.getTime());

    expect(updated).toEqual({
      ...row,
      consumedAt: updated!.consumedAt,
    });

    await expect(consumption.consume(
      issued.nonce, issued.browserBinding,
    )).rejects.toMatchObject({ status: 401 });

    expect(await rowById(row.id)).toEqual(updated);
  });

  it('rejects a mismatched browser binding', async () => {
    const { issued, row } = await issue();

    const other = secrets.generate();

    await expect(consumption.consume(
      issued.nonce, other.browserBinding,
    )).rejects.toMatchObject({ status: 401 });

    expect(await rowById(row.id)).toEqual(row);

    expect(await consumption.consume(
      issued.nonce, issued.browserBinding,
    )).toEqual({ consumed: true });
  });

  it('rejects binding substitution between challenges', async () => {
    const first = await issue();
    const second = await issue();

    await expect(consumption.consume(
      first.issued.nonce,
      second.issued.browserBinding,
    )).rejects.toMatchObject({ status: 401 });

    expect(await rowById(first.row.id)).toEqual(first.row);
    expect(await rowById(second.row.id)).toEqual(second.row);
  });

  it('rejects an unknown nonce without mutation', async () => {
    const { issued, row } = await issue();
    const count = await database().authGoogleChallenge.count();

    await expect(consumption.consume(
      secrets.generate().nonce,
      issued.browserBinding,
    )).rejects.toMatchObject({ status: 401 });

    expect(await rowById(row.id)).toEqual(row);

    expect(await database().authGoogleChallenge.count())
      .toBe(count);
  });

  it('rejects expired challenges without consuming them', async () => {
    const { generated, row } = await createFixture(true);

    await expect(consumption.consume(
      generated.nonce, generated.browserBinding,
    )).rejects.toMatchObject({ status: 401 });

    expect(await rowById(row.id)).toEqual(row);
  });

  it('rejects challenges with future creation times', async () => {
    const generated = secrets.generate();
    const now = await databaseTime();

    const row = await database().authGoogleChallenge.create({
      data: {
        nonceHash: generated.nonceHash,
        browserBindingHash: generated.browserBindingHash,
        createdAt: new Date(now.getTime() + 60000),
        expiresAt: new Date(now.getTime() + 360000),
      },
    });

    await expect(consumption.consume(
      generated.nonce, generated.browserBinding,
    )).rejects.toMatchObject({ status: 401 });

    expect(await rowById(row.id)).toEqual(row);
  });

  it('allows exactly one concurrent consumption', async () => {
    const { issued, row } = await issue();

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        consumption.consume(
          issued.nonce, issued.browserBinding,
        ),
      ),
    );

    const success = results.filter(
      result => result.status === 'fulfilled',
    );

    const failure = results.filter(
      result => result.status === 'rejected',
    );

    expect(success).toHaveLength(1);
    expect(failure).toHaveLength(4);

    expect(success[0]).toMatchObject({
      status: 'fulfilled',
      value: { consumed: true },
    });

    for (const result of failure) {
      expect(result).toMatchObject({
        status: 'rejected',
        reason: { status: 401 },
      });
    }

    expect((await rowById(row.id))?.consumedAt)
      .toBeInstanceOf(Date);
  });

  it('recovers from a challenge row-lock timeout', async () => {
    const { issued, row } = await issue();

    await withLockedChallenge(row.id, async () => {
      const started = Date.now();

      await expect(consumption.consume(
        issued.nonce, issued.browserBinding,
      )).rejects.toMatchObject({ status: 503 });

      const elapsed = Date.now() - started;

      expect(elapsed).toBeGreaterThanOrEqual(2500);
      expect(elapsed).toBeLessThan(8000);

      expect(await rowById(row.id)).toEqual(row);

      console.log('Challenge lock timeout:', elapsed, 'ms');
    });

    expect(await consumption.consume(
      issued.nonce, issued.browserBinding,
    )).toEqual({ consumed: true });
  }, 20000);

  it('rechecks expiration after acquiring the row lock', async () => {
    const generated = secrets.generate();
    const now = await databaseTime();

    const row = await database().authGoogleChallenge.create({
      data: {
        nonceHash: generated.nonceHash,
        browserBindingHash: generated.browserBindingHash,
        createdAt: new Date(now.getTime() - 1000),
        expiresAt: new Date(now.getTime() + 1000),
      },
    });

    let pending: Promise<unknown> | undefined;

    await withLockedChallenge(row.id, async () => {
      pending = consumption.consume(
        generated.nonce, generated.browserBinding,
      ).then(
        value => ({ success: value }),
        error => ({ failure: error }),
      );

      await new Promise(resolve => setTimeout(resolve, 1300));
    });

    expect(await pending).toMatchObject({
      failure: { status: 401 },
    });

    expect(await rowById(row.id)).toEqual(row);
  }, 20000);

  it('rolls back consumption when the update fails', async () => {
    const db = database();
    const { issued, row } = await issue();

    const suffix = randomBytes(8).toString('hex');
    const fn = 'gct_fail_' + suffix;
    const trigger = 'gct_trigger_' + suffix;

    expect(fn).toMatch(/^gct_fail_[0-9a-f]{16}$/);
    expect(trigger).toMatch(/^gct_trigger_[0-9a-f]{16}$/);
    expect(row.id).toMatch(/^[0-9a-f-]{36}$/);

    await db.$executeRawUnsafe(
      'CREATE FUNCTION "' + fn + '"() ' +
      'RETURNS trigger LANGUAGE plpgsql AS $$ ' +
      "BEGIN IF NEW.id = '" + row.id + "'::uuid " +
      "THEN RAISE EXCEPTION 'Synthetic challenge failure'; " +
      'END IF; RETURN NEW; END; $$',
    );

    try {
      await db.$executeRawUnsafe(
        'CREATE TRIGGER "' + trigger + '" ' +
        'BEFORE UPDATE OF "consumedAt" ON "AuthGoogleChallenge" ' +
        'FOR EACH ROW EXECUTE FUNCTION "' + fn + '"()',
      );

      try {
        await expect(consumption.consume(
          issued.nonce, issued.browserBinding,
        )).rejects.toMatchObject({ status: 503 });

        expect(await rowById(row.id)).toEqual(row);
      } finally {
        await db.$executeRawUnsafe(
          'DROP TRIGGER IF EXISTS "' + trigger +
          '" ON "AuthGoogleChallenge"',
        );
      }
    } finally {
      await db.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS "' + fn + '"()',
      );
    }

    expect(await consumption.consume(
      issued.nonce, issued.browserBinding,
    )).toEqual({ consumed: true });
  }, 20000);

  it('rejects a nonce collision without modifying the original', async () => {
    const db = database();
    const generated = secrets.generate();

    const collision = new GoogleChallengeSecretService();
    collision.generate = () => generated;

    const service = new GoogleChallengeIssuanceService(
      db, collision,
    );

    await service.issue();

    const row = await db.authGoogleChallenge.findUniqueOrThrow({
      where: { nonceHash: generated.nonceHash },
    });

    const count = await db.authGoogleChallenge.count();

    await expect(service.issue())
      .rejects.toMatchObject({ status: 503 });

    expect(await rowById(row.id)).toEqual(row);
    expect(await db.authGoogleChallenge.count()).toBe(count);
  });

  const invalidCases = [
    'short nonce hash',
    'uppercase nonce hash',
    'nonhex nonce hash',
    'short binding hash',
    'uppercase binding hash',
    'nonhex binding hash',
    'equal expiry',
    'earlier expiry',
    'excessive lifetime',
    'consumed before creation',
    'consumed at expiry',
    'consumed after expiry',
  ] as const;

  it.each(invalidCases)(
    'enforces database constraint: %s',
    async invalid => {
      const db = database();
      const generated = secrets.generate();
      const createdAt = await databaseTime();

      const data = {
        id: randomUUID(),
        nonceHash: generated.nonceHash,
        browserBindingHash: generated.browserBindingHash,
        createdAt,
        expiresAt: new Date(createdAt.getTime() + 300000),
        consumedAt: null as Date | null,
      };

      switch (invalid) {
        case 'short nonce hash':
          data.nonceHash = 'a'.repeat(63);
          break;
        case 'uppercase nonce hash':
          data.nonceHash = 'A'.repeat(64);
          break;
        case 'nonhex nonce hash':
          data.nonceHash = 'g'.repeat(64);
          break;
        case 'short binding hash':
          data.browserBindingHash = 'a'.repeat(63);
          break;
        case 'uppercase binding hash':
          data.browserBindingHash = 'A'.repeat(64);
          break;
        case 'nonhex binding hash':
          data.browserBindingHash = 'g'.repeat(64);
          break;
        case 'equal expiry':
          data.expiresAt = createdAt;
          break;
        case 'earlier expiry':
          data.expiresAt = new Date(createdAt.getTime() - 1);
          break;
        case 'excessive lifetime':
          data.expiresAt = new Date(
            createdAt.getTime() + 300001,
          );
          break;
        case 'consumed before creation':
          data.consumedAt = new Date(createdAt.getTime() - 1);
          break;
        case 'consumed at expiry':
          data.consumedAt = data.expiresAt;
          break;
        case 'consumed after expiry':
          data.consumedAt = new Date(
            data.expiresAt.getTime() + 1,
          );
          break;
      }

      const count = await db.authGoogleChallenge.count();

      await expect(db.authGoogleChallenge.create({ data }))
        .rejects.toThrow();

      expect(await rowById(data.id)).toBeNull();

      expect(await db.authGoogleChallenge.count())
        .toBe(count);
    },
  );

  it('deletes expired challenges and preserves active challenges', async () => {
    await drainExpired();

    const expired = await createFixture(true);
    const expiredConsumed = await createFixture(true, true);
    const active = await createFixture();
    const activeConsumed = await createFixture(false, true);

    expect(await cleanup.cleanupExpiredChallenges())
      .toEqual({ deletedChallenges: 2 });

    expect(await rowById(expired.row.id)).toBeNull();
    expect(await rowById(expiredConsumed.row.id)).toBeNull();

    expect(await rowById(active.row.id)).toEqual(active.row);

    expect(await rowById(activeConsumed.row.id))
      .toEqual(activeConsumed.row);
  });

  it('limits each cleanup batch to 500 records', async () => {
    await drainExpired();

    const db = database();
    const now = await databaseTime();

    const createdAt = new Date(now.getTime() - 301000);
    const expiresAt = new Date(now.getTime() - 1000);

    const fixtures = Array.from({ length: 501 }, () => {
      const generated = secrets.generate();

      return {
        id: randomUUID(),
        nonceHash: generated.nonceHash,
        browserBindingHash: generated.browserBindingHash,
        createdAt,
        expiresAt,
      };
    });

    expect(await db.authGoogleChallenge.createMany({
      data: fixtures,
    })).toEqual({ count: 501 });

    expect(await cleanup.cleanupExpiredChallenges())
      .toEqual({ deletedChallenges: 500 });

    const ids = fixtures.map(row => row.id);

    expect(await db.authGoogleChallenge.count({
      where: { id: { in: ids } },
    })).toBe(1);

    expect(await cleanup.cleanupExpiredChallenges())
      .toEqual({ deletedChallenges: 1 });

    expect(await db.authGoogleChallenge.count({
      where: { id: { in: ids } },
    })).toBe(0);
  }, 20000);

  it('skips locked expired rows and deletes unlocked rows', async () => {
    await drainExpired();

    const locked = await createFixture(true);
    const unlocked = await createFixture(true);

    await withLockedChallenge(locked.row.id, async () => {
      expect(await cleanup.cleanupExpiredChallenges())
        .toEqual({ deletedChallenges: 1 });

      expect(await rowById(locked.row.id)).toEqual(locked.row);
      expect(await rowById(unlocked.row.id)).toBeNull();
    });

    expect(await cleanup.cleanupExpiredChallenges())
      .toEqual({ deletedChallenges: 1 });

    expect(await rowById(locked.row.id)).toBeNull();
  }, 20000);

  it('coordinates concurrent cleanup operations', async () => {
    await drainExpired();

    const fixtures = await Promise.all(
      Array.from({ length: 12 }, () => createFixture(true)),
    );

    const results = await Promise.all([
      cleanup.cleanupExpiredChallenges(),
      cleanup.cleanupExpiredChallenges(),
      cleanup.cleanupExpiredChallenges(),
    ]);

    expect(results.reduce(
      (sum, result) => sum + result.deletedChallenges, 0,
    )).toBe(12);

    for (const fixture of fixtures) {
      expect(await rowById(fixture.row.id)).toBeNull();
    }
  });

  it('does not delete records when cleanup is cancelled', async () => {
    await drainExpired();

    const { row } = await createFixture(true);
    const controller = new AbortController();

    controller.abort();

    expect(await cleanup.cleanupExpiredChallenges(
      controller.signal,
    )).toEqual({ deletedChallenges: 0 });

    expect(await rowById(row.id)).toEqual(row);

    expect(await cleanup.cleanupExpiredChallenges())
      .toEqual({ deletedChallenges: 1 });
  });

  it('rolls back the entire cleanup batch on deletion failure', async () => {
    await drainExpired();

    const db = database();

    const first = await createFixture(true);
    const second = await createFixture(true);

    const suffix = randomBytes(8).toString('hex');
    const fn = 'gct_cleanup_fail_' + suffix;
    const trigger = 'gct_cleanup_trigger_' + suffix;

    expect(fn).toMatch(/^gct_cleanup_fail_[0-9a-f]{16}$/);
    expect(trigger).toMatch(/^gct_cleanup_trigger_[0-9a-f]{16}$/);
    expect(second.row.id).toMatch(/^[0-9a-f-]{36}$/);

    await db.$executeRawUnsafe(
      'CREATE FUNCTION "' + fn + '"() ' +
      'RETURNS trigger LANGUAGE plpgsql AS $$ ' +
      "BEGIN IF OLD.id = '" + second.row.id + "'::uuid " +
      "THEN RAISE EXCEPTION 'Synthetic cleanup failure'; " +
      'END IF; RETURN OLD; END; $$',
    );

    try {
      await db.$executeRawUnsafe(
        'CREATE TRIGGER "' + trigger + '" ' +
        'BEFORE DELETE ON "AuthGoogleChallenge" ' +
        'FOR EACH ROW EXECUTE FUNCTION "' + fn + '"()',
      );

      try {
        await expect(cleanup.cleanupExpiredChallenges())
          .rejects.toThrow('Google challenge cleanup unavailable.');

        expect(await rowById(first.row.id)).toEqual(first.row);

        expect(await rowById(second.row.id))
          .toEqual(second.row);
      } finally {
        await db.$executeRawUnsafe(
          'DROP TRIGGER IF EXISTS "' + trigger +
          '" ON "AuthGoogleChallenge"',
        );
      }
    } finally {
      await db.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS "' + fn + '"()',
      );
    }

    expect(await cleanup.cleanupExpiredChallenges())
      .toEqual({ deletedChallenges: 2 });
  }, 20000);

  describe('Google challenge preflight', () => {
    it('validates repeatedly without consuming or modifying a challenge', async () => {
      const { issued, row } = await issue();
      const count = await database().authGoogleChallenge.count();

      for (let attempt = 0; attempt < 3; attempt++) {
        const result = await preflight.validate(
          issued.nonce, issued.browserBinding,
        );

        expect(result).toEqual({ valid: true });
        expect(Object.isFrozen(result)).toBe(true);
        expect(Object.keys(result)).toEqual(['valid']);
      }

      expect(await rowById(row.id)).toEqual(row);
      expect(await database().authGoogleChallenge.count())
        .toBe(count);
    });

    it('rejects a mismatched browser binding without mutation', async () => {
      const { issued, row } = await issue();

      await expect(preflight.validate(
        issued.nonce,
        secrets.generate().browserBinding,
      )).rejects.toMatchObject({ status: 401 });

      expect(await rowById(row.id)).toEqual(row);

      await expect(preflight.validate(
        issued.nonce, issued.browserBinding,
      )).resolves.toEqual({ valid: true });
    });

    it('rejects substitution between independent challenges', async () => {
      const first = await issue();
      const second = await issue();

      await expect(preflight.validate(
        first.issued.nonce,
        second.issued.browserBinding,
      )).rejects.toMatchObject({ status: 401 });

      expect(await rowById(first.row.id)).toEqual(first.row);
      expect(await rowById(second.row.id)).toEqual(second.row);
    });

    it('rejects unknown nonces without creating records', async () => {
      const { issued, row } = await issue();
      const count = await database().authGoogleChallenge.count();

      await expect(preflight.validate(
        secrets.generate().nonce,
        issued.browserBinding,
      )).rejects.toMatchObject({ status: 401 });

      expect(await rowById(row.id)).toEqual(row);
      expect(await database().authGoogleChallenge.count())
        .toBe(count);
    });

    it('rejects expired challenges without modifying them', async () => {
      const { generated, row } = await createFixture(true);

      await expect(preflight.validate(
        generated.nonce, generated.browserBinding,
      )).rejects.toMatchObject({ status: 401 });

      expect(await rowById(row.id)).toEqual(row);
    });

    it('rejects future challenge creation times', async () => {
      const generated = secrets.generate();
      const now = await databaseTime();

      const row = await database().authGoogleChallenge.create({
        data: {
          nonceHash: generated.nonceHash,
          browserBindingHash: generated.browserBindingHash,
          createdAt: new Date(now.getTime() + 60000),
          expiresAt: new Date(now.getTime() + 360000),
        },
      });

      await expect(preflight.validate(
        generated.nonce, generated.browserBinding,
      )).rejects.toMatchObject({ status: 401 });

      expect(await rowById(row.id)).toEqual(row);
    });

    it('rejects an already consumed challenge', async () => {
      const { generated, row } = await createFixture(false, true);

      await expect(preflight.validate(
        generated.nonce, generated.browserBinding,
      )).rejects.toMatchObject({ status: 401 });

      expect(await rowById(row.id)).toEqual(row);
    });

    it('accepts a valid challenge with application clock ahead', async () => {
      const { issued, row } = await issue();
      const realNow = Date.now.bind(Date);

      const clock = vi.spyOn(Date, 'now')
        .mockImplementation(() => realNow() + 600000);

      try {
        await expect(preflight.validate(
          issued.nonce, issued.browserBinding,
        )).resolves.toEqual({ valid: true });
      } finally {
        clock.mockRestore();
      }

      expect(await rowById(row.id)).toEqual(row);
    }, 20000);

    it('rejects an expired challenge with application clock behind', async () => {
      const { generated, row } = await createFixture(true);
      const realNow = Date.now.bind(Date);

      const clock = vi.spyOn(Date, 'now')
        .mockImplementation(() => realNow() - 600000);

      try {
        await expect(preflight.validate(
          generated.nonce, generated.browserBinding,
        )).rejects.toMatchObject({ status: 401 });
      } finally {
        clock.mockRestore();
      }

      expect(await rowById(row.id)).toEqual(row);
    }, 20000);

    it('allows concurrent preflight but exactly one consumption', async () => {
      const { issued, row } = await issue();

      const validations = await Promise.all(
        Array.from({ length: 5 }, () =>
          preflight.validate(
            issued.nonce, issued.browserBinding,
          ),
        ),
      );

      expect(validations).toEqual(
        Array.from({ length: 5 }, () => ({ valid: true })),
      );

      expect(await rowById(row.id)).toEqual(row);

      const results = await Promise.allSettled(
        Array.from({ length: 5 }, () =>
          consumption.consume(
            issued.nonce, issued.browserBinding,
          ),
        ),
      );

      const success = results.filter(
        result => result.status === 'fulfilled',
      );

      const failure = results.filter(
        result => result.status === 'rejected',
      );

      expect(success).toEqual([{
        status: 'fulfilled',
        value: { consumed: true },
      }]);

      expect(failure).toHaveLength(4);

      for (const result of failure) {
        expect(result).toMatchObject({
          status: 'rejected',
          reason: { status: 401 },
        });
      }

      const consumed = await rowById(row.id);

      expect(consumed?.consumedAt).toBeInstanceOf(Date);

      await expect(preflight.validate(
        issued.nonce, issued.browserBinding,
      )).rejects.toMatchObject({ status: 401 });

      expect(await rowById(row.id)).toEqual(consumed);
    }, 20000);

    it('validates while another transaction holds the row lock', async () => {
      const { issued, row } = await issue();

      await withLockedChallenge(row.id, async () => {
        await expect(preflight.validate(
          issued.nonce, issued.browserBinding,
        )).resolves.toEqual({ valid: true });

        expect(await rowById(row.id)).toEqual(row);
      });

      expect(await rowById(row.id)).toEqual(row);
    }, 20000);

    it('does not reserve a challenge against subsequent expiration', async () => {
      const generated = secrets.generate();
      const now = await databaseTime();

      const row = await database().authGoogleChallenge.create({
        data: {
          nonceHash: generated.nonceHash,
          browserBindingHash: generated.browserBindingHash,
          createdAt: new Date(now.getTime() - 1000),
          expiresAt: new Date(now.getTime() + 3000),
        },
      });

      await expect(preflight.validate(
        generated.nonce, generated.browserBinding,
      )).resolves.toEqual({ valid: true });

      const deadline = performance.now() + 8000;

      while ((await databaseTime()).getTime() <
             row.expiresAt.getTime()) {
        if (performance.now() >= deadline) {
          throw new Error('Database expiry wait exceeded deadline.');
        }

        await new Promise(resolve => setTimeout(resolve, 50));
      }

      await expect(preflight.validate(
        generated.nonce, generated.browserBinding,
      )).rejects.toMatchObject({ status: 401 });

      await expect(consumption.consume(
        generated.nonce, generated.browserBinding,
      )).rejects.toMatchObject({ status: 401 });

      expect(await rowById(row.id)).toEqual(row);
    }, 20000);
  });
});
