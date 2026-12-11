import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  passwordsMatch,
} from '../validation/account-validation.policy.js';

import {
  PasswordHashService,
} from '../password/password-hash.service.js';

import {
  isSupportedPasswordHash,
} from '../password/password-hash.policy.js';

import {
  AccountEmailRateLimitService,
} from '../rate-limit/account-email-rate-limit.service.js';

import {
  configureSessionTransaction,
  lockSessionUser,
  SESSION_TRANSACTION_OPTIONS,
} from '../session/session-transaction.policy.js';

import {
  AUTH_RATE_LIMIT_MESSAGE,
} from '../rate-limit/auth-rate-limit.policy.js';

import {
  OneTimeTokenService,
} from './one-time-token.service.js';

import {
  resetPasswordLocked,
} from './password-reset-mutation.policy.js';

const PURPOSE = 'PASSWORD_RESET' as const;

export type PasswordResetResult = Readonly<{
  reset: true;
}>;

function invalidRequest(): BadRequestException {
  return new BadRequestException(
    'Invalid authentication request.',
  );
}

function invalidToken(): BadRequestException {
  return new BadRequestException(
    'Invalid or expired authentication token.',
  );
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

@Injectable()
export class PasswordResetConsumptionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: OneTimeTokenService,
    private readonly passwords: PasswordHashService,
    private readonly accountRateLimit: AccountEmailRateLimitService,
  ) {}

  /**
   * Internal password recovery operation.
   *
   * The HTTP caller must enforce IP rate limits and
   * strict request validation before invoking this service.
   *
   * Password hashing occurs outside the database transaction.
   * The token and account are revalidated under the User lock
   * before any credential mutation.
   *
   * Success is reported only after the transaction commits.
   * No session or authentication credentials are issued.
   */
  async consume(
    presentedToken: unknown,
    password: unknown,
    confirmPassword: unknown,
  ): Promise<PasswordResetResult> {
    if (!passwordsMatch(password, confirmPassword)) {
      throw invalidRequest();
    }

    let tokenHash: string;

    try {
      tokenHash = this.tokens.hashPresentedToken(
        PURPOSE,
        presentedToken,
      );
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw invalidToken();
      }

      throw unavailable();
    }

    // Read-only candidate identification.
    // This is not authorization to modify credentials.
    let candidate;

    try {
      candidate = await this.prisma.authToken.findUnique({
        where: { tokenHash },
        select: {
          userId: true,
          purpose: true,
          createdAt: true,
          expiresAt: true,
          usedAt: true,
        },
      });
    } catch {
      throw unavailable();
    }

    if (
      candidate === null ||
      candidate.purpose !== PURPOSE
    ) {
      throw invalidToken();
    }

    if (!isValidUserId(candidate.userId)) {
      throw unavailable();
    }

    const userId = candidate.userId.toLowerCase();

    // Known reset tokens consume the account request
    // allowance even when already used or expired.
    try {
      await this.accountRateLimit.assertAllowed(
        'resetPassword',
        userId,
      );
    } catch (error) {
      if (
        error instanceof HttpException &&
        error.getStatus() === HttpStatus.TOO_MANY_REQUESTS
      ) {
        throw new HttpException(
          AUTH_RATE_LIMIT_MESSAGE,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      throw unavailable();
    }

    let createdAt: number;
    let expiresAt: number;

    try {
      createdAt = candidate.createdAt.getTime();
      expiresAt = candidate.expiresAt.getTime();
    } catch {
      throw unavailable();
    }

    if (
      !Number.isFinite(createdAt) ||
      !Number.isFinite(expiresAt) ||
      expiresAt <= createdAt
    ) {
      throw unavailable();
    }

    const now = Date.now();

    if (
      candidate.usedAt !== null ||
      createdAt > now ||
      expiresAt <= now
    ) {
      throw invalidToken();
    }

    // Avoid expensive password hashing while holding
    // database locks or an open transaction.
    let encodedHash: string;

    try {
      encodedHash = await this.passwords.hashPassword(
        password,
      );

      if (!isSupportedPasswordHash(encodedHash)) {
        throw unavailable();
      }
    } catch {
      throw unavailable();
    }

    let outcome;

    try {
      outcome = await this.prisma.$transaction(
        async tx => {
          await configureSessionTransaction(tx);

          const locked = await lockSessionUser(
            tx,
            userId,
          );

          if (locked === false) {
            return Object.freeze({
              kind: 'INVALID' as const,
            });
          }

          if (locked !== true) {
            throw unavailable();
          }

          return resetPasswordLocked(
            tx,
            userId,
            tokenHash,
            encodedHash,
          );
        },
        SESSION_TRANSACTION_OPTIONS,
      );
    } catch {
      throw unavailable();
    }

    if (outcome?.kind === 'INVALID') {
      throw invalidToken();
    }

    if (outcome?.kind !== 'RESET') {
      throw unavailable();
    }

    return Object.freeze({
      reset: true as const,
    });
  }
}
