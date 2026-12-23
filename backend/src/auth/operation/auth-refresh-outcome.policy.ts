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
  nextRefreshGeneration,
} from '../session/coordinated-refresh-binding.policy.js';

export interface RefreshCommitEvidence {
  readonly userId: string;
  readonly sessionId: string;
  readonly previousHash: string;
  readonly previousSlot: string;
  readonly previousGeneration: bigint;
  readonly currentHash: string;
  readonly currentSlot: string;
  readonly currentGeneration: bigint;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
}

function unavailable(): ConflictException {
  return new ConflictException(
    'Authentication refresh outcome unavailable',
  );
}

function validTimestamp(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= 8640000000000000
  );
}

export function assertRefreshCommitEvidence(
  fence: LockedOperationFence,
  evidence: RefreshCommitEvidence,
): void {
  if (
    !fence ||
    !evidence ||
    !isCoordinatedRefreshKind(fence.kind) ||
    !isValidUserId(fence.contextId) ||
    !isValidUserId(fence.operationId) ||
    !isValidUserId(evidence.userId) ||
    !isValidUserId(evidence.sessionId) ||
    !isCanonicalRefreshTokenHash(evidence.previousHash) ||
    !isCanonicalRefreshTokenHash(evidence.currentHash) ||
    evidence.previousHash === evidence.currentHash ||
    !isRefreshCookieSlot(evidence.previousSlot) ||
    !isRefreshCookieSlot(evidence.currentSlot) ||
    evidence.previousSlot === evidence.currentSlot ||
    !validTimestamp(evidence.createdAtMs) ||
    !validTimestamp(evidence.expiresAtMs) ||
    evidence.expiresAtMs <= evidence.createdAtMs ||
    !(fence.processingDeadlineAt instanceof Date) ||
    !validTimestamp(fence.processingDeadlineAt.getTime())
  ) {
    throw unavailable();
  }

  if (
    nextRefreshGeneration(evidence.previousGeneration) !==
      evidence.currentGeneration
  ) {
    throw unavailable();
  }

  nextContextRevision(fence.revision);
}

/**
 * Internal transaction-scoped refresh commitment.
 *
 * Caller owns the transaction and holds the required
 * context, operation, user and session locks.
 *
 * Any failure must roll back the entire rotation.
 * No credentials may be published before commit.
 */
export async function commitLockedRefreshOutcome(
  tx: Prisma.TransactionClient,
  fence: LockedOperationFence,
  evidence: RefreshCommitEvidence,
): Promise<bigint> {
  assertRefreshCommitEvidence(fence, evidence);

  const revision = nextContextRevision(fence.revision);

  await revalidateMutationBoundary(tx, fence);

  const createdAt = new Date(evidence.createdAtMs);
  const expiresAt = new Date(evidence.expiresAtMs);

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
      "refreshOutcome" = 'REFRESH_ROTATED',
      "userId" = ${evidence.userId}::uuid,
      "sessionId" = ${evidence.sessionId}::uuid,
      "committedAt" = timing.now,
      "updatedAt" = timing.now
    FROM
      timing,
      "AuthBrowserContext" c,
      "AuthSession" s,
      "AuthRefreshTokenHistory" h
    WHERE o.id = ${fence.operationId}::uuid
      AND o."contextId" = ${fence.contextId}::uuid
      AND o.kind::text = ${fence.kind}
      AND o.status = 'PROCESSING'
      AND o."expectedContextRevision" = ${fence.revision}
      AND o."processingDeadlineAt" =
        ${fence.processingDeadlineAt}
      AND o."processingDeadlineAt" > timing.now
      AND o."expiresAt" > timing.now
      AND o."credentialConfirmedAt" IS NOT NULL
      AND o."credentialConfirmedAt" <= timing.now
      AND o."userId" IS NULL
      AND o."sessionId" IS NULL
      AND o."committedAt" IS NULL
      AND o."accountCommittedAt" IS NULL
      AND o."acknowledgedAt" IS NULL
      AND o."resolvedAt" IS NULL
      AND o."successorOperationId" IS NULL
      AND o."refreshOutcome" IS NULL
      AND c.id = o."contextId"
      AND c.status = 'ACTIVE'
      AND c.revision = ${fence.revision}
      AND c."expiresAt" > timing.now
      AND s.id = ${evidence.sessionId}::uuid
      AND s."userId" = ${evidence.userId}::uuid
      AND s."browserContextId" = c.id
      AND s."isContextAuthoritative" = TRUE
      AND s."revokedAt" IS NULL
      AND s."creationOperationId" IS NOT NULL
      AND s."creationOperationId" <> o.id
      AND s."refreshTokenHash" = ${evidence.currentHash}
      AND s."refreshCookieSlot" = ${evidence.currentSlot}
      AND s."refreshGeneration" = ${evidence.currentGeneration}
      AND s."createdAt" = ${createdAt}
      AND s."expiresAt" = ${expiresAt}
      AND s."expiresAt" > timing.now
      AND h."sessionId" = s.id
      AND h."rotationOperationId" = o.id
      AND h."tokenHash" = ${evidence.previousHash}
      AND h."refreshCookieSlot" = ${evidence.previousSlot}
      AND h."refreshGeneration" = ${evidence.previousGeneration}
      AND h."consumedAt" = s."lastUsedAt"
      AND h."consumedAt" = s."updatedAt"
      AND h."consumedAt" >= o."credentialConfirmedAt"
      AND h."consumedAt" >= s."createdAt"
      AND h."consumedAt" <= timing.now
    RETURNING o.id, o."committedAt"
  `;

  if (
    committed.length !== 1 ||
    committed[0]?.id !== fence.operationId ||
    !(committed[0].committedAt instanceof Date) ||
    !validTimestamp(committed[0].committedAt.getTime()) ||
    committed[0].committedAt >= fence.processingDeadlineAt ||
    committed[0].committedAt >= expiresAt
  ) {
    throw unavailable();
  }

  const advanced = await tx.$queryRaw<
    Array<{ revision: bigint; expiresAt: Date }>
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
      "expiresAt" = s."expiresAt",
      "updatedAt" = timing.now
    FROM
      timing,
      "AuthOperation" o,
      "AuthSession" s,
      "AuthRefreshTokenHistory" h
    WHERE c.id = ${fence.contextId}::uuid
      AND c.status = 'ACTIVE'
      AND c.revision = ${fence.revision}
      AND c."expiresAt" > timing.now
      AND o.id = ${fence.operationId}::uuid
      AND o."contextId" = c.id
      AND o.kind::text = ${fence.kind}
      AND o.status = 'COMMITTED'
      AND o."refreshOutcome" = 'REFRESH_ROTATED'
      AND o."expectedContextRevision" = c.revision
      AND o."committedAt" = ${committed[0].committedAt}
      AND o."committedAt" <= timing.now
      AND o."processingDeadlineAt" =
        ${fence.processingDeadlineAt}
      AND o."processingDeadlineAt" > timing.now
      AND o."expiresAt" > timing.now
      AND o."userId" = ${evidence.userId}::uuid
      AND o."sessionId" = ${evidence.sessionId}::uuid
      AND o."acknowledgedAt" IS NULL
      AND o."resolvedAt" IS NULL
      AND s.id = o."sessionId"
      AND s."userId" = o."userId"
      AND s."browserContextId" = c.id
      AND s."isContextAuthoritative" = TRUE
      AND s."revokedAt" IS NULL
      AND s."refreshTokenHash" = ${evidence.currentHash}
      AND s."refreshCookieSlot" = ${evidence.currentSlot}
      AND s."refreshGeneration" = ${evidence.currentGeneration}
      AND s."createdAt" = ${createdAt}
      AND s."expiresAt" = ${expiresAt}
      AND s."expiresAt" > timing.now
      AND h."rotationOperationId" = o.id
      AND h."sessionId" = s.id
      AND h."tokenHash" = ${evidence.previousHash}
      AND h."refreshCookieSlot" = ${evidence.previousSlot}
      AND h."refreshGeneration" = ${evidence.previousGeneration}
      AND h."consumedAt" = s."lastUsedAt"
      AND h."consumedAt" <= o."committedAt"
    RETURNING c.revision, c."expiresAt"
  `;

  if (
    advanced.length !== 1 ||
    advanced[0]?.revision !== revision ||
    !(advanced[0].expiresAt instanceof Date) ||
    advanced[0].expiresAt.getTime() !== evidence.expiresAtMs
  ) {
    throw unavailable();
  }

  return revision;
}
