import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';

import {
  AccountLookupService,
} from '../account/account-lookup.service.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  normalizeEmail,
} from '../validation/account-validation.policy.js';

import {
  AccountEmailRateLimitService,
} from '../rate-limit/account-email-rate-limit.service.js';

import {
  PasswordResetDeliveryService,
} from '../email/password-reset-delivery.service.js';

export type ForgotPasswordResult = Readonly<{
  message: string;
}>;

const RESPONSE: ForgotPasswordResult = Object.freeze({
  message:
    'If an eligible account exists, a password reset email will be sent.',
});

/**
 * Internal password recovery request orchestration.
 *
 * Public callers must enforce IP rate limits and strict
 * request validation before invoking this workflow.
 *
 * Account existence, eligibility, cooldown, throttling
 * and delivery outcomes must not change the response.
 *
 * IMPORTANT: Identical responses alone do not prevent
 * timing-based account enumeration. Awaited email
 * delivery remains a production activation blocker
 * until that timing risk is addressed.
 */
@Injectable()
export class ForgotPasswordWorkflowService {
  private readonly logger = new Logger(
    ForgotPasswordWorkflowService.name,
  );

  constructor(
    @Inject(AccountLookupService)
    private readonly accounts: AccountLookupService,

    @Inject(AccountEmailRateLimitService)
    private readonly accountRateLimit: AccountEmailRateLimitService,

    @Inject(PasswordResetDeliveryService)
    private readonly delivery: PasswordResetDeliveryService,
  ) {}

  private warn(): void {
    try {
      this.logger.warn(
        'Password reset email delivery could not be confirmed.',
      );
    } catch {
      // Logging failures must not alter the public response.
    }
  }

  async request(
    presentedEmail: unknown,
  ): Promise<ForgotPasswordResult> {
    const email = normalizeEmail(presentedEmail);

    if (email === null) {
      return RESPONSE;
    }

    try {
      const account =
        await this.accounts.findForAuthentication(email);

      if (account === null) {
        return RESPONSE;
      }

      if (!isValidUserId(account.id)) {
        this.warn();
        return RESPONSE;
      }

      const userId = account.id.toLowerCase();

      try {
        await this.accountRateLimit.assertAllowed(
          'forgotPassword',
          userId,
        );
      } catch (error) {
        if (
          !(error instanceof HttpException) ||
          error.getStatus() !== HttpStatus.TOO_MANY_REQUESTS
        ) {
          this.warn();
        }

        return RESPONSE;
      }

      // Google-only accounts do not have a password
      // credential to recover.
      if (account.passwordHash === null) {
        return RESPONSE;
      }

      if (
        typeof account.passwordHash !== 'string' ||
        account.passwordHash.length === 0
      ) {
        this.warn();
        return RESPONSE;
      }

      // Unverified password-backed accounts remain eligible.
      // Issuance independently revalidates eligibility
      // under the shared User row lock.
      const outcome = await this.delivery.deliver(userId);

      if (
        outcome?.kind !== 'SENT' &&
        outcome?.kind !== 'NOT_ELIGIBLE' &&
        outcome?.kind !== 'COOLDOWN'
      ) {
        this.warn();
      }

      return RESPONSE;
    } catch {
      this.warn();
      return RESPONSE;
    }
  }
}
