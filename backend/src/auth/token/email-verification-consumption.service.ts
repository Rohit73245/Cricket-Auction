import {
  BadRequestException,
  Injectable,
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
} from '@nestjs/common';

import { PrismaService } from '../../prisma.service.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  configureSessionTransaction,
  lockSessionUser,
  SESSION_TRANSACTION_OPTIONS,
} from '../session/session-transaction.policy.js';

import {
  OneTimeTokenService,
} from './one-time-token.service.js';

import {
  AccountEmailRateLimitService,
} from '../rate-limit/account-email-rate-limit.service.js';

const PURPOSE = 'EMAIL_VERIFICATION' as const;

export interface EmailVerificationResult {
  readonly verified: true;
}

type ConsumptionOutcome =
  | 'VERIFIED'
  | 'INVALID'
  | 'THROTTLED';

function invalid(): BadRequestException {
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
export class EmailVerificationConsumptionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: OneTimeTokenService,
    private readonly accountRateLimit: AccountEmailRateLimitService,
  ) {}

  /**
   * Internal token consumption.
   *
   * The surrounding HTTP flow must enforce IP limits.
   * Account limits are enforced after trusted token lookup
   * and before token consumption or account mutation.
   */
  async consume(
    presentedToken: unknown,
  ): Promise<EmailVerificationResult> {
    let tokenHash: string;

    try {
      tokenHash = this.tokens.hashPresentedToken(
        PURPOSE,
        presentedToken,
      );
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw invalid();
      }

      throw unavailable();
    }

    let outcome: ConsumptionOutcome;

    try {
      outcome = await this.prisma.$transaction(
        async (tx): Promise<ConsumptionOutcome> => {
          await configureSessionTransaction(tx);

          // Initial lookup identifies the user only.
          // It does not authorize token consumption.
          const candidate = await tx.authToken.findUnique({
            where: { tokenHash },
            select: {
              userId: true,
              purpose: true,
            },
          });

          if (
            candidate === null ||
            candidate.purpose !== PURPOSE
          ) {
            return 'INVALID';
          }

          if (!isValidUserId(candidate.userId)) {
            throw unavailable();
          }

          const userId = candidate.userId.toLowerCase();

          // Count known-token requests before checking
          // expiration, consumption or account eligibility.
          try {
            await this.accountRateLimit.assertAllowed(
              'verifyEmail',
              userId,
            );
          } catch (error) {
            if (
              error instanceof HttpException &&
              error.getStatus() === HttpStatus.TOO_MANY_REQUESTS
            ) {
              return 'THROTTLED';
            }

            throw unavailable();
          }

          const locked = await lockSessionUser(
            tx,
            userId,
          );

          if (!locked) {
            return 'INVALID';
          }

          // Re-read token state after acquiring the
          // same user lock used by token issuance.
          const token = await tx.authToken.findUnique({
            where: { tokenHash },
            select: {
              id: true,
              userId: true,
              purpose: true,
              expiresAt: true,
              usedAt: true,
              createdAt: true,
            },
          });

          if (
            token === null ||
            token.userId !== userId ||
            token.purpose !== PURPOSE ||
            token.usedAt !== null
          ) {
            return 'INVALID';
          }

          const account = await tx.user.findUnique({
            where: { id: userId },
            select: {
              id: true,
              emailVerifiedAt: true,
            },
          });

          if (
            account === null ||
            account.emailVerifiedAt !== null
          ) {
            return 'INVALID';
          }

          if (account.id !== userId) {
            throw unavailable();
          }

          const now = new Date();

          const expiresAt = token.expiresAt.getTime();
          const createdAt = token.createdAt.getTime();

          if (
            !Number.isFinite(expiresAt) ||
            !Number.isFinite(createdAt) ||
            expiresAt <= createdAt
          ) {
            throw unavailable();
          }

          if (
            createdAt > now.getTime() ||
            expiresAt <= now.getTime()
          ) {
            return 'INVALID';
          }

          const consumed = await tx.authToken.updateMany({
            where: {
              id: token.id,
              userId,
              purpose: PURPOSE,
              tokenHash,
              usedAt: null,
              expiresAt: { gt: now },
              createdAt: { lte: now },
            },
            data: { usedAt: now },
          });

          if (consumed.count !== 1) {
            throw unavailable();
          }

          const verified = await tx.user.updateMany({
            where: {
              id: userId,
              emailVerifiedAt: null,
            },
            data: {
              emailVerifiedAt: now,
            },
          });

          if (verified.count !== 1) {
            throw unavailable();
          }

          await tx.authToken.updateMany({
            where: {
              userId,
              purpose: PURPOSE,
              usedAt: null,
            },
            data: { usedAt: now },
          });

          return 'VERIFIED';
        },
        SESSION_TRANSACTION_OPTIONS,
      );
    } catch {
      throw unavailable();
    }

    if (outcome === 'THROTTLED') {
      throw new HttpException(
        'Too many authentication requests. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    if (outcome === 'INVALID') {
      throw invalid();
    }

    if (outcome !== 'VERIFIED') {
      throw unavailable();
    }

    return Object.freeze({
      verified: true as const,
    });
  }
}
