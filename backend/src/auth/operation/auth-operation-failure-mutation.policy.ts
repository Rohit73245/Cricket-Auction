import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  ConflictException,
} from '@nestjs/common';

import {
  canFinalizeEmailLoginFailure,
  type FailureFinalizationEvidence,
} from './auth-operation-failure-finalization.policy.js';

export interface LockedFailureEvidence
  extends FailureFinalizationEvidence {
  readonly operationId: string;
  readonly contextId: string;
}

function unavailable(): ConflictException {
  return new ConflictException(
    'Authentication operation unavailable.',
  );
}

function validId(value: unknown): value is string {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
}

/**
 * Internal mutation helper.
 *
 * The caller must authenticate the recovery proof,
 * configure the transaction, acquire context and
 * operation locks in that order, and obtain fresh
 * evidence from the locked records.
 *
 * Never expose this helper directly to HTTP callers.
 */
export async function finalizeLockedEmailLoginFailure(
  tx: Prisma.TransactionClient,
  evidence: LockedFailureEvidence,
): Promise<void> {
  if (
    !evidence
    || !validId(evidence.operationId)
    || !validId(evidence.contextId)
    || !canFinalizeEmailLoginFailure(evidence)
    || typeof evidence.currentContextRevision !== 'bigint'
  ) {
    throw unavailable();
  }

  const clocks = await tx.$queryRaw<
    Array<{ now: Date }>
  >`
    SELECT date_trunc(
      'milliseconds',
      clock_timestamp() AT TIME ZONE 'UTC'
    ) AS now
  `;

  const now = clocks[0]?.now;

  if (
    clocks.length !== 1
    || !(now instanceof Date)
    || !Number.isFinite(now.getTime())
    || now < evidence.now
    || !canFinalizeEmailLoginFailure({
      ...evidence,
      now,
    })
  ) {
    throw unavailable();
  }

  const updated = await tx.authOperation.updateMany({
    where: {
      id: evidence.operationId,
      contextId: evidence.contextId,
      kind: 'EMAIL_LOGIN',
      status: evidence.status === 'PREPARED'
        ? 'PREPARED'
        : 'PROCESSING',
      expectedContextRevision:
        evidence.currentContextRevision,
      credentialConfirmedAt:
        evidence.credentialConfirmedAt,
      processingDeadlineAt:
        evidence.processingDeadlineAt,
      createdAt: evidence.createdAt,
      expiresAt: {
        equals: evidence.expiresAt,
        gt: now,
      },
      userId: null,
      sessionId: null,
      accountCommittedAt: null,
      committedAt: null,
      acknowledgedAt: null,
      resolvedAt: null,
      successorOperationId: null,
      refreshOutcome: null,
      createdSession: { is: null },
      rotatedRefreshHistory: { is: null },
      googleChallenge: { is: null },
      consumedGoogleChallenge: { is: null },
      googleEnrollment: { is: null },
      predecessorOperation: { is: null },
      context: {
        is: {
          id: evidence.contextId,
          status: 'ACTIVE',
          revision: evidence.currentContextRevision,
          expiresAt: { gt: now },
        },
      },
    },
    data: {
      status: 'FAILED',
      resolvedAt: now,
      processingDeadlineAt: null,
      updatedAt: now,
    },
  });

  if (updated.count !== 1) {
    throw unavailable();
  }
}
