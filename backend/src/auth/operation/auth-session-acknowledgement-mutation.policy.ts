import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  classifySessionAcknowledgement,
  type SessionAcknowledgementSnapshot,
} from './auth-session-acknowledgement.policy.js';

export interface LockedSessionAcknowledgementEvidence
  extends SessionAcknowledgementSnapshot {
  readonly operationId: string;
  readonly contextId: string;
  readonly userId: string;
  readonly sessionId: string;
}

function validUuid(value: unknown): value is string {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
}

/**
 * Internal transactional mutation.
 *
 * Caller must already hold the context, operation,
 * account and session locks and verify ownership
 * of all required credentials.
 *
 * Does not issue credentials, change session authority,
 * extend expiry or advance the context revision.
 */
export async function acknowledgeLockedSessionOutcome(
  tx: Prisma.TransactionClient,
  evidence: LockedSessionAcknowledgementEvidence,
): Promise<void> {
  const disposition = classifySessionAcknowledgement(evidence);

  if (
    disposition === 'UNAVAILABLE' ||
    !validUuid(evidence.operationId) ||
    !validUuid(evidence.contextId) ||
    !validUuid(evidence.userId) ||
    !validUuid(evidence.sessionId)
  ) {
    throw new ConflictException(
      'Session acknowledgement unavailable',
    );
  }

  const rows = await tx.$queryRaw<
    Array<{ id: string }>
  >`
    WITH timing AS MATERIALIZED (
      SELECT date_trunc(
        'milliseconds',
        clock_timestamp() AT TIME ZONE 'UTC'
      ) AS now
    )
    UPDATE "AuthOperation" o
    SET
      "status" = 'ACKNOWLEDGED',
      "acknowledgedAt" = COALESCE(
        o."acknowledgedAt", timing.now
      ),
      "updatedAt" = CASE
        WHEN o."status" = 'COMMITTED' THEN timing.now
        ELSE o."updatedAt"
      END
    FROM "AuthBrowserContext" c,
         "AuthSession" s,
         timing
    WHERE o."id" = ${evidence.operationId}::uuid
      AND o."contextId" = ${evidence.contextId}::uuid
      AND o."userId" = ${evidence.userId}::uuid
      AND o."sessionId" = ${evidence.sessionId}::uuid
      AND o."kind"::text = ${evidence.kind as string}
      AND o."status"::text = ${evidence.status as string}
      AND o."expectedContextRevision" =
        ${evidence.expectedContextRevision as bigint}
      AND o."committedAt" =
        ${evidence.committedAt as Date}
      AND o."credentialConfirmedAt" =
        ${evidence.credentialConfirmedAt as Date}
      AND o."expiresAt" =
        ${evidence.expiresAt as Date}
      AND o."expiresAt" > timing.now
      AND o."committedAt" <= timing.now
      AND o."credentialConfirmedAt" <= o."committedAt"
      AND o."successorOperationId" IS NULL
      AND o."resolvedAt" IS NULL
      AND (
        (
          o."status" = 'COMMITTED'
          AND o."acknowledgedAt" IS NULL
        )
        OR (
          o."status" = 'ACKNOWLEDGED'
          AND o."acknowledgedAt" >= o."committedAt"
          AND o."acknowledgedAt" < o."expiresAt"
          AND o."acknowledgedAt" <= timing.now
        )
      )
      AND c."id" = o."contextId"
      AND c."status" = 'ACTIVE'
      AND c."revision" =
        ${evidence.currentContextRevision as bigint}
      AND c."expiresAt" > timing.now
      AND s."id" = o."sessionId"
      AND s."userId" = o."userId"
      AND s."browserContextId" = c."id"
      AND (
        (
          ${disposition} = 'SESSION'
          AND s."isContextAuthoritative" = true
          AND s."revokedAt" IS NULL
          AND s."expiresAt" > timing.now
          AND (
            (
              o."kind" IN (
                'EMAIL_LOGIN',
                'GOOGLE_LOGIN',
                'GOOGLE_ENROLLMENT'
              )
              AND o."refreshOutcome" IS NULL
              AND s."creationOperationId" = o."id"
              AND s."refreshGeneration" = 0
            )
            OR (
              o."kind" IN (
                'SESSION_REFRESH',
                'SESSION_RESTORE'
              )
              AND o."refreshOutcome" = 'REFRESH_ROTATED'
              AND EXISTS (
                SELECT 1
                FROM "AuthRefreshTokenHistory" h
                WHERE h."rotationOperationId" = o."id"
                  AND h."sessionId" = s."id"
                  AND h."refreshGeneration" + 1 =
                    s."refreshGeneration"
              )
            )
          )
        )
        OR (
          ${disposition} = 'REVOKED'
          AND o."kind" IN (
            'SESSION_REFRESH',
            'SESSION_RESTORE'
          )
          AND o."refreshOutcome" =
            'REFRESH_REPLAY_REVOKED'
          AND s."isContextAuthoritative" = false
          AND s."revokedAt" IS NOT NULL
          AND s."revokedAt" <= o."committedAt"
        )
      )
    RETURNING o."id"
  `;

  if (
    rows.length !== 1 ||
    rows[0]?.id !== evidence.operationId
  ) {
    throw new ConflictException(
      'Session acknowledgement unavailable',
    );
  }
}
