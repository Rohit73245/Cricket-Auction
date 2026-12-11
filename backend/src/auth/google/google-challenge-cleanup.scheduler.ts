import {
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';

import { Interval } from '@nestjs/schedule';

import {
  GOOGLE_CHALLENGE_CLEANUP_POLICY,
  GoogleChallengeCleanupService,
} from './google-challenge-cleanup.service.js';

export const GOOGLE_CHALLENGE_CLEANUP_INTERVAL_NAME =
  'google-auth-expired-challenge-cleanup';

/**
 * Periodic maintenance of expired Google challenges.
 *
 * Prevents overlapping executions within one instance.
 * Cross-instance coordination belongs to the cleanup
 * service's database row locking.
 *
 * Shutdown prevents new work and waits for active work.
 */
@Injectable()
export class GoogleChallengeCleanupScheduler
  implements OnModuleDestroy {
  private readonly logger =
    new Logger(GoogleChallengeCleanupScheduler.name);

  private readonly shutdownController =
    new AbortController();

  private stopping = false;

  private activeCleanup: Promise<void> | undefined;

  constructor(
    private readonly cleanupService:
      GoogleChallengeCleanupService,
  ) {}

  @Interval(
    GOOGLE_CHALLENGE_CLEANUP_INTERVAL_NAME,
    GOOGLE_CHALLENGE_CLEANUP_POLICY.intervalMs,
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
      await this.cleanupService.cleanupExpiredChallenges(
        signal,
      );
    } catch {
      // Never log raw database errors, challenge hashes,
      // authentication secrets or exception stacks.
      try {
        this.logger.error(
          'Google challenge cleanup execution failed.',
        );
      } catch {
        // Logging failure must not escape maintenance.
      }
    }
  }
}
