import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';

import { PrismaService } from '../src/prisma.service.js';

import {
  AccountLoginReleaseService,
} from '../src/auth/rate-limit/account-login-release.service.js';

import {
  AccountLoginFailureService,
} from '../src/auth/rate-limit/account-login-failure.service.js';

import {
  createAccountLoginThrottleKey,
  getLoginReservationExpiry,
  getLoginFailureExpiry,
} from '../src/auth/rate-limit/account-login-rate-limit.policy.js';

import {
  readAccountLoginDatabaseTime,
  MAX_LOGIN_FAILURE_SEQUENCE,
  ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
  configureAccountLoginTransaction,
  lockAccountLoginThrottle,
} from '../src/auth/rate-limit/account-login-transaction.policy.js';

const expectedDatabase =
  process.env['LOGIN_TEST_DATABASE'];

const expectedOid =
  process.env['LOGIN_TEST_DATABASE_OID'];

const databaseUrl =
  process.env['DATABASE_URL'];

let prisma: PrismaService | undefined;

let release: AccountLoginReleaseService;
let failure: AccountLoginFailureService;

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

type Parent = Awaited<ReturnType<typeof createParent>>;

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

describe('Account login release PostgreSQL', () => {
  beforeAll(async () => {
    validateConnectionConfiguration();

    prisma = new PrismaService();

    await prisma.onModuleInit();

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

    release = new AccountLoginReleaseService(prisma);
    failure = new AccountLoginFailureService(prisma);

    databaseVerified = true;

    console.log(
      `PASS: Isolated database verified: ${expectedDatabase}|public|${expectedOid}`,
    );
  }, 15000);

  afterAll(async () => {
    databaseVerified = false;
    await prisma?.onApplicationShutdown();
  }, 15000);

  it('deletes only the active target reservation', async () => {
    const parent = await createParent(3n);

    const target = await createReservation(parent);
    await createReservation(parent);
    await createFailedAttempt(parent, 3n);

    const before = await snapshot(parent);

    expect(
      await release.releaseReservation(
        parent.userId,
        target.id,
      ),
    ).toEqual({ status: 'RELEASED' });

    expect(await snapshot(parent)).toEqual({
      parent: before.parent,
      attempts: before.attempts.filter(
        row => row.id !== target.id,
      ),
    });
  });

  it('returns not found on repeated release', async () => {
    const parent = await createParent();
    const target = await createReservation(parent);

    expect(
      await release.releaseReservation(
        parent.userId,
        target.id,
      ),
    ).toEqual({ status: 'RELEASED' });

    const before = await snapshot(parent);

    expect(
      await release.releaseReservation(
        parent.userId,
        target.id,
      ),
    ).toEqual({
      status: 'RESERVATION_NOT_FOUND',
    });

    expect(await snapshot(parent)).toEqual(before);
  });

  it('does not create a missing throttle parent', async () => {
    const userId = randomUUID();
    const key = createAccountLoginThrottleKey(userId);

    expect(
      await release.releaseReservation(
        userId,
        randomUUID(),
      ),
    ).toEqual({
      status: 'RESERVATION_NOT_FOUND',
    });

    expect(
      await db().authLoginThrottle.findUnique({
        where: { key },
      }),
    ).toBeNull();
  });

  it('preserves an existing parent for a missing reservation', async () => {
    const parent = await createParent(7n);
    await createReservation(parent);

    const before = await snapshot(parent);

    expect(
      await release.releaseReservation(
        parent.userId,
        randomUUID(),
      ),
    ).toEqual({
      status: 'RESERVATION_NOT_FOUND',
    });

    expect(await snapshot(parent)).toEqual(before);
  });

  it('preserves expired reservations', async () => {
    const parent = await createParent();
    const target = await createReservation(parent, 61000);

    const before = await snapshot(parent);

    expect(
      await release.releaseReservation(
        parent.userId,
        target.id,
      ),
    ).toEqual({
      status: 'RESERVATION_EXPIRED',
    });

    expect(await snapshot(parent)).toEqual(before);
  });

  it('preserves active recorded failures', async () => {
    const parent = await createParent(5n);
    const target = await createFailedAttempt(parent, 5n);

    const before = await snapshot(parent);

    expect(
      await release.releaseReservation(
        parent.userId,
        target.id,
      ),
    ).toEqual({
      status: 'ALREADY_RECORDED',
    });

    expect(await snapshot(parent)).toEqual(before);
  });

  it('preserves expired recorded failures', async () => {
    const parent = await createParent(5n);

    const target = await createFailedAttempt(
      parent,
      5n,
      901000,
    );

    const before = await snapshot(parent);

    expect(
      await release.releaseReservation(
        parent.userId,
        target.id,
      ),
    ).toEqual({
      status: 'RESERVATION_EXPIRED',
    });

    expect(await snapshot(parent)).toEqual(before);
  });

  it('cannot release another account reservation', async () => {
    const first = await createParent();
    const second = await createParent(2n);

    await createReservation(first);
    const target = await createReservation(second);

    const firstBefore = await snapshot(first);
    const secondBefore = await snapshot(second);

    expect(
      await release.releaseReservation(
        first.userId,
        target.id,
      ),
    ).toEqual({
      status: 'RESERVATION_NOT_FOUND',
    });

    expect(await snapshot(first)).toEqual(firstBefore);
    expect(await snapshot(second)).toEqual(secondBefore);
  });

  it('normalizes uppercase UUID identifiers', async () => {
    const parent = await createParent();
    const target = await createReservation(parent);

    expect(
      await release.releaseReservation(
        parent.userId.toUpperCase(),
        target.id.toUpperCase(),
      ),
    ).toEqual({ status: 'RELEASED' });

    expect(
      await db().authLoginAttempt.findUnique({
        where: { id: target.id },
      }),
    ).toBeNull();
  });

  it('preserves the maximum parent sequence', async () => {
    const parent = await createParent(
      MAX_LOGIN_FAILURE_SEQUENCE,
    );

    const target = await createReservation(parent);

    const before = await snapshot(parent);

    expect(
      await release.releaseReservation(
        parent.userId,
        target.id,
      ),
    ).toEqual({ status: 'RELEASED' });

    expect(await snapshot(parent)).toEqual({
      parent: before.parent,
      attempts: [],
    });
  });

  it('preserves a failure recorded through the actual service', async () => {
    const parent = await createParent(4n);
    const target = await createReservation(parent);

    expect(
      await failure.recordFailure(
        parent.userId,
        target.id,
      ),
    ).toEqual({ status: 'RECORDED' });

    const before = await snapshot(parent);

    expect(before.parent.sequence).toBe(5n);
    expect(before.attempts).toHaveLength(1);
    expect(before.attempts[0].status).toBe('FAILED');
    expect(before.attempts[0].failureSequence).toBe(5n);

    expect(
      await release.releaseReservation(
        parent.userId,
        target.id,
      ),
    ).toEqual({
      status: 'ALREADY_RECORDED',
    });

    expect(await snapshot(parent)).toEqual(before);
  });

  function settle<T>(
    operation: Promise<T>,
  ): Promise<PromiseSettledResult<T>> {
    return operation.then(
      value => ({ status: 'fulfilled', value } as const),
      reason => ({ status: 'rejected', reason } as const),
    );
  }

  function fulfilled<T>(
    result: PromiseSettledResult<T>,
  ): T {
    if (result.status !== 'fulfilled') {
      throw result.reason;
    }

    return result.value;
  }

  async function observeWaiter(
    blockerPid: number,
    deadline: number,
  ): Promise<number> {
    while (performance.now() < deadline) {
      const rows = await db().$queryRaw<
        Array<{ pid: number; query: string }>
      >`
        SELECT activity.pid, activity.query
        FROM pg_stat_activity AS activity
        WHERE activity.datname = current_database()
          AND activity.wait_event_type = 'Lock'
          AND ${blockerPid}::integer =
              ANY(pg_blocking_pids(activity.pid))
      `;

      const matching = rows.filter(
        row => row.query.includes('"AuthLoginThrottle"')
          && row.query.includes('FOR UPDATE'),
      );

      if (matching.length === 1) {
        return matching[0].pid;
      }

      await delay(10);
    }

    throw new Error(
      'Expected PostgreSQL limiter lock contention not observed.',
    );
  }

  async function concurrentOperations(
    parent: Parent,
    first: () => Promise<{ status: string }>,
    second: () => Promise<{ status: string }>,
  ) {
    const pending: Array<
      Promise<PromiseSettledResult<{ status: string }>>
    > = [];

    try {
      await db().$transaction(async tx => {
        await configureAccountLoginTransaction(tx);

        const [coordinator] = await tx.$queryRaw<
          Array<{ pid: number }>
        >`SELECT pg_backend_pid() AS pid`;

        expect(
          await lockAccountLoginThrottle(tx, parent.key),
        ).not.toBeNull();

        const deadline = performance.now() + 2000;

        pending.push(settle(first()));

        const firstPid = await observeWaiter(
          coordinator.pid,
          deadline,
        );

        expect(firstPid).not.toBe(coordinator.pid);

        pending.push(settle(second()));

        const secondPid = await observeWaiter(
          firstPid,
          deadline,
        );

        expect(secondPid).not.toBe(firstPid);
        expect(secondPid).not.toBe(coordinator.pid);
      }, ACCOUNT_LOGIN_TRANSACTION_OPTIONS);

      return (await Promise.all(pending)).map(
        result => fulfilled(result),
      );
    } finally {
      await Promise.all(pending);
    }
  }

  it('serializes two concurrent releases', async () => {
    const parent = await createParent(3n);
    const target = await createReservation(parent);
    await createFailedAttempt(parent, 3n);

    const before = await snapshot(parent);

    const results = await concurrentOperations(
      parent,
      () => release.releaseReservation(
        parent.userId, target.id,
      ),
      () => release.releaseReservation(
        parent.userId, target.id,
      ),
    );

    expect(results).toEqual([
      { status: 'RELEASED' },
      { status: 'RESERVATION_NOT_FOUND' },
    ]);

    expect(await snapshot(parent)).toEqual({
      parent: before.parent,
      attempts: before.attempts.filter(
        row => row.id !== target.id,
      ),
    });
  }, 15000);

  it('serializes release before failure recording', async () => {
    const parent = await createParent(4n);
    const target = await createReservation(parent);
    await createFailedAttempt(parent, 4n);

    const before = await snapshot(parent);

    const results = await concurrentOperations(
      parent,
      () => release.releaseReservation(
        parent.userId, target.id,
      ),
      () => failure.recordFailure(
        parent.userId, target.id,
      ),
    );

    expect(results).toEqual([
      { status: 'RELEASED' },
      { status: 'RESERVATION_NOT_FOUND' },
    ]);

    expect(await snapshot(parent)).toEqual({
      parent: before.parent,
      attempts: before.attempts.filter(
        row => row.id !== target.id,
      ),
    });
  }, 15000);

  it('serializes failure recording before release', async () => {
    const parent = await createParent(4n);
    const target = await createReservation(parent);
    const existing = await createFailedAttempt(parent, 4n);

    const results = await concurrentOperations(
      parent,
      () => failure.recordFailure(
        parent.userId, target.id,
      ),
      () => release.releaseReservation(
        parent.userId, target.id,
      ),
    );

    expect(results).toEqual([
      { status: 'RECORDED' },
      { status: 'ALREADY_RECORDED' },
    ]);

    const after = await snapshot(parent);

    expect(after.parent.sequence).toBe(5n);
    expect(after.attempts).toHaveLength(2);

    expect(
      after.attempts.find(row => row.id === existing.id),
    ).toEqual(existing);

    const recorded = after.attempts.find(
      row => row.id === target.id,
    );

    expect(recorded).toMatchObject({
      status: 'FAILED',
      failureSequence: 5n,
      throttleKey: parent.key,
      createdAt: target.createdAt,
    });

    expect(recorded?.failedAt).toBeInstanceOf(Date);

    expect(recorded?.expiresAt).toEqual(
      getLoginFailureExpiry(recorded?.failedAt),
    );
  }, 15000);

  it('permits unrelated account release while another account is locked', async () => {
    const first = await createParent();
    const second = await createParent();

    await createReservation(first);
    const target = await createReservation(second);

    const firstBefore = await snapshot(first);
    const secondBefore = await snapshot(second);

    await db().$transaction(async tx => {
      await configureAccountLoginTransaction(tx);

      expect(
        await lockAccountLoginThrottle(tx, first.key),
      ).not.toBeNull();

      expect(
        await release.releaseReservation(
          second.userId, target.id,
        ),
      ).toEqual({ status: 'RELEASED' });

      expect(await snapshot(first)).toEqual(firstBefore);

      expect(await snapshot(second)).toEqual({
        parent: secondBefore.parent,
        attempts: [],
      });
    }, ACCOUNT_LOGIN_TRANSACTION_OPTIONS);
  }, 15000);

  it('sanitizes PostgreSQL lock timeout and permits retry', async () => {
    const parent = await createParent(3n);
    const target = await createReservation(parent);
    await createFailedAttempt(parent, 3n);

    const before = await snapshot(parent);

    let pending:
      | Promise<PromiseSettledResult<{ status: string }>>
      | undefined;

    try {
      await db().$transaction(async tx => {
        await configureAccountLoginTransaction(tx);

        const [coordinator] = await tx.$queryRaw<
          Array<{ pid: number }>
        >`SELECT pg_backend_pid() AS pid`;

        expect(
          await lockAccountLoginThrottle(tx, parent.key),
        ).not.toBeNull();

        const started = performance.now();

        pending = settle(
          release.releaseReservation(
            parent.userId, target.id,
          ),
        );

        await observeWaiter(
          coordinator.pid,
          started + 2000,
        );

        const result = await pending;

        expect(result.status).toBe('rejected');

        if (result.status !== 'rejected') {
          throw new Error('Expected lock timeout rejection');
        }

        expect(result.reason).toMatchObject({
          status: 503,
          message: 'Authentication temporarily unavailable. Please try again.',
        });

        const elapsed = performance.now() - started;

        expect(elapsed).toBeGreaterThanOrEqual(2800);
        expect(elapsed).toBeLessThan(9000);

        expect(await snapshot(parent)).toEqual(before);
      }, ACCOUNT_LOGIN_TRANSACTION_OPTIONS);
    } finally {
      if (pending) {
        await pending;
      }
    }

    expect(
      await release.releaseReservation(
        parent.userId, target.id,
      ),
    ).toEqual({ status: 'RELEASED' });

    expect(await snapshot(parent)).toEqual({
      parent: before.parent,
      attempts: before.attempts.filter(
        row => row.id !== target.id,
      ),
    });
  }, 15000);

  async function verifyControlledDeleteFailure(
    mode: 'AFTER_DELETE' | 'SUPPRESS_DELETE',
  ) {
    const parent = await createParent(6n);
    const target = await createReservation(parent);

    await createReservation(parent);
    await createFailedAttempt(parent, 6n);

    const before = await snapshot(parent);

    const functionName =
      'login_release_test_failure_fn';

    const triggerName =
      'login_release_test_failure';

    let functionCreated = false;
    let triggerCreated = false;

    try {
      const body = mode === 'AFTER_DELETE'
        ? "RAISE EXCEPTION 'Synthetic release rollback';"
        : 'RETURN NULL;';

      const timing = mode === 'AFTER_DELETE'
        ? 'AFTER'
        : 'BEFORE';

      await db().$executeRawUnsafe(`
        CREATE FUNCTION public.${functionName}()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $function$
        BEGIN
          IF OLD."id" = '${target.id}'::uuid THEN
            ${body}
          END IF;

          RETURN OLD;
        END;
        $function$
      `);

      functionCreated = true;

      await db().$executeRawUnsafe(`
        CREATE TRIGGER ${triggerName}
        ${timing} DELETE
        ON public."AuthLoginAttempt"
        FOR EACH ROW
        EXECUTE FUNCTION public.${functionName}()
      `);

      triggerCreated = true;

      await expect(
        release.releaseReservation(
          parent.userId,
          target.id,
        ),
      ).rejects.toMatchObject({
        status: 503,
        message: 'Authentication temporarily unavailable. Please try again.',
      });

      expect(await snapshot(parent)).toEqual(before);

      console.log(
        'PASS: Controlled deletion failure preserved persisted state.',
      );
    } finally {
      try {
        if (triggerCreated) {
          await db().$executeRawUnsafe(`
            DROP TRIGGER ${triggerName}
            ON public."AuthLoginAttempt"
          `);
        }
      } finally {
        if (functionCreated) {
          await db().$executeRawUnsafe(`
            DROP FUNCTION public.${functionName}()
          `);
        }
      }
    }

    const objects = await db().$queryRaw<
      Array<{
        triggerCount: string;
        functionCount: string;
      }>
    >`
      SELECT
        (
          SELECT COUNT(*)::text
          FROM pg_trigger
          WHERE tgname = ${triggerName}
            AND tgrelid =
              'public."AuthLoginAttempt"'::regclass
        ) AS "triggerCount",
        (
          SELECT COUNT(*)::text
          FROM pg_proc AS p
          JOIN pg_namespace AS n
            ON n.oid = p.pronamespace
          WHERE p.proname = ${functionName}
            AND n.nspname = 'public'
        ) AS "functionCount"
    `;

    expect(objects).toEqual([{
      triggerCount: '0',
      functionCount: '0',
    }]);

    expect(
      await release.releaseReservation(
        parent.userId,
        target.id,
      ),
    ).toEqual({ status: 'RELEASED' });

    expect(await snapshot(parent)).toEqual({
      parent: before.parent,
      attempts: before.attempts.filter(
        row => row.id !== target.id,
      ),
    });
  }

  it('rolls back deletion after a controlled PostgreSQL trigger failure', async () => {
    await verifyControlledDeleteFailure('AFTER_DELETE');
  }, 15000);

  it('rejects a suppressed deletion and permits retry', async () => {
    await verifyControlledDeleteFailure('SUPPRESS_DELETE');
  }, 15000);

  it('rechecks reservation expiry after acquiring the limiter lock', async () => {
    const parent = await createParent(2n);

    let targetId: string | undefined;

    let before:
      | Awaited<ReturnType<typeof snapshot>>
      | undefined;

    let pending:
      | Promise<PromiseSettledResult<{ status: string }>>
      | undefined;

    try {
      await db().$transaction(async tx => {
        await configureAccountLoginTransaction(tx);

        const [coordinator] = await tx.$queryRaw<
          Array<{ pid: number }>
        >`SELECT pg_backend_pid() AS pid`;

        expect(
          await lockAccountLoginThrottle(tx, parent.key),
        ).not.toBeNull();

        // Create a reservation with approximately two
        // seconds of remaining validity.
        const now = await readAccountLoginDatabaseTime(tx);

        const createdAt = new Date(
          now.getTime() - 58000,
        );

        // Insert the fixture through the coordinator
        // transaction, then commit before starting
        // the competing release.
        const target = await tx.authLoginAttempt.create({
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

        targetId = target.id;

        expect(coordinator.pid).toBeGreaterThan(0);
      }, ACCOUNT_LOGIN_TRANSACTION_OPTIONS);

      if (!targetId) {
        throw new Error('Missing reservation fixture');
      }

      const reservationId = targetId;

      before = await snapshot(parent);

      const target = before.attempts.find(
        row => row.id === reservationId,
      );

      if (!target) {
        throw new Error('Missing persisted reservation');
      }

      await db().$transaction(async tx => {
        await configureAccountLoginTransaction(tx);

        const [coordinator] = await tx.$queryRaw<
          Array<{ pid: number }>
        >`SELECT pg_backend_pid() AS pid`;

        expect(
          await lockAccountLoginThrottle(tx, parent.key),
        ).not.toBeNull();

        const initialTime =
          await readAccountLoginDatabaseTime(tx);

        expect(initialTime.getTime())
          .toBeLessThan(target.expiresAt.getTime());

        const started = performance.now();

        pending = settle(
          release.releaseReservation(
            parent.userId,
            reservationId,
          ),
        );

        await observeWaiter(
          coordinator.pid,
          started + 1000,
        );

        const waitingTime =
          await readAccountLoginDatabaseTime(tx);

        expect(waitingTime.getTime())
          .toBeLessThan(target.expiresAt.getTime());

        while (true) {
          const current =
            await readAccountLoginDatabaseTime(tx);

          if (
            current.getTime() >= target.expiresAt.getTime()
          ) {
            break;
          }

          if (performance.now() - started > 2400) {
            throw new Error(
              'Expiry observation exceeded safe lock budget',
            );
          }

          await delay(10);
        }

        expect(performance.now() - started)
          .toBeLessThan(2600);
      }, ACCOUNT_LOGIN_TRANSACTION_OPTIONS);

      if (!pending || !before) {
        throw new Error('Missing controlled expiry evidence');
      }

      expect(fulfilled(await pending)).toEqual({
        status: 'RESERVATION_EXPIRED',
      });

      expect(await snapshot(parent)).toEqual(before);
    } finally {
      if (pending) {
        await pending;
      }
    }
  }, 15000);
});
