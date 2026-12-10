import 'reflect-metadata';

import { Test, TestingModule } from '@nestjs/testing';
import {
  ScheduleModule,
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

import { PrismaModule } from '../../prisma.module.js';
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

function createPrismaMock() {
  const forbidden = () => {
    throw new Error('Unexpected database operation.');
  };

  return {
    $connect: vi.fn(forbidden),
    $disconnect: vi.fn(forbidden),
    $transaction: vi.fn(forbidden),
    $queryRaw: vi.fn(forbidden),
    $executeRaw: vi.fn(forbidden),
    $queryRawUnsafe: vi.fn(forbidden),
    $executeRawUnsafe: vi.fn(forbidden),
    onModuleInit: vi.fn(),
    onApplicationShutdown: vi.fn(),
  };
}

describe('Auction and login cleanup scheduler coexistence', () => {
  let context: TestingModule | undefined;
  let prisma: ReturnType<typeof createPrismaMock>;
  let registry: SchedulerRegistry;

  const bidding = vi.fn(async () => {});
  const preparation = vi.fn(async () => {});

  const cleanup = vi.fn(
    async (_signal?: AbortSignal) => EMPTY_RESULT,
  );

  let releaseCleanup: (() => void) | undefined;

  beforeEach(async () => {
    prisma = createPrismaMock();

    bidding.mockReset();
    preparation.mockReset();
    cleanup.mockReset();

    bidding.mockResolvedValue(undefined);
    preparation.mockResolvedValue(undefined);
    cleanup.mockResolvedValue(EMPTY_RESULT);

    context = await Test.createTestingModule({
      imports: [
        ScheduleModule.forRoot(),
        PrismaModule,
        AuctionsModule,
        AccountLoginRateLimitModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(AccountLoginCleanupService)
      .useValue({
        cleanupExpiredAttempts: cleanup,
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

      await context?.close();
      context = undefined;

      for (const operation of [
        prisma.$connect,
        prisma.$disconnect,
        prisma.$transaction,
        prisma.$queryRaw,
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

  it('registers one auction cron and one private cleanup interval', () => {
    expect(registry.getCronJobs().size).toBe(1);

    expect(registry.getIntervals()).toEqual([
      ACCOUNT_LOGIN_CLEANUP_INTERVAL_NAME,
    ]);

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

  it('runs both schedulers at the five-minute boundary', async () => {
    await vi.advanceTimersByTimeAsync(299999);

    expect(bidding).toHaveBeenCalledTimes(299);
    expect(preparation).toHaveBeenCalledTimes(299);
    expect(cleanup).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    expect(bidding).toHaveBeenCalledTimes(300);
    expect(preparation).toHaveBeenCalledTimes(300);
    expect(cleanup).toHaveBeenCalledTimes(1);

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

  it('removes both scheduler registrations on application close', async () => {
    await vi.advanceTimersByTimeAsync(300000);

    expect(cleanup).toHaveBeenCalledTimes(1);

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

    expect(bidding).toHaveBeenCalledTimes(biddingCount);
    expect(preparation).toHaveBeenCalledTimes(
      preparationCount,
    );
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});
