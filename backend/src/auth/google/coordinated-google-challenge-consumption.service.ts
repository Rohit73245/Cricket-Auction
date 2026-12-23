import {
  ConflictException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  beginLockedOperation,
  type OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import {
  revalidateMutationBoundary,
} from '../operation/auth-operation-mutation-boundary.policy.js';

import {
  GoogleChallengeSecretService,
} from './google-challenge-secret.service.js';

import {
  isValidGoogleNonce,
} from './google-credential.policy.js';

import {
  getVerifiedGoogleSubject,
  getVerifiedGoogleIdentityDigest,
} from './google-credential-verification.service.js';

export type CoordinatedConsumedGoogleChallenge =
  Readonly<{
    consumed: true;
    operationId: string;
  }>;

function invalidChallenge(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid or expired Google authentication challenge.',
  );
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Google authentication is temporarily unavailable.',
  );
}

function conflict(): ConflictException {
  return new ConflictException(
    'Authentication operation unavailable.',
  );
}

/**
 * Permanently binds an acknowledged Google challenge
 * to a confirmed Google login operation.
 *
 * The trusted caller must verify the Google ID token
 * signature and claims, including the matching nonce,
 * before invoking this service.
 *
 * No account or session is created here.
 * No HTTP credentials are issued.
 *
 * Consumption commits independently of subsequent
 * authentication. The challenge must never be restored.
 */
@Injectable()
export class CoordinatedGoogleChallengeConsumptionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: GoogleChallengeSecretService,
  ) {}

  async consume(
    nonce: unknown,
    browserBinding: unknown,
    cookieSlot: unknown,
    proof: OperationFenceProof,
    verifiedIdentity: unknown,
  ): Promise<CoordinatedConsumedGoogleChallenge> {
    if (
      !isValidGoogleNonce(nonce)
      || !isValidGoogleNonce(browserBinding)
      || typeof cookieSlot !== 'string'
      || !/^[a-f0-9]{64}$/.test(cookieSlot)
      || !proof
      || proof.expectedKind !== 'GOOGLE_LOGIN'
    ) {
      throw invalidChallenge();
    }

    const verifiedSubject = getVerifiedGoogleSubject(
      verifiedIdentity,
      nonce,
    );

    const identityDigest = getVerifiedGoogleIdentityDigest(
      verifiedIdentity,
      nonce,
    );

    if (verifiedSubject === null || identityDigest === null) {
      throw invalidChallenge();
    }

    try {
      const nonceHash =
        this.secrets.hashNonce(nonce);

      const browserBindingHash =
        this.secrets.hashBrowserBinding(browserBinding);

      const credentials =
        new BrowserContextCredentialService();

      return await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`
            SET LOCAL lock_timeout = '3s'
          `;

          const fence = await beginLockedOperation(
            tx,
            credentials,
            proof,
            new Date(Date.now() + 10000),
          );

          if (fence.kind !== 'GOOGLE_LOGIN') {
            throw invalidChallenge();
          }

          const existing =
            await tx.authGoogleChallenge.count({
              where: {
                consumptionOperationId:
                  fence.operationId,
              },
            });

          if (existing !== 0) {
            throw conflict();
          }

          // Context and login operation locks have
          // already been acquired by the fence.
          const rows = await tx.$queryRaw<
            Array<{
              id: string;
              issuanceOperationId: string;
            }>
          >`
            SELECT
              challenge."id",
              issuance."id" AS "issuanceOperationId"
            FROM "AuthGoogleChallenge" AS challenge
            JOIN "AuthOperation" AS issuance
              ON issuance."id" = challenge."operationId"
            WHERE challenge."nonceHash" = ${nonceHash}
              AND challenge."browserBindingHash" =
                ${browserBindingHash}
              AND challenge."cookieSlot" = ${cookieSlot}
              AND challenge."consumedAt" IS NULL
              AND challenge."consumptionOperationId" IS NULL
              AND challenge."consumptionGoogleSubject" IS NULL
              AND challenge."consumptionIdentityDigest" IS NULL
              AND issuance."contextId" =
                ${fence.contextId}::uuid
              AND issuance."kind" = 'GOOGLE_CHALLENGE'
              AND issuance."status" = 'ACKNOWLEDGED'
              AND issuance."expectedContextRevision" =
                ${fence.revision}
              AND issuance."acknowledgedAt" IS NOT NULL
              AND issuance."committedAt" IS NOT NULL
              AND issuance."userId" IS NULL
              AND issuance."sessionId" IS NULL
            FOR UPDATE OF issuance, challenge
          `;

          if (rows.length === 0) {
            throw invalidChallenge();
          }

          if (rows.length !== 1) {
            throw unavailable();
          }

          await revalidateMutationBoundary(tx, fence);

          if (
            getVerifiedGoogleSubject(
              verifiedIdentity,
              nonce,
            ) !== verifiedSubject ||
            getVerifiedGoogleIdentityDigest(verifiedIdentity, nonce) !== identityDigest
          ) {
            throw invalidChallenge();
          }

          const updated = await tx.$executeRaw`
            WITH challenge_time AS MATERIALIZED (
              SELECT date_trunc(
                'milliseconds',
                clock_timestamp() AT TIME ZONE 'UTC'
              ) AS "now"
            )
            UPDATE "AuthGoogleChallenge" AS challenge
            SET
              "consumedAt" = challenge_time."now",
              "consumptionOperationId" =
                ${fence.operationId}::uuid,
              "consumptionGoogleSubject" =
                ${verifiedSubject},
              "consumptionIdentityDigest" = ${identityDigest}
            FROM challenge_time,
                 "AuthOperation" AS issuance
            WHERE challenge."id" =
                ${rows[0].id}::uuid
              AND challenge."operationId" =
                ${rows[0].issuanceOperationId}::uuid
              AND issuance."id" = challenge."operationId"
              AND issuance."contextId" =
                ${fence.contextId}::uuid
              AND issuance."kind" = 'GOOGLE_CHALLENGE'
              AND issuance."status" = 'ACKNOWLEDGED'
              AND issuance."expectedContextRevision" =
                ${fence.revision}
              AND issuance."acknowledgedAt" <=
                challenge_time."now"
              AND issuance."expiresAt" >
                challenge_time."now"
              AND challenge."nonceHash" = ${nonceHash}
              AND challenge."browserBindingHash" =
                ${browserBindingHash}
              AND challenge."cookieSlot" = ${cookieSlot}
              AND challenge."consumedAt" IS NULL
              AND challenge."consumptionOperationId" IS NULL
              AND challenge."consumptionGoogleSubject" IS NULL
              AND challenge."consumptionIdentityDigest" IS NULL
              AND challenge."createdAt" <=
                challenge_time."now"
              AND challenge."expiresAt" >
                challenge_time."now"
          `;

          if (updated === 0) {
            throw invalidChallenge();
          }

          if (updated !== 1) {
            throw unavailable();
          }

          await revalidateMutationBoundary(tx, fence);

          // Restricted transactional exception:
          // GOOGLE_LOGIN may release this temporary fence
          // only after permanently binding its challenge.
          // PROCESSING is never committed by this service.
          // Consumption and fence release commit atomically.
          // This is not a general lifecycle transition.
          // Subsequent session creation must independently
          // enforce the durable consumption binding.
          const released = await tx.authOperation.updateMany({
            where: {
              id: fence.operationId,
              contextId: fence.contextId,
              kind: 'GOOGLE_LOGIN',
              status: 'PROCESSING',
              expectedContextRevision: fence.revision,
              processingDeadlineAt:
                fence.processingDeadlineAt,
              userId: null,
              sessionId: null,
              accountCommittedAt: null,
              committedAt: null,
              acknowledgedAt: null,
              resolvedAt: null,
            },
            data: {
              status: 'PREPARED',
              processingDeadlineAt: null,
            },
          });

          if (released.count !== 1) {
            throw conflict();
          }

          return Object.freeze({
            consumed: true as const,
            operationId: fence.operationId,
          });
        },
        {
          isolationLevel: 'ReadCommitted',
          maxWait: 5000,
          timeout: 10000,
        },
      );
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw invalidChallenge();
      }

      if (error instanceof ConflictException) {
        throw conflict();
      }

      throw unavailable();
    }
  }
}
