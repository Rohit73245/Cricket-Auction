import 'reflect-metadata';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { Test } from '@nestjs/testing';

import {
  ScheduleModule,
  SchedulerRegistry,
} from '@nestjs/schedule';

import { PrismaService } from '../../prisma.service.js';

import {
  GoogleChallengeCleanupModule,
} from './google-challenge-cleanup.module.js';

import {
  GoogleChallengeCleanupService,
} from './google-challenge-cleanup.service.js';

import {
  GOOGLE_CHALLENGE_CLEANUP_INTERVAL_NAME,
} from './google-challenge-cleanup.scheduler.js';

import {
  GoogleEnrollmentCleanupModule,
} from './google-enrollment-cleanup.module.js';

import {
  GoogleEnrollmentCleanupService,
} from './google-enrollment-cleanup.service.js';

import {
  GOOGLE_ENROLLMENT_CLEANUP_INTERVAL_NAME,
  GoogleEnrollmentCleanupScheduler,
} from './google-enrollment-cleanup.scheduler.js';

function fixture(withSchedule = true) {
  const prisma = {
    $connect: vi.fn(),
    $disconnect: vi.fn(),
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
  };

  const enrollmentCleanup = {
    cleanupExpiredEnrollments: vi.fn().mockResolvedValue(
      Object.freeze({ deletedEnrollments: 0 }),
    ),
  };

  const challengeCleanup = {
    cleanupExpiredChallenges: vi.fn().mockResolvedValue(
      Object.freeze({ deletedChallenges: 0 }),
    ),
  };

  const builder = Test.createTestingModule({
    imports: [
      ...(withSchedule ? [ScheduleModule.forRoot()] : []),
      GoogleChallengeCleanupModule,
      GoogleEnrollmentCleanupModule,
    ],
  })
    .overrideProvider(PrismaService)
    .useValue(prisma)
    .overrideProvider(GoogleEnrollmentCleanupService)
    .useValue(enrollmentCleanup)
    .overrideProvider(GoogleChallengeCleanupService)
    .useValue(challengeCleanup);

  return {
    builder,
    prisma,
    enrollmentCleanup,
    challengeCleanup,
  };
}

describe('Google enrollment cleanup runtime', () => {
  it('registers the actual enrollment interval', async () => {
    const f = fixture();
    const testing = await f.builder.compile();

    try {
      await testing.init();

      const registry = testing.get(SchedulerRegistry);

      expect(registry.getIntervals()).toContain(
        GOOGLE_ENROLLMENT_CLEANUP_INTERVAL_NAME,
      );

      expect(registry.getInterval(
        GOOGLE_ENROLLMENT_CLEANUP_INTERVAL_NAME,
      )).toBeDefined();
    } finally {
      await testing.close();
    }
  });

  it('registers both cleanup intervals without collisions', async () => {
    const f = fixture();
    const testing = await f.builder.compile();

    try {
      await testing.init();

      const registry = testing.get(SchedulerRegistry);

      expect(registry.getIntervals().sort()).toEqual([
        GOOGLE_CHALLENGE_CLEANUP_INTERVAL_NAME,
        GOOGLE_ENROLLMENT_CLEANUP_INTERVAL_NAME,
      ].sort());

      expect(registry.getInterval(
        GOOGLE_CHALLENGE_CLEANUP_INTERVAL_NAME,
      )).not.toBe(registry.getInterval(
        GOOGLE_ENROLLMENT_CLEANUP_INTERVAL_NAME,
      ));
    } finally {
      await testing.close();
    }
  });

  it('does not execute cleanup during startup', async () => {
    const f = fixture();
    const testing = await f.builder.compile();

    try {
      await testing.init();

      expect(
        f.enrollmentCleanup.cleanupExpiredEnrollments,
      ).not.toHaveBeenCalled();

      expect(
        f.challengeCleanup.cleanupExpiredChallenges,
      ).not.toHaveBeenCalled();
    } finally {
      await testing.close();
    }
  });

  it('executes the enrollment interval after five minutes', async () => {
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval'],
    });

    try {
      const f = fixture();
      const testing = await f.builder.compile();

      try {
        await testing.init();

        await vi.advanceTimersByTimeAsync(299999);

        expect(
          f.enrollmentCleanup.cleanupExpiredEnrollments,
        ).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);

        expect(
          f.enrollmentCleanup.cleanupExpiredEnrollments,
        ).toHaveBeenCalledTimes(1);

        expect(
          f.challengeCleanup.cleanupExpiredChallenges,
        ).toHaveBeenCalledTimes(1);

        expect(
          f.enrollmentCleanup.cleanupExpiredEnrollments,
        ).toHaveBeenCalledWith(expect.any(AbortSignal));
      } finally {
        await testing.close();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps manual enrollment execution isolated from challenge cleanup', async () => {
    const f = fixture();
    const testing = await f.builder.compile();

    try {
      await testing.init();

      const scheduler = testing.get(
        GoogleEnrollmentCleanupScheduler,
      );

      await scheduler.runCleanup();

      expect(
        f.enrollmentCleanup.cleanupExpiredEnrollments,
      ).toHaveBeenCalledTimes(1);

      expect(
        f.challengeCleanup.cleanupExpiredChallenges,
      ).not.toHaveBeenCalled();
    } finally {
      await testing.close();
    }
  });

  it('removes both registered intervals during shutdown', async () => {
    const f = fixture();
    const testing = await f.builder.compile();

    let registry: SchedulerRegistry;

    try {
      await testing.init();
      registry = testing.get(SchedulerRegistry);
    } finally {
      await testing.close();
    }

    expect(registry.getIntervals()).not.toContain(
      GOOGLE_ENROLLMENT_CLEANUP_INTERVAL_NAME,
    );

    expect(registry.getIntervals()).not.toContain(
      GOOGLE_CHALLENGE_CLEANUP_INTERVAL_NAME,
    );
  });

  it('does not execute further enrollment work after shutdown', async () => {
    const f = fixture();
    const testing = await f.builder.compile();

    let scheduler: GoogleEnrollmentCleanupScheduler;

    try {
      await testing.init();

      scheduler = testing.get(
        GoogleEnrollmentCleanupScheduler,
      );
    } finally {
      await testing.close();
    }

    await scheduler.runCleanup();

    expect(
      f.enrollmentCleanup.cleanupExpiredEnrollments,
    ).not.toHaveBeenCalled();
  });

  it('does not activate intervals without the scheduling infrastructure', async () => {
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval'],
    });

    try {
      const f = fixture(false);
      const testing = await f.builder.compile();

      try {
        await testing.init();

        await vi.advanceTimersByTimeAsync(600000);

        expect(
          f.enrollmentCleanup.cleanupExpiredEnrollments,
        ).not.toHaveBeenCalled();

        expect(
          f.challengeCleanup.cleanupExpiredChallenges,
        ).not.toHaveBeenCalled();
      } finally {
        await testing.close();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not connect to or modify the database', async () => {
    const f = fixture();
    const testing = await f.builder.compile();

    try {
      await testing.init();

      await testing.get(
        GoogleEnrollmentCleanupScheduler,
      ).runCleanup();
    } finally {
      await testing.close();
    }

    expect(f.prisma.$connect).not.toHaveBeenCalled();
    expect(f.prisma.$disconnect).not.toHaveBeenCalled();
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
    expect(f.prisma.$queryRaw).not.toHaveBeenCalled();
    expect(f.prisma.$executeRaw).not.toHaveBeenCalled();
  });
});
