import {
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import { PrismaService } from '../../prisma.service.js';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  configureSessionTransaction,
  lockSessionUser,
  SESSION_TRANSACTION_OPTIONS,
} from '../session/session-transaction.policy.js';

import {
  AUTH_EMAIL_COOLDOWN_MS,
} from '../rate-limit/auth-rate-limit.policy.js';

import {
  OneTimeTokenService,
} from './one-time-token.service.js';

const PURPOSE = 'EMAIL_VERIFICATION' as const;

export type EmailVerificationIssuanceResult =
  | Readonly<{
      kind: 'NOT_ELIGIBLE';
    }>
  | Readonly<{
      kind: 'COOLDOWN';
    }>
  | Readonly<{
      kind: 'ISSUED';
      userId: string;
      email: string;
      token: string;
      expiresAt: string;
    }>;

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

@Injectable()
export class EmailVerificationIssuanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: OneTimeTokenService,
    @Inject(AUTH_CONFIG)
    private readonly config: AuthConfig,
  ) {}

  /**
   * Internal issuance only.
   *
   * The caller must enforce authorization and request
   * rate limits before invoking this service.
   *
   * Plaintext tokens must never be serialized in HTTP
   * responses or written to application logs.
   */
  async issue(
    userId: unknown,
  ): Promise<EmailVerificationIssuanceResult> {
    if (!isValidUserId(userId)) {
      throw unavailable();
    }

    const normalizedUserId = userId.toLowerCase();

    const ttlSeconds =
      this.config.emailVerificationTtlSeconds;

    if (
      !Number.isSafeInteger(ttlSeconds) ||
      ttlSeconds <= 0 ||
      ttlSeconds > 86400
    ) {
      throw unavailable();
    }

    try {
      return await this.prisma.$transaction(
        async (tx): Promise<EmailVerificationIssuanceResult> => {
          await configureSessionTransaction(tx);

          const locked = await lockSessionUser(
            tx,
            normalizedUserId,
          );

          if (!locked) {
            return Object.freeze({
              kind: 'NOT_ELIGIBLE' as const,
            });
          }

          const account = await tx.user.findUnique({
            where: { id: normalizedUserId },
            select: {
              id: true,
              email: true,
              emailVerifiedAt: true,
            },
          });

          if (
            account === null ||
            account.emailVerifiedAt !== null
          ) {
            return Object.freeze({
              kind: 'NOT_ELIGIBLE' as const,
            });
          }

          if (
            account.id !== normalizedUserId ||
            typeof account.email !== 'string' ||
            account.email.length === 0
          ) {
            throw unavailable();
          }

          const latest = await tx.authToken.findFirst({
            where: {
              userId: normalizedUserId,
              purpose: PURPOSE,
            },
            orderBy: { createdAt: 'desc' },
            select: { createdAt: true },
          });

          const now = new Date();

          if (latest !== null) {
            const previousTime =
              latest.createdAt.getTime();

            if (!Number.isFinite(previousTime)) {
              throw unavailable();
            }

            if (
              now.getTime() - previousTime <
              AUTH_EMAIL_COOLDOWN_MS
            ) {
              return Object.freeze({
                kind: 'COOLDOWN' as const,
              });
            }
          }

          const generated = this.tokens.generate(PURPOSE);

          const expiresAt = new Date(
            now.getTime() + ttlSeconds * 1000,
          );

          await tx.authToken.updateMany({
            where: {
              userId: normalizedUserId,
              purpose: PURPOSE,
              usedAt: null,
            },
            data: { usedAt: now },
          });

          await tx.authToken.create({
            data: {
              userId: normalizedUserId,
              purpose: PURPOSE,
              tokenHash: generated.tokenHash,
              createdAt: now,
              expiresAt,
            },
            select: { id: true },
          });

          return Object.freeze({
            kind: 'ISSUED' as const,
            userId: normalizedUserId,
            email: account.email,
            token: generated.token,
            expiresAt: expiresAt.toISOString(),
          });
        },
        SESSION_TRANSACTION_OPTIONS,
      );
    } catch {
      throw unavailable();
    }
  }
}
