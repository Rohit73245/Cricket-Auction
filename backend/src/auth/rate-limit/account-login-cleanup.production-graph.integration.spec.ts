import 'reflect-metadata';

import { randomBytes } from 'node:crypto';
import { AUTH_CONFIG } from '../../config/auth-config.module.js';
import { parseAuthConfig } from '../../config/auth.config.js';

const TEST_AUTH_CONFIG = parseAuthConfig({
  NODE_ENV: 'test',
  FRONTEND_URL: 'http://localhost:4200',
  AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
  AUTH_COOKIE_SECURE: 'false',
});

import { Test, TestingModule } from '@nestjs/testing';
import {
  SchedulerRegistry,
} from '@nestjs/schedule';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AppModule } from '../../app.module.js';
import { GoogleChallengeCleanupService } from '../google/google-challenge-cleanup.service.js';
import { GoogleEnrollmentCleanupService } from '../google/google-enrollment-cleanup.service.js';
import { PrismaModule } from '../../prisma.module.js';
import { AuthWorkflowModule } from '../workflow/auth-workflow.module.js';
import { LoginWorkflowService } from '../workflow/login-workflow.service.js';
import { RegistrationWorkflowService } from '../workflow/registration-workflow.service.js';
import { PrismaService } from '../../prisma.service.js';

import {
  AuctionsModule,
} from '../../auctions/auctions.module.js';

import {
  AuctionsService,
} from '../../auctions/auctions.service.js';

import {
  AccountLoginRateLimitModule,
} from './account-login-rate-limit.module.js';

import {
  AccountLoginCleanupService,
} from './account-login-cleanup.service.js';

import {
  AccountLoginCleanupScheduler,
  ACCOUNT_LOGIN_CLEANUP_INTERVAL_NAME,
} from './account-login-cleanup.scheduler.js';

const EMPTY_RESULT = Object.freeze({
  discoveredCandidates: 0,
  processedAccounts: 0,
  skippedAccounts: 0,
  failedAccounts: 0,
  deletedAttempts: 0,
});

const EXPECTED_READINESS_TABLES = [
  'User',
  'AuthSession',
  'AuthIdentity',
  'AuthToken',
  'AuthRefreshTokenHistory',
  'AuthLoginThrottle',
  'AuthLoginAttempt',
  'AuthGoogleChallenge',
  'AuthGoogleEnrollment',
  'AuthBrowserContext',
  'AuthOperation',
  'AuthPreparationRequest',
];

function createPrismaMock() {
  const forbidden = () => {
    throw new Error('Unexpected database operation.');
  };

  const readinessTables: string[] = [];

  const mock = {
    readinessTables,
    $connect: vi.fn(forbidden),
    $disconnect: vi.fn(async () => undefined),
    $transaction: vi.fn(forbidden),
    $queryRaw: vi.fn(async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => {
      const sql = strings.join('').trim();
      const table = sql.match(/FROM "([^"]+)"/)?.[1];

      if (
        values.length !== 0
        || strings.length !== 1
        || !sql.startsWith('SELECT')
        || !sql.endsWith('WHERE FALSE')
        || table !== EXPECTED_READINESS_TABLES[
          readinessTables.length
        ]
      ) {
        return forbidden();
      }

      readinessTables.push(table);
      return [];
    }),
    $executeRaw: vi.fn(forbidden),
    $queryRawUnsafe: vi.fn(forbidden),
    $executeRawUnsafe: vi.fn(forbidden),
    onModuleInit: vi.fn(),
    onApplicationShutdown: vi.fn(async () => {
      await Reflect.apply(
        PrismaService.prototype.onApplicationShutdown,
        mock,
        [],
      );
    }),
  };

  return mock;
}

describe('Account login cleanup production-representative graph', () => {
  let context: TestingModule | undefined;
  let prisma: ReturnType<typeof createPrismaMock>;
  let registry: SchedulerRegistry;

  const bidding = vi.fn(async () => {});
  const preparation = vi.fn(async () => {});

  const cleanup = vi.fn(
    async (_signal?: AbortSignal) => EMPTY_RESULT,
  );

  const challengeCleanup = vi.fn(async (_signal?: AbortSignal) => Object.freeze({ deletedChallenges: 0 }));
  const enrollmentCleanup = vi.fn(async (_signal?: AbortSignal) => Object.freeze({ deletedEnrollments: 0 }));

  let releaseCleanup: (() => void) | undefined;

  beforeEach(async () => {
    prisma = createPrismaMock();

    bidding.mockReset();
    preparation.mockReset();
    cleanup.mockReset();
    challengeCleanup.mockClear();
    enrollmentCleanup.mockClear();

    bidding.mockResolvedValue(undefined);
    preparation.mockResolvedValue(undefined);
    cleanup.mockResolvedValue(EMPTY_RESULT);

    context = await Test.createTestingModule({
      imports: [
        AppModule,
      ],
    })
      .overrideProvider(AUTH_CONFIG)
      .useValue(TEST_AUTH_CONFIG)
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(AccountLoginCleanupService)
      .useValue({
        cleanupExpiredAttempts: cleanup,
      })
      .overrideProvider(GoogleChallengeCleanupService)
      .useValue({
        cleanupExpiredChallenges: challengeCleanup,
      })
      .overrideProvider(GoogleEnrollmentCleanupService)
      .useValue({
        cleanupExpiredEnrollments: enrollmentCleanup,
      })
      .compile();

    const auction = context
      .select(AuctionsModule)
      .get(AuctionsService, { strict: true });

    vi.spyOn(
      auction,
      'processExpiredBiddingTimers',
    ).mockImplementation(bidding);

    vi.spyOn(
      auction,
      'processExpiredPreparationTimers',
    ).mockImplementation(preparation);

    registry = context.get(SchedulerRegistry);

    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T00:00:00.000Z'));

    await context.init();
  });

  afterEach(async () => {
    try {
      releaseCleanup?.();
      releaseCleanup = undefined;

      expect(prisma.readinessTables)
        .toEqual(EXPECTED_READINESS_TABLES);

      expect(prisma.$queryRaw)
        .toHaveBeenCalledTimes(EXPECTED_READINESS_TABLES.length);

      await context?.close();
      context = undefined;

      for (const operation of [
        prisma.$connect,
        prisma.$transaction,
        prisma.$executeRaw,
        prisma.$queryRawUnsafe,
        prisma.$executeRawUnsafe,
      ]) {
        expect(operation).not.toHaveBeenCalled();
      }
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('registers one auction cron and three private cleanup intervals', () => {
    expect(registry.getCronJobs().size).toBe(1);

    expect(registry.getIntervals().sort()).toEqual([
      ACCOUNT_LOGIN_CLEANUP_INTERVAL_NAME,
      'google-auth-expired-challenge-cleanup',
      'google-auth-expired-enrollment-cleanup',
    ].sort());

    const limiter = context!.select(
      AccountLoginRateLimitModule,
    );

    expect(
      limiter.get(
        AccountLoginCleanupScheduler,
        { strict: true },
      ),
    ).toBeInstanceOf(AccountLoginCleanupScheduler);

    expect(context!.get(PrismaService)).toBe(prisma);

    expect(bidding).not.toHaveBeenCalled();
    expect(preparation).not.toHaveBeenCalled();
    expect(cleanup).not.toHaveBeenCalled();
  });

  it('runs auction timers every second without premature cleanup', async () => {
    await vi.advanceTimersByTimeAsync(999);

    expect(bidding).not.toHaveBeenCalled();
    expect(preparation).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    expect(bidding).toHaveBeenCalledTimes(1);
    expect(preparation).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2000);

    expect(bidding).toHaveBeenCalledTimes(3);
    expect(preparation).toHaveBeenCalledTimes(3);
    expect(cleanup).not.toHaveBeenCalled();
  });

  it('runs auction timers and all cleanup schedulers at the five-minute boundary', async () => {
    expect(challengeCleanup).not.toHaveBeenCalled();
    expect(enrollmentCleanup).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(299999);

    expect(challengeCleanup).not.toHaveBeenCalled();
    expect(enrollmentCleanup).not.toHaveBeenCalled();

    expect(bidding).toHaveBeenCalledTimes(299);
    expect(preparation).toHaveBeenCalledTimes(299);
    expect(cleanup).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    expect(bidding).toHaveBeenCalledTimes(300);
    expect(preparation).toHaveBeenCalledTimes(300);
    expect(cleanup).toHaveBeenCalledTimes(1);

    expect(challengeCleanup).toHaveBeenCalledTimes(1);
    expect(enrollmentCleanup).toHaveBeenCalledTimes(1);

    const signal = cleanup.mock.calls[0][0];

    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);
  });

  it('continues auction timer cycles while cleanup is pending', async () => {
    cleanup.mockImplementationOnce(
      () => new Promise<typeof EMPTY_RESULT>((resolve) => {
        releaseCleanup = () => resolve(EMPTY_RESULT);
      }),
    );

    await vi.advanceTimersByTimeAsync(300000);

    expect(cleanup).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(3000);

    expect(bidding).toHaveBeenCalledTimes(303);
    expect(preparation).toHaveBeenCalledTimes(303);
    expect(cleanup).toHaveBeenCalledTimes(1);

    releaseCleanup?.();
    releaseCleanup = undefined;

    await vi.advanceTimersByTimeAsync(0);
  });

  it('prevents overlapping cleanup without suppressing auction cycles', async () => {
    cleanup.mockImplementationOnce(
      () => new Promise<typeof EMPTY_RESULT>((resolve) => {
        releaseCleanup = () => resolve(EMPTY_RESULT);
      }),
    );

    await vi.advanceTimersByTimeAsync(600000);

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(bidding).toHaveBeenCalledTimes(600);
    expect(preparation).toHaveBeenCalledTimes(600);

    releaseCleanup?.();
    releaseCleanup = undefined;

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(300000);

    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(bidding).toHaveBeenCalledTimes(900);
    expect(preparation).toHaveBeenCalledTimes(900);
  });

  it('removes all scheduler registrations on application close', async () => {
    await vi.advanceTimersByTimeAsync(300000);

    expect(cleanup).toHaveBeenCalledTimes(1);

    const challengeCount = challengeCleanup.mock.calls.length;
    const enrollmentCount = enrollmentCleanup.mock.calls.length;

    const biddingCount = bidding.mock.calls.length;
    const preparationCount = preparation.mock.calls.length;

    await context!.close();
    context = undefined;

    expect(registry.getCronJobs().size).toBe(0);
    expect(registry.getIntervals()).toEqual([]);

    expect(
      prisma.onApplicationShutdown,
    ).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(600000);

    expect(challengeCleanup)
      .toHaveBeenCalledTimes(challengeCount);

    expect(enrollmentCleanup)
      .toHaveBeenCalledTimes(enrollmentCount);

    expect(bidding).toHaveBeenCalledTimes(biddingCount);
    expect(preparation).toHaveBeenCalledTimes(
      preparationCount,
    );
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('resolves the actual authentication workflow providers', () => {
    const workflow = context!.select(AuthWorkflowModule);

    expect(
      workflow.get(LoginWorkflowService, { strict: true }),
    ).toBeInstanceOf(LoginWorkflowService);

    expect(
      workflow.get(RegistrationWorkflowService, { strict: true }),
    ).toBeInstanceOf(RegistrationWorkflowService);
  });

  it('shares one Prisma provider across the application graph', () => {
    expect(
      context!.select(PrismaModule)
        .get(PrismaService, { strict: true }),
    ).toBe(prisma);

    expect(
      context!.get(PrismaService, { each: true }),
    ).toEqual([prisma]);

    expect(prisma.onModuleInit).toHaveBeenCalledTimes(1);
  });

  it('settles active cleanup before disconnecting shared Prisma', async () => {
    cleanup.mockImplementationOnce(
      () => new Promise<typeof EMPTY_RESULT>((resolve) => {
        releaseCleanup = () => resolve(EMPTY_RESULT);
      }),
    );

    await vi.advanceTimersByTimeAsync(300000);

    expect(cleanup).toHaveBeenCalledTimes(1);

    const signal = cleanup.mock.calls[0][0];

    expect(signal?.aborted).toBe(false);

    const scheduler = context!
      .select(AccountLoginRateLimitModule)
      .get(AccountLoginCleanupScheduler, { strict: true });

    let notifyShutdown!: () => void;

    const shutdownEntered = new Promise<void>((resolve) => {
      notifyShutdown = resolve;
    });

    const originalDestroy =
      scheduler.onModuleDestroy.bind(scheduler);

    vi.spyOn(scheduler, 'onModuleDestroy')
      .mockImplementation(() => {
        const pending = originalDestroy();
        notifyShutdown();
        return pending;
      });

    const activeContext = context!;
    context = undefined;

    const closing = activeContext.close();

    try {
      // All timers are simulated in this test suite.
      await vi.advanceTimersByTimeAsync(0);

      await shutdownEntered;

      expect(signal?.aborted).toBe(true);
      expect(prisma.$disconnect).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(300000);

      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(prisma.$disconnect).not.toHaveBeenCalled();
    } finally {
      releaseCleanup?.();
      releaseCleanup = undefined;
      await closing;
    }

    expect(prisma.$disconnect).toHaveBeenCalledTimes(1);
    expect(registry.getIntervals()).toEqual([]);
    expect(registry.getCronJobs().size).toBe(0);
  });

  it('removes all scheduling registrations before Prisma disconnect', async () => {
    prisma.$disconnect.mockImplementationOnce(async () => {
      expect(registry.getIntervals()).toEqual([]);
      expect(registry.getCronJobs().size).toBe(0);
      return undefined;
    });

    await context!.close();
    context = undefined;

    expect(prisma.$disconnect).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(600000);

    expect(cleanup).not.toHaveBeenCalled();
  });
});
