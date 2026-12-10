import {
  Injectable,
  Logger,
} from '@nestjs/common';

import {
  Interval,
} from '@nestjs/schedule';

import {
  AccountLoginCleanupService,
} from './account-login-cleanup.service.js';

import {
  ACCOUNT_LOGIN_RATE_LIMIT,
} from './account-login-rate-limit.policy.js';

export const ACCOUNT_LOGIN_CLEANUP_INTERVAL_NAME =
  'account-login-expired-attempt-cleanup';

/**
 * Periodic maintenance for expired account login attempts.
 *
 * This scheduler prevents overlapping executions within
 * one application instance. Cross-instance coordination
 * belongs to the cleanup service's database locking.
 *
 * Never perform authentication mutations directly here.
 */
@Injectable()
export class AccountLoginCleanupScheduler {
  private readonly logger =
    new Logger(AccountLoginCleanupScheduler.name);

  private stopping = false;
  private readonly shutdownController = new AbortController();
  private activeCleanup: Promise<void> | undefined;

  constructor(
    private readonly cleanupService:
      AccountLoginCleanupService,
  ) {}

  @Interval(
    ACCOUNT_LOGIN_CLEANUP_INTERVAL_NAME,
    ACCOUNT_LOGIN_RATE_LIMIT.cleanupIntervalMs,
  )
  async runCleanup(): Promise<void> {
    if (this.stopping || this.activeCleanup) {
      return;
    }

    // Defer execution until the in-flight promise is published.
    // Shutdown can therefore always observe and await active work.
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
    // Set the shutdown state before awaiting any active operation.
    this.stopping = true;
    this.shutdownController.abort();

    await this.activeCleanup;
  }

  private async executeCleanup(): Promise<void> {
    const signal = this.shutdownController.signal;

    // Shutdown may begin before deferred execution starts.
    if (signal.aborted) {
      return;
    }

    try {
      const result =
        await this.cleanupService.cleanupExpiredAttempts(signal);

      if (result.failedAccounts > 0) {
        this.logger.warn(
          'Account login cleanup completed with account failures.',
        );
      }
    } catch {
      // Never log raw database errors, account identities,
      // authentication credentials, or exception stacks.
      this.logger.error(
        'Account login cleanup execution failed.',
      );
    }
  }
}
