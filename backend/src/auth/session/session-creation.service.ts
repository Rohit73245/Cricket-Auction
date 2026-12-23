import {
  beginLockedEnrollmentContinuation,
} from '../operation/auth-enrollment-continuation-fencing.policy.js';

import {
  revalidateEnrollmentContinuationBoundary,
} from '../operation/auth-enrollment-continuation-boundary.policy.js';

import {
  completeLockedEnrollmentSessionCreation,
} from '../operation/auth-enrollment-session-transaction.policy.js';


import { randomBytes } from 'node:crypto';

import {
  ConflictException,
} from '@nestjs/common';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  beginLockedOperation,
} from '../operation/auth-operation-fencing.policy.js';

import type {
  OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import {
  completeLockedSessionCreation,
} from '../operation/auth-operation-session-transaction.policy.js';

import {
  revalidateMutationBoundary,
} from '../operation/auth-operation-mutation-boundary.policy.js';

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


export type CoordinatedPasswordSessionCredentials =
  Readonly<CreatedSessionCredentials & {
    refreshCookieSlot: string;
    refreshGeneration: bigint;
    contextRevision: bigint;
  }>;

export type CoordinatedGoogleSessionCredentials =
  CoordinatedPasswordSessionCredentials;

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


  /**
   * Internal coordinated password authentication.
   *
   * The caller must independently verify the password
   * and obtain the matching login reservation.
   *
   * No HTTP cookies or access tokens are issued here.
   * Credentials are returned only after commit.
   */
  async createCoordinatedPasswordSession(
    userId: unknown,
    verifiedPasswordHash: unknown,
    reservationId: unknown,
    proof: OperationFenceProof,
  ): Promise<CoordinatedPasswordSessionCredentials> {
    if (
      !isValidUserId(userId)
      || typeof verifiedPasswordHash !== 'string'
      || !isSupportedPasswordHash(verifiedPasswordHash)
      || !isValidUserId(reservationId)
      || !proof
      || proof.expectedKind !== 'EMAIL_LOGIN'
    ) {
      throw invalidCredentials();
    }

    const normalizedUserId = userId.toLowerCase();
    const normalizedReservationId =
      reservationId.toLowerCase();

    const contextCredentials =
      new BrowserContextCredentialService();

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

      const refreshCookieSlot =
        randomBytes(32).toString('hex');

      return await this.prisma.$transaction(
        async (tx) => {
          await configureSessionTransaction(tx);

          const fence = await beginLockedOperation(
            tx,
            contextCredentials,
            proof,
            new Date(Date.now() + 10000),
          );

          if (fence.kind !== 'EMAIL_LOGIN') {
            throw invalidCredentials();
          }

          // Do not replace or revoke an existing
          // authoritative session implicitly.
          const existing =
            await tx.authSession.count({
              where: {
                browserContextId: fence.contextId,
                isContextAuthoritative: true,
              },
            });

          if (existing !== 0) {
            throw new ConflictException(
              'Authentication context unavailable',
            );
          }

          const locked = await lockSessionUser(
            tx,
            normalizedUserId,
          );

          if (!locked) {
            throw invalidCredentials();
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
            || user.id !== normalizedUserId
            || user.passwordHash !== verifiedPasswordHash
          ) {
            throw invalidCredentials();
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

          const result =
            await completeLockedSessionCreation(
              tx,
              fence,
              async (transaction) => {
                const consumed =
                  await consumeSuccessfulLoginReservation(
                    transaction,
                    normalizedUserId,
                    normalizedReservationId,
                  );

                if (!consumed) {
                  throw invalidCredentials();
                }

                await revalidateMutationBoundary(
                  transaction,
                  fence,
                );

                const clock =
                  await transaction.$queryRaw<
                    Array<{ now: Date }>
                  >`
                    SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS now
                  `;

                if (
                  clock.length !== 1
                  || !(clock[0]?.now instanceof Date)
                  || !Number.isFinite(
                    clock[0].now.getTime(),
                  )
                ) {
                  throw unavailable();
                }

                const createdAt = clock[0].now;

                const expiresAt =
                  calculateSessionExpiry(
                    createdAt.getTime(),
                    this.config.refreshTokenTtlSeconds,
                  );

                const session =
                  await transaction.authSession.create({
                    data: {
                      userId: normalizedUserId,
                      refreshTokenHash:
                        generated.tokenHash,
                      createdAt,
                      lastUsedAt: createdAt,
                      updatedAt: createdAt,
                      expiresAt,
                      revokedAt: null,
                      browserContextId: fence.contextId,
                      creationOperationId:
                        fence.operationId,
                      refreshCookieSlot,
                      refreshGeneration: 0n,
                      isContextAuthoritative: true,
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
                  || session.createdAt.getTime()
                    !== createdAt.getTime()
                  || session.expiresAt.getTime()
                    !== expiresAt.getTime()
                ) {
                  throw unavailable();
                }

                return Object.freeze({
                  sessionId: session.id,
                  userId: session.userId,
                  refreshToken: generated.token,
                  createdAt:
                    session.createdAt.toISOString(),
                  expiresAt:
                    session.expiresAt.toISOString(),
                  refreshCookieSlot,
                  refreshGeneration: 0n,
                });
              },
            );

          return Object.freeze({
            ...result.session,
            contextRevision: result.contextRevision,
          });
        },
        SESSION_TRANSACTION_OPTIONS,
      );
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw invalidCredentials();
      }

      if (error instanceof ConflictException) {
        throw new ConflictException(
          'Authentication operation unavailable',
        );
      }

      throw unavailable();
    }
  }

  /**
   * Internal coordinated Google login only.
   *
   * The caller must independently verify the Google
   * credential and consume its bound challenge.
   * The verified subject is revalidated under locks.
   *
   * This method does not complete Google enrollment,
   * issue HTTP cookies, or issue access tokens.
   * Credentials are returned only after commit.
   */
  async createCoordinatedGoogleSession(
    userId: unknown,
    verifiedGoogleSubject: unknown,
    proof: OperationFenceProof,
  ): Promise<CoordinatedGoogleSessionCredentials> {
    if (
      !isValidUserId(userId)
      || !isValidGoogleSubject(verifiedGoogleSubject)
      || !proof
      || proof.expectedKind !== 'GOOGLE_LOGIN'
    ) {
      throw invalidCredentials();
    }

    const normalizedUserId = userId.toLowerCase();

    const contextCredentials =
      new BrowserContextCredentialService();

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

      const refreshCookieSlot =
        randomBytes(32).toString('hex');

      return await this.prisma.$transaction(
        async (tx) => {
          await configureSessionTransaction(tx);

          const fence = await beginLockedOperation(
            tx,
            contextCredentials,
            proof,
            new Date(Date.now() + 10000),
          );

          if (fence.kind !== 'GOOGLE_LOGIN') {
            throw invalidCredentials();
          }

          // A verified Google identity alone is insufficient.
          // Require the permanently consumed challenge
          // belonging to this exact fenced login operation.
          const consumedChallenges = await tx.$queryRaw<
            Array<{ id: string }>
          >`
            SELECT challenge."id"
            FROM "AuthGoogleChallenge" AS challenge
            JOIN "AuthOperation" AS issuance
              ON issuance."id" = challenge."operationId"
            JOIN "AuthOperation" AS login
              ON login."id" =
                challenge."consumptionOperationId"
            WHERE challenge."consumptionOperationId" =
                ${fence.operationId}::uuid
              AND challenge."consumptionGoogleSubject" COLLATE "C" =
                ${verifiedGoogleSubject}::text COLLATE "C"
              AND challenge."cookieSlot" IS NOT NULL
              AND challenge."consumedAt" IS NOT NULL
              AND challenge."consumedAt" >=
                challenge."createdAt"
              AND challenge."consumedAt" <
                challenge."expiresAt"
              AND issuance."contextId" =
                ${fence.contextId}::uuid
              AND issuance."kind" = 'GOOGLE_CHALLENGE'
              AND issuance."status" = 'ACKNOWLEDGED'
              AND issuance."expectedContextRevision" =
                ${fence.revision}
              AND issuance."acknowledgedAt" IS NOT NULL
              AND issuance."acknowledgedAt" <=
                challenge."consumedAt"
              AND login."contextId" =
                ${fence.contextId}::uuid
              AND login."kind" = 'GOOGLE_LOGIN'
              AND login."status" = 'PROCESSING'
              AND login."expectedContextRevision" =
                ${fence.revision}
              AND login."credentialConfirmedAt" IS NOT NULL
              AND login."credentialConfirmedAt" <=
                challenge."consumedAt"
              AND challenge."consumedAt" <=
                (clock_timestamp() AT TIME ZONE 'UTC')
            FOR UPDATE OF issuance, challenge
          `;

          if (consumedChallenges.length === 0) {
            throw invalidCredentials();
          }

          if (consumedChallenges.length !== 1) {
            throw unavailable();
          }

          // Do not replace or revoke an existing
          // authoritative session implicitly.
          const existing =
            await tx.authSession.count({
              where: {
                browserContextId: fence.contextId,
                isContextAuthoritative: true,
              },
            });

          if (existing !== 0) {
            throw new ConflictException(
              'Authentication context unavailable',
            );
          }

          const locked = await lockSessionUser(
            tx,
            normalizedUserId,
          );

          if (!locked) {
            throw invalidCredentials();
          }

          const identities = await tx.$queryRaw<
            Array<{ id: string; userId: string }>
          >`
            SELECT "id", "userId"
            FROM "AuthIdentity"
            WHERE "provider" = 'GOOGLE'
              AND "providerUserId" COLLATE "C" = ${verifiedGoogleSubject}::text COLLATE "C"
              AND "userId" = ${normalizedUserId}::uuid
            FOR UPDATE
          `;

          if (identities.length === 0) {
            throw invalidCredentials();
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

          const result =
            await completeLockedSessionCreation(
              tx,
              fence,
              async (transaction) => {
                await revalidateMutationBoundary(
                  transaction,
                  fence,
                );

                const clock =
                  await transaction.$queryRaw<
                    Array<{ now: Date }>
                  >`
                    SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS now
                  `;

                if (
                  clock.length !== 1
                  || !(clock[0]?.now instanceof Date)
                  || !Number.isFinite(
                    clock[0].now.getTime(),
                  )
                ) {
                  throw unavailable();
                }

                const createdAt = clock[0].now;

                const expiresAt =
                  calculateSessionExpiry(
                    createdAt.getTime(),
                    this.config.refreshTokenTtlSeconds,
                  );

                const session =
                  await transaction.authSession.create({
                    data: {
                      userId: normalizedUserId,
                      refreshTokenHash:
                        generated.tokenHash,
                      createdAt,
                      lastUsedAt: createdAt,
                      updatedAt: createdAt,
                      expiresAt,
                      revokedAt: null,
                      browserContextId: fence.contextId,
                      creationOperationId:
                        fence.operationId,
                      refreshCookieSlot,
                      refreshGeneration: 0n,
                      isContextAuthoritative: true,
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
                  || session.createdAt.getTime()
                    !== createdAt.getTime()
                  || session.expiresAt.getTime()
                    !== expiresAt.getTime()
                ) {
                  throw unavailable();
                }

                return Object.freeze({
                  sessionId: session.id,
                  userId: session.userId,
                  refreshToken: generated.token,
                  createdAt:
                    session.createdAt.toISOString(),
                  expiresAt:
                    session.expiresAt.toISOString(),
                  refreshCookieSlot,
                  refreshGeneration: 0n,
                });
              },
            );

          return Object.freeze({
            ...result.session,
            contextRevision: result.contextRevision,
          });
        },
        SESSION_TRANSACTION_OPTIONS,
      );
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw invalidCredentials();
      }

      if (error instanceof ConflictException) {
        throw new ConflictException(
          'Authentication operation unavailable',
        );
      }

      throw unavailable();
    }
  }

  async createCoordinatedGoogleEnrollmentSession(
    proof: OperationFenceProof,
  ): Promise<CoordinatedGoogleSessionCredentials> {
    if (
      !proof
      || proof.expectedKind !== 'GOOGLE_ENROLLMENT'
    ) {
      throw invalidCredentials();
    }

    const contextCredentials =
      new BrowserContextCredentialService();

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

      const refreshCookieSlot =
        randomBytes(32).toString('hex');

      return await this.prisma.$transaction(
        async (tx) => {
          await configureSessionTransaction(tx);

          const fence = await beginLockedEnrollmentContinuation(
            tx,
            contextCredentials,
            proof,
            new Date(Date.now() + 10000),
          );

          if (fence.kind !== 'GOOGLE_ENROLLMENT') {
            throw invalidCredentials();
          }

          const normalizedUserId = fence.userId;

          // Recover the durable enrollment identity.
          // The original enrollment token is already consumed.
          const enrollments = await tx.$queryRaw<
            Array<{ googleSubject: string }>
          >`
            SELECT enrollment."subject" AS "googleSubject"
            FROM "AuthGoogleEnrollment" enrollment
            JOIN "AuthOperation" successor
              ON successor.id = enrollment."operationId"
            JOIN "AuthOperation" predecessor
              ON predecessor."successorOperationId" = successor.id
            JOIN "AuthGoogleChallenge" challenge
              ON challenge."consumptionOperationId" = predecessor.id
            WHERE successor.id = ${fence.operationId}::uuid
              AND successor."contextId" = ${fence.contextId}::uuid
              AND successor."kind" = 'GOOGLE_ENROLLMENT'
              AND successor."status" = 'ACCOUNT_COMMITTED'
              AND successor."userId" = ${normalizedUserId}::uuid
              AND successor."expectedContextRevision" = ${fence.revision}
              AND predecessor."contextId" = successor."contextId"
              AND predecessor."expectedContextRevision" =
                successor."expectedContextRevision"
              AND predecessor."kind" = 'GOOGLE_LOGIN'
              AND predecessor."status" = 'HANDED_OFF'
              AND predecessor."resolvedAt" = successor."createdAt"
              AND enrollment."createdAt" = successor."createdAt"
              AND enrollment."cookieSlot" IS NOT NULL
              AND enrollment."consumedAt" IS NOT NULL
              AND enrollment."consumedAt" >= enrollment."createdAt"
              AND enrollment."consumedAt" < enrollment."expiresAt"
              AND enrollment."consumedAt" <= successor."accountCommittedAt"
              AND challenge."consumedAt" IS NOT NULL
              AND challenge."consumedAt" >= challenge."createdAt"
              AND challenge."consumedAt" < challenge."expiresAt"
              AND challenge."consumedAt" <= predecessor."resolvedAt"
              AND challenge."consumptionGoogleSubject" COLLATE "C" =
                enrollment."subject" COLLATE "C"
            FOR UPDATE OF enrollment, predecessor, challenge
          `;

          if (
            enrollments.length !== 1
            || !isValidGoogleSubject(enrollments[0]?.googleSubject)
          ) {
            throw invalidCredentials();
          }

          const verifiedGoogleSubject =
            enrollments[0].googleSubject;

          // Do not replace or revoke an existing
          // authoritative session implicitly.
          const existing =
            await tx.authSession.count({
              where: {
                browserContextId: fence.contextId,
                isContextAuthoritative: true,
              },
            });

          if (existing !== 0) {
            throw new ConflictException(
              'Authentication context unavailable',
            );
          }

          const locked = await lockSessionUser(
            tx,
            normalizedUserId,
          );

          if (!locked) {
            throw invalidCredentials();
          }

          const identities = await tx.$queryRaw<
            Array<{ id: string; userId: string }>
          >`
            SELECT "id", "userId"
            FROM "AuthIdentity"
            WHERE "provider" = 'GOOGLE'
              AND "providerUserId" COLLATE "C" = ${verifiedGoogleSubject}::text COLLATE "C"
              AND "userId" = ${normalizedUserId}::uuid
            FOR UPDATE
          `;

          if (identities.length === 0) {
            throw invalidCredentials();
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

          const result =
            await completeLockedEnrollmentSessionCreation(
              tx,
              fence,
              async (transaction) => {
                await revalidateEnrollmentContinuationBoundary(
                  transaction,
                  fence,
                );

                const clock =
                  await transaction.$queryRaw<
                    Array<{ now: Date }>
                  >`
                    SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS now
                  `;

                if (
                  clock.length !== 1
                  || !(clock[0]?.now instanceof Date)
                  || !Number.isFinite(
                    clock[0].now.getTime(),
                  )
                ) {
                  throw unavailable();
                }

                const createdAt = clock[0].now;

                const expiresAt =
                  calculateSessionExpiry(
                    createdAt.getTime(),
                    this.config.refreshTokenTtlSeconds,
                  );

                const session =
                  await transaction.authSession.create({
                    data: {
                      userId: normalizedUserId,
                      refreshTokenHash:
                        generated.tokenHash,
                      createdAt,
                      lastUsedAt: createdAt,
                      updatedAt: createdAt,
                      expiresAt,
                      revokedAt: null,
                      browserContextId: fence.contextId,
                      creationOperationId:
                        fence.operationId,
                      refreshCookieSlot,
                      refreshGeneration: 0n,
                      isContextAuthoritative: true,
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
                  || session.createdAt.getTime()
                    !== createdAt.getTime()
                  || session.expiresAt.getTime()
                    !== expiresAt.getTime()
                ) {
                  throw unavailable();
                }

                return Object.freeze({
                  sessionId: session.id,
                  userId: session.userId,
                  refreshToken: generated.token,
                  createdAt:
                    session.createdAt.toISOString(),
                  expiresAt:
                    session.expiresAt.toISOString(),
                  refreshCookieSlot,
                  refreshGeneration: 0n,
                });
              },
            );

          return Object.freeze({
            ...result.session,
            contextRevision: result.contextRevision,
          });
        },
        SESSION_TRANSACTION_OPTIONS,
      );
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw invalidCredentials();
      }

      if (error instanceof ConflictException) {
        throw new ConflictException(
          'Authentication operation unavailable',
        );
      }

      throw unavailable();
    }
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
