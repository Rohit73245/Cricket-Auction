import {
  isRecoveryCredentialWithinLifetime,
  matchesContextRevision,
} from './auth-operation-lifecycle.policy.js';

export interface OperationAbandonmentSnapshot {
  readonly kind: string;
  readonly status: string;
  readonly expectedContextRevision: bigint | null;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly credentialConfirmedAt: Date | null;
  readonly processingDeadlineAt: Date | null;
  readonly accountCommittedAt: Date | null;
  readonly committedAt: Date | null;
  readonly acknowledgedAt: Date | null;
  readonly resolvedAt: Date | null;
  readonly userId: string | null;
  readonly sessionId: string | null;
  readonly successorOperationId: string | null;
  readonly refreshOutcome: string | null;
  readonly hasLinkedMutation: boolean;
}

const ELIGIBLE_KINDS = Object.freeze([
  'EMAIL_LOGIN',
  'GOOGLE_CHALLENGE',
  'GOOGLE_LOGIN',
  'SESSION_REFRESH',
  'SESSION_RESTORE',
  'SESSION_LOGOUT',
]);

export function canAbandonUnconfirmedOperation(
  operation: OperationAbandonmentSnapshot,
  contextRevision: bigint,
  now: Date,
): boolean {
  return (
    ELIGIBLE_KINDS.includes(operation.kind) &&
    operation.status === 'PREPARED' &&
    contextRevision >= 1n &&
    matchesContextRevision(
      operation.expectedContextRevision,
      contextRevision,
    ) &&
    isRecoveryCredentialWithinLifetime(
      operation.createdAt,
      operation.expiresAt,
      now,
    ) &&
    operation.credentialConfirmedAt === null &&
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
