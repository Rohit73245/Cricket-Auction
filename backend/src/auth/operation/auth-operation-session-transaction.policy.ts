import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  LockedOperationFence,
} from './auth-operation-fencing.policy.js';

import {
  revalidateMutationBoundary,
} from './auth-operation-mutation-boundary.policy.js';

import {
  recordSessionCreationOutcome,
} from './auth-operation-session-outcome.policy.js';

import {
  advanceCommittedContextRevision,
} from './auth-operation-context-commit.policy.js';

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
export async function completeLockedSessionCreation<
  T extends CoordinatedSessionIdentity,
>(
  tx: Prisma.TransactionClient,
  fence: LockedOperationFence,
  persistSession: (
    tx: Prisma.TransactionClient,
  ) => Promise<T>,
): Promise<CoordinatedSessionResult<T>> {
  if (
    !fence ||
    (
      fence.kind !== 'EMAIL_LOGIN' &&
      fence.kind !== 'GOOGLE_LOGIN'
    ) ||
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

  await revalidateMutationBoundary(tx, fence);

  const session = await persistSession(tx);

  if (
    !session ||
    typeof session.userId !== 'string' ||
    typeof session.sessionId !== 'string'
  ) {
    throw unavailable();
  }

  await recordSessionCreationOutcome(
    tx,
    fence,
    {
      userId: session.userId,
      sessionId: session.sessionId,
    },
  );

  const contextRevision =
    await advanceCommittedContextRevision(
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
