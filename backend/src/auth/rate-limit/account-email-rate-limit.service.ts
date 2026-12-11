import {
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import type {
  ThrottlerStorage,
} from '@nestjs/throttler';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  AUTH_INDIVIDUAL_RATE_LIMITS,
} from './auth-rate-limit.policy.js';

export type AccountEmailRateLimitOperation =
  | 'verifyEmail'
  | 'resendVerification'
  | 'forgotPassword'
  | 'resetPassword';

const POLICIES = Object.freeze({
  verifyEmail:
    AUTH_INDIVIDUAL_RATE_LIMITS.verifyEmail,

  resendVerification:
    AUTH_INDIVIDUAL_RATE_LIMITS.resendVerification,

  forgotPassword:
    AUTH_INDIVIDUAL_RATE_LIMITS.forgotPassword,

  resetPassword:
    AUTH_INDIVIDUAL_RATE_LIMITS.resetPassword,
});

const NAMESPACES = Object.freeze({
  verifyEmail: 'auth-email-verify-account',

  resendVerification: 'auth-email-resend-account',

  forgotPassword: 'auth-password-forgot-account',

  resetPassword: 'auth-password-reset-account',
});

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

/**
 * Account-scoped email verification and password reset request limiter.
 *
 * Account identifiers must originate from trusted
 * database records or authenticated account identity.
 *
 * Never use a presented token or plaintext email
 * address as a storage key.
 *
 * The caller must preserve generic resend and forgot-password
 * responses for unknown, ineligible, throttled and eligible accounts.
 *
 * This service does not enforce the issuance cooldown.
 * That cooldown belongs to transactional token issuance.
 */
@Injectable()
export class AccountEmailRateLimitService {
  constructor(
    private readonly storage: ThrottlerStorage,
  ) {}

  async assertAllowed(
    operation: AccountEmailRateLimitOperation,
    userId: unknown,
  ): Promise<void> {
    if (
      operation !== 'verifyEmail' &&
      operation !== 'resendVerification' &&
      operation !== 'forgotPassword' &&
      operation !== 'resetPassword'
    ) {
      throw unavailable();
    }

    if (!isValidUserId(userId)) {
      throw unavailable();
    }

    const policy = POLICIES[operation];

    if (
      policy.scope !== 'account' ||
      policy.count !== 'requests' ||
      !Number.isSafeInteger(policy.limit) ||
      policy.limit <= 0 ||
      !Number.isSafeInteger(policy.ttl) ||
      policy.ttl <= 0
    ) {
      throw unavailable();
    }

    const namespace = NAMESPACES[operation];

    const key =
      `${namespace}:${userId.toLowerCase()}`;

    let blocked: boolean;

    try {
      const result = await this.storage.increment(
        key,
        policy.ttl,
        policy.limit,
        0,
        namespace,
      );

      if (
        !result ||
        typeof result.isBlocked !== 'boolean' ||
        !Number.isSafeInteger(result.totalHits) ||
        result.totalHits < 1 ||
        result.isBlocked !==
          (result.totalHits > policy.limit)
      ) {
        throw unavailable();
      }

      blocked = result.isBlocked;
    } catch {
      throw unavailable();
    }

    if (blocked) {
      throw new HttpException(
        'Too many authentication requests. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }
}
