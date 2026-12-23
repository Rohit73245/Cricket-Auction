import {
  isRecoveryCredentialWithinLifetime,
  isValidContextRevision,
  nextContextRevision,
} from './auth-operation-lifecycle.policy.js';

import {
  classifyRefreshRecoveryOutcome,
} from './auth-refresh-recovery-outcome.policy.js';

export type SessionAcknowledgementDisposition =
  | 'SESSION'
  | 'REVOKED'
  | 'UNAVAILABLE';

export interface SessionAcknowledgementSnapshot {
  readonly kind: unknown;
  readonly status: unknown;
  readonly refreshOutcome: unknown;
  readonly expectedContextRevision: unknown;
  readonly currentContextRevision: unknown;
  readonly createdAt: unknown;
  readonly expiresAt: unknown;
  readonly credentialConfirmedAt: unknown;
  readonly committedAt: unknown;
  readonly acknowledgedAt: unknown;
  readonly now: unknown;
}

function validDate(value: unknown): value is Date {
  return value instanceof Date &&
    Number.isFinite(value.getTime());
}

/**
 * Structural eligibility only.
 *
 * Never establishes credential ownership or authorizes
 * acknowledgement independently of locked context,
 * operation and session evidence.
 */
export function classifySessionAcknowledgement(
  snapshot: SessionAcknowledgementSnapshot,
): SessionAcknowledgementDisposition {
  if (
    !snapshot ||
    !isValidContextRevision(snapshot.expectedContextRevision) ||
    !isValidContextRevision(snapshot.currentContextRevision) ||
    !isRecoveryCredentialWithinLifetime(
      snapshot.createdAt,
      snapshot.expiresAt,
      snapshot.now,
    ) ||
    !validDate(snapshot.createdAt) ||
    !validDate(snapshot.expiresAt) ||
    !validDate(snapshot.now) ||
    !validDate(snapshot.credentialConfirmedAt) ||
    !validDate(snapshot.committedAt)
  ) {
    return 'UNAVAILABLE';
  }

  try {
    if (
      nextContextRevision(snapshot.expectedContextRevision) !==
        snapshot.currentContextRevision
    ) {
      return 'UNAVAILABLE';
    }
  } catch {
    return 'UNAVAILABLE';
  }

  if (
    snapshot.credentialConfirmedAt < snapshot.createdAt ||
    snapshot.committedAt < snapshot.credentialConfirmedAt ||
    snapshot.committedAt >= snapshot.expiresAt ||
    snapshot.committedAt > snapshot.now
  ) {
    return 'UNAVAILABLE';
  }

  if (snapshot.status === 'COMMITTED') {
    if (snapshot.acknowledgedAt !== null) {
      return 'UNAVAILABLE';
    }
  } else if (snapshot.status === 'ACKNOWLEDGED') {
    if (
      !validDate(snapshot.acknowledgedAt) ||
      snapshot.acknowledgedAt < snapshot.committedAt ||
      snapshot.acknowledgedAt >= snapshot.expiresAt ||
      snapshot.acknowledgedAt > snapshot.now
    ) {
      return 'UNAVAILABLE';
    }
  } else {
    return 'UNAVAILABLE';
  }

  if (
    snapshot.kind === 'EMAIL_LOGIN' ||
    snapshot.kind === 'GOOGLE_LOGIN' ||
    snapshot.kind === 'GOOGLE_ENROLLMENT'
  ) {
    return snapshot.refreshOutcome === null
      ? 'SESSION'
      : 'UNAVAILABLE';
  }

  const disposition = classifyRefreshRecoveryOutcome(
    snapshot.kind,
    snapshot.status,
    snapshot.refreshOutcome,
  );

  if (disposition === 'ROTATED') {
    return 'SESSION';
  }

  if (disposition === 'REVOKED') {
    return 'REVOKED';
  }

  return 'UNAVAILABLE';
}
