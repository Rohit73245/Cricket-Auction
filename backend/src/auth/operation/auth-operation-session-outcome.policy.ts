import {
  ConflictException,
} from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  LockedOperationFence,
} from './auth-operation-fencing.policy.js';

import {
  revalidateMutationBoundary,
} from './auth-operation-mutation-boundary.policy.js';

interface SessionOutcomeSnapshot {
  id: string;
  userId: string;
  browserContextId: string | null;
  creationOperationId: string | null;
  isContextAuthoritative: boolean;
  refreshCookieSlot: string | null;
  refreshGeneration: bigint | null;
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  now: Date;
}

export interface SessionCreationOutcome {
  readonly userId: string;
  readonly sessionId: string;
}

function unavailable(): ConflictException {
  return new ConflictException(
    'Authentication operation outcome unavailable',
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
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      .test(value)
  );
}

function validSlot(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{64}$/.test(value)
  );
}

function validateInput(
  fence: LockedOperationFence,
  outcome: SessionCreationOutcome,
): void {
  if (
    !fence ||
    !outcome ||
    !validUuid(fence.contextId) ||
    !validUuid(fence.operationId) ||
    !validUuid(outcome.userId) ||
    !validUuid(outcome.sessionId) ||
    (
      fence.kind !== 'EMAIL_LOGIN' &&
      fence.kind !== 'GOOGLE_LOGIN'
    ) ||
    !validDate(fence.processingDeadlineAt)
  ) {
    throw unavailable();
  }
}

export function assertSessionCreationOutcome(
  fence: LockedOperationFence,
  outcome: SessionCreationOutcome,
  session: SessionOutcomeSnapshot,
): void {
  validateInput(fence, outcome);

  if (
    !session ||
    session.id !== outcome.sessionId ||
    session.userId !== outcome.userId ||
    session.browserContextId !== fence.contextId ||
    session.creationOperationId !== fence.operationId ||
    session.isContextAuthoritative !== true ||
    !validSlot(session.refreshCookieSlot) ||
    session.refreshGeneration !== 0n ||
    session.revokedAt !== null ||
    !validDate(session.createdAt) ||
    !validDate(session.expiresAt) ||
    !validDate(session.now)
  ) {
    throw unavailable();
  }

  if (
    session.createdAt > session.now ||
    session.expiresAt <= session.createdAt ||
    session.expiresAt <= session.now ||
    session.now >= fence.processingDeadlineAt
  ) {
    throw unavailable();
  }
}

/**
 * Internal outcome-recording helper.
 *
 * Preconditions:
 * - The caller owns the transaction.
 * - beginLockedOperation succeeded in this transaction.
 * - Required context, operation, user and session
 *   locks are already held.
 * - The newly created session belongs to this operation.
 * - Account authentication has independently succeeded.
 *
 * Any failure must abort the entire transaction.
 *
 * This helper never creates a session, issues credentials,
 * opens a nested transaction, or acknowledges browser
 * receipt.
 *
 * Google enrollment, refresh, logout, password reset,
 * and recovery require separate outcome contracts.
 */
export async function recordSessionCreationOutcome(
  tx: Prisma.TransactionClient,
  fence: LockedOperationFence,
  outcome: SessionCreationOutcome,
): Promise<void> {
  validateInput(fence, outcome);

  await revalidateMutationBoundary(tx, fence);

  const sessions = await tx.$queryRaw<
    SessionOutcomeSnapshot[]
  >`
    SELECT
      id,
      "userId",
      "browserContextId",
      "creationOperationId",
      "isContextAuthoritative",
      "refreshCookieSlot",
      "refreshGeneration",
      "createdAt",
      "expiresAt",
      "revokedAt",
      (clock_timestamp() AT TIME ZONE 'UTC') AS now
    FROM "AuthSession"
    WHERE id = ${outcome.sessionId}::uuid
  `;

  if (sessions.length !== 1 || !sessions[0]) {
    throw unavailable();
  }

  const session = sessions[0];

  assertSessionCreationOutcome(
    fence,
    outcome,
    session,
  );

  const updated = await tx.authOperation.updateMany({
    where: {
      id: fence.operationId,
      contextId: fence.contextId,
      kind: fence.kind,
      status: 'PROCESSING',
      expectedContextRevision: fence.revision,
      processingDeadlineAt: {
        equals: fence.processingDeadlineAt,
        gt: session.now,
      },
      expiresAt: {
        gt: session.now,
      },
      userId: null,
      sessionId: null,
      committedAt: null,
      accountCommittedAt: null,
      acknowledgedAt: null,
      resolvedAt: null,
    },
    data: {
      status: 'COMMITTED',
      userId: outcome.userId,
      sessionId: outcome.sessionId,
      committedAt: session.now,
    },
  });

  if (updated.count !== 1) {
    throw unavailable();
  }
}
