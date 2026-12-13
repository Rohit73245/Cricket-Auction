import { randomUUID } from 'node:crypto';

import {
  beforeAll,
  afterAll,
  describe,
  expect,
  it,
} from 'vitest';

import { PrismaService } from '../src/prisma.service.js';

import {
  GoogleEnrollmentSecretService,
} from '../src/auth/google/google-enrollment-secret.service.js';

import {
  GoogleEnrollmentIssuanceService,
} from '../src/auth/google/google-enrollment-issuance.service.js';

import {
  GoogleEnrollmentCompletionService,
} from '../src/auth/google/google-enrollment-completion.service.js';

import {
  GoogleEnrollmentCleanupService,
} from '../src/auth/google/google-enrollment-cleanup.service.js';

describe('Google enrollments - actual PostgreSQL', () => {
  let prisma: PrismaService | undefined;
  let verified = false;

  const secrets = new GoogleEnrollmentSecretService();

  let issuance: GoogleEnrollmentIssuanceService;
  let completion: GoogleEnrollmentCompletionService;
  let cleanup: GoogleEnrollmentCleanupService;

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
      oid === '52978' ||
      oid === '53390' ||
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

    expect(migrations).toEqual([{ count: 32 }]);

    expect(await accountCounts(prisma))
      .toEqual([0, 0, 0, 0, 0]);

    expect(await prisma.authGoogleChallenge.count())
      .toBe(0);


    expect(await prisma.authGoogleEnrollment.count())
      .toBe(0);

    issuance = new GoogleEnrollmentIssuanceService(
      prisma, secrets,
    );

    completion = new GoogleEnrollmentCompletionService(
      prisma, secrets,
    );

    cleanup = new GoogleEnrollmentCleanupService(prisma);

    verified = true;

    console.log(
      'PASS: Empty isolated enrollment database verified.',
    );
  }, 20000);

  afterAll(async () => {
    try {
      if (verified && prisma) {
        expect(await prisma.authSession.count()).toBe(0);
        expect(await prisma.authToken.count()).toBe(0);

        expect(
          await prisma.authRefreshTokenHistory.count(),
        ).toBe(0);

        expect(
          await prisma.authGoogleChallenge.count(),
        ).toBe(0);

        expect(await prisma.user.count()).toBe(
          await prisma.authIdentity.count(),
        );
      }
    } finally {
      verified = false;

      if (prisma) {
        await prisma.$disconnect();
      }
    }
  });

  function identity(
    ownership:
      | 'GOOGLE_AUTHORITATIVE'
      | 'LOCAL_VERIFICATION_REQUIRED'
      = 'GOOGLE_AUTHORITATIVE',
  ) {
    const suffix = randomUUID().replace(/-/g, '');

    return {
      subject: 'google-' + suffix,
      email: suffix + (
        ownership === 'GOOGLE_AUTHORITATIVE'
          ? '@gmail.com'
          : '@example.com'
      ),
      emailOwnership: ownership,
      fullName: null as string | null,
    };
  }

  function username() {
    return 'u' + randomUUID()
      .replace(/-/g, '')
      .slice(0, 18);
  }

  async function issue(
    input = identity(),
  ) {
    database();

    const issued = await issuance.issue(input);

    const row = await database()
      .authGoogleEnrollment.findUniqueOrThrow({
        where: {
          tokenHash: secrets.hashToken(issued.token),
        },
      });

    return { input, issued, row };
  }

  async function complete(
    issued: Awaited<
      ReturnType<GoogleEnrollmentIssuanceService['issue']>
    >,
    name = username(),
  ) {
    return completion.complete(
      issued.token,
      issued.browserBinding,
      'Integration Test User',
      name,
    );
  }

  async function enrollment(id: string) {
    return database().authGoogleEnrollment
      .findUniqueOrThrow({ where: { id } });
  }

  async function databaseTime() {
    const rows = await database().$queryRaw<
      Array<{ now: Date }>
    >`
      SELECT date_trunc(
        'milliseconds',
        clock_timestamp() AT TIME ZONE 'UTC'
      ) AS "now"
    `;

    expect(rows).toHaveLength(1);

    return rows[0].now;
  }

  async function expire(id: string) {
    const now = await databaseTime();

    const createdAt = new Date(
      now.getTime() - 301000,
    );

    const expiresAt = new Date(
      createdAt.getTime() + 300000,
    );

    await database().authGoogleEnrollment.update({
      where: { id },
      data: {
        createdAt,
        expiresAt,
        consumedAt: null,
      },
    });
  }

  it('persists hashes without raw enrollment secrets', async () => {
    const { input, issued, row } = await issue();

    expect(Object.isFrozen(issued)).toBe(true);

    expect(Object.isFrozen(issued.timing)).toBe(true);

    expect(Object.keys(issued).sort()).toEqual([
      'browserBinding',
      'expiresAt',
      'fullName',
      'timing',
      'token',
    ]);

    expect(issued.token).not.toBe(issued.browserBinding);

    expect(row.tokenHash).toBe(
      secrets.hashToken(issued.token),
    );

    expect(row.browserBindingHash).toBe(
      secrets.hashBrowserBinding(issued.browserBinding),
    );

    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.browserBindingHash).toMatch(/^[0-9a-f]{64}$/);

    expect(JSON.stringify(row)).not.toContain(issued.token);

    expect(JSON.stringify(row)).not.toContain(
      issued.browserBinding,
    );

    expect(row.subject).toBe(input.subject);
    expect(row.email).toBe(input.email);
    expect(row.emailOwnership).toBe(input.emailOwnership);

    expect(row.consumedAt).toBeNull();

    expect(
      row.expiresAt.getTime() - row.createdAt.getTime(),
    ).toBe(300000);

    expect(issued.expiresAt).toBe(
      row.expiresAt.toISOString(),
    );
  });


  describe('verified Google name persistence and completion', () => {
    it.each([
      'Cricket Player',
      'José Álvarez',
      'रोहित भोसले',
      '李小龍',
      '界'.repeat(100),
      '😀'.repeat(100),
    ])('persists the exact verified name %s', async fullName => {
      const { issued, row } = await issue({
        ...identity(),
        fullName,
      });

      expect(issued.fullName).toBe(fullName);
      expect(row.fullName).toBe(fullName);

      const account = await completion.complete(
        issued.token,
        issued.browserBinding,
        undefined,
        username(),
      );

      expect(account.fullName).toBe(fullName);

      const user = await database().user.findUniqueOrThrow({
        where: { id: account.id },
      });

      expect(user.fullName).toBe(fullName);

      const consumed = await enrollment(row.id);

      expect(consumed.fullName).toBe(fullName);
      expect(consumed.consumedAt).not.toBeNull();
    });

    it('preserves the verified name against client substitution', async () => {
      const fullName = 'Verified Cricket Player';

      const { issued, row } = await issue({
        ...identity(),
        fullName,
      });

      const account = await completion.complete(
        issued.token,
        issued.browserBinding,
        'Substituted Name',
        username(),
      );

      expect(account.fullName).toBe(fullName);

      const user = await database().user.findUniqueOrThrow({
        where: { id: account.id },
      });

      expect(user.fullName).toBe(fullName);
      expect((await enrollment(row.id)).fullName).toBe(fullName);
    });

    it('persists null and accepts a normalized fallback name', async () => {
      const { issued, row } = await issue();

      expect(issued.fullName).toBeNull();
      expect(row.fullName).toBeNull();

      const account = await completion.complete(
        issued.token,
        issued.browserBinding,
        '  Fallback Cricket Player  ',
        username(),
      );

      expect(account.fullName).toBe('Fallback Cricket Player');

      const user = await database().user.findUniqueOrThrow({
        where: { id: account.id },
      });

      expect(user.fullName).toBe('Fallback Cricket Player');
      expect((await enrollment(row.id)).consumedAt).not.toBeNull();
    });

    it.each([
      undefined,
      null,
      '',
      ' ',
      'A',
      'A'.repeat(101),
      'Invalid\nName',
      123,
    ])('rejects invalid fallback %s without consuming enrollment', async fullName => {
      const { issued, row } = await issue();
      const before = await accountCounts(database());

      await expect(
        completion.complete(
          issued.token,
          issued.browserBinding,
          fullName,
          username(),
        ),
      ).rejects.toMatchObject({ status: 400 });

      expect(await accountCounts(database())).toEqual(before);
      expect(await enrollment(row.id)).toEqual(row);

      const account = await completion.complete(
        issued.token,
        issued.browserBinding,
        'Valid Retry Name',
        username(),
      );

      expect(account.fullName).toBe('Valid Retry Name');
      expect((await enrollment(row.id)).consumedAt).not.toBeNull();
    });

    it('rejects expired named enrollment without creating an account', async () => {
      const { issued, row } = await issue({
        ...identity(),
        fullName: 'Verified Cricket Player',
      });

      await expire(row.id);

      const before = await accountCounts(database());
      const expired = await enrollment(row.id);

      await expect(
        completion.complete(
          issued.token,
          issued.browserBinding,
          undefined,
          username(),
        ),
      ).rejects.toMatchObject({ status: 401 });

      expect(await accountCounts(database())).toEqual(before);
      expect(await enrollment(row.id)).toEqual(expired);
    });

    it('permits exactly one concurrent named enrollment completion', async () => {
      const fullName = 'Verified Concurrent Player';

      const { issued, row } = await issue({
        ...identity(),
        fullName,
      });

      const before = await accountCounts(database());

      const results = await Promise.allSettled(
        Array.from({ length: 5 }, () =>
          completion.complete(
            issued.token,
            issued.browserBinding,
            undefined,
            username(),
          ),
        ),
      );

      const successful = results.filter(
        result => result.status === 'fulfilled',
      );

      const rejected = results.filter(
        result => result.status === 'rejected',
      );

      expect(successful).toHaveLength(1);
      expect(rejected).toHaveLength(4);

      for (const result of successful) {
        expect(result.value.fullName).toBe(fullName);
      }

      for (const result of rejected) {
        expect(result.reason).toMatchObject({ status: 401 });
      }

      expect(await accountCounts(database())).toEqual([
        before[0] + 1,
        before[1],
        before[2],
        before[3] + 1,
        before[4],
      ]);

      const consumed = await enrollment(row.id);

      expect(consumed.fullName).toBe(fullName);
      expect(consumed.consumedAt).not.toBeNull();
    }, 20000);
  });

  it('issues independent concurrent enrollments', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => issue()),
    );

    expect(new Set(
      results.map(result => result.row.tokenHash),
    ).size).toBe(5);

    expect(new Set(
      results.map(result => result.row.browserBindingHash),
    ).size).toBe(5);
  });

  it('creates a verified Google account atomically', async () => {
    const { input, issued, row } = await issue();

    const before = await accountCounts(database());

    const account = await complete(issued);

    const user = await database().user.findUniqueOrThrow({
      where: { id: account.id },
    });

    const linked = await database()
      .authIdentity.findUniqueOrThrow({
        where: {
          provider_providerUserId: {
            provider: 'GOOGLE',
            providerUserId: input.subject,
          },
        },
      });

    expect(Object.isFrozen(account)).toBe(true);

    expect(account.email).toBe(input.email);
    expect(account.emailVerified).toBe(true);

    expect(user.passwordHash).toBeNull();
    expect(user.emailVerifiedAt).not.toBeNull();

    expect(linked.userId).toBe(user.id);

    const consumed = await enrollment(row.id);

    expect(consumed.consumedAt).not.toBeNull();

    expect(consumed.consumedAt!.getTime())
      .toBeLessThan(consumed.expiresAt.getTime());

    expect(await accountCounts(database())).toEqual([
      before[0] + 1,
      before[1],
      before[2],
      before[3] + 1,
      before[4],
    ]);
  });

  it('requires local verification for third-party email', async () => {
    const { issued } = await issue(
      identity('LOCAL_VERIFICATION_REQUIRED'),
    );

    const account = await complete(issued);

    expect(account.emailVerified).toBe(false);

    const user = await database().user.findUniqueOrThrow({
      where: { id: account.id },
    });

    expect(user.emailVerifiedAt).toBeNull();
    expect(user.passwordHash).toBeNull();
  });

  it('rejects replay without creating another account', async () => {
    const { issued, row } = await issue();

    await complete(issued);

    const before = await accountCounts(database());

    const consumed = await enrollment(row.id);

    await expect(complete(issued)).rejects.toMatchObject({
      status: 401,
    });

    expect(await accountCounts(database())).toEqual(before);

    expect((await enrollment(row.id)).consumedAt)
      .toEqual(consumed.consumedAt);
  });

  it('rejects a substituted browser binding', async () => {
    const first = await issue();
    const second = await issue();

    const before = await accountCounts(database());

    await expect(
      completion.complete(
        first.issued.token,
        second.issued.browserBinding,
        'Integration Test User',
        username(),
      ),
    ).rejects.toMatchObject({ status: 401 });

    expect(await accountCounts(database())).toEqual(before);

    expect((await enrollment(first.row.id)).consumedAt)
      .toBeNull();

    expect((await enrollment(second.row.id)).consumedAt)
      .toBeNull();
  });

  it('allows exactly one concurrent completion', async () => {
    const { issued, row } = await issue();

    const before = await accountCounts(database());

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => complete(issued)),
    );

    const fulfilled = results.filter(
      result => result.status === 'fulfilled',
    );

    const rejected = results.filter(
      result => result.status === 'rejected',
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(4);

    for (const result of rejected) {
      expect(result.reason).toMatchObject({ status: 401 });
    }

    expect(await accountCounts(database())).toEqual([
      before[0] + 1,
      before[1],
      before[2],
      before[3] + 1,
      before[4],
    ]);

    expect((await enrollment(row.id)).consumedAt)
      .not.toBeNull();
  }, 20000);

  it('preserves enrollment after a username conflict', async () => {
    const first = await issue();
    const second = await issue();

    const name = username();

    await complete(first.issued, name);

    const before = await accountCounts(database());

    await expect(
      complete(second.issued, name),
    ).rejects.toMatchObject({ status: 409 });

    expect(await accountCounts(database())).toEqual(before);

    expect((await enrollment(second.row.id)).consumedAt)
      .toBeNull();

    await complete(second.issued);

    expect((await enrollment(second.row.id)).consumedAt)
      .not.toBeNull();
  });

  it('rejects an existing email without linking accounts', async () => {
    const first = await issue();

    await complete(first.issued);

    const second = await issue({
      ...identity(),
      email: first.input.email,
    });

    const before = await accountCounts(database());

    await expect(
      complete(second.issued),
    ).rejects.toMatchObject({ status: 409 });

    expect(await accountCounts(database())).toEqual(before);

    expect((await enrollment(second.row.id)).consumedAt)
      .toBeNull();

    expect(await database().authIdentity.findUnique({
      where: {
        provider_providerUserId: {
          provider: 'GOOGLE',
          providerUserId: second.input.subject,
        },
      },
    })).toBeNull();
  });

  it('rolls back user creation on Google identity conflict', async () => {
    const first = await issue();

    await complete(first.issued);

    const second = await issue({
      ...identity(),
      subject: first.input.subject,
    });

    const before = await accountCounts(database());

    await expect(
      complete(second.issued),
    ).rejects.toMatchObject({ status: 409 });

    expect(await accountCounts(database())).toEqual(before);

    expect(await database().user.findUnique({
      where: { email: second.input.email },
    })).toBeNull();

    expect((await enrollment(second.row.id)).consumedAt)
      .toBeNull();
  });

  it('rejects expired enrollment without account creation', async () => {
    const { issued, row } = await issue();

    await expire(row.id);

    const before = await accountCounts(database());

    await expect(complete(issued)).rejects.toMatchObject({
      status: 401,
    });

    expect(await accountCounts(database())).toEqual(before);

    expect((await enrollment(row.id)).consumedAt)
      .toBeNull();
  });

  it('removes expired enrollment while preserving active records', async () => {
    const expired = await issue();
    const active = await issue();
    const consumed = await issue();

    await complete(consumed.issued);
    await expire(expired.row.id);

    const before = await accountCounts(database());

    const result = await cleanup.cleanupExpiredEnrollments();

    expect(Object.isFrozen(result)).toBe(true);
    expect(result.deletedEnrollments).toBeGreaterThan(0);
    expect(result.deletedEnrollments).toBeLessThanOrEqual(500);

    expect(await database().authGoogleEnrollment.findUnique({
      where: { id: expired.row.id },
    })).toBeNull();

    expect((await enrollment(active.row.id)).consumedAt)
      .toBeNull();

    expect((await enrollment(consumed.row.id)).consumedAt)
      .not.toBeNull();

    expect(await accountCounts(database())).toEqual(before);
  });

  it('performs no cleanup when already aborted', async () => {
    const { row } = await issue();

    await expire(row.id);

    const controller = new AbortController();

    controller.abort();

    expect(
      await cleanup.cleanupExpiredEnrollments(
        controller.signal,
      ),
    ).toEqual({ deletedEnrollments: 0 });

    expect((await enrollment(row.id)).id).toBe(row.id);
  });

  async function withLockedEnrollment(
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
        SELECT id
        FROM "AuthGoogleEnrollment"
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

  async function drainExpiredEnrollments() {
    for (let batch = 0; batch < 20; batch++) {
      const result = await cleanup.cleanupExpiredEnrollments();

      if (result.deletedEnrollments === 0) {
        return;
      }
    }

    throw new Error('Unexpected enrollment cleanup backlog.');
  }

  it('bounds enrollment completion lock waiting and permits recovery', async () => {
    const { issued, row } = await issue();

    const before = await accountCounts(database());

    await withLockedEnrollment(row.id, async () => {
      const started = performance.now();

      await expect(complete(issued)).rejects.toMatchObject({
        status: 503,
      });

      const elapsed = performance.now() - started;

      expect(elapsed).toBeGreaterThanOrEqual(2500);
      expect(elapsed).toBeLessThan(8000);

      console.log(
        'PASS: Enrollment lock timeout:',
        Math.round(elapsed),
        'ms',
      );

      expect(await accountCounts(database())).toEqual(before);
    });

    expect((await enrollment(row.id)).consumedAt).toBeNull();

    await complete(issued);

    expect((await enrollment(row.id)).consumedAt).not.toBeNull();
  }, 20000);

  it('rejects an enrollment with a future creation time', async () => {
    const { issued, row } = await issue();

    const now = await databaseTime();

    const createdAt = new Date(now.getTime() + 60000);

    await database().authGoogleEnrollment.update({
      where: { id: row.id },
      data: {
        createdAt,
        expiresAt: new Date(createdAt.getTime() + 300000),
      },
    });

    const before = await accountCounts(database());

    await expect(complete(issued)).rejects.toMatchObject({
      status: 401,
    });

    expect(await accountCounts(database())).toEqual(before);
    expect((await enrollment(row.id)).consumedAt).toBeNull();
  });

  it('rejects expiry occurring while completion waits for the row lock', async () => {
    const { issued, row } = await issue();

    const now = await databaseTime();

    const expiresAt = new Date(now.getTime() + 1200);

    await database().authGoogleEnrollment.update({
      where: { id: row.id },
      data: {
        createdAt: new Date(expiresAt.getTime() - 300000),
        expiresAt,
      },
    });

    const before = await accountCounts(database());

    let pending: Promise<unknown> | undefined;

    await withLockedEnrollment(row.id, async () => {
      pending = complete(issued).then(
        value => ({ value }),
        error => ({ error }),
      );

      await new Promise(resolve => setTimeout(resolve, 1600));
    });

    expect(await pending).toMatchObject({
      error: { status: 401 },
    });

    expect(await accountCounts(database())).toEqual(before);
    expect((await enrollment(row.id)).consumedAt).toBeNull();
  }, 15000);

  it('skips locked expired enrollments without blocking cleanup', async () => {
    await drainExpiredEnrollments();

    const locked = await issue();
    const available = await issue();

    await expire(locked.row.id);
    await expire(available.row.id);

    const before = await accountCounts(database());

    await withLockedEnrollment(locked.row.id, async () => {
      const result = await cleanup.cleanupExpiredEnrollments();

      expect(result.deletedEnrollments).toBe(1);

      expect((await enrollment(locked.row.id)).id)
        .toBe(locked.row.id);

      expect(await database().authGoogleEnrollment.findUnique({
        where: { id: available.row.id },
      })).toBeNull();
    });

    expect(
      await cleanup.cleanupExpiredEnrollments(),
    ).toEqual({ deletedEnrollments: 1 });

    expect(await accountCounts(database())).toEqual(before);
  }, 15000);

  it('does not double-count concurrent enrollment cleanup', async () => {
    await drainExpiredEnrollments();

    const fixtures = await Promise.all(
      Array.from({ length: 12 }, () => issue()),
    );

    for (const fixture of fixtures) {
      await expire(fixture.row.id);
    }

    const before = await accountCounts(database());

    const results = await Promise.all(
      Array.from(
        { length: 3 },
        () => cleanup.cleanupExpiredEnrollments(),
      ),
    );

    expect(results.reduce(
      (sum, result) => sum + result.deletedEnrollments,
      0,
    )).toBe(12);

    expect(await database().authGoogleEnrollment.count({
      where: {
        id: {
          in: fixtures.map(fixture => fixture.row.id),
        },
      },
    })).toBe(0);

    expect(await accountCounts(database())).toEqual(before);
  }, 20000);

  it('deletes expired consumed enrollments without deleting their accounts', async () => {
    await drainExpiredEnrollments();

    const { issued, row } = await issue();

    const account = await complete(issued);

    const now = await databaseTime();

    const createdAt = new Date(now.getTime() - 301000);

    await database().authGoogleEnrollment.update({
      where: { id: row.id },
      data: {
        createdAt,
        expiresAt: new Date(createdAt.getTime() + 300000),
        consumedAt: new Date(createdAt.getTime() + 1000),
      },
    });

    const before = await accountCounts(database());

    expect(
      await cleanup.cleanupExpiredEnrollments(),
    ).toEqual({ deletedEnrollments: 1 });

    expect(await database().authGoogleEnrollment.findUnique({
      where: { id: row.id },
    })).toBeNull();

    expect(await database().user.findUnique({
      where: { id: account.id },
    })).not.toBeNull();

    expect(await accountCounts(database())).toEqual(before);
  });

  it('enforces database hash format constraints', async () => {
    const { row } = await issue();

    await expect(
      database().authGoogleEnrollment.update({
        where: { id: row.id },
        data: { tokenHash: 'invalid-hash' },
      }),
    ).rejects.toThrow();

    await expect(
      database().authGoogleEnrollment.update({
        where: { id: row.id },
        data: { browserBindingHash: 'invalid-hash' },
      }),
    ).rejects.toThrow();

    const unchanged = await enrollment(row.id);

    expect(unchanged.tokenHash).toBe(row.tokenHash);
    expect(unchanged.browserBindingHash).toBe(row.browserBindingHash);
  });

  it('enforces enrollment expiry and consumption constraints', async () => {
    const { row } = await issue();

    await expect(
      database().authGoogleEnrollment.update({
        where: { id: row.id },
        data: {
          expiresAt: new Date(row.createdAt.getTime() - 1),
        },
      }),
    ).rejects.toThrow();

    await expect(
      database().authGoogleEnrollment.update({
        where: { id: row.id },
        data: {
          expiresAt: new Date(row.createdAt.getTime() + 300001),
        },
      }),
    ).rejects.toThrow();

    await expect(
      database().authGoogleEnrollment.update({
        where: { id: row.id },
        data: {
          consumedAt: row.expiresAt,
        },
      }),
    ).rejects.toThrow();

    const unchanged = await enrollment(row.id);

    expect(unchanged.expiresAt).toEqual(row.expiresAt);
    expect(unchanged.consumedAt).toBeNull();
  });

  it('prevents duplicate enrollment token hashes', async () => {
    const first = await issue();
    const second = await issue();

    await expect(
      database().authGoogleEnrollment.update({
        where: { id: second.row.id },
        data: { tokenHash: first.row.tokenHash },
      }),
    ).rejects.toThrow();

    expect((await enrollment(second.row.id)).tokenHash)
      .toBe(second.row.tokenHash);
  });


  async function withEnrollmentFailure(
    id: string,
    event: 'UPDATE' | 'DELETE',
    operation: () => Promise<void>,
  ) {
    const db = database();

    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );

    const suffix = randomUUID()
      .replace(/-/g, '')
      .slice(0, 16);

    const fn = 'get_fail_' + suffix;
    const trigger = 'get_trigger_' + suffix;

    expect(fn).toMatch(/^get_fail_[0-9a-f]{16}$/);
    expect(trigger).toMatch(/^get_trigger_[0-9a-f]{16}$/);

    const record = event === 'UPDATE' ? 'NEW' : 'OLD';

    const triggerEvent = event === 'UPDATE'
      ? 'UPDATE OF "consumedAt"'
      : 'DELETE';

    await db.$executeRawUnsafe(
      'CREATE FUNCTION "' + fn + '"() ' +
      'RETURNS trigger LANGUAGE plpgsql AS $$ ' +
      'BEGIN IF ' + record + ".id = '" + id + "'::uuid " +
      "THEN RAISE EXCEPTION 'Synthetic enrollment failure'; " +
      'END IF; RETURN ' + record + '; END; $$',
    );

    try {
      await db.$executeRawUnsafe(
        'CREATE TRIGGER "' + trigger + '" BEFORE ' +
        triggerEvent + ' ON "AuthGoogleEnrollment" ' +
        'FOR EACH ROW EXECUTE FUNCTION "' + fn + '"()',
      );

      try {
        await operation();
      } finally {
        await db.$executeRawUnsafe(
          'DROP TRIGGER IF EXISTS "' + trigger +
          '" ON "AuthGoogleEnrollment"',
        );
      }
    } finally {
      await db.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS "' + fn + '"()',
      );
    }
  }

  it('rolls back account and identity creation when consumption fails', async () => {
    const { input, issued, row } = await issue();

    const db = database();
    const before = await accountCounts(db);
    const name = username();

    await withEnrollmentFailure(
      row.id,
      'UPDATE',
      async () => {
        await expect(
          complete(issued, name),
        ).rejects.toMatchObject({
          status: 503,
          message: 'Google authentication is temporarily unavailable.',
        });

        expect(await accountCounts(db)).toEqual(before);

        expect(await enrollment(row.id)).toEqual(row);

        expect(await db.user.findUnique({
          where: { email: input.email },
        })).toBeNull();

        expect(await db.authIdentity.findUnique({
          where: {
            provider_providerUserId: {
              provider: 'GOOGLE',
              providerUserId: input.subject,
            },
          },
        })).toBeNull();
      },
    );

    const account = await complete(issued, name);

    expect(account.email).toBe(input.email);

    expect((await enrollment(row.id)).consumedAt)
      .not.toBeNull();

    expect(await accountCounts(db)).toEqual([
      before[0] + 1,
      before[1],
      before[2],
      before[3] + 1,
      before[4],
    ]);
  }, 20000);

  it('rolls back the entire cleanup batch on deletion failure', async () => {
    await drainExpiredEnrollments();

    const db = database();

    const first = await issue();
    const second = await issue();

    await expire(first.row.id);
    await expire(second.row.id);

    const firstBefore = await enrollment(first.row.id);
    const secondBefore = await enrollment(second.row.id);

    const before = await accountCounts(db);
    const enrollmentCount = await db.authGoogleEnrollment.count();

    await withEnrollmentFailure(
      second.row.id,
      'DELETE',
      async () => {
        await expect(
          cleanup.cleanupExpiredEnrollments(),
        ).rejects.toThrow(
          'Google enrollment cleanup unavailable.',
        );

        expect(await enrollment(first.row.id))
          .toEqual(firstBefore);

        expect(await enrollment(second.row.id))
          .toEqual(secondBefore);

        expect(await db.authGoogleEnrollment.count())
          .toBe(enrollmentCount);

        expect(await accountCounts(db)).toEqual(before);
      },
    );

    expect(
      await cleanup.cleanupExpiredEnrollments(),
    ).toEqual({ deletedEnrollments: 2 });

    expect(await db.authGoogleEnrollment.count({
      where: {
        id: { in: [first.row.id, second.row.id] },
      },
    })).toBe(0);

    expect(await accountCounts(db)).toEqual(before);
  }, 20000);

  it('limits each enrollment cleanup batch to 500 records', async () => {
    await drainExpiredEnrollments();

    const db = database();
    const active = await issue();
    const before = await accountCounts(db);

    const now = await databaseTime();

    const createdAt = new Date(now.getTime() - 301000);
    const expiresAt = new Date(now.getTime() - 1000);

    const fixtures = Array.from({ length: 501 }, () => {
      const generated = secrets.generate();

      return {
        id: randomUUID(),
        tokenHash: generated.tokenHash,
        browserBindingHash: generated.browserBindingHash,
        ...identity(),
        createdAt,
        expiresAt,
        consumedAt: null,
      };
    });

    expect(await db.authGoogleEnrollment.createMany({
      data: fixtures,
    })).toEqual({ count: 501 });

    const ids = fixtures.map(row => row.id);

    expect(
      await cleanup.cleanupExpiredEnrollments(),
    ).toEqual({ deletedEnrollments: 500 });

    expect(await db.authGoogleEnrollment.count({
      where: { id: { in: ids } },
    })).toBe(1);

    expect(
      await cleanup.cleanupExpiredEnrollments(),
    ).toEqual({ deletedEnrollments: 1 });

    expect(await db.authGoogleEnrollment.count({
      where: { id: { in: ids } },
    })).toBe(0);

    expect(
      await cleanup.cleanupExpiredEnrollments(),
    ).toEqual({ deletedEnrollments: 0 });

    expect(await enrollment(active.row.id))
      .toEqual(active.row);

    expect(await accountCounts(db)).toEqual(before);
  }, 20000);

});
