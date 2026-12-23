import { isRecoveryCredentialWithinLifetime } from './auth-operation-lifecycle.policy.js';

import { hasLogoutOutcomeRevision } from './auth-logout-outcome.policy.js';

export type LogoutStatusOutcome =
  'PENDING' | 'LOGOUT_COMMITTED' | 'UNAVAILABLE';

export interface LogoutStatusEvidence {
  readonly kind: unknown;
  readonly status: unknown;
  readonly expectedContextRevision: bigint;
  readonly currentContextRevision: bigint;
  readonly requestedContextRevision: bigint;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly credentialConfirmedAt: Date | null;
  readonly processingDeadlineAt: Date | null;
  readonly committedAt: Date | null;
  readonly accountCommittedAt: Date | null;
  readonly acknowledgedAt: Date | null;
  readonly resolvedAt: Date | null;
  readonly successorOperationId: string | null;
  readonly refreshOutcome: unknown;
  readonly userId: string | null;
  readonly sessionId: string | null;
  readonly now: Date;
}

function validDate(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

export function classifyLogoutStatus(
  e: LogoutStatusEvidence,
): LogoutStatusOutcome {
  if (
    !e ||
    e.kind !== 'SESSION_LOGOUT' ||
    !isRecoveryCredentialWithinLifetime(e.createdAt, e.expiresAt, e.now) ||
    e.requestedContextRevision !== e.expectedContextRevision ||
    !validDate(e.credentialConfirmedAt) ||
    e.credentialConfirmedAt < e.createdAt ||
    e.credentialConfirmedAt >= e.expiresAt ||
    e.credentialConfirmedAt > e.now ||
    e.accountCommittedAt !== null ||
    e.acknowledgedAt !== null ||
    e.resolvedAt !== null ||
    e.successorOperationId !== null ||
    e.refreshOutcome !== null
  ) {
    return 'UNAVAILABLE';
  }

  if (e.status === 'PREPARED') {
    return e.processingDeadlineAt === null &&
      e.committedAt === null &&
      e.userId === null &&
      e.sessionId === null &&
      hasLogoutOutcomeRevision(
        e.kind,
        'PENDING',
        e.expectedContextRevision,
        e.currentContextRevision,
      )
      ? 'PENDING'
      : 'UNAVAILABLE';
  }

  if (e.status !== 'COMMITTED') {
    return 'UNAVAILABLE';
  }

  if (
    !e.userId ||
    !e.sessionId ||
    !validDate(e.committedAt) ||
    !validDate(e.processingDeadlineAt) ||
    e.committedAt < e.credentialConfirmedAt ||
    e.committedAt >= e.expiresAt ||
    e.committedAt > e.now ||
    e.committedAt >= e.processingDeadlineAt ||
    e.processingDeadlineAt > e.expiresAt ||
    !hasLogoutOutcomeRevision(
      e.kind,
      'LOGOUT_COMMITTED',
      e.expectedContextRevision,
      e.currentContextRevision,
    )
  ) {
    return 'UNAVAILABLE';
  }

  return 'LOGOUT_COMMITTED';
}
