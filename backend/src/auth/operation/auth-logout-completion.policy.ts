import { ConflictException } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client.js';

import type { LockedOperationFence } from './auth-operation-fencing.policy.js';

import { matchesLogoutCompletionEvidence } from './auth-logout-evidence.policy.js';

import { isValidUserId } from '../account/account-id.policy.js';

function unavailable(): ConflictException {
  return new ConflictException('Authentication logout completion unavailable');
}

/**
 * Internal transaction helper.
 *
 * Caller must hold the context, operation, user and
 * session locks in the approved order.
 *
 * Revocation, authority release and revision advancement
 * must already have occurred inside this same transaction.
 *
 * Any failure must escape the enclosing transaction.
 * No response or cookie mutation before commit.
 */
export async function commitLockedLogoutOutcome(
  tx: Prisma.TransactionClient,
  fence: LockedOperationFence,
  userId: string,
  sessionId: string,
  contextRevision: bigint,
): Promise<Readonly<{ contextRevision: bigint }>> {
  if (
    !fence ||
    fence.kind !== 'SESSION_LOGOUT' ||
    !isValidUserId(fence.contextId) ||
    !isValidUserId(fence.operationId) ||
    !isValidUserId(userId) ||
    !isValidUserId(sessionId) ||
    typeof fence.revision !== 'bigint' ||
    fence.revision < 0n ||
    fence.revision >= 9223372036854775807n ||
    contextRevision !== fence.revision + 1n ||
    !(fence.processingDeadlineAt instanceof Date) ||
    !Number.isFinite(fence.processingDeadlineAt.getTime())
  ) {
    throw unavailable();
  }

  const rows = await tx.$queryRaw<
    Array<{
      operationId: string;
      contextId: string;
      userId: string;
      sessionId: string;
      originalRevision: bigint;
      currentRevision: bigint;
      kind: string;
      status: string;
      sessionContextId: string;
      sessionUserId: string;
      sessionIsAuthoritative: boolean;
      revokedAt: Date;
      committedAt: Date;
      databaseNow: Date;
    }>
  >`
    WITH timing AS MATERIALIZED (
      SELECT date_trunc(
        'milliseconds',
        clock_timestamp() AT TIME ZONE 'UTC'
      ) AS now
    ),
    completed AS (
      UPDATE "AuthOperation" o
      SET
        status = 'COMMITTED',
        "userId" = s."userId",
        "sessionId" = s.id,
        "committedAt" = t.now
      FROM "AuthBrowserContext" c,
           "AuthSession" s,
           timing t
      WHERE o.id = ${fence.operationId}::uuid
        AND o."contextId" = ${fence.contextId}::uuid
        AND o.kind = 'SESSION_LOGOUT'
        AND o.status = 'PROCESSING'
        AND o."expectedContextRevision" = ${fence.revision}
        AND o."processingDeadlineAt" =
          ${fence.processingDeadlineAt}
        AND o."processingDeadlineAt" > t.now
        AND o."expiresAt" > t.now
        AND o."createdAt" <= t.now
        AND o."credentialConfirmedAt" >= o."createdAt"
        AND o."credentialConfirmedAt" < o."expiresAt"
        AND o."credentialConfirmedAt" <= t.now
        AND o."committedAt" IS NULL
        AND o."accountCommittedAt" IS NULL
        AND o."acknowledgedAt" IS NULL
        AND o."resolvedAt" IS NULL
        AND o."successorOperationId" IS NULL
        AND o."refreshOutcome" IS NULL
        AND o."userId" IS NULL
        AND o."sessionId" IS NULL
        AND c.id = o."contextId"
        AND c.status = 'ACTIVE'
        AND c.revision = ${contextRevision}
        AND c."expiresAt" > t.now
        AND s.id = ${sessionId}::uuid
        AND s."userId" = ${userId}::uuid
        AND s."browserContextId" = c.id
        AND s."isContextAuthoritative" = FALSE
        AND s."revokedAt" IS NOT NULL
        AND s."revokedAt" <= t.now
        AND NOT EXISTS (
          SELECT 1
          FROM "AuthSession" a
          WHERE a."browserContextId" = c.id
            AND a."isContextAuthoritative" = TRUE
        )
      RETURNING
        o.id AS "operationId",
        o."contextId",
        o."userId",
        o."sessionId",
        o."expectedContextRevision" AS "originalRevision",
        c.revision AS "currentRevision",
        o.kind::text AS kind,
        'LOGOUT_COMMITTED'::text AS status,
        s."browserContextId" AS "sessionContextId",
        s."userId" AS "sessionUserId",
        s."isContextAuthoritative" AS "sessionIsAuthoritative",
        s."revokedAt",
        o."committedAt",
        t.now AS "databaseNow"
    )
    SELECT * FROM completed
  `;

  if (
    rows.length !== 1 ||
    !rows[0] ||
    !matchesLogoutCompletionEvidence(
      {
        operationId: fence.operationId,
        contextId: fence.contextId,
        userId,
        sessionId,
        originalRevision: fence.revision,
      },
      rows[0],
      rows[0].databaseNow,
    )
  ) {
    throw unavailable();
  }

  return Object.freeze({ contextRevision });
}
