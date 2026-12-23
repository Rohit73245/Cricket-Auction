import {
  ConflictException,
} from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  LockedEnrollmentContinuationFence,
} from './auth-enrollment-continuation-fencing.policy.js';

import {
  revalidateEnrollmentContinuationBoundary,
} from './auth-enrollment-continuation-boundary.policy.js';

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

export interface EnrollmentSessionCreationOutcome {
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
  fence: LockedEnrollmentContinuationFence,
  outcome: EnrollmentSessionCreationOutcome,
): void {
  if (
    !fence ||
    !outcome ||
    !validUuid(fence.contextId) ||
    !validUuid(fence.operationId) ||
    !validUuid(outcome.userId) ||
    !validUuid(outcome.sessionId) ||
    fence.kind !== 'GOOGLE_ENROLLMENT' ||
    !validUuid(fence.userId) ||
    outcome.userId !== fence.userId ||
    !validDate(fence.accountCommittedAt) ||
    !validDate(fence.processingDeadlineAt)
  ) {
    throw unavailable();
  }
}

export function assertEnrollmentSessionCreationOutcome(
  fence: LockedEnrollmentContinuationFence,
  outcome: EnrollmentSessionCreationOutcome,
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
    session.createdAt < fence.accountCommittedAt ||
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
 * - beginLockedEnrollmentContinuation succeeded in this transaction.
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
 * Restricted to committed Google enrollment accounts.
 * Never changes the original account commitment.
 */
export async function recordEnrollmentSessionCreationOutcome(
  tx: Prisma.TransactionClient,
  fence: LockedEnrollmentContinuationFence,
  outcome: EnrollmentSessionCreationOutcome,
): Promise<void> {
  validateInput(fence, outcome);

  await revalidateEnrollmentContinuationBoundary(tx, fence);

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

  assertEnrollmentSessionCreationOutcome(
    fence,
    outcome,
    session,
  );

  const updated = await tx.authOperation.updateMany({
    where: {
      id: fence.operationId,
      contextId: fence.contextId,
      kind: fence.kind,
      status: 'ACCOUNT_COMMITTED',
      expectedContextRevision: fence.revision,
      processingDeadlineAt: null,
      expiresAt: {
        gt: session.now,
      },
      userId: fence.userId,
      sessionId: null,
      committedAt: null,
      accountCommittedAt: fence.accountCommittedAt,
      acknowledgedAt: null,
      resolvedAt: null,
    },
    data: {
      status: 'COMMITTED',
      processingDeadlineAt: null,
      sessionId: outcome.sessionId,
      committedAt: session.now,
    },
  });

  if (updated.count !== 1) {
    throw unavailable();
  }
}
