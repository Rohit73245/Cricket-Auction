import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  LockedOperationFence,
} from './auth-operation-fencing.policy.js';

import {
  isValidContextRevision,
  nextContextRevision,
} from './auth-operation-lifecycle.policy.js';

interface ContextCommitSnapshot {
  contextId: string;
  operationId: string;
  contextStatus: string;
  operationStatus: string;
  kind: string;
  revision: bigint;
  expectedContextRevision: bigint;
  userId: string | null;
  sessionId: string | null;
  committedAt: Date | null;
  processingDeadlineAt: Date | null;
  contextExpiresAt: Date;
  operationExpiresAt: Date;
  sessionExpiresAt: Date;
  now: Date;
}

function unavailable(): ConflictException {
  return new ConflictException(
    'Authentication context commit unavailable',
  );
}

function validDate(value: unknown): value is Date {
  return (
    value instanceof Date &&
    Number.isFinite(value.getTime())
  );
}

function validUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
      .test(value)
  );
}

function validateFence(
  fence: LockedOperationFence,
): void {
  if (
    !fence ||
    !validUuid(fence.contextId) ||
    !validUuid(fence.operationId) ||
    (
      fence.kind !== 'EMAIL_LOGIN' &&
      fence.kind !== 'GOOGLE_LOGIN'
    ) ||
    !isValidContextRevision(fence.revision) ||
    !validDate(fence.processingDeadlineAt)
  ) {
    throw unavailable();
  }
}

export function assertContextCommitEligibility(
  fence: LockedOperationFence,
  snapshot: ContextCommitSnapshot,
): bigint {
  validateFence(fence);

  if (
    !snapshot ||
    snapshot.contextId !== fence.contextId ||
    snapshot.operationId !== fence.operationId ||
    snapshot.kind !== fence.kind ||
    snapshot.contextStatus !== 'ACTIVE' ||
    snapshot.operationStatus !== 'COMMITTED' ||
    snapshot.revision !== fence.revision ||
    snapshot.expectedContextRevision !== fence.revision ||
    !validUuid(snapshot.userId) ||
    !validUuid(snapshot.sessionId) ||
    !validDate(snapshot.committedAt) ||
    !validDate(snapshot.processingDeadlineAt) ||
    !validDate(snapshot.contextExpiresAt) ||
    !validDate(snapshot.operationExpiresAt) ||
    !validDate(snapshot.sessionExpiresAt) ||
    !validDate(snapshot.now)
  ) {
    throw unavailable();
  }

  const now = snapshot.now.getTime();
  const committed = snapshot.committedAt.getTime();
  const deadline =
    snapshot.processingDeadlineAt.getTime();

  if (
    committed > now ||
    committed >= deadline ||
    deadline !== fence.processingDeadlineAt.getTime() ||
    now >= deadline ||
    now >= snapshot.contextExpiresAt.getTime() ||
    now >= snapshot.operationExpiresAt.getTime() ||
    now >= snapshot.sessionExpiresAt.getTime() ||
    deadline > snapshot.contextExpiresAt.getTime() ||
    deadline > snapshot.operationExpiresAt.getTime()
  ) {
    throw unavailable();
  }

  try {
    return nextContextRevision(fence.revision);
  } catch {
    throw unavailable();
  }
}

/**
 * Internal transaction-scoped commit helper.
 *
 * Preconditions:
 * - Caller owns the transaction and holds the context,
 *   operation, user and required session locks.
 * - The session creation outcome was recorded successfully
 *   in this same transaction.
 * - Account authentication independently succeeded.
 *
 * A failure must abort the entire transaction.
 *
 * This helper atomically advances the context revision and
 * reconciles its lifetime to the authoritative session expiry.
 * It does not extend the session or operation recovery lifetime,
 * acknowledge browser receipt, issue credentials or authorize
 * protected access.
 */
export async function advanceCommittedContextRevision(
  tx: Prisma.TransactionClient,
  fence: LockedOperationFence,
): Promise<bigint> {
  validateFence(fence);

  const rows = await tx.$queryRaw<
    ContextCommitSnapshot[]
  >`
    SELECT
      c.id AS "contextId",
      o.id AS "operationId",
      c.status AS "contextStatus",
      o.status AS "operationStatus",
      o.kind,
      c.revision,
      o."expectedContextRevision",
      o."userId",
      o."sessionId",
      o."committedAt",
      o."processingDeadlineAt",
      c."expiresAt" AS "contextExpiresAt",
      o."expiresAt" AS "operationExpiresAt",
      s."expiresAt" AS "sessionExpiresAt",
      (clock_timestamp() AT TIME ZONE 'UTC') AS now
    FROM "AuthBrowserContext" c
    JOIN "AuthOperation" o
      ON o."contextId" = c.id
    JOIN "AuthSession" s
      ON s.id = o."sessionId"
      AND s."userId" = o."userId"
      AND s."browserContextId" = c.id
      AND s."creationOperationId" = o.id
    WHERE c.id = ${fence.contextId}::uuid
      AND o.id = ${fence.operationId}::uuid
      AND s."isContextAuthoritative" = TRUE
      AND s."revokedAt" IS NULL
      AND s."refreshGeneration" = 0
      AND s."expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
  `;

  if (rows.length !== 1 || !rows[0]) {
    throw unavailable();
  }

  const snapshot = rows[0];

  const revision = assertContextCommitEligibility(
    fence,
    snapshot,
  );

  const updated = await tx.authBrowserContext.updateMany({
    where: {
      id: fence.contextId,
      status: 'ACTIVE',
      revision: fence.revision,
      expiresAt: {
        gt: snapshot.now,
      },
    },
    data: {
      expiresAt: snapshot.sessionExpiresAt,
      revision: {
        increment: 1n,
      },
    },
  });

  if (updated.count !== 1) {
    throw unavailable();
  }

  return revision;
}
