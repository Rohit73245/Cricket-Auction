import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  LockedOperationFence,
} from './auth-operation-fencing.policy.js';

import {
  revalidateMutationBoundary,
} from './auth-operation-mutation-boundary.policy.js';

import {
  nextContextRevision,
} from './auth-operation-lifecycle.policy.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  isCanonicalRefreshTokenHash,
} from '../session/refresh-token.policy.js';

import {
  isCoordinatedRefreshKind,
  isRefreshCookieSlot,
  isRefreshGeneration,
} from '../session/coordinated-refresh-binding.policy.js';

import type {
  CoordinatedReplayEvidence,
} from '../session/coordinated-refresh-replay.policy.js';

function conflict(): ConflictException {
  return new ConflictException(
    'Authentication operation unavailable',
  );
}

/**
 * Commit a verified replay revocation.
 *
 * Must execute in the same transaction as the
 * session revocation, under the existing row locks.
 *
 * Never generates or returns authentication credentials.
 */
export async function commitLockedReplayOutcome(
  tx: Prisma.TransactionClient,
  fence: LockedOperationFence,
  evidence: CoordinatedReplayEvidence,
): Promise<bigint> {
  if (
    !fence ||
    !evidence ||
    !isCoordinatedRefreshKind(fence.kind) ||
    !isValidUserId(fence.operationId) ||
    !isValidUserId(fence.contextId) ||
    !isValidUserId(evidence.userId) ||
    !isValidUserId(evidence.sessionId) ||
    evidence.contextId !== fence.contextId ||
    !isCanonicalRefreshTokenHash(evidence.presentedHash) ||
    !isRefreshCookieSlot(evidence.presentedCookieSlot) ||
    !isRefreshCookieSlot(evidence.currentCookieSlot) ||
    evidence.presentedCookieSlot === evidence.currentCookieSlot ||
    !isRefreshGeneration(evidence.presentedGeneration) ||
    !isRefreshGeneration(evidence.currentGeneration) ||
    evidence.presentedGeneration >= evidence.currentGeneration ||
    !(evidence.revokedAt instanceof Date) ||
    !Number.isFinite(evidence.revokedAt.getTime()) ||
    !(fence.processingDeadlineAt instanceof Date) ||
    !Number.isFinite(fence.processingDeadlineAt.getTime()) ||
    evidence.revokedAt >= fence.processingDeadlineAt
  ) {
    throw conflict();
  }

  const expectedRevision =
    nextContextRevision(fence.revision);

  await revalidateMutationBoundary(tx, fence);

  const committed = await tx.$queryRaw<
    Array<{ id: string; committedAt: Date }>
  >`
    WITH timing AS (
      SELECT date_trunc(
        'milliseconds',
        clock_timestamp() AT TIME ZONE 'UTC'
      ) AS now
    )
    UPDATE "AuthOperation" o
    SET
      status = 'COMMITTED',
      "refreshOutcome" = 'REFRESH_REPLAY_REVOKED',
      "userId" = s."userId",
      "sessionId" = s.id,
      "committedAt" = timing.now,
      "updatedAt" = timing.now
    FROM timing, "AuthSession" s, "AuthBrowserContext" c
    WHERE o.id = ${fence.operationId}::uuid
      AND o."contextId" = ${fence.contextId}::uuid
      AND o.kind::text = ${fence.kind}
      AND o.status = 'PROCESSING'
      AND o."expectedContextRevision" = ${fence.revision}
      AND o."processingDeadlineAt" > timing.now
      AND o."expiresAt" > timing.now
      AND o."credentialConfirmedAt" IS NOT NULL
      AND o."credentialConfirmedAt" <= s."revokedAt"
      AND o."refreshOutcome" IS NULL
      AND o."userId" IS NULL
      AND o."sessionId" IS NULL
      AND o."committedAt" IS NULL
      AND o."accountCommittedAt" IS NULL
      AND o."acknowledgedAt" IS NULL
      AND o."resolvedAt" IS NULL
      AND o."successorOperationId" IS NULL
      AND c.id = o."contextId"
      AND c.status = 'ACTIVE'
      AND c.revision = ${fence.revision}
      AND c."expiresAt" > timing.now
      AND s.id = ${evidence.sessionId}::uuid
      AND s."userId" = ${evidence.userId}::uuid
      AND s."browserContextId" = c.id
      AND s."isContextAuthoritative" = TRUE
      AND s."revokedAt" = ${evidence.revokedAt}::timestamp
      AND s."updatedAt" = s."revokedAt"
      AND s."revokedAt" <= timing.now
      AND s."expiresAt" > timing.now
      AND s."refreshCookieSlot" = ${evidence.currentCookieSlot}
      AND s."refreshGeneration" = ${evidence.currentGeneration}
      AND s."refreshTokenHash" <> ${evidence.presentedHash}
      AND EXISTS (
        SELECT 1
        FROM "AuthRefreshTokenHistory" h
        JOIN "AuthOperation" previous
          ON previous.id = h."rotationOperationId"
        WHERE h."sessionId" = s.id
          AND h."tokenHash" = ${evidence.presentedHash}
          AND h."refreshCookieSlot" = ${evidence.presentedCookieSlot}
          AND h."refreshGeneration" = ${evidence.presentedGeneration}
          AND h."consumedAt" <
            s."revokedAt" - interval '5 seconds'
          AND previous."sessionId" = s.id
          AND previous."userId" = s."userId"
          AND previous."contextId" = c.id
          AND previous."refreshOutcome" = 'REFRESH_ROTATED'
          AND previous."committedAt" IS NOT NULL
      )
    RETURNING o.id, o."committedAt"
  `;

  const operation = committed[0];

  if (
    committed.length !== 1 ||
    !operation ||
    operation.id !== fence.operationId ||
    !(operation.committedAt instanceof Date) ||
    !Number.isFinite(operation.committedAt.getTime()) ||
    operation.committedAt < evidence.revokedAt ||
    operation.committedAt >= fence.processingDeadlineAt
  ) {
    throw conflict();
  }

  const released = await tx.$queryRaw<
    Array<{ id: string }>
  >`
    WITH timing AS (
      SELECT date_trunc(
        'milliseconds',
        clock_timestamp() AT TIME ZONE 'UTC'
      ) AS now
    )
    UPDATE "AuthSession" s
    SET
      "isContextAuthoritative" = FALSE,
      "updatedAt" = timing.now
    FROM timing, "AuthOperation" o, "AuthBrowserContext" c
    WHERE s.id = ${evidence.sessionId}::uuid
      AND s."userId" = ${evidence.userId}::uuid
      AND s."browserContextId" = ${fence.contextId}::uuid
      AND s."isContextAuthoritative" = TRUE
      AND s."revokedAt" = ${evidence.revokedAt}::timestamp
      AND s."refreshCookieSlot" = ${evidence.currentCookieSlot}
      AND s."refreshGeneration" = ${evidence.currentGeneration}
      AND s."expiresAt" > timing.now
      AND o.id = ${fence.operationId}::uuid
      AND o."sessionId" = s.id
      AND o."userId" = s."userId"
      AND o."contextId" = s."browserContextId"
      AND o.status = 'COMMITTED'
      AND o."refreshOutcome" = 'REFRESH_REPLAY_REVOKED'
      AND o."committedAt" = ${operation.committedAt}::timestamp
      AND o."processingDeadlineAt" > timing.now
      AND o."expiresAt" > timing.now
      AND c.id = o."contextId"
      AND c.status = 'ACTIVE'
      AND c.revision = ${fence.revision}
      AND c."expiresAt" > timing.now
    RETURNING s.id
  `;

  if (
    released.length !== 1 ||
    released[0]?.id !== evidence.sessionId
  ) {
    throw conflict();
  }

  const advanced = await tx.$queryRaw<
    Array<{ revision: bigint }>
  >`
    WITH timing AS (
      SELECT date_trunc(
        'milliseconds',
        clock_timestamp() AT TIME ZONE 'UTC'
      ) AS now
    )
    UPDATE "AuthBrowserContext" c
    SET
      revision = c.revision + 1,
      "updatedAt" = timing.now
    FROM timing, "AuthOperation" o, "AuthSession" s
    WHERE c.id = ${fence.contextId}::uuid
      AND c.status = 'ACTIVE'
      AND c.revision = ${fence.revision}
      AND c."expiresAt" > timing.now
      AND o.id = ${fence.operationId}::uuid
      AND o."contextId" = c.id
      AND o."expectedContextRevision" = c.revision
      AND o.status = 'COMMITTED'
      AND o."refreshOutcome" = 'REFRESH_REPLAY_REVOKED'
      AND o."committedAt" = ${operation.committedAt}::timestamp
      AND o."processingDeadlineAt" > timing.now
      AND o."expiresAt" > timing.now
      AND s.id = ${evidence.sessionId}::uuid
      AND s.id = o."sessionId"
      AND s."userId" = ${evidence.userId}::uuid
      AND s."userId" = o."userId"
      AND s."browserContextId" = c.id
      AND s."isContextAuthoritative" = FALSE
      AND s."revokedAt" = ${evidence.revokedAt}::timestamp
      AND s."refreshCookieSlot" = ${evidence.currentCookieSlot}
      AND s."refreshGeneration" = ${evidence.currentGeneration}
      AND s."expiresAt" > timing.now
    RETURNING c.revision
  `;

  if (
    advanced.length !== 1 ||
    advanced[0]?.revision !== expectedRevision
  ) {
    throw conflict();
  }

  return expectedRevision;
}
