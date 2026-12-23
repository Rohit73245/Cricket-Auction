import type {
  OperationAbandonmentSnapshot,
} from './auth-operation-abandonment.policy.js';

function timestamp(value: unknown): number | null {
  if (!(value instanceof Date)) return null;
  const result = value.getTime();
  return Number.isFinite(result) ? result : null;
}

/**
 * Preliminary eligibility only.
 *
 * This policy does not authorize a request, validate
 * credentials, acquire locks or mutate database records.
 *
 * The transaction must independently verify context,
 * preparation, retained refresh proof, revoked session,
 * unresolved-operation isolation and exact revisions.
 */
export function isExpiredLogoutResolutionCandidate(
  operation: OperationAbandonmentSnapshot,
  contextRevision: bigint,
  now: Date,
): boolean {
  const current = timestamp(now);
  const created = timestamp(operation.createdAt);
  const expires = timestamp(operation.expiresAt);
  const confirmed = timestamp(operation.credentialConfirmedAt);

  return (
    operation.kind === 'SESSION_LOGOUT' &&
    operation.status === 'PREPARED' &&
    typeof contextRevision === 'bigint' &&
    contextRevision >= 1n &&
    contextRevision < 9223372036854775807n &&
    operation.expectedContextRevision === contextRevision &&
    current !== null &&
    created !== null &&
    expires !== null &&
    confirmed !== null &&
    created < expires &&
    confirmed >= created &&
    confirmed < expires &&
    current >= expires &&
    operation.processingDeadlineAt === null &&
    operation.accountCommittedAt === null &&
    operation.committedAt === null &&
    operation.acknowledgedAt === null &&
    operation.resolvedAt === null &&
    operation.userId === null &&
    operation.sessionId === null &&
    operation.successorOperationId === null &&
    operation.refreshOutcome === null &&
    operation.hasLinkedMutation === false
  );
}
