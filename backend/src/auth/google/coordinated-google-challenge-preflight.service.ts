import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  validateFenceProof,
  assertFenceEligibility,
  type OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import { PrismaService } from '../../prisma.service.js';

import {
  isValidGoogleNonce,
} from './google-credential.policy.js';

import {
  GoogleChallengeSecretService,
} from './google-challenge-secret.service.js';

export interface CoordinatedGoogleChallengePreflightResult {
  readonly valid: true;
}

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

/**
 * Read-only validation before external credential verification.
 *
 * A successful preflight is not authentication and does not
 * reserve or consume the challenge. The caller must verify
 * Google's credential and atomically consume the challenge
 * before resolving an account or creating a session.
 */
@Injectable()
export class CoordinatedGoogleChallengePreflightService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: GoogleChallengeSecretService,
  ) {}

  async validate(
    nonce: unknown,
    browserBinding: unknown,
    cookieSlot: unknown,
    proof: OperationFenceProof,
  ): Promise<Readonly<CoordinatedGoogleChallengePreflightResult>> {
    if (
      !isValidGoogleNonce(nonce) ||
      !isValidGoogleNonce(browserBinding) ||
      nonce === browserBinding ||
      !proof ||
      proof.expectedKind !== 'GOOGLE_LOGIN' ||
      typeof cookieSlot !== 'string' ||
      !/^[a-f0-9]{64}$/.test(cookieSlot)
    ) {
      throw invalidChallenge();
    }

    const credentials = new BrowserContextCredentialService();

    try {
      validateFenceProof(proof, credentials);
    } catch {
      throw invalidChallenge();
    }

    let valid: boolean;

    try {
      const nonceHash = this.secrets.hashNonce(nonce);

      const browserBindingHash =
        this.secrets.hashBrowserBinding(browserBinding);

      valid = await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`
            SET LOCAL lock_timeout = '3s'
          `;

          await tx.$executeRaw`
            SET LOCAL statement_timeout = '5s'
          `;

          // A single read-only statement supplies a consistent
          // snapshot. The consumption transaction independently
          // revalidates all authoritative mutation conditions.
          const rows = await tx.$queryRaw<Array<{
            context: Parameters<typeof assertFenceEligibility>[0];
            operation: Parameters<typeof assertFenceEligibility>[1];
            now: Date;
          }>>`
            WITH validation_time AS MATERIALIZED (
              SELECT date_trunc(
                'milliseconds',
                clock_timestamp() AT TIME ZONE 'UTC'
              ) AS "now"
            )
            SELECT
              jsonb_build_object(
                'id', context."id",
                'cookieSlot', context."cookieSlot",
                'credentialHash', context."credentialHash",
                'status', context."status",
                'revision', context."revision"::text,
                'createdAt', context."createdAt",
                'expiresAt', context."expiresAt"
              ) AS "context",
              jsonb_build_object(
                'id', login."id",
                'contextId', login."contextId",
                'kind', login."kind",
                'status', login."status",
                'recoveryTokenHash', login."recoveryTokenHash",
                'recoveryCookieSlot', login."recoveryCookieSlot",
                'expectedContextRevision',
                  login."expectedContextRevision"::text,
                'createdAt', login."createdAt",
                'expiresAt', login."expiresAt",
                'credentialConfirmedAt', login."credentialConfirmedAt",
                'processingDeadlineAt', login."processingDeadlineAt"
              ) AS "operation",
              validation_time."now" AS "now"
            FROM "AuthBrowserContext" AS context
            JOIN "AuthOperation" AS login
              ON login."contextId" = context."id"
            JOIN "AuthOperation" AS issuance
              ON issuance."contextId" = context."id"
            JOIN "AuthGoogleChallenge" AS challenge
              ON challenge."operationId" = issuance."id"
            CROSS JOIN validation_time
            WHERE context."cookieSlot" = ${proof.context.cookieSlot}
              AND login."recoveryCookieSlot" = ${proof.recoveryCookieSlot}
              AND login."kind" = 'GOOGLE_LOGIN'
              AND login."status" = 'PREPARED'
              AND login."userId" IS NULL
              AND login."sessionId" IS NULL
              AND login."accountCommittedAt" IS NULL
              AND login."committedAt" IS NULL
              AND login."acknowledgedAt" IS NULL
              AND login."resolvedAt" IS NULL
              AND login."successorOperationId" IS NULL
              AND login."refreshOutcome" IS NULL
              AND issuance."kind" = 'GOOGLE_CHALLENGE'
              AND issuance."status" = 'ACKNOWLEDGED'
              AND issuance."expectedContextRevision" = context."revision"
              AND issuance."committedAt" IS NOT NULL
              AND issuance."acknowledgedAt" >= issuance."committedAt"
              AND issuance."acknowledgedAt" <= validation_time."now"
              AND issuance."expiresAt" > validation_time."now"
              AND issuance."userId" IS NULL
              AND issuance."sessionId" IS NULL
              AND challenge."nonceHash" = ${nonceHash}
              AND challenge."browserBindingHash" = ${browserBindingHash}
              AND challenge."cookieSlot" = ${cookieSlot}
              AND challenge."consumedAt" IS NULL
              AND challenge."consumptionOperationId" IS NULL
              AND challenge."consumptionGoogleSubject" IS NULL
              AND challenge."consumptionIdentityDigest" IS NULL
              AND challenge."createdAt" <= validation_time."now"
              AND challenge."expiresAt" > validation_time."now"
              AND NOT EXISTS (
                SELECT 1 FROM "AuthGoogleChallenge" AS consumed
                WHERE consumed."consumptionOperationId" = login."id"
              )
          `;

          if (!Array.isArray(rows) || rows.length > 1) {
            throw unavailable();
          }

          if (rows.length === 0) {
            return false;
          }

          const row = rows[0];

          // PostgreSQL JSON timestamps have no timezone suffix.
          // These columns store UTC, never the local process timezone.
          function utc(value: unknown): Date {
            if (typeof value !== 'string' ||
                !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?$/.test(value)) {
              throw unavailable();
            }
            const result = new Date(value + 'Z');
            if (!Number.isFinite(result.getTime())) {
              throw unavailable();
            }
            return result;
          }

          function revision(value: unknown): bigint {
            if (typeof value !== 'string' ||
                !/^(0|[1-9][0-9]{0,18})$/.test(value)) {
              throw unavailable();
            }
            return BigInt(value);
          }

          const context = {
            ...row.context,
            revision: revision(row.context.revision),
            createdAt: utc(row.context.createdAt),
            expiresAt: utc(row.context.expiresAt),
          };

          const operation = {
            ...row.operation,
            expectedContextRevision:
              revision(row.operation.expectedContextRevision),
            createdAt: utc(row.operation.createdAt),
            expiresAt: utc(row.operation.expiresAt),
            credentialConfirmedAt:
              row.operation.credentialConfirmedAt === null
                ? null : utc(row.operation.credentialConfirmedAt),
            processingDeadlineAt:
              row.operation.processingDeadlineAt === null
                ? null : utc(row.operation.processingDeadlineAt),
          };

          try {
            assertFenceEligibility(
              context, operation, proof, credentials, row.now,
            );
          } catch {
            return false;
          }

          return true;
        },
        {
          isolationLevel: 'ReadCommitted',
          maxWait: 5000,
          timeout: 10000,
        },
      );

      if (typeof valid !== 'boolean') {
        throw unavailable();
      }
    } catch {
      throw unavailable();
    }

    if (!valid) {
      throw invalidChallenge();
    }

    return Object.freeze({
      valid: true as const,
    });
  }
}
