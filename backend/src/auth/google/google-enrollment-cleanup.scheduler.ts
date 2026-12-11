import {
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';

import { Interval } from '@nestjs/schedule';

import {
  GOOGLE_ENROLLMENT_CLEANUP_POLICY,
  GoogleEnrollmentCleanupService,
} from './google-enrollment-cleanup.service.js';

export const GOOGLE_ENROLLMENT_CLEANUP_INTERVAL_NAME =
  'google-auth-expired-enrollment-cleanup';

/**
 * Periodic maintenance of expired Google enrollments.
 *
 * Prevents overlapping executions within one instance.
 * Cross-instance coordination belongs to the cleanup
 * service's database row locking.
 *
 * Shutdown prevents new work and waits for active work.
 */
@Injectable()
export class GoogleEnrollmentCleanupScheduler
  implements OnModuleDestroy {
  private readonly logger =
    new Logger(GoogleEnrollmentCleanupScheduler.name);

  private readonly shutdownController =
    new AbortController();

  private stopping = false;

  private activeCleanup: Promise<void> | undefined;

  constructor(
    private readonly cleanupService:
      GoogleEnrollmentCleanupService,
  ) {}

  @Interval(
    GOOGLE_ENROLLMENT_CLEANUP_INTERVAL_NAME,
    GOOGLE_ENROLLMENT_CLEANUP_POLICY.intervalMs,
  )
  async runCleanup(): Promise<void> {
    if (this.stopping || this.activeCleanup) {
      return;
    }

    // Publish the in-flight promise before execution.
    const operation = Promise.resolve().then(() =>
      this.executeCleanup(),
    );

    this.activeCleanup = operation;

    try {
      await operation;
    } finally {
      if (this.activeCleanup === operation) {
        this.activeCleanup = undefined;
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    this.shutdownController.abort();

    await this.activeCleanup;
  }

  private async executeCleanup(): Promise<void> {
    const signal = this.shutdownController.signal;

    if (signal.aborted) {
      return;
    }

    try {
      await this.cleanupService.cleanupExpiredEnrollments(
        signal,
      );
    } catch {
      // Never log raw database errors, enrollment hashes,
      // authentication secrets or exception stacks.
      try {
        this.logger.error(
          'Google enrollment cleanup execution failed.',
        );
      } catch {
        // Logging failure must not escape maintenance.
      }
    }
  }
}
