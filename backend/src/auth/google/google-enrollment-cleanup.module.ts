import { Module } from '@nestjs/common';

import { PrismaModule } from '../../prisma.module.js';
import { PrismaService } from '../../prisma.service.js';

import {
  GoogleEnrollmentCleanupService,
} from './google-enrollment-cleanup.service.js';

import {
  GoogleEnrollmentCleanupScheduler,
} from './google-enrollment-cleanup.scheduler.js';

/**
 * Internal Google enrollment maintenance infrastructure.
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
      provide: GoogleEnrollmentCleanupService,
      inject: [PrismaService],
      useFactory: (
        prisma: PrismaService,
      ): GoogleEnrollmentCleanupService =>
        new GoogleEnrollmentCleanupService(prisma),
    },
    {
      provide: GoogleEnrollmentCleanupScheduler,
      inject: [GoogleEnrollmentCleanupService],
      useFactory: (
        cleanup: GoogleEnrollmentCleanupService,
      ): GoogleEnrollmentCleanupScheduler =>
        new GoogleEnrollmentCleanupScheduler(cleanup),
    },
  ],
})
export class GoogleEnrollmentCleanupModule {}
