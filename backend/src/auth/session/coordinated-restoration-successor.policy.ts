import { UnauthorizedException } from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  validateRestorationPredecessor,
  type RestorationPredecessor,
} from './coordinated-restoration-predecessor.policy.js';

export interface RestorationSuccessorEvidence {
  readonly contextId: string;
  readonly successorOperationId: string;
  readonly originalRevision: bigint;
  readonly currentRevision: bigint;
  readonly predecessor: RestorationPredecessor;
}

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication recovery evidence.',
  );
}

/**
 * Internal verification only.
 * Caller must hold the context and operation locks,
 * followed by the exact user and session locks.
 * This policy is not standalone authorization.
 */
export async function verifyLockedRestorationSuccessor(
  tx: Prisma.TransactionClient,
  evidence: RestorationSuccessorEvidence,
): Promise<void> {
  if (
    !evidence ||
    !isValidUserId(evidence.contextId) ||
    !isValidUserId(evidence.successorOperationId) ||
    typeof evidence.originalRevision !== 'bigint' ||
    typeof evidence.currentRevision !== 'bigint' ||
    evidence.originalRevision < 1n ||
    evidence.currentRevision !== evidence.originalRevision + 2n
  ) {
    throw unauthorized();
  }

  const predecessor = validateRestorationPredecessor(
    evidence.predecessor,
  );

  const contextId = evidence.contextId.toLowerCase();
  const successorId = evidence.successorOperationId.toLowerCase();
  const originalRevision = evidence.originalRevision;
  const currentRevision = evidence.currentRevision;

  if (successorId === predecessor.operationId) {
    throw unauthorized();
  }

  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT successor.id
    FROM "AuthOperation" successor
    JOIN "AuthOperation" original
      ON original.id = ${predecessor.operationId}::uuid
    JOIN "AuthSession" s
      ON s."creationOperationId" = original.id
    JOIN "AuthRefreshTokenHistory" h
      ON h."rotationOperationId" = successor.id
      AND h."sessionId" = s.id
    JOIN "AuthBrowserContext" c
      ON c.id = original."contextId"
    WHERE successor.id = ${successorId}::uuid
      AND c.id = ${contextId}::uuid
      AND c.status = 'ACTIVE'
      AND c.revision = ${currentRevision}
      AND c."expiresAt" >
        (clock_timestamp() AT TIME ZONE 'UTC')
      AND original.kind = 'EMAIL_LOGIN'
      AND original.status = 'ACKNOWLEDGED'
      AND original."expectedContextRevision" = ${originalRevision}
      AND original."userId" = ${predecessor.userId}::uuid
      AND original."sessionId" = ${predecessor.sessionId}::uuid
      AND original."committedAt" IS NOT NULL
      AND original."acknowledgedAt" >= original."committedAt"
      AND original."resolvedAt" IS NULL
      AND original."successorOperationId" IS NULL
      AND original."expiresAt" >
        (clock_timestamp() AT TIME ZONE 'UTC')
      AND successor.kind = 'SESSION_RESTORE'
      AND successor.status IN ('COMMITTED', 'ACKNOWLEDGED')
      AND successor."contextId" = c.id
      AND successor."expectedContextRevision" = ${originalRevision + 1n}
      AND successor."userId" = original."userId"
      AND successor."sessionId" = original."sessionId"
      AND successor."refreshOutcome" = 'REFRESH_ROTATED'
      AND successor."committedAt" IS NOT NULL
      AND successor."credentialConfirmedAt" IS NOT NULL
      AND successor."committedAt" >= successor."credentialConfirmedAt"
      AND successor."createdAt" >= original."acknowledgedAt"
      AND successor."resolvedAt" IS NULL
      AND successor."successorOperationId" IS NULL
      AND successor."expiresAt" >
        (clock_timestamp() AT TIME ZONE 'UTC')
      AND (
        (
          successor.status = 'COMMITTED'
          AND successor."acknowledgedAt" IS NULL
        )
        OR (
          successor.status = 'ACKNOWLEDGED'
          AND successor."acknowledgedAt" >= successor."committedAt"
        )
      )
      AND s.id = original."sessionId"
      AND s."userId" = original."userId"
      AND s."browserContextId" = c.id
      AND s."isContextAuthoritative" = TRUE
      AND s."revokedAt" IS NULL
      AND s."refreshGeneration" = 1
      AND s."expiresAt" >
        (clock_timestamp() AT TIME ZONE 'UTC')
      AND s."expiresAt" = c."expiresAt"
      AND s."expiresAt" - s."createdAt" = INTERVAL '30 days'
      AND h."refreshGeneration" = 0
      AND h."refreshCookieSlot" IS NOT NULL
      AND h."refreshCookieSlot" <> s."refreshCookieSlot"
      AND h."tokenHash" <> s."refreshTokenHash"
      AND h."consumedAt" >= successor."createdAt"
      AND h."consumedAt" <= successor."committedAt"
      AND h."consumedAt" = s."lastUsedAt"
  `;

  if (rows.length !== 1 || rows[0]?.id !== successorId) {
    throw unauthorized();
  }
}
