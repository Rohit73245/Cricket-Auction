import { Module } from '@nestjs/common';

import { PrismaModule } from '../../prisma.module.js';
import { PrismaService } from '../../prisma.service.js';

import {
  GoogleChallengeCleanupService,
} from './google-challenge-cleanup.service.js';

import {
  GoogleChallengeCleanupScheduler,
} from './google-challenge-cleanup.scheduler.js';

/**
 * Internal Google challenge maintenance infrastructure.
 *
 * The application owns ScheduleModule initialization
 * and decides when to import this maintenance module.
 *
 * No HTTP controllers or public service exports.
 */
@Module({
  imports: [PrismaModule],
  providers: [
    {
      provide: GoogleChallengeCleanupService,
      inject: [PrismaService],
      useFactory: (
        prisma: PrismaService,
      ): GoogleChallengeCleanupService =>
        new GoogleChallengeCleanupService(prisma),
    },
    {
      provide: GoogleChallengeCleanupScheduler,
      inject: [GoogleChallengeCleanupService],
      useFactory: (
        cleanup: GoogleChallengeCleanupService,
      ): GoogleChallengeCleanupScheduler =>
        new GoogleChallengeCleanupScheduler(cleanup),
    },
  ],
})
export class GoogleChallengeCleanupModule {}
