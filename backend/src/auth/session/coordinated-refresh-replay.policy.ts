import {
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  LockedOperationFence,
} from '../operation/auth-operation-fencing.policy.js';

import {
  revalidateMutationBoundary,
} from '../operation/auth-operation-mutation-boundary.policy.js';

import type {
  LockedSessionSnapshot,
} from './session-revalidation.policy.js';

import {
  revalidateLockedSession,
} from './session-revalidation.policy.js';

import {
  verifyLockedRefreshBinding,
  isCoordinatedRefreshKind,
  isRefreshCookieSlot,
} from './coordinated-refresh-binding.policy.js';

import {
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

import {
  classifyConsumedRefreshToken,
} from './session-replay.policy.js';

function conflict(): ConflictException {
  return new ConflictException(
    'Authentication operation unavailable',
  );
}

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication credentials.',
  );
}

export interface CoordinatedReplayEvidence {
  readonly userId: string;
  readonly sessionId: string;
  readonly contextId: string;
  readonly presentedHash: string;
  readonly presentedCookieSlot: string;
  readonly presentedGeneration: bigint;
  readonly currentCookieSlot: string;
  readonly currentGeneration: bigint;
  readonly revokedAt: Date;
}

/**
 * Internal transaction helper.
 *
 * Caller must hold context, operation, user and session
 * locks and must commit the durable replay outcome in
 * the same transaction.
 *
 * Never returns authentication credentials.
 */
export async function revokeLockedCoordinatedReplay(
  tx: Prisma.TransactionClient,
  fence: LockedOperationFence,
  session: LockedSessionSnapshot,
  presentedHash: unknown,
  presentedCookieSlot: unknown,
): Promise<CoordinatedReplayEvidence> {
  if (
    !fence ||
    !isCoordinatedRefreshKind(fence.kind) ||
    !isCanonicalRefreshTokenHash(presentedHash) ||
    !isRefreshCookieSlot(presentedCookieSlot)
  ) {
    throw unauthorized();
  }

  await revalidateMutationBoundary(tx, fence);

  const binding = await verifyLockedRefreshBinding(
    tx,
    fence,
    session.userId,
    session.sessionId,
    presentedHash,
    presentedCookieSlot,
  );

  if (binding.source !== 'HISTORICAL') {
    throw unauthorized();
  }

  const rows = await tx.$queryRaw<
    Array<{
      now: Date;
      consumedAt: Date;
      currentHash: string;
    }>
  >`
    SELECT
      date_trunc(
        'milliseconds',
        clock_timestamp() AT TIME ZONE 'UTC'
      ) AS now,
      h."consumedAt",
      s."refreshTokenHash" AS "currentHash"
    FROM "AuthSession" s
    JOIN "AuthRefreshTokenHistory" h
      ON h."sessionId" = s.id
    JOIN "AuthOperation" previous
      ON previous.id = h."rotationOperationId"
    WHERE s.id = ${session.sessionId}::uuid
      AND s."userId" = ${session.userId}::uuid
      AND s."browserContextId" = ${fence.contextId}::uuid
      AND s."isContextAuthoritative" = TRUE
      AND s."revokedAt" IS NULL
      AND s."refreshCookieSlot" = ${binding.currentCookieSlot}
      AND s."refreshGeneration" = ${binding.currentGeneration}
      AND h."tokenHash" = ${presentedHash}
      AND h."refreshCookieSlot" = ${presentedCookieSlot}
      AND h."refreshGeneration" = ${binding.presentedGeneration}
      AND previous."contextId" = s."browserContextId"
      AND previous."sessionId" = s.id
      AND previous."userId" = s."userId"
      AND previous."refreshOutcome" = 'REFRESH_ROTATED'
      AND previous."committedAt" IS NOT NULL
  `;

  const evidence = rows[0];

  if (
    rows.length !== 1 ||
    !evidence ||
    !(evidence.now instanceof Date) ||
    !(evidence.consumedAt instanceof Date) ||
    !Number.isFinite(evidence.now.getTime()) ||
    !Number.isFinite(evidence.consumedAt.getTime()) ||
    !isCanonicalRefreshTokenHash(evidence.currentHash) ||
    evidence.currentHash === presentedHash
  ) {
    throw conflict();
  }

  if (
    classifyConsumedRefreshToken(
      evidence.consumedAt.getTime(),
      evidence.now.getTime(),
    ) !== 'REPLAY'
  ) {
    throw conflict();
  }

  const checked = await revalidateLockedSession(
    tx,
    session.userId,
    session.sessionId,
    presentedHash,
    evidence.now.getTime(),
  );

  if (checked.kind === 'DUPLICATE') {
    throw conflict();
  }

  if (
    checked.kind !== 'REPLAY' ||
    checked.session.userId !== session.userId ||
    checked.session.sessionId !== session.sessionId ||
    checked.session.createdAtMs !== session.createdAtMs ||
    checked.session.expiresAtMs !== session.expiresAtMs ||
    checked.session.lastUsedAtMs !== session.lastUsedAtMs
  ) {
    throw unauthorized();
  }

  await revalidateMutationBoundary(tx, fence);

  const revoked = await tx.$queryRaw<
    Array<{ id: string; revokedAt: Date }>
  >`
    WITH timing AS (
      SELECT date_trunc(
        'milliseconds',
        clock_timestamp() AT TIME ZONE 'UTC'
      ) AS now
    )
    UPDATE "AuthSession" s
    SET
      "revokedAt" = timing.now,
      "updatedAt" = timing.now
    FROM timing, "AuthOperation" o, "AuthBrowserContext" c
    WHERE s.id = ${session.sessionId}::uuid
      AND s."userId" = ${session.userId}::uuid
      AND s."browserContextId" = ${fence.contextId}::uuid
      AND s."isContextAuthoritative" = TRUE
      AND s."revokedAt" IS NULL
      AND s."refreshTokenHash" = ${evidence.currentHash}
      AND s."refreshCookieSlot" = ${binding.currentCookieSlot}
      AND s."refreshGeneration" = ${binding.currentGeneration}
      AND s."expiresAt" > timing.now
      AND s."lastUsedAt" <= timing.now
      AND o.id = ${fence.operationId}::uuid
      AND o."contextId" = s."browserContextId"
      AND o.kind IN ('SESSION_REFRESH', 'SESSION_RESTORE')
      AND o.status = 'PROCESSING'
      AND o."refreshOutcome" IS NULL
      AND o."processingDeadlineAt" > timing.now
      AND o."expiresAt" > timing.now
      AND c.id = o."contextId"
      AND c.status = 'ACTIVE'
      AND c.revision = ${fence.revision}
      AND o."expectedContextRevision" = c.revision
      AND c."expiresAt" > timing.now
      AND EXISTS (
        SELECT 1
        FROM "AuthRefreshTokenHistory" h
        JOIN "AuthOperation" previous
          ON previous.id = h."rotationOperationId"
        WHERE h."sessionId" = s.id
          AND h."tokenHash" = ${presentedHash}
          AND h."refreshCookieSlot" = ${presentedCookieSlot}
          AND h."refreshGeneration" = ${binding.presentedGeneration}
          AND h."consumedAt" <
            timing.now - interval '5 seconds'
          AND previous."sessionId" = s.id
          AND previous."userId" = s."userId"
          AND previous."contextId" = s."browserContextId"
          AND previous."refreshOutcome" = 'REFRESH_ROTATED'
          AND previous."committedAt" IS NOT NULL
      )
    RETURNING s.id, s."revokedAt"
  `;

  const result = revoked[0];

  if (
    revoked.length !== 1 ||
    !result ||
    result.id !== session.sessionId ||
    !(result.revokedAt instanceof Date) ||
    !Number.isFinite(result.revokedAt.getTime()) ||
    result.revokedAt.getTime() < evidence.now.getTime() ||
    result.revokedAt.getTime() >= session.expiresAtMs
  ) {
    throw conflict();
  }

  await revalidateMutationBoundary(tx, fence);

  return Object.freeze({
    userId: session.userId,
    sessionId: session.sessionId,
    contextId: fence.contextId,
    presentedHash,
    presentedCookieSlot,
    presentedGeneration: binding.presentedGeneration,
    currentCookieSlot: binding.currentCookieSlot,
    currentGeneration: binding.currentGeneration,
    revokedAt: result.revokedAt,
  });
}
