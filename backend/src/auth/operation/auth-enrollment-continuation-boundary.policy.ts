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
  isValidContextRevision,
  matchesContextRevision,
  isRecoveryCredentialWithinLifetime,
} from './auth-operation-lifecycle.policy.js';

interface EnrollmentContinuationSnapshot {
  contextId: string;
  operationId: string;
  contextStatus: string;
  operationStatus: string;
  userId: string | null;
  sessionId: string | null;
  accountCommittedAt: Date | null;
  committedAt: Date | null;
  acknowledgedAt: Date | null;
  resolvedAt: Date | null;
  kind: string;
  contextRevision: bigint;
  expectedContextRevision: bigint;
  contextCreatedAt: Date;
  contextExpiresAt: Date;
  operationCreatedAt: Date;
  operationExpiresAt: Date;
  credentialConfirmedAt: Date | null;
  processingDeadlineAt: Date | null;
  now: Date;
}

function validDate(value: unknown): value is Date {
  return (
    value instanceof Date &&
    Number.isFinite(value.getTime())
  );
}

function unavailable(): ConflictException {
  return new ConflictException(
    'Authentication operation unavailable',
  );
}

export function assertEnrollmentContinuationBoundary(
  fence: LockedEnrollmentContinuationFence,
  snapshot: EnrollmentContinuationSnapshot,
): void {
  if (
    !fence ||
    !snapshot ||
    typeof fence.contextId !== 'string' ||
    !fence.contextId ||
    typeof fence.operationId !== 'string' ||
    !fence.operationId ||
    fence.kind !== 'GOOGLE_ENROLLMENT' ||
    typeof fence.userId !== 'string' ||
    !fence.userId ||
    !validDate(fence.accountCommittedAt) ||
    !isValidContextRevision(fence.revision) ||
    !validDate(fence.processingDeadlineAt)
  ) {
    throw unavailable();
  }

  if (
    snapshot.contextId !== fence.contextId ||
    snapshot.operationId !== fence.operationId ||
    snapshot.kind !== fence.kind ||
    snapshot.contextStatus !== 'ACTIVE' ||
    snapshot.operationStatus !== 'ACCOUNT_COMMITTED' ||
    snapshot.userId !== fence.userId ||
    snapshot.sessionId !== null ||
    snapshot.committedAt !== null ||
    snapshot.acknowledgedAt !== null ||
    snapshot.resolvedAt !== null ||
    snapshot.processingDeadlineAt !== null ||
    !validDate(snapshot.accountCommittedAt) ||
    snapshot.accountCommittedAt.getTime() !==
      fence.accountCommittedAt.getTime() ||
    !matchesContextRevision(
      fence.revision,
      snapshot.contextRevision,
    ) ||
    !matchesContextRevision(
      fence.revision,
      snapshot.expectedContextRevision,
    )
  ) {
    throw unavailable();
  }

  if (
    !validDate(snapshot.now) ||
    !validDate(snapshot.contextCreatedAt) ||
    !validDate(snapshot.contextExpiresAt) ||
    !validDate(snapshot.operationCreatedAt) ||
    !validDate(snapshot.operationExpiresAt) ||
    !validDate(snapshot.credentialConfirmedAt)
  ) {
    throw unavailable();
  }

  const now = snapshot.now.getTime();
  const deadline =
    fence.processingDeadlineAt.getTime();

  if (
    snapshot.contextCreatedAt.getTime() > now ||
    snapshot.contextExpiresAt.getTime() <= now ||
    !isRecoveryCredentialWithinLifetime(
      snapshot.operationCreatedAt,
      snapshot.operationExpiresAt,
      snapshot.now,
    ) ||
    snapshot.credentialConfirmedAt <
      snapshot.operationCreatedAt ||
    snapshot.credentialConfirmedAt >=
      snapshot.operationExpiresAt ||
    snapshot.credentialConfirmedAt >
      snapshot.now ||
    fence.accountCommittedAt <
      snapshot.credentialConfirmedAt ||
    fence.accountCommittedAt >
      snapshot.now ||
    fence.accountCommittedAt >=
      snapshot.operationExpiresAt ||
    deadline <= now ||
    deadline >
      snapshot.contextExpiresAt.getTime() ||
    deadline >
      snapshot.operationExpiresAt.getTime()
  ) {
    throw unavailable();
  }
}

/**
 * Internal revalidation helper.
 *
 * Must run inside the same transaction that
 * successfully called beginLockedEnrollmentContinuation.
 *
 * The caller must already hold the context and
 * operation locks. This helper does not acquire
 * additional locks or establish credential ownership.
 *
 * Call after acquiring workflow-specific locks
 * and immediately before the protected mutation.
 *
 * This helper does not record a committed outcome
 * or independently authorize an authentication action.
 */
export async function revalidateEnrollmentContinuationBoundary(
  tx: Prisma.TransactionClient,
  fence: LockedEnrollmentContinuationFence,
): Promise<void> {
  if (
    !fence ||
    typeof fence.contextId !== 'string' ||
    !fence.contextId ||
    typeof fence.operationId !== 'string' ||
    !fence.operationId
  ) {
    throw unavailable();
  }

  const rows = await tx.$queryRaw<
    EnrollmentContinuationSnapshot[]
  >`
    SELECT
      c.id AS "contextId",
      o.id AS "operationId",
      c.status AS "contextStatus",
      o.status AS "operationStatus",
      o.kind,
      o."userId",
      o."sessionId",
      o."accountCommittedAt",
      o."committedAt",
      o."acknowledgedAt",
      o."resolvedAt",
      c.revision AS "contextRevision",
      o."expectedContextRevision",
      c."createdAt" AS "contextCreatedAt",
      c."expiresAt" AS "contextExpiresAt",
      o."createdAt" AS "operationCreatedAt",
      o."expiresAt" AS "operationExpiresAt",
      o."credentialConfirmedAt",
      o."processingDeadlineAt",
      (clock_timestamp() AT TIME ZONE 'UTC') AS now
    FROM "AuthBrowserContext" c
    JOIN "AuthOperation" o
      ON o."contextId" = c.id
    WHERE c.id = ${fence.contextId}::uuid
      AND o.id = ${fence.operationId}::uuid
  `;

  if (rows.length !== 1 || !rows[0]) {
    throw unavailable();
  }

  assertEnrollmentContinuationBoundary(fence, rows[0]);
}
