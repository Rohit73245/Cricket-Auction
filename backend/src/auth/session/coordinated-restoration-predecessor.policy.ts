import {
  UnauthorizedException,
} from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import type {
  LockedOperationFence,
} from '../operation/auth-operation-fencing.policy.js';

export interface RestorationPredecessor {
  readonly operationId: string;
  readonly userId: string;
  readonly sessionId: string;
}

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication credentials.',
  );
}

export function validateRestorationPredecessor(
  value: RestorationPredecessor,
): RestorationPredecessor {
  if (
    !value ||
    !isValidUserId(value.operationId) ||
    !isValidUserId(value.userId) ||
    !isValidUserId(value.sessionId)
  ) {
    throw unauthorized();
  }

  return Object.freeze({
    operationId: value.operationId.toLowerCase(),
    userId: value.userId.toLowerCase(),
    sessionId: value.sessionId.toLowerCase(),
  });
}

/**
 * Called after context and restoration-operation fencing,
 * before acquiring user and session locks.
 *
 * Identity is established from database relationships,
 * not merely from caller-supplied identifiers.
 */
export async function verifyLockedRestorationPredecessor(
  tx: Prisma.TransactionClient,
  fence: LockedOperationFence,
  predecessor: RestorationPredecessor,
): Promise<void> {
  const identity =
    validateRestorationPredecessor(predecessor);

  if (
    !fence ||
    fence.kind !== 'SESSION_RESTORE' ||
    !isValidUserId(fence.contextId) ||
    !isValidUserId(fence.operationId) ||
    fence.operationId === identity.operationId ||
    typeof fence.revision !== 'bigint' ||
    fence.revision < 2n
  ) {
    throw unauthorized();
  }

  const rows = await tx.$queryRaw<
    Array<{ id: string }>
  >`
    SELECT o.id
    FROM "AuthOperation" o
    JOIN "AuthSession" s
      ON s."creationOperationId" = o.id
    WHERE o.id = ${identity.operationId}::uuid
      AND o."contextId" = ${fence.contextId}::uuid
      AND o.kind = 'EMAIL_LOGIN'
      AND o.status = 'ACKNOWLEDGED'
      AND o."expectedContextRevision" =
        ${fence.revision - 1n}
      AND o."userId" = ${identity.userId}::uuid
      AND o."sessionId" = ${identity.sessionId}::uuid
      AND o."committedAt" IS NOT NULL
      AND o."acknowledgedAt" IS NOT NULL
      AND o."acknowledgedAt" >= o."committedAt"
      AND o."successorOperationId" IS NULL
      AND o."expiresAt" >
        (clock_timestamp() AT TIME ZONE 'UTC')
      AND s.id = o."sessionId"
      AND s."userId" = o."userId"
      AND s."browserContextId" = o."contextId"
      AND s."isContextAuthoritative" = TRUE
      AND s."refreshGeneration" = 0
      AND s."revokedAt" IS NULL
      AND s."expiresAt" >
        (clock_timestamp() AT TIME ZONE 'UTC')
    FOR UPDATE OF o
  `;

  if (
    rows.length !== 1 ||
    rows[0]?.id !== identity.operationId
  ) {
    throw unauthorized();
  }
}
