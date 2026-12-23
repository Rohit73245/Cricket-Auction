import {
  isRecoveryCredentialWithinLifetime,
  isValidContextRevision,
  nextContextRevision,
} from './auth-operation-lifecycle.policy.js';

import {
  classifySessionAcknowledgement,
  type SessionAcknowledgementSnapshot,
} from './auth-session-acknowledgement.policy.js';

export type LostResponseRecoveryDisposition =
  | 'REVOKE_SESSION'
  | 'CONFIRM_REVOCATION'
  | 'CONTINUE_ENROLLMENT'
  | 'ALREADY_RECOVERED'
  | 'UNAVAILABLE';

export interface LostResponseRecoverySnapshot
  extends SessionAcknowledgementSnapshot {
  readonly accountCommittedAt: unknown;
  readonly resolvedAt: unknown;
  readonly userId: unknown;
  readonly sessionId: unknown;
  readonly successorOperationId: unknown;
}

function validDate(value: unknown): value is Date {
  return value instanceof Date &&
    Number.isFinite(value.getTime());
}

function validUuid(value: unknown): value is string {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
}

/**
 * Structural recovery classification only.
 *
 * Does not establish credential ownership, authorize
 * session revocation or permit credential issuance.
 *
 * Callers must independently verify locked context,
 * operation, account and session evidence.
 */
export function classifyLostResponseRecovery(
  snapshot: LostResponseRecoverySnapshot,
): LostResponseRecoveryDisposition {
  if (
    !snapshot ||
    !isValidContextRevision(
      snapshot.expectedContextRevision,
    ) ||
    !isValidContextRevision(
      snapshot.currentContextRevision,
    ) ||
    !isRecoveryCredentialWithinLifetime(
      snapshot.createdAt,
      snapshot.expiresAt,
      snapshot.now,
    ) ||
    !validDate(snapshot.createdAt) ||
    !validDate(snapshot.expiresAt) ||
    !validDate(snapshot.now) ||
    !validDate(snapshot.credentialConfirmedAt) ||
    snapshot.credentialConfirmedAt <
      snapshot.createdAt ||
    snapshot.credentialConfirmedAt >
      snapshot.now ||
    snapshot.credentialConfirmedAt >=
      snapshot.expiresAt ||
    snapshot.successorOperationId !== null ||
    !validUuid(snapshot.userId)
  ) {
    return 'UNAVAILABLE';
  }

  const kind = snapshot.kind;

  if (
    kind !== 'EMAIL_LOGIN' &&
    kind !== 'GOOGLE_LOGIN' &&
    kind !== 'GOOGLE_ENROLLMENT' &&
    kind !== 'SESSION_REFRESH' &&
    kind !== 'SESSION_RESTORE'
  ) {
    return 'UNAVAILABLE';
  }

  if (kind === 'GOOGLE_ENROLLMENT') {
    if (
      !validDate(snapshot.accountCommittedAt) ||
      snapshot.accountCommittedAt <
        snapshot.credentialConfirmedAt ||
      snapshot.accountCommittedAt >
        snapshot.now ||
      snapshot.accountCommittedAt >=
        snapshot.expiresAt
    ) {
      return 'UNAVAILABLE';
    }
  } else if (snapshot.accountCommittedAt !== null) {
    return 'UNAVAILABLE';
  }

  if (snapshot.status === 'ACCOUNT_COMMITTED') {
    return (
      kind === 'GOOGLE_ENROLLMENT' &&
      snapshot.expectedContextRevision ===
        snapshot.currentContextRevision &&
      snapshot.sessionId === null &&
      snapshot.committedAt === null &&
      snapshot.acknowledgedAt === null &&
      snapshot.resolvedAt === null &&
      snapshot.refreshOutcome === null
    )
      ? 'CONTINUE_ENROLLMENT'
      : 'UNAVAILABLE';
  }

  if (
    !validUuid(snapshot.sessionId) ||
    !validDate(snapshot.committedAt) ||
    snapshot.committedAt <
      snapshot.credentialConfirmedAt ||
    snapshot.committedAt >=
      snapshot.expiresAt ||
    snapshot.committedAt > snapshot.now ||
    (
      validDate(snapshot.accountCommittedAt) &&
      snapshot.committedAt <
        snapshot.accountCommittedAt
    )
  ) {
    return 'UNAVAILABLE';
  }

  // Already acknowledged credentials are not eligible
  // for destructive lost-response recovery.
  if (snapshot.acknowledgedAt !== null) {
    return 'UNAVAILABLE';
  }

  if (snapshot.status === 'RECOVERED') {
    if (
      !validDate(snapshot.resolvedAt) ||
      snapshot.resolvedAt < snapshot.committedAt ||
      snapshot.resolvedAt >= snapshot.expiresAt ||
      snapshot.resolvedAt > snapshot.now
    ) {
      return 'UNAVAILABLE';
    }

    try {
      const committedRevision = nextContextRevision(
        snapshot.expectedContextRevision,
      );

      const committedOutcome =
        classifySessionAcknowledgement({
          ...snapshot,
          status: 'COMMITTED',
          currentContextRevision: committedRevision,
        });

      if (committedOutcome === 'UNAVAILABLE') {
        return 'UNAVAILABLE';
      }

      const recoveredRevision =
        committedOutcome === 'REVOKED'
          ? committedRevision
          : nextContextRevision(committedRevision);

      return recoveredRevision ===
        snapshot.currentContextRevision
        ? 'ALREADY_RECOVERED'
        : 'UNAVAILABLE';
    } catch {
      return 'UNAVAILABLE';
    }
  }

  if (
    snapshot.status !== 'COMMITTED' ||
    snapshot.resolvedAt !== null
  ) {
    return 'UNAVAILABLE';
  }

  const outcome =
    classifySessionAcknowledgement(snapshot);

  if (outcome === 'SESSION') {
    return 'REVOKE_SESSION';
  }

  if (outcome === 'REVOKED') {
    return 'CONFIRM_REVOCATION';
  }

  return 'UNAVAILABLE';
}
