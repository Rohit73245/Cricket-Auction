import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  classifyLostResponseRecovery,
  type LostResponseRecoverySnapshot,
} from './auth-lost-response-recovery.policy.js';

import {
  isOperationTransitionAllowed,
  nextContextRevision,
} from './auth-operation-lifecycle.policy.js';

export interface LockedLostResponseRecoveryEvidence
  extends LostResponseRecoverySnapshot {
  readonly operationId: string;
  readonly contextId: string;
  readonly userId: string;
  readonly sessionId: string;
  readonly currentContextRevision: bigint;
}

function conflict(): ConflictException {
  return new ConflictException(
    'Authentication recovery unavailable.',
  );
}

function validUuid(value: unknown): value is string {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
}

/**
 * Internal transactional recovery mutation.
 *
 * Caller must verify browser-context and operation
 * recovery credentials and hold context, operation,
 * user and session locks.
 *
 * Never issues credentials or extends lifetimes.
 * Any failure must roll back the entire transaction.
 */
export async function recoverLockedSessionOutcome(
  tx: Prisma.TransactionClient,
  evidence: LockedLostResponseRecoveryEvidence,
): Promise<bigint> {
  const disposition =
    classifyLostResponseRecovery(evidence);

  if (
    (
      disposition !== 'REVOKE_SESSION' &&
      disposition !== 'CONFIRM_REVOCATION'
    ) ||
    !validUuid(evidence.operationId) ||
    !validUuid(evidence.contextId) ||
    !validUuid(evidence.userId) ||
    !validUuid(evidence.sessionId) ||
    !isOperationTransitionAllowed(
      evidence.kind,
      'COMMITTED',
      'RECOVERY_REQUIRED',
    ) ||
    !isOperationTransitionAllowed(
      evidence.kind,
      'RECOVERY_REQUIRED',
      'RECOVERED',
    )
  ) {
    throw conflict();
  }

  const revoke =
    disposition === 'REVOKE_SESSION';

  const finalRevision = revoke
    ? nextContextRevision(
        evidence.currentContextRevision,
      )
    : evidence.currentContextRevision;

  const prepared = await tx.$queryRaw<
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
      status = 'RECOVERY_REQUIRED',
      "updatedAt" = timing.now
    FROM timing,
         "AuthBrowserContext" c,
         "AuthSession" s
    WHERE o.id = ${evidence.operationId}::uuid
      AND o."contextId" = ${evidence.contextId}::uuid
      AND o."userId" = ${evidence.userId}::uuid
      AND o."sessionId" = ${evidence.sessionId}::uuid
      AND o.kind::text = ${evidence.kind as string}
      AND o.status = 'COMMITTED'
      AND o."expectedContextRevision" =
        ${evidence.expectedContextRevision as bigint}
      AND o."committedAt" =
        ${evidence.committedAt as Date}
      AND o."credentialConfirmedAt" =
        ${evidence.credentialConfirmedAt as Date}
      AND o."createdAt" =
        ${evidence.createdAt as Date}
      AND o."expiresAt" =
        ${evidence.expiresAt as Date}
      AND o."expiresAt" > timing.now
      AND o."committedAt" <= timing.now
      AND o."accountCommittedAt"
        IS NOT DISTINCT FROM
        ${evidence.accountCommittedAt as Date | null}::timestamp
      AND o."acknowledgedAt" IS NULL
      AND o."resolvedAt" IS NULL
      AND o."successorOperationId" IS NULL
      AND c.id = o."contextId"
      AND c.status = 'ACTIVE'
      AND c.revision =
        ${evidence.currentContextRevision}
      AND c."expiresAt" > timing.now
      AND s.id = o."sessionId"
      AND s."userId" = o."userId"
      AND s."browserContextId" = c.id
      AND NOT EXISTS (
        SELECT 1
        FROM "AuthSession" other
        WHERE other."browserContextId" = c.id
          AND other.id <> s.id
          AND other."isContextAuthoritative" = TRUE
      )
      AND (
        (
          ${revoke} = TRUE
          AND s."isContextAuthoritative" = TRUE
          AND s."revokedAt" IS NULL
          AND s."expiresAt" > timing.now
          AND (
            (
              o.kind IN (
                'EMAIL_LOGIN',
                'GOOGLE_LOGIN',
                'GOOGLE_ENROLLMENT'
              )
              AND o."refreshOutcome" IS NULL
              AND s."creationOperationId" = o.id
              AND s."refreshGeneration" = 0
            )
            OR (
              o.kind IN (
                'SESSION_REFRESH',
                'SESSION_RESTORE'
              )
              AND o."refreshOutcome" = 'REFRESH_ROTATED'
              AND EXISTS (
                SELECT 1
                FROM "AuthRefreshTokenHistory" h
                WHERE h."rotationOperationId" = o.id
                  AND h."sessionId" = s.id
                  AND h."refreshGeneration" + 1 =
                    s."refreshGeneration"
              )
            )
          )
        )
        OR (
          ${revoke} = FALSE
          AND o.kind IN (
            'SESSION_REFRESH',
            'SESSION_RESTORE'
          )
          AND o."refreshOutcome" =
            'REFRESH_REPLAY_REVOKED'
          AND s."isContextAuthoritative" = FALSE
          AND s."revokedAt" IS NOT NULL
          AND s."revokedAt" <= o."committedAt"
        )
      )
    RETURNING o.id
  `;

  if (
    prepared.length !== 1 ||
    prepared[0]?.id !== evidence.operationId
  ) {
    throw conflict();
  }

  if (revoke) {
    const revoked = await tx.$queryRaw<
      Array<{ id: string }>
    >`
      WITH timing AS MATERIALIZED (
        SELECT date_trunc(
          'milliseconds',
          clock_timestamp() AT TIME ZONE 'UTC'
        ) AS now
      )
      UPDATE "AuthSession" s
      SET
        "revokedAt" = timing.now,
        "isContextAuthoritative" = FALSE,
        "updatedAt" = timing.now
      FROM timing,
           "AuthOperation" o,
           "AuthBrowserContext" c
      WHERE s.id = ${evidence.sessionId}::uuid
        AND s."userId" = ${evidence.userId}::uuid
        AND s."browserContextId" =
          ${evidence.contextId}::uuid
        AND s."isContextAuthoritative" = TRUE
        AND s."revokedAt" IS NULL
        AND s."expiresAt" > timing.now
        AND s."lastUsedAt" <= timing.now
        AND o.id = ${evidence.operationId}::uuid
        AND o.status = 'RECOVERY_REQUIRED'
        AND o."sessionId" = s.id
        AND o."userId" = s."userId"
        AND o."contextId" = s."browserContextId"
        AND o."acknowledgedAt" IS NULL
        AND o."resolvedAt" IS NULL
        AND o."expiresAt" > timing.now
        AND o."committedAt" <= timing.now
        AND c.id = o."contextId"
        AND c.status = 'ACTIVE'
        AND c.revision =
          ${evidence.currentContextRevision}
        AND c."expiresAt" > timing.now
      RETURNING s.id
    `;

    if (
      revoked.length !== 1 ||
      revoked[0]?.id !== evidence.sessionId
    ) {
      throw conflict();
    }

    const advanced = await tx.$queryRaw<
      Array<{ revision: bigint }>
    >`
      WITH timing AS MATERIALIZED (
        SELECT date_trunc(
          'milliseconds',
          clock_timestamp() AT TIME ZONE 'UTC'
        ) AS now
      )
      UPDATE "AuthBrowserContext" c
      SET
        revision = c.revision + 1,
        "updatedAt" = timing.now
      FROM timing,
           "AuthOperation" o,
           "AuthSession" s
      WHERE c.id = ${evidence.contextId}::uuid
        AND c.status = 'ACTIVE'
        AND c.revision =
          ${evidence.currentContextRevision}
        AND c."expiresAt" > timing.now
        AND o.id = ${evidence.operationId}::uuid
        AND o."contextId" = c.id
        AND o.status = 'RECOVERY_REQUIRED'
        AND o."expiresAt" > timing.now
        AND o."acknowledgedAt" IS NULL
        AND o."resolvedAt" IS NULL
        AND s.id = ${evidence.sessionId}::uuid
        AND s.id = o."sessionId"
        AND s."userId" = o."userId"
        AND s."browserContextId" = c.id
        AND s."isContextAuthoritative" = FALSE
        AND s."revokedAt" >= o."committedAt"
        AND s."revokedAt" <= timing.now
      RETURNING c.revision
    `;

    if (
      advanced.length !== 1 ||
      advanced[0]?.revision !== finalRevision
    ) {
      throw conflict();
    }
  }

  const resolved = await tx.$queryRaw<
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
      status = 'RECOVERED',
      "resolvedAt" = timing.now,
      "updatedAt" = timing.now,
      "processingDeadlineAt" = NULL
    FROM timing,
         "AuthBrowserContext" c,
         "AuthSession" s
    WHERE o.id = ${evidence.operationId}::uuid
      AND o.status = 'RECOVERY_REQUIRED'
      AND o."contextId" = ${evidence.contextId}::uuid
      AND o."userId" = ${evidence.userId}::uuid
      AND o."sessionId" = ${evidence.sessionId}::uuid
      AND o."acknowledgedAt" IS NULL
      AND o."resolvedAt" IS NULL
      AND o."expiresAt" > timing.now
      AND o."committedAt" <= timing.now
      AND c.id = o."contextId"
      AND c.status = 'ACTIVE'
      AND c.revision = ${finalRevision}
      AND c."expiresAt" > timing.now
      AND s.id = o."sessionId"
      AND s."userId" = o."userId"
      AND s."browserContextId" = c.id
      AND s."isContextAuthoritative" = FALSE
      AND s."revokedAt" IS NOT NULL
      AND s."revokedAt" <= timing.now
      AND (
        (
          ${revoke} = TRUE
          AND s."revokedAt" >= o."committedAt"
        )
        OR (
          ${revoke} = FALSE
          AND o."refreshOutcome" =
            'REFRESH_REPLAY_REVOKED'
          AND s."revokedAt" <= o."committedAt"
        )
      )
    RETURNING o.id
  `;

  if (
    resolved.length !== 1 ||
    resolved[0]?.id !== evidence.operationId
  ) {
    throw conflict();
  }

  return finalRevision;
}
