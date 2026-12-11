import { isValidGoogleSubject } from '../google/google-credential.policy.js';
import {
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  isSupportedPasswordHash,
} from '../password/password-hash.policy.js';

import {
  RefreshTokenService,
} from './refresh-token.service.js';

import {
  isCanonicalRefreshToken,
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

import {
  calculateSessionExpiry,
} from './session-expiry.policy.js';

import {
  configureSessionTransaction,
  lockSessionUser,
  lockRefreshTokenHash,
  isRefreshTokenHashAvailable,
  SESSION_TRANSACTION_OPTIONS,
} from './session-transaction.policy.js';

import {
  consumeSuccessfulLoginReservation,
} from '../rate-limit/account-login-success.policy.js';

export type CreatedSessionCredentials = Readonly<{
  sessionId: string;
  userId: string;
  refreshToken: string;
  createdAt: string;
  expiresAt: string;
}>;

function invalidCredentials(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication credentials.',
  );
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

@Injectable()
export class SessionCreationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly refreshTokens: RefreshTokenService,

    @Inject(AUTH_CONFIG)
    private readonly config: AuthConfig,
  ) {}

  /**
   * Internal password-authentication workflow only.
   *
   * The caller must have successfully verified the user's
   * password against verifiedPasswordHash before calling.
   *
   * This method does not itself verify a plaintext password,
   * issue an access token, set a cookie, or grant permissions.
   *
   * Never serialize the returned object directly into an
   * HTTP response. Its refresh token is sensitive.
   */
  async createForVerifiedPassword(
    userId: unknown,
    verifiedPasswordHash: unknown,
  ): Promise<CreatedSessionCredentials> {
    return this.createInternal(
      userId,
      verifiedPasswordHash,
      null,
    );
  }

  /**
   * Internal rate-limited password authentication only.
   *
   * The caller must have verified the password and obtained
   * the matching account login reservation.
   *
   * Reservation consumption and session creation commit
   * atomically. Credentials are returned only after commit.
   */
  async createForVerifiedPasswordWithReservation(
    userId: unknown,
    verifiedPasswordHash: unknown,
    reservationId: unknown,
  ): Promise<CreatedSessionCredentials> {
    if (!isValidUserId(reservationId)) {
      throw invalidCredentials();
    }

    return this.createInternal(
      userId,
      verifiedPasswordHash,
      reservationId.toLowerCase(),
    );
  }

  /**
   * Internal Google authentication entry point.
   *
   * The caller must verify the Google credential and consume
   * its challenge, or successfully complete a verified
   * Google enrollment, before invoking this method.
   *
   * The supplied user and subject are revalidated together
   * under transaction locks. Email is never used to link
   * accounts or authorize session creation.
   */
  async createForVerifiedGoogle(
    userId: unknown,
    verifiedGoogleSubject: unknown,
  ): Promise<CreatedSessionCredentials> {
    if (
      !isValidUserId(userId)
      || !isValidGoogleSubject(verifiedGoogleSubject)
    ) {
      throw invalidCredentials();
    }

    const normalizedUserId = userId.toLowerCase();

    let outcome: CreatedSessionCredentials | null;

    try {
      const generated = this.refreshTokens.generate();

      if (
        !isCanonicalRefreshToken(generated.token)
        || !isCanonicalRefreshTokenHash(generated.tokenHash)
        || this.refreshTokens.hashPresentedToken(
          generated.token,
        ) !== generated.tokenHash
      ) {
        throw unavailable();
      }

      outcome = await this.prisma.$transaction(
        async (tx) => {
          await configureSessionTransaction(tx);

          const locked = await lockSessionUser(
            tx,
            normalizedUserId,
          );

          if (!locked) {
            return null;
          }

          // Lock the identity after locking its user.
          // Revalidate ownership using the verified subject,
          // never a caller-supplied email address.
          const identities = await tx.$queryRaw<
            Array<{ id: string; userId: string }>
          >`
            SELECT "id", "userId"
            FROM "AuthIdentity"
            WHERE "provider" = 'GOOGLE'
              AND "providerUserId" = ${verifiedGoogleSubject}
              AND "userId" = ${normalizedUserId}::uuid
            FOR UPDATE
          `;

          if (identities.length === 0) {
            return null;
          }

          if (
            identities.length !== 1
            || !isValidUserId(identities[0]?.id)
            || identities[0]?.userId !== normalizedUserId
          ) {
            throw unavailable();
          }

          await lockRefreshTokenHash(
            tx,
            generated.tokenHash,
          );

          const available =
            await isRefreshTokenHashAvailable(
              tx,
              generated.tokenHash,
            );

          if (!available) {
            throw unavailable();
          }

          const createdAtMs = Date.now();

          const createdAt = new Date(createdAtMs);

          const expiresAt = calculateSessionExpiry(
            createdAtMs,
            this.config.refreshTokenTtlSeconds,
          );

          const session = await tx.authSession.create({
            data: {
              userId: normalizedUserId,
              refreshTokenHash: generated.tokenHash,
              createdAt,
              lastUsedAt: createdAt,
              updatedAt: createdAt,
              expiresAt,
              revokedAt: null,
            },
            select: {
              id: true,
              userId: true,
              createdAt: true,
              expiresAt: true,
            },
          });

          if (
            !isValidUserId(session.id)
            || session.userId !== normalizedUserId
            || session.createdAt.getTime() !== createdAtMs
            || session.expiresAt.getTime() !== expiresAt.getTime()
          ) {
            throw unavailable();
          }

          return Object.freeze({
            sessionId: session.id,
            userId: session.userId,
            refreshToken: generated.token,
            createdAt: session.createdAt.toISOString(),
            expiresAt: session.expiresAt.toISOString(),
          });
        },
        SESSION_TRANSACTION_OPTIONS,
      );
    } catch {
      throw unavailable();
    }

    if (outcome === null) {
      throw invalidCredentials();
    }

    // The transaction has successfully committed.
    return outcome;
  }

  private async createInternal(
    userId: unknown,
    verifiedPasswordHash: unknown,
    reservationId: string | null,
  ): Promise<CreatedSessionCredentials> {
    if (
      !isValidUserId(userId)
      || typeof verifiedPasswordHash !== 'string'
      || !isSupportedPasswordHash(verifiedPasswordHash)
    ) {
      throw invalidCredentials();
    }

    const normalizedUserId = userId.toLowerCase();

    let outcome: CreatedSessionCredentials | null;

    try {
      const generated = this.refreshTokens.generate();

      if (
        !isCanonicalRefreshToken(generated.token)
        || !isCanonicalRefreshTokenHash(generated.tokenHash)
        || this.refreshTokens.hashPresentedToken(
          generated.token,
        ) !== generated.tokenHash
      ) {
        throw unavailable();
      }

      outcome = await this.prisma.$transaction(
        async (tx) => {
          await configureSessionTransaction(tx);

          const locked = await lockSessionUser(
            tx,
            normalizedUserId,
          );

          if (!locked) {
            return null;
          }

          const user = await tx.user.findUnique({
            where: {
              id: normalizedUserId,
            },
            select: {
              id: true,
              passwordHash: true,
            },
          });

          if (
            user === null
            || user.passwordHash !== verifiedPasswordHash
          ) {
            return null;
          }

          await lockRefreshTokenHash(
            tx,
            generated.tokenHash,
          );

          const available =
            await isRefreshTokenHashAvailable(
              tx,
              generated.tokenHash,
            );

          if (!available) {
            throw unavailable();
          }

          if (reservationId !== null) {
            const consumed =
              await consumeSuccessfulLoginReservation(
                tx,
                normalizedUserId,
                reservationId,
              );

            if (!consumed) {
              return null;
            }
          }

          const createdAtMs = Date.now();

          const createdAt = new Date(createdAtMs);

          const expiresAt = calculateSessionExpiry(
            createdAtMs,
            this.config.refreshTokenTtlSeconds,
          );

          const session = await tx.authSession.create({
            data: {
              userId: normalizedUserId,
              refreshTokenHash: generated.tokenHash,
              createdAt,
              lastUsedAt: createdAt,
              updatedAt: createdAt,
              expiresAt,
              revokedAt: null,
            },
            select: {
              id: true,
              userId: true,
              createdAt: true,
              expiresAt: true,
            },
          });

          if (
            !isValidUserId(session.id)
            || session.userId !== normalizedUserId
            || session.createdAt.getTime() !== createdAtMs
            || session.expiresAt.getTime() !== expiresAt.getTime()
          ) {
            throw unavailable();
          }

          return Object.freeze({
            sessionId: session.id,
            userId: session.userId,
            refreshToken: generated.token,
            createdAt: session.createdAt.toISOString(),
            expiresAt: session.expiresAt.toISOString(),
          });
        },
        SESSION_TRANSACTION_OPTIONS,
      );
    } catch {
      throw unavailable();
    }

    if (outcome === null) {
      throw invalidCredentials();
    }

    // The transaction has successfully committed.
    return outcome;
  }
}
