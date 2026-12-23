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
  isOperationKind,
  isValidContextRevision,
  matchesContextRevision,
  isRecoveryCredentialWithinLifetime,
} from './auth-operation-lifecycle.policy.js';

interface MutationBoundarySnapshot {
  contextId: string;
  operationId: string;
  contextStatus: string;
  operationStatus: string;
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

export function assertMutationBoundary(
  fence: LockedOperationFence,
  snapshot: MutationBoundarySnapshot,
): void {
  if (
    !fence ||
    !snapshot ||
    typeof fence.contextId !== 'string' ||
    !fence.contextId ||
    typeof fence.operationId !== 'string' ||
    !fence.operationId ||
    !isOperationKind(fence.kind) ||
    fence.kind === 'PASSWORD_RESET' ||
    fence.kind === 'SESSION_RECOVERY' ||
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
    snapshot.operationStatus !== 'PROCESSING' ||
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
    !validDate(snapshot.credentialConfirmedAt) ||
    !validDate(snapshot.processingDeadlineAt)
  ) {
    throw unavailable();
  }

  const now = snapshot.now.getTime();
  const deadline =
    snapshot.processingDeadlineAt.getTime();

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
    deadline !==
      fence.processingDeadlineAt.getTime() ||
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
 * successfully called beginLockedOperation.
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
export async function revalidateMutationBoundary(
  tx: Prisma.TransactionClient,
  fence: LockedOperationFence,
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
    MutationBoundarySnapshot[]
  >`
    SELECT
      c.id AS "contextId",
      o.id AS "operationId",
      c.status AS "contextStatus",
      o.status AS "operationStatus",
      o.kind,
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

  assertMutationBoundary(fence, rows[0]);
}
