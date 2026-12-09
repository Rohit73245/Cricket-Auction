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


import {
  AccountLoginReservationService,
} from '../src/auth/rate-limit/account-login-reservation.service.js';

import {
  AccountLoginFailureService,
} from '../src/auth/rate-limit/account-login-failure.service.js';

import {
  AccountLoginReleaseService,
} from '../src/auth/rate-limit/account-login-release.service.js';

import {
  createAccountLoginThrottleKey,
  getLoginReservationExpiry,
} from '../src/auth/rate-limit/account-login-rate-limit.policy.js';

import {
  readAccountLoginDatabaseTime,
} from '../src/auth/rate-limit/account-login-transaction.policy.js';

import {
  setTimeout as delay,
} from 'node:timers/promises';

import {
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
    !/^cricket_login_test_[0-9a-f]{16}$/.test(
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

describe('Account login success PostgreSQL', () => {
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

    expect(await prisma.authLoginThrottle.count()).toBe(0);
    expect(await prisma.authLoginAttempt.count()).toBe(0);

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


  const invalidCredentials = {
    status: 401,
    message: 'Invalid authentication credentials.',
  };

  const unavailable = {
    status: 503,
    message: 'Authentication temporarily unavailable. Please try again.',
  };

  async function reserve(userId: string) {
    requireVerifiedDatabase();

    const result =
      await new AccountLoginReservationService(prisma)
        .reserve(userId);

    if (result.status !== 'RESERVED') {
      throw new Error('Synthetic reservation not created');
    }

    return result;
  }

  async function fixture() {
    const account = await createVerifiedAccount();
    const reservation = await reserve(account.userId);

    return {
      ...account,
      reservationId: reservation.reservationId,
      key: createAccountLoginThrottleKey(account.userId),
    };
  }

  type Fixture = Awaited<ReturnType<typeof fixture>>;

  async function snapshot(f: Fixture) {
    requireVerifiedDatabase();

    return {
      parent: await prisma.authLoginThrottle.findUnique({
        where: { key: f.key },
      }),

      attempts: await prisma.authLoginAttempt.findMany({
        where: { throttleKey: f.key },
        orderBy: { id: 'asc' },
      }),

      sessions: await prisma.authSession.findMany({
        where: { userId: f.userId },
        orderBy: { id: 'asc' },
      }),
    };
  }

  function finalize(
    f: Fixture,
    reservationId = f.reservationId,
  ) {
    requireVerifiedDatabase();

    return sessions.createForVerifiedPasswordWithReservation(
      f.userId,
      f.passwordHash,
      reservationId,
    );
  }

  it('verifies the isolated PostgreSQL database', () => {
    expect(databaseVerified).toBe(true);
  });

  it('consumes a reservation and persists a committed session', async () => {
    const f = await fixture();
    const before = await snapshot(f);

    const result = await finalize(f);
    const after = await snapshot(f);

    expect(before.attempts).toHaveLength(1);
    expect(before.sessions).toHaveLength(0);

    expect(after.parent).toEqual(before.parent);
    expect(after.attempts).toHaveLength(0);
    expect(after.sessions).toHaveLength(1);

    const stored = after.sessions[0];

    expect(stored.id).toBe(result.sessionId);
    expect(stored.userId).toBe(f.userId);
    expect(stored.revokedAt).toBeNull();

    expect(stored.createdAt.toISOString()).toBe(
      result.createdAt,
    );

    expect(stored.expiresAt.toISOString()).toBe(
      result.expiresAt,
    );

    expect(
      stored.expiresAt.getTime()
      - stored.createdAt.getTime(),
    ).toBe(thirtyDaysMs);

    expect(isCanonicalRefreshToken(result.refreshToken))
      .toBe(true);

    expect(isCanonicalRefreshTokenHash(stored.refreshTokenHash))
      .toBe(true);

    expect(stored.refreshTokenHash).toBe(
      createHash('sha256')
        .update(result.refreshToken)
        .digest('hex'),
    );

    expect(JSON.stringify(stored))
      .not.toContain(result.refreshToken);

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('preserves recorded failures and unrelated reservations', async () => {
    const f = await fixture();

    const other = await reserve(f.userId);
    const failed = await reserve(f.userId);

    const failure =
      new AccountLoginFailureService(prisma);

    expect(
      await failure.recordFailure(
        f.userId,
        failed.reservationId,
      ),
    ).toEqual({ status: 'RECORDED' });

    const before = await snapshot(f);

    await finalize(f);

    const after = await snapshot(f);

    expect(after.parent).toEqual(before.parent);

    expect(after.attempts).toEqual(
      before.attempts.filter(
        row => row.id !== f.reservationId,
      ),
    );

    expect(after.attempts).toHaveLength(2);

    expect(after.attempts).toContainEqual(
      expect.objectContaining({
        id: other.reservationId,
        status: 'RESERVED',
      }),
    );

    expect(after.attempts).toContainEqual(
      expect.objectContaining({
        id: failed.reservationId,
        status: 'FAILED',
      }),
    );

    expect(after.sessions).toHaveLength(1);
  });

  it('rejects a missing reservation without changing state', async () => {
    const f = await fixture();
    const before = await snapshot(f);

    await expect(
      finalize(f, randomUUID()),
    ).rejects.toMatchObject(invalidCredentials);

    expect(await snapshot(f)).toEqual(before);
  });

  it('rejects an already consumed reservation', async () => {
    const f = await fixture();

    await finalize(f);

    const before = await snapshot(f);

    await expect(
      finalize(f),
    ).rejects.toMatchObject(invalidCredentials);

    expect(await snapshot(f)).toEqual(before);
    expect(before.sessions).toHaveLength(1);
  });

  it('rejects an expired reservation without deleting it', async () => {
    const f = await fixture();

    const now = await prisma.$transaction(
      tx => readAccountLoginDatabaseTime(tx),
    );

    const createdAt = new Date(now.getTime() - 61000);

    await prisma.authLoginAttempt.update({
      where: { id: f.reservationId },
      data: {
        createdAt,
        expiresAt: getLoginReservationExpiry(createdAt),
      },
    });

    const before = await snapshot(f);

    await expect(
      finalize(f),
    ).rejects.toMatchObject(invalidCredentials);

    expect(await snapshot(f)).toEqual(before);
  });

  it('rejects a reservation already recorded as a failure', async () => {
    const f = await fixture();

    const failure =
      new AccountLoginFailureService(prisma);

    expect(
      await failure.recordFailure(
        f.userId,
        f.reservationId,
      ),
    ).toEqual({ status: 'RECORDED' });

    const before = await snapshot(f);

    await expect(
      finalize(f),
    ).rejects.toMatchObject(invalidCredentials);

    expect(await snapshot(f)).toEqual(before);
  });

  it('rejects a reservation belonging to another account', async () => {
    const first = await fixture();
    const second = await fixture();

    const beforeFirst = await snapshot(first);
    const beforeSecond = await snapshot(second);

    await expect(
      finalize(first, second.reservationId),
    ).rejects.toMatchObject(invalidCredentials);

    expect(await snapshot(first)).toEqual(beforeFirst);
    expect(await snapshot(second)).toEqual(beforeSecond);
  });

  it('preserves the reservation when credentials have changed', async () => {
    const f = await fixture();

    const other = await createVerifiedAccount();

    expect(other.passwordHash).not.toBe(f.passwordHash);

    await prisma.user.update({
      where: { id: f.userId },
      data: { passwordHash: other.passwordHash },
    });

    const before = await snapshot(f);

    await expect(
      finalize(f),
    ).rejects.toMatchObject(invalidCredentials);

    expect(await snapshot(f)).toEqual(before);
  });

  it('rejects a previously released reservation', async () => {
    const f = await fixture();

    const release =
      new AccountLoginReleaseService(prisma);

    expect(
      await release.releaseReservation(
        f.userId,
        f.reservationId,
      ),
    ).toEqual({ status: 'RELEASED' });

    const before = await snapshot(f);

    await expect(
      finalize(f),
    ).rejects.toMatchObject(invalidCredentials);

    expect(await snapshot(f)).toEqual(before);
  });

  it('normalizes uppercase account and reservation UUIDs', async () => {
    const f = await fixture();

    const result =
      await sessions.createForVerifiedPasswordWithReservation(
        f.userId.toUpperCase(),
        f.passwordHash,
        f.reservationId.toUpperCase(),
      );

    expect(result.userId).toBe(f.userId);

    const after = await snapshot(f);

    expect(after.attempts).toHaveLength(0);
    expect(after.sessions).toHaveLength(1);
  });

  it('preserves reservation on an existing refresh-token collision', async () => {
    const f = await fixture();
    const existing = await finalize(f);

    const next = await reserve(f.userId);

    const before = await snapshot(f);

    const fixed = new RefreshTokenService();

    const generated = {
      token: existing.refreshToken,
      tokenHash: createHash('sha256')
        .update(existing.refreshToken)
        .digest('hex'),
    };

    fixed.generate = () => generated;

    const config = parseAuthConfig({
      NODE_ENV: 'test',
      FRONTEND_URL: 'http://localhost:4200',
      AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
      AUTH_COOKIE_SECURE: 'false',
      AUTH_REFRESH_TOKEN_TTL_SECONDS: '2592000',
    });

    const collisionService = new SessionCreationService(
      prisma,
      fixed,
      config,
    );

    await expect(
      collisionService.createForVerifiedPasswordWithReservation(
        f.userId,
        f.passwordHash,
        next.reservationId,
      ),
    ).rejects.toMatchObject(unavailable);

    expect(await snapshot(f)).toEqual(before);

    await finalize(f, next.reservationId);

    const after = await snapshot(f);

    expect(after.sessions).toHaveLength(2);
    expect(after.attempts).toHaveLength(0);
  });

  it('preserves reservation on a historical refresh-token collision', async () => {
    const owner = await fixture();
    const existing = await finalize(owner);

    const f = await fixture();

    expect(f.userId).not.toBe(owner.userId);

    const generated = refreshTokens.generate();

    const {
      configureSessionTransaction,
      lockSessionUser,
      lockRefreshTokenHash,
      isRefreshTokenHashAvailable,
      SESSION_TRANSACTION_OPTIONS,
    } = await import(
      '../src/auth/session/session-transaction.policy.js'
    );

    const history = await prisma.$transaction(async tx => {
      await configureSessionTransaction(tx);

      expect(
        await lockSessionUser(tx, owner.userId),
      ).toBe(true);

      await lockRefreshTokenHash(tx, generated.tokenHash);

      expect(
        await isRefreshTokenHashAvailable(
          tx,
          generated.tokenHash,
        ),
      ).toBe(true);

      return tx.authRefreshTokenHistory.create({
        data: {
          sessionId: existing.sessionId,
          tokenHash: generated.tokenHash,
          consumedAt: new Date(),
        },
      });
    }, SESSION_TRANSACTION_OPTIONS);

    const ownerBefore = await snapshot(owner);
    const before = await snapshot(f);

    expect(before.sessions).toHaveLength(0);
    expect(before.attempts).toHaveLength(1);

    expect(await prisma.authSession.count({
      where: {
        refreshTokenHash: generated.tokenHash,
      },
    })).toBe(0);

    const fixed = new RefreshTokenService();

    fixed.generate = () => generated;

    const config = parseAuthConfig({
      NODE_ENV: 'test',
      FRONTEND_URL: 'http://localhost:4200',
      AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
      AUTH_COOKIE_SECURE: 'false',
      AUTH_REFRESH_TOKEN_TTL_SECONDS: '2592000',
    });

    const collisionService = new SessionCreationService(
      prisma,
      fixed,
      config,
    );

    await expect(
      collisionService.createForVerifiedPasswordWithReservation(
        f.userId,
        f.passwordHash,
        f.reservationId,
      ),
    ).rejects.toMatchObject(unavailable);

    expect(await snapshot(f)).toEqual(before);
    expect(await snapshot(owner)).toEqual(ownerBefore);

    expect(
      await prisma.authRefreshTokenHistory.findUniqueOrThrow({
        where: { id: history.id },
      }),
    ).toEqual(history);

    expect(await prisma.authSession.count({
      where: {
        refreshTokenHash: generated.tokenHash,
      },
    })).toBe(0);

    const retry = await finalize(f);

    expect(retry.userId).toBe(f.userId);
    expect(retry.refreshToken).not.toBe(generated.token);

    const after = await snapshot(f);

    expect(after.sessions).toHaveLength(1);
    expect(after.attempts).toHaveLength(0);
    expect(after.parent).toEqual(before.parent);

    expect(await snapshot(owner)).toEqual(ownerBefore);

    expect(
      await prisma.authRefreshTokenHistory.findUniqueOrThrow({
        where: { id: history.id },
      }),
    ).toEqual(history);

    console.log(
      'PASS: Historical collision preserved reservation and permitted retry.',
    );
  }, 15000);

  function settle<T>(
    operation: Promise<T>,
  ): Promise<PromiseSettledResult<T>> {
    return operation.then(
      value => ({ status: 'fulfilled', value } as const),
      reason => ({ status: 'rejected', reason } as const),
    );
  }

  async function observeWaiter(
    blockerPid: number,
    deadline: number,
    table: 'AuthLoginThrottle' | 'User',
  ): Promise<number> {
    requireVerifiedDatabase();

    while (performance.now() < deadline) {
      const rows = await prisma.$queryRaw<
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
        row => row.query.includes(`"${table}"`)
          && row.query.includes('FOR UPDATE'),
      );

      if (matching.length === 1) {
        return matching[0].pid;
      }

      await delay(10);
    }

    throw new Error(
      'Expected PostgreSQL lock contention not observed.',
    );
  }

  it('allows only one concurrent finalization of the same reservation', async () => {
    const f = await fixture();

    const before = await snapshot(f);

    const pending: Array<
      Promise<PromiseSettledResult<CreatedSessionCredentials>>
    > = [];

    try {
      await prisma.$transaction(async tx => {
        await configureAccountLoginTransaction(tx);

        const [coordinator] = await tx.$queryRaw<
          Array<{ pid: number }>
        >`SELECT pg_backend_pid() AS pid`;

        expect(
          await lockAccountLoginThrottle(tx, f.key),
        ).not.toBeNull();

        const deadline = performance.now() + 2000;

        pending.push(settle(finalize(f)));

        const firstPid = await observeWaiter(
          coordinator.pid,
          deadline,
          'AuthLoginThrottle',
        );

        pending.push(settle(finalize(f)));

        const secondPid = await observeWaiter(
          firstPid,
          deadline,
          'User',
        );

        expect(secondPid).not.toBe(firstPid);

      }, ACCOUNT_LOGIN_TRANSACTION_OPTIONS);

      const results = await Promise.all(pending);

      expect(results[0].status).toBe('fulfilled');

      expect(results[1]).toMatchObject({
        status: 'rejected',
        reason: invalidCredentials,
      });

      const after = await snapshot(f);

      expect(after.parent).toEqual(before.parent);
      expect(after.attempts).toHaveLength(0);
      expect(after.sessions).toHaveLength(1);

    } finally {
      await Promise.all(pending);
    }
  }, 15000);

  async function raceWithLimiterOperation(
    mode: 'failure' | 'release',
    successFirst: boolean,
  ) {
    const f = await fixture();

    const before = await snapshot(f);

    const failure = new AccountLoginFailureService(prisma);
    const release = new AccountLoginReleaseService(prisma);

    const otherOperation = (): Promise<{ status: string }> => mode === 'failure'
      ? failure.recordFailure(f.userId, f.reservationId)
      : release.releaseReservation(f.userId, f.reservationId);

    let successResult:
      Promise<PromiseSettledResult<CreatedSessionCredentials>>
      | undefined;

    let otherResult:
      Promise<PromiseSettledResult<{ status: string }>>
      | undefined;

    try {
      await prisma.$transaction(async tx => {
        await configureAccountLoginTransaction(tx);

        const [coordinator] = await tx.$queryRaw<
          Array<{ pid: number }>
        >`SELECT pg_backend_pid() AS pid`;

        expect(
          await lockAccountLoginThrottle(tx, f.key),
        ).not.toBeNull();

        const deadline = performance.now() + 2000;

        if (successFirst) {
          successResult = settle(finalize(f));
        } else {
          otherResult = settle(otherOperation());
        }

        const firstPid = await observeWaiter(
          coordinator.pid,
          deadline,
          'AuthLoginThrottle',
        );

        if (successFirst) {
          otherResult = settle(otherOperation());
        } else {
          successResult = settle(finalize(f));
        }

        const secondPid = await observeWaiter(
          firstPid,
          deadline,
          'AuthLoginThrottle',
        );

        expect(secondPid).not.toBe(firstPid);

      }, ACCOUNT_LOGIN_TRANSACTION_OPTIONS);

      if (!successResult || !otherResult) {
        throw new Error('Concurrent operations not started');
      }

      const successful = await successResult;
      const other = await otherResult;

      const after = await snapshot(f);

      if (successFirst) {
        expect(successful.status).toBe('fulfilled');

        expect(other).toEqual({
          status: 'fulfilled',
          value: { status: 'RESERVATION_NOT_FOUND' },
        });

        expect(after.parent).toEqual(before.parent);
        expect(after.attempts).toHaveLength(0);
        expect(after.sessions).toHaveLength(1);

      } else {
        expect(successful).toMatchObject({
          status: 'rejected',
          reason: invalidCredentials,
        });

        expect(after.sessions).toHaveLength(0);

        if (mode === 'failure') {
          expect(other).toEqual({
            status: 'fulfilled',
            value: { status: 'RECORDED' },
          });

          expect(after.attempts).toHaveLength(1);

          expect(after.attempts[0]).toMatchObject({
            id: f.reservationId,
            status: 'FAILED',
            failureSequence: 1n,
          });

          expect(after.parent?.sequence).toBe(1n);

        } else {
          expect(other).toEqual({
            status: 'fulfilled',
            value: { status: 'RELEASED' },
          });

          expect(after.parent).toEqual(before.parent);
          expect(after.attempts).toHaveLength(0);
        }
      }

    } finally {
      await Promise.all([
        successResult,
        otherResult,
      ]);
    }
  }

  it('serializes successful finalization before failure recording', async () => {
    await raceWithLimiterOperation('failure', true);
  }, 15000);

  it('serializes failure recording before successful finalization', async () => {
    await raceWithLimiterOperation('failure', false);
  }, 15000);

  it('serializes successful finalization before reservation release', async () => {
    await raceWithLimiterOperation('release', true);
  }, 15000);

  it('serializes reservation release before successful finalization', async () => {
    await raceWithLimiterOperation('release', false);
  }, 15000);

  it('rolls back reservation consumption when session insertion fails', async () => {
    const f = await fixture();

    const other = await reserve(f.userId);

    const failure = new AccountLoginFailureService(prisma);

    expect(
      await failure.recordFailure(
        f.userId,
        other.reservationId,
      ),
    ).toEqual({ status: 'RECORDED' });

    const before = await snapshot(f);

    const sequenceName = 'login_success_test_insert_marker';
    const functionName = 'login_success_test_insert_fn';
    const triggerName = 'login_success_test_insert';

    let sequenceCreated = false;
    let functionCreated = false;
    let triggerCreated = false;

    try {
      await prisma.$executeRawUnsafe(`
        CREATE SEQUENCE public.${sequenceName}
        START WITH 1
      `);

      sequenceCreated = true;

      await prisma.$executeRawUnsafe(`
        CREATE FUNCTION public.${functionName}()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $function$
        BEGIN
          IF NEW."userId" = '${f.userId}'::uuid THEN

            IF EXISTS (
              SELECT 1
              FROM public."AuthLoginAttempt"
              WHERE "id" = '${f.reservationId}'::uuid
            ) THEN
              RAISE EXCEPTION 'Reservation still exists';
            END IF;

            PERFORM nextval('public.${sequenceName}');

            RAISE EXCEPTION 'Synthetic session insertion failure';
          END IF;

          RETURN NEW;
        END;
        $function$
      `);

      functionCreated = true;

      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER ${triggerName}
        AFTER INSERT ON public."AuthSession"
        FOR EACH ROW
        EXECUTE FUNCTION public.${functionName}()
      `);

      triggerCreated = true;

      await expect(
        finalize(f),
      ).rejects.toMatchObject(unavailable);

      const marker = await prisma.$queryRawUnsafe<
        Array<{ last_value: bigint; is_called: boolean }>
      >(`
        SELECT last_value, is_called
        FROM public.${sequenceName}
      `);

      expect(marker).toEqual([{
        last_value: 1n,
        is_called: true,
      }]);

      expect(await snapshot(f)).toEqual(before);

      console.log(
        'PASS: Session insertion reached after reservation deletion; both rolled back.',
      );

    } finally {
      try {
        if (triggerCreated) {
          await prisma.$executeRawUnsafe(`
            DROP TRIGGER ${triggerName}
            ON public."AuthSession"
          `);
        }
      } finally {
        try {
          if (functionCreated) {
            await prisma.$executeRawUnsafe(`
              DROP FUNCTION public.${functionName}()
            `);
          }
        } finally {
          if (sequenceCreated) {
            await prisma.$executeRawUnsafe(`
              DROP SEQUENCE public.${sequenceName}
            `);
          }
        }
      }
    }

    await finalize(f);

    const after = await snapshot(f);

    expect(after.parent).toEqual(before.parent);

    expect(after.attempts).toEqual(
      before.attempts.filter(
        row => row.id !== f.reservationId,
      ),
    );

    expect(after.sessions).toHaveLength(1);
  }, 15000);

  it('sanitizes limiter lock timeout and permits safe retry', async () => {
    const f = await fixture();
    const before = await snapshot(f);

    let pending:
      Promise<PromiseSettledResult<CreatedSessionCredentials>>
      | undefined;

    try {
      await prisma.$transaction(async tx => {
        await configureAccountLoginTransaction(tx);

        const [coordinator] = await tx.$queryRaw<
          Array<{ pid: number }>
        >`SELECT pg_backend_pid() AS pid`;

        expect(
          await lockAccountLoginThrottle(tx, f.key),
        ).not.toBeNull();

        const started = performance.now();

        pending = settle(finalize(f));

        await observeWaiter(
          coordinator.pid,
          started + 2000,
          'AuthLoginThrottle',
        );

        const result = await pending;

        const elapsed = performance.now() - started;

        expect(result).toMatchObject({
          status: 'rejected',
          reason: unavailable,
        });

        expect(elapsed).toBeGreaterThanOrEqual(2800);
        expect(elapsed).toBeLessThan(9000);

        console.log(
          `PASS: Limiter lock timeout after ${Math.round(elapsed)}ms`,
        );

      }, ACCOUNT_LOGIN_TRANSACTION_OPTIONS);

    } finally {
      await pending;
    }

    expect(await snapshot(f)).toEqual(before);

    await finalize(f);

    const after = await snapshot(f);

    expect(after.attempts).toHaveLength(0);
    expect(after.sessions).toHaveLength(1);
  }, 15000);

  it('rechecks reservation expiry after waiting for the limiter lock', async () => {
    const f = await fixture();

    const now = await prisma.$transaction(
      tx => readAccountLoginDatabaseTime(tx),
    );

    const createdAt = new Date(now.getTime() - 58000);

    const expiresAt = getLoginReservationExpiry(createdAt);

    await prisma.authLoginAttempt.update({
      where: { id: f.reservationId },
      data: { createdAt, expiresAt },
    });

    const before = await snapshot(f);

    let pending:
      Promise<PromiseSettledResult<CreatedSessionCredentials>>
      | undefined;

    try {
      await prisma.$transaction(async tx => {
        await configureAccountLoginTransaction(tx);

        const [coordinator] = await tx.$queryRaw<
          Array<{ pid: number }>
        >`SELECT pg_backend_pid() AS pid`;

        expect(
          await lockAccountLoginThrottle(tx, f.key),
        ).not.toBeNull();

        const started = performance.now();

        pending = settle(finalize(f));

        await observeWaiter(
          coordinator.pid,
          started + 1500,
          'AuthLoginThrottle',
        );

        let databaseNow =
          await readAccountLoginDatabaseTime(tx);

        expect(databaseNow.getTime())
          .toBeLessThan(expiresAt.getTime());

        while (
          databaseNow.getTime() < expiresAt.getTime()
          && performance.now() - started < 2400
        ) {
          await delay(10);

          databaseNow =
            await readAccountLoginDatabaseTime(tx);
        }

        expect(databaseNow.getTime())
          .toBeGreaterThanOrEqual(expiresAt.getTime());

        expect(performance.now() - started)
          .toBeLessThan(2600);

      }, ACCOUNT_LOGIN_TRANSACTION_OPTIONS);

      expect(await pending).toMatchObject({
        status: 'rejected',
        reason: invalidCredentials,
      });

      expect(await snapshot(f)).toEqual(before);

    } finally {
      await pending;
    }
  }, 15000);
});
