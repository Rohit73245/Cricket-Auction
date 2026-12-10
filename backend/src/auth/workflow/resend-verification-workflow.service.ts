import {
  Inject,
  Injectable,
  Logger,
  HttpException,
  HttpStatus,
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
  EmailVerificationDeliveryService,
} from '../email/email-verification-delivery.service.js';

export type ResendVerificationResponse = Readonly<{
  message: string;
}>;

export const RESEND_VERIFICATION_RESPONSE:
  ResendVerificationResponse = Object.freeze({
    message:
      'If an eligible account exists, a verification email will be sent.',
  });

/**
 * Public resend orchestration.
 *
 * The HTTP boundary must enforce trusted origin,
 * strict request validation and IP rate limiting.
 *
 * Account-specific outcomes must never be exposed.
 * No session or auction permission is granted here.
 */
@Injectable()
export class ResendVerificationWorkflowService {
  private readonly logger = new Logger(
    ResendVerificationWorkflowService.name,
  );

  constructor(
    @Inject(AccountLookupService)
    private readonly accounts: AccountLookupService,

    @Inject(AccountEmailRateLimitService)
    private readonly rateLimit: AccountEmailRateLimitService,

    @Inject(EmailVerificationDeliveryService)
    private readonly delivery: EmailVerificationDeliveryService,
  ) {}

  async resend(
    presentedEmail: unknown,
  ): Promise<ResendVerificationResponse> {
    const email = normalizeEmail(presentedEmail);

    if (email === null) {
      return RESEND_VERIFICATION_RESPONSE;
    }

    try {
      const account =
        await this.accounts.findForAuthentication(email);

      if (account === null) {
        return RESEND_VERIFICATION_RESPONSE;
      }

      if (!isValidUserId(account.id)) {
        this.reportFailure();
        return RESEND_VERIFICATION_RESPONSE;
      }

      // Count known-account requests before checking
      // verification status or issuance cooldown.
      try {
        await this.rateLimit.assertAllowed(
          'resendVerification',
          account.id,
        );
      } catch (error) {
        if (
          !(error instanceof HttpException) ||
          error.getStatus() !== HttpStatus.TOO_MANY_REQUESTS
        ) {
          this.reportFailure();
        }

        // Never send when the limiter denies the request
        // or its storage is unavailable.
        return RESEND_VERIFICATION_RESPONSE;
      }

      if (account.emailVerifiedAt !== null) {
        return RESEND_VERIFICATION_RESPONSE;
      }

      // Issuance rechecks eligibility under the shared
      // account lock and enforces transactional cooldown.
      const result = await this.delivery.deliver(account.id);

      if (
        result.kind !== 'SENT' &&
        result.kind !== 'COOLDOWN' &&
        result.kind !== 'NOT_ELIGIBLE'
      ) {
        this.reportFailure();
      }
    } catch {
      // Preserve the generic response even when account
      // lookup, issuance or delivery is unavailable.
      this.reportFailure();
    }

    return RESEND_VERIFICATION_RESPONSE;
  }

  private reportFailure(): void {
    try {
      this.logger.warn(
        'Verification resend could not be confirmed.',
      );
    } catch {
      // Logging must not alter the public response.
    }
  }
}
