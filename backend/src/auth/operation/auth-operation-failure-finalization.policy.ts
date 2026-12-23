import {
  classifyOperationStatus,
  type OperationStatusEvidence,
} from './auth-operation-status.policy.js';

export interface FailureFinalizationEvidence
  extends OperationStatusEvidence {
  readonly processingDeadlineAt: Date | null;
  readonly hasLinkedMutation: boolean;
}

function validDate(value: unknown): value is Date {
  return value instanceof Date
    && Number.isFinite(value.getTime());
}

/**
 * Internal eligibility policy.
 *
 * Evidence must be obtained under the browser-context
 * and operation transaction locks.
 *
 * This function does not authenticate credentials,
 * acquire locks, mutate records, or authorize a
 * public request.
 */
export function canFinalizeEmailLoginFailure(
  e: FailureFinalizationEvidence,
): boolean {
  if (
    !e
    || e.kind !== 'EMAIL_LOGIN'
    || e.hasLinkedMutation !== false
    || typeof e.currentContextRevision !== 'bigint'
    || e.currentContextRevision < 1n
    || e.currentContextRevision !== e.expectedContextRevision
    || e.requestedContextRevision !== e.currentContextRevision
    || !validDate(e.credentialConfirmedAt)
    || classifyOperationStatus(e) !== 'PENDING'
  ) {
    return false;
  }

  if (e.status === 'PREPARED') {
    return e.processingDeadlineAt === null;
  }

  if (e.status !== 'PROCESSING') {
    return false;
  }

  const deadline = e.processingDeadlineAt;

  return validDate(deadline)
    && deadline > e.credentialConfirmedAt
    && deadline <= e.expiresAt
    && deadline <= e.now;
}
