import {
  ConflictException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { randomUUID } from 'node:crypto';

import { PrismaService } from '../../prisma.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  operationRecoveryExpiry,
} from '../browser-context/browser-context-lifecycle.policy.js';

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
  GOOGLE_ENROLLMENT_SECRET_POLICY,
  GoogleEnrollmentSecretService,
} from './google-enrollment-secret.service.js';

import {
  getVerifiedGoogleSubject,
  getVerifiedGoogleIdentityDigest,
} from './google-credential-verification.service.js';

import type {
  VerifiedGoogleIdentity,
} from './google-credential.policy.js';

import {
  isGoogleEnrollmentHandoffEligible,
  type GoogleEnrollmentHandoffSnapshot,
} from './google-enrollment-handoff.policy.js';

import {
  normalizeEmail,
  normalizeFullName,
} from '../validation/account-validation.policy.js';

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid Google enrollment authorization.',
  );
}

function conflict(): ConflictException {
  return new ConflictException(
    'Authentication operation unavailable.',
  );
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Google authentication is temporarily unavailable.',
  );
}

/**
 * Internal coordinated enrollment handoff.
 *
 * No account or session is created.
 * No HTTP cookies are issued.
 * Raw credentials are returned only after commit.
 */
@Injectable()
export class CoordinatedGoogleEnrollmentHandoffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: GoogleEnrollmentSecretService,
  ) {}

  async handoff(
    nonce: unknown,
    identity: VerifiedGoogleIdentity,
    proof: OperationFenceProof,
  ) {
    const subject = getVerifiedGoogleSubject(
      identity,
      nonce,
    );
    const identityDigest = getVerifiedGoogleIdentityDigest(identity, nonce);

    if (
      subject === null ||
      !proof ||
      proof.expectedKind !== 'GOOGLE_LOGIN'
    ) {
      throw unauthorized();
    }

    const email = normalizeEmail(identity.email);

    if (
      email === null ||
      email !== identity.email ||
      (
        identity.fullName !== null &&
        normalizeFullName(identity.fullName) !==
          identity.fullName
      ) ||
      (
        identity.emailOwnership !==
          'GOOGLE_AUTHORITATIVE' &&
        identity.emailOwnership !==
          'LOCAL_VERIFICATION_REQUIRED'
      )
    ) {
      throw unauthorized();
    }

    try {
      const credentials =
        new BrowserContextCredentialService();

      const challengeSecrets =
        new GoogleChallengeSecretService();

      const recovery = credentials.generate();
      const enrollment = this.secrets.generate();
      const enrollmentSlot =
        credentials.generate().cookieSlot;

      const successorId = randomUUID();
      const nonceHash =
        challengeSecrets.hashNonce(nonce);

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
            throw unauthorized();
          }

          const rows = await tx.$queryRaw<
            GoogleEnrollmentHandoffSnapshot[]
          >`
            SELECT
              login."contextId" AS "contextId",
              login."id" AS "loginOperationId",
              challenge."consumptionOperationId",
              issuance."contextId" AS "issuanceContextId",
              context."revision" AS "contextRevision",
              issuance."expectedContextRevision"
                AS "issuanceRevision",
              login."expectedContextRevision"
                AS "loginRevision",
              login."kind" AS "loginKind",
              login."status" AS "loginStatus",
              issuance."status" AS "issuanceStatus",
              challenge."consumedAt",
              challenge."expiresAt"
                AS "challengeExpiresAt",
              ${subject}::text AS "verifiedSubject",
              challenge."consumptionGoogleSubject"
                AS "consumedSubject",
              (clock_timestamp() AT TIME ZONE 'UTC')
                ::timestamp(3) AS "now"
            FROM "AuthGoogleChallenge" challenge
            JOIN "AuthOperation" issuance
              ON issuance."id" = challenge."operationId"
            JOIN "AuthOperation" login
              ON login."id" =
                challenge."consumptionOperationId"
            JOIN "AuthBrowserContext" context
              ON context."id" = login."contextId"
            WHERE login."id" = ${fence.operationId}::uuid
              AND context."id" = ${fence.contextId}::uuid
              AND challenge."nonceHash" = ${nonceHash}
              AND challenge."cookieSlot" IS NOT NULL
              AND issuance."kind" = 'GOOGLE_CHALLENGE'
              AND issuance."committedAt" IS NOT NULL
              AND issuance."acknowledgedAt" IS NOT NULL
              AND issuance."acknowledgedAt"
                <= challenge."consumedAt"
              AND issuance."expiresAt"
                > challenge."consumedAt"
              AND challenge."createdAt"
                <= challenge."consumedAt"
              AND issuance."userId" IS NULL
              AND issuance."sessionId" IS NULL
              AND challenge."consumptionGoogleSubject"
                COLLATE "C" = ${subject}::text COLLATE "C"
              AND challenge."consumptionIdentityDigest"
                COLLATE "C" = ${identityDigest}::text COLLATE "C"
            FOR UPDATE OF issuance, challenge
          `;

          if (
            rows.length !== 1 ||
            !isGoogleEnrollmentHandoffEligible(rows[0])
          ) {
            throw unauthorized();
          }

          // Advisory checks only. Enrollment completion
          // must independently enforce uniqueness.
          const existingIdentity =
            await tx.authIdentity.count({
              where: {
                provider: 'GOOGLE',
                providerUserId: subject,
              },
            });

          const existingEmail = await tx.user.count({
            where: { email },
          });

          if (
            existingIdentity !== 0 ||
            existingEmail !== 0
          ) {
            throw conflict();
          }

          await revalidateMutationBoundary(tx, fence);

          if (
            getVerifiedGoogleSubject(identity, nonce)
              !== subject ||
            identityDigest === null ||
            getVerifiedGoogleIdentityDigest(identity, nonce) !== identityDigest
          ) {
            throw unauthorized();
          }

          const resolved = await tx.$queryRaw<
            Array<{ resolvedAt: Date }>
          >`
            WITH handoff_time AS MATERIALIZED (
              SELECT date_trunc(
                'milliseconds',
                clock_timestamp() AT TIME ZONE 'UTC'
              ) AS "now"
            )
            UPDATE "AuthOperation" AS login
            SET
              "status" = 'HANDED_OFF',
              "successorOperationId" =
                ${successorId}::uuid,
              "resolvedAt" = handoff_time."now",
              "updatedAt" = handoff_time."now",
              "processingDeadlineAt" = NULL
            FROM handoff_time,
                 "AuthBrowserContext" AS context
            WHERE login."id" =
                ${fence.operationId}::uuid
              AND login."contextId" =
                ${fence.contextId}::uuid
              AND context."id" = login."contextId"
              AND context."status" = 'ACTIVE'
              AND context."revision" = ${fence.revision}
              AND context."expiresAt" > handoff_time."now"
              AND login."kind" = 'GOOGLE_LOGIN'
              AND login."status" = 'PROCESSING'
              AND login."expectedContextRevision" =
                ${fence.revision}
              AND login."processingDeadlineAt" =
                ${fence.processingDeadlineAt}
              AND login."processingDeadlineAt" >
                handoff_time."now"
              AND login."expiresAt" > handoff_time."now"
              AND login."credentialConfirmedAt" IS NOT NULL
              AND login."userId" IS NULL
              AND login."sessionId" IS NULL
              AND login."accountCommittedAt" IS NULL
              AND login."committedAt" IS NULL
              AND login."acknowledgedAt" IS NULL
              AND login."resolvedAt" IS NULL
              AND login."successorOperationId" IS NULL
            RETURNING login."resolvedAt"
          `;

          if (
            resolved.length !== 1 ||
            !(resolved[0].resolvedAt instanceof Date) ||
            !Number.isFinite(
              resolved[0].resolvedAt.getTime(),
            )
          ) {
            throw conflict();
          }

          const createdAt = resolved[0].resolvedAt;

          const operationExpiresAt =
            operationRecoveryExpiry(createdAt);

          const enrollmentExpiresAt = new Date(
            createdAt.getTime() +
            GOOGLE_ENROLLMENT_SECRET_POLICY.ttlSeconds
              * 1000,
          );

          await tx.authOperation.create({
            data: {
              id: successorId,
              contextId: fence.contextId,
              kind: 'GOOGLE_ENROLLMENT',
              status: 'PREPARED',
              expectedContextRevision: fence.revision,
              recoveryTokenHash: recovery.credentialHash,
              recoveryCookieSlot: recovery.cookieSlot,
              createdAt,
              expiresAt: operationExpiresAt,
            },
          });

          await tx.authGoogleEnrollment.create({
            data: {
              operationId: successorId,
              cookieSlot: enrollmentSlot,
              tokenHash: enrollment.tokenHash,
              browserBindingHash:
                enrollment.browserBindingHash,
              subject,
              email,
              emailOwnership: identity.emailOwnership,
              fullName: identity.fullName,
              createdAt,
              expiresAt: enrollmentExpiresAt,
              consumedAt: null,
            },
          });

          const confirmed = await tx.$queryRaw<
            Array<{ valid: boolean }>
          >`
            SELECT EXISTS (
              SELECT 1
              FROM "AuthOperation" predecessor
              JOIN "AuthOperation" successor
                ON successor."id" =
                  predecessor."successorOperationId"
              JOIN "AuthGoogleEnrollment" enrollment
                ON enrollment."operationId" =
                  successor."id"
              JOIN "AuthBrowserContext" context
                ON context."id" = successor."contextId"
              WHERE predecessor."id" =
                  ${fence.operationId}::uuid
                AND predecessor."status" = 'HANDED_OFF'
                AND predecessor."expiresAt" >
                  (clock_timestamp() AT TIME ZONE 'UTC')
                AND ${fence.processingDeadlineAt}::timestamp >
                  (clock_timestamp() AT TIME ZONE 'UTC')
                AND successor."id" = ${successorId}::uuid
                AND successor."kind" = 'GOOGLE_ENROLLMENT'
                AND successor."status" = 'PREPARED'
                AND successor."contextId" =
                  predecessor."contextId"
                AND successor."expectedContextRevision" =
                  predecessor."expectedContextRevision"
                AND context."revision" = ${fence.revision}
                AND context."status" = 'ACTIVE'
                AND context."expiresAt" >
                  (clock_timestamp() AT TIME ZONE 'UTC')
                AND enrollment."expiresAt" >
                  (clock_timestamp() AT TIME ZONE 'UTC')
                AND enrollment."consumedAt" IS NULL
                AND enrollment."subject" COLLATE "C" =
                  ${subject}::text COLLATE "C"
            ) AS valid
          `;

          if (
            confirmed.length !== 1 ||
            confirmed[0].valid !== true ||
            getVerifiedGoogleSubject(identity, nonce)
              !== subject ||
            identityDigest === null ||
            getVerifiedGoogleIdentityDigest(identity, nonce) !== identityDigest
          ) {
            throw conflict();
          }

          return Object.freeze({
            operationId: successorId,
            recoveryCredential: recovery.credential,
            recoveryCookieSlot: recovery.cookieSlot,
            operationExpiresAt,
            token: enrollment.token,
            browserBinding: enrollment.browserBinding,
            enrollmentCookieSlot: enrollmentSlot,
            enrollmentExpiresAt,
            fullName: identity.fullName,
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
        throw unauthorized();
      }

      if (error instanceof ConflictException) {
        throw conflict();
      }

      throw unavailable();
    }
  }
}
