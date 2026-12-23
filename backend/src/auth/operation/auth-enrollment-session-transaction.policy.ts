import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  LockedEnrollmentContinuationFence,
} from './auth-enrollment-continuation-fencing.policy.js';

import {
  revalidateEnrollmentContinuationBoundary,
} from './auth-enrollment-continuation-boundary.policy.js';

import {
  recordEnrollmentSessionCreationOutcome,
} from './auth-enrollment-session-outcome.policy.js';

import {
  advanceCommittedEnrollmentContextRevision,
} from './auth-enrollment-context-commit.policy.js';

import {
  nextContextRevision,
} from './auth-operation-lifecycle.policy.js';

export interface CoordinatedSessionIdentity {
  readonly userId: string;
  readonly sessionId: string;
}

export interface CoordinatedSessionResult<
  T extends CoordinatedSessionIdentity,
> {
  readonly session: T;
  readonly contextRevision: bigint;
}

function unavailable(): ConflictException {
  return new ConflictException(
    'Authentication transaction unavailable',
  );
}

/**
 * Internal transaction orchestration.
 *
 * The caller must:
 * - own the enclosing database transaction;
 * - establish the operation fence in that transaction;
 * - independently verify authentication evidence;
 * - acquire all required user and workflow locks;
 * - ensure the context is eligible for session creation;
 * - prepare a trusted session persistence callback.
 *
 * The callback must perform database persistence only.
 * It must not open another transaction, issue cookies,
 * perform external calls, or publish credentials.
 *
 * Any error must escape the enclosing transaction
 * callback so that all mutations roll back.
 *
 * The returned result is provisional until the enclosing
 * database transaction has successfully committed.
 */
export async function completeLockedEnrollmentSessionCreation<
  T extends CoordinatedSessionIdentity,
>(
  tx: Prisma.TransactionClient,
  fence: LockedEnrollmentContinuationFence,
  persistSession: (
    tx: Prisma.TransactionClient,
  ) => Promise<T>,
): Promise<CoordinatedSessionResult<T>> {
  if (
    !fence ||
    fence.kind !== 'GOOGLE_ENROLLMENT' ||
    typeof persistSession !== 'function'
  ) {
    throw unavailable();
  }

  let expectedRevision: bigint;

  try {
    expectedRevision = nextContextRevision(
      fence.revision,
    );
  } catch {
    throw unavailable();
  }

  await revalidateEnrollmentContinuationBoundary(tx, fence);

  const session = await persistSession(tx);

  if (
    !session ||
    typeof session.userId !== 'string' ||
    session.userId !== fence.userId ||
    typeof session.sessionId !== 'string'
  ) {
    throw unavailable();
  }

  await recordEnrollmentSessionCreationOutcome(
    tx,
    fence,
    {
      userId: session.userId,
      sessionId: session.sessionId,
    },
  );

  const contextRevision =
    await advanceCommittedEnrollmentContextRevision(
      tx,
      fence,
    );

  if (contextRevision !== expectedRevision) {
    throw unavailable();
  }

  return Object.freeze({
    session,
    contextRevision,
  });
}
