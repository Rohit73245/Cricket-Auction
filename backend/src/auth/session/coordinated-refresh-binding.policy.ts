import {
  UnauthorizedException,
  ConflictException,
} from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

import type {
  LockedOperationFence,
} from '../operation/auth-operation-fencing.policy.js';

export interface CoordinatedRefreshBinding {
  readonly sessionId: string;
  readonly userId: string;
  readonly contextId: string;
  readonly currentGeneration: bigint;
  readonly presentedGeneration: bigint;
  readonly currentCookieSlot: string;
  readonly presentedCookieSlot: string;
  readonly source: 'CURRENT' | 'HISTORICAL';
}

const MAX_GENERATION = 9223372036854775807n;

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication credentials.',
  );
}

function conflict(): ConflictException {
  return new ConflictException(
    'Authentication operation unavailable',
  );
}

export function isRefreshCookieSlot(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    value.length === 64 &&
    /^[0-9a-f]{64}$/.test(value)
  );
}

export function isCoordinatedRefreshKind(
  value: unknown,
): value is 'SESSION_REFRESH' | 'SESSION_RESTORE' {
  return (
    value === 'SESSION_REFRESH' ||
    value === 'SESSION_RESTORE'
  );
}

export function isRefreshGeneration(
  value: unknown,
): value is bigint {
  return (
    typeof value === 'bigint' &&
    value >= 0n &&
    value <= MAX_GENERATION
  );
}

export function nextRefreshGeneration(
  generation: unknown,
): bigint {
  if (
    !isRefreshGeneration(generation) ||
    generation === MAX_GENERATION
  ) {
    throw conflict();
  }

  return generation + 1n;
}

/**
 * Transaction-scoped credential ownership verification.
 *
 * Caller must already hold the browser context,
 * operation, user and session row locks.
 *
 * This helper does not mutate credentials or sessions.
 */
export async function verifyLockedRefreshBinding(
  tx: Prisma.TransactionClient,
  fence: LockedOperationFence,
  userId: unknown,
  sessionId: unknown,
  presentedHash: unknown,
  presentedCookieSlot: unknown,
): Promise<CoordinatedRefreshBinding> {
  if (
    !fence ||
    !isCoordinatedRefreshKind(fence.kind) ||
    !isValidUserId(fence.contextId) ||
    !isValidUserId(fence.operationId) ||
    !isValidUserId(userId) ||
    !isValidUserId(sessionId) ||
    !isCanonicalRefreshTokenHash(presentedHash) ||
    !isRefreshCookieSlot(presentedCookieSlot)
  ) {
    throw unauthorized();
  }

  const rows = await tx.$queryRaw<
    CoordinatedRefreshBinding[]
  >`
    SELECT
      s.id AS "sessionId",
      s."userId",
      s."browserContextId" AS "contextId",
      s."refreshGeneration" AS "currentGeneration",
      s."refreshGeneration" AS "presentedGeneration",
      s."refreshCookieSlot" AS "currentCookieSlot",
      s."refreshCookieSlot" AS "presentedCookieSlot",
      'CURRENT'::text AS source
    FROM "AuthSession" s
    WHERE s.id = ${sessionId}::uuid
      AND s."userId" = ${userId}::uuid
      AND s."browserContextId" = ${fence.contextId}::uuid
      AND s."isContextAuthoritative" = TRUE
      AND s."revokedAt" IS NULL
      AND s."expiresAt" >
        (clock_timestamp() AT TIME ZONE 'UTC')
      AND s."refreshTokenHash" = ${presentedHash}
      AND s."refreshCookieSlot" = ${presentedCookieSlot}

    UNION ALL

    SELECT
      s.id AS "sessionId",
      s."userId",
      s."browserContextId" AS "contextId",
      s."refreshGeneration" AS "currentGeneration",
      h."refreshGeneration" AS "presentedGeneration",
      s."refreshCookieSlot" AS "currentCookieSlot",
      h."refreshCookieSlot" AS "presentedCookieSlot",
      'HISTORICAL'::text AS source
    FROM "AuthRefreshTokenHistory" h
    JOIN "AuthSession" s
      ON s.id = h."sessionId"
    JOIN "AuthOperation" previous
      ON previous.id = h."rotationOperationId"
    WHERE s.id = ${sessionId}::uuid
      AND s."userId" = ${userId}::uuid
      AND s."browserContextId" = ${fence.contextId}::uuid
      AND s."isContextAuthoritative" = TRUE
      AND s."revokedAt" IS NULL
      AND s."expiresAt" >
        (clock_timestamp() AT TIME ZONE 'UTC')
      AND h."tokenHash" = ${presentedHash}
      AND h."refreshCookieSlot" = ${presentedCookieSlot}
      AND previous."contextId" = s."browserContextId"
      AND previous."sessionId" = s.id
      AND previous."userId" = s."userId"
      AND previous.kind IN (
        'SESSION_REFRESH', 'SESSION_RESTORE'
      )
      AND previous."committedAt" IS NOT NULL
        AND previous."refreshOutcome" = 'REFRESH_ROTATED'
  `;

  if (rows.length === 0) {
    throw unauthorized();
  }

  if (rows.length !== 1) {
    throw conflict();
  }

  const row = rows[0];

  if (
    !row ||
    row.sessionId !== sessionId.toLowerCase() ||
    row.userId !== userId.toLowerCase() ||
    row.contextId !== fence.contextId ||
    row.presentedCookieSlot !== presentedCookieSlot ||
    !isRefreshCookieSlot(row.currentCookieSlot) ||
    !isRefreshGeneration(row.currentGeneration) ||
    !isRefreshGeneration(row.presentedGeneration)
  ) {
    throw conflict();
  }

  if (row.source === 'CURRENT') {
    if (
      row.currentGeneration !== row.presentedGeneration ||
      row.currentCookieSlot !== row.presentedCookieSlot
    ) {
      throw conflict();
    }
  } else if (row.source === 'HISTORICAL') {
    if (
      row.presentedGeneration >= row.currentGeneration ||
      row.currentCookieSlot === row.presentedCookieSlot
    ) {
      throw conflict();
    }
  } else {
    throw conflict();
  }

  return Object.freeze({
    sessionId: row.sessionId,
    userId: row.userId,
    contextId: row.contextId,
    currentGeneration: row.currentGeneration,
    presentedGeneration: row.presentedGeneration,
    currentCookieSlot: row.currentCookieSlot,
    presentedCookieSlot: row.presentedCookieSlot,
    source: row.source,
  });
}
