import {
  isRecoveryCredentialWithinLifetime,
  isValidContextRevision,
} from './auth-operation-lifecycle.policy.js';

export type ReconciledOperationStatus =
  | 'PENDING'
  | 'FAILED'
  | 'SESSION_COMMITTED'
  | 'ACCOUNT_COMMITTED'
  | 'REPLAY_REVOKED'
  | 'ACKNOWLEDGED'
  | 'RECOVERED'
  | 'HANDED_OFF'
  | 'SUPERSEDED'
  | 'UNAVAILABLE';

export interface OperationStatusEvidence {
  readonly kind: unknown;
  readonly status: unknown;
  readonly refreshOutcome: unknown;
  readonly expectedContextRevision: unknown;
  readonly currentContextRevision: unknown;
  readonly requestedContextRevision: unknown;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly credentialConfirmedAt: Date | null;
  readonly accountCommittedAt: Date | null;
  readonly committedAt: Date | null;
  readonly acknowledgedAt: Date | null;
  readonly resolvedAt: Date | null;
  readonly successorOperationId: string | null;
  readonly userId: string | null;
  readonly sessionId: string | null;
  readonly now: Date;
}

export function isReconciliationKind(
  kind: unknown,
): boolean {
  return kind === 'EMAIL_LOGIN'
    || kind === 'GOOGLE_CHALLENGE'
    || kind === 'GOOGLE_LOGIN'
    || kind === 'GOOGLE_ENROLLMENT'
    || kind === 'SESSION_REFRESH'
    || kind === 'SESSION_RESTORE';
}

export function hasAuthoritativeStatusRevisionTransition(
  kind: unknown,
  outcome: unknown,
  originalRevision: unknown,
  contextRevision: unknown,
): boolean {
  if (
    !isReconciliationKind(kind)
    || typeof originalRevision !== 'bigint'
    || typeof contextRevision !== 'bigint'
    || !isValidContextRevision(originalRevision)
    || !isValidContextRevision(contextRevision)
    || contextRevision < originalRevision
  ) {
    return false;
  }

  const advance = contextRevision - originalRevision;
  const rotation =
    kind === 'SESSION_REFRESH'
    || kind === 'SESSION_RESTORE';

  switch (outcome) {
    case 'PENDING':
      return advance === 0n;
    case 'FAILED':
      return kind === 'EMAIL_LOGIN' && advance === 0n;
    case 'ACCOUNT_COMMITTED':
      return kind === 'GOOGLE_ENROLLMENT' && advance === 0n;
    case 'HANDED_OFF':
      return kind === 'GOOGLE_LOGIN' && advance === 0n;
    case 'SESSION_COMMITTED':
    case 'ACKNOWLEDGED':
      return kind !== 'GOOGLE_CHALLENGE' && advance === 1n;
    case 'REPLAY_REVOKED':
      return rotation && advance === 1n;
    case 'RECOVERED':
      return kind !== 'GOOGLE_CHALLENGE' &&
        (advance === 2n || (rotation && advance === 1n));
    case 'SUPERSEDED':
      return advance > 0n;
    default:
      return false;
  }
}

function validDate(value: unknown): value is Date {
  return value instanceof Date
    && Number.isFinite(value.getTime());
}

export function classifyOperationStatus(
  e: OperationStatusEvidence,
): ReconciledOperationStatus {
  if (
    !e
    || !isReconciliationKind(e.kind)
    || !validDate(e.now)
    || !validDate(e.createdAt)
    || !validDate(e.expiresAt)
    || !isRecoveryCredentialWithinLifetime(
      e.createdAt, e.expiresAt, e.now,
    )
    || !isValidContextRevision(e.expectedContextRevision)
    || !isValidContextRevision(e.currentContextRevision)
    || !isValidContextRevision(e.requestedContextRevision)
    || typeof e.expectedContextRevision !== 'bigint'
    || typeof e.currentContextRevision !== 'bigint'
    || typeof e.requestedContextRevision !== 'bigint'
  ) {
    return 'UNAVAILABLE';
  }

  const initial = e.expectedContextRevision;
  const current = e.currentContextRevision;
  const requested = e.requestedContextRevision;

  if (
    requested > current
    || requested < initial
    || current < initial
  ) {
    return 'UNAVAILABLE';
  }

  const validTimestamp = (value: unknown): value is Date =>
    validDate(value)
    && value >= e.createdAt
    && value < e.expiresAt
    && value <= e.now;

  if (
    e.credentialConfirmedAt !== null
    && !validTimestamp(e.credentialConfirmedAt)
  ) {
    return 'UNAVAILABLE';
  }

  if (
    e.status === 'PREPARED'
    || e.status === 'PROCESSING'
  ) {
    if (
      e.userId !== null
      || e.sessionId !== null
      || e.committedAt !== null
      || e.accountCommittedAt !== null
      || e.acknowledgedAt !== null
      || e.resolvedAt !== null
      || e.successorOperationId !== null
      || e.refreshOutcome !== null
      || (
        e.status === 'PROCESSING'
        && e.credentialConfirmedAt === null
      )
    ) {
      return 'UNAVAILABLE';
    }

    return current === initial
      ? 'PENDING'
      : 'SUPERSEDED';
  }

  if (!validTimestamp(e.credentialConfirmedAt)) {
    return 'UNAVAILABLE';
  }

  const confirmedAt = e.credentialConfirmedAt;

  // A failed email login must not contain evidence
  // of a committed authentication mutation.
  if (e.status === 'FAILED') {
    if (
      e.kind !== 'EMAIL_LOGIN'
      || !validTimestamp(e.resolvedAt)
      || e.resolvedAt < confirmedAt
      || e.userId !== null
      || e.sessionId !== null
      || e.accountCommittedAt !== null
      || e.committedAt !== null
      || e.acknowledgedAt !== null
      || e.successorOperationId !== null
      || e.refreshOutcome !== null
    ) {
      return 'UNAVAILABLE';
    }

    return current === initial
      ? 'FAILED'
      : 'SUPERSEDED';
  }

  if (e.status === 'HANDED_OFF') {
    if (
      e.kind !== 'GOOGLE_LOGIN'
      || !e.successorOperationId
      || !validTimestamp(e.resolvedAt)
      || e.resolvedAt < confirmedAt
      || e.userId !== null
      || e.sessionId !== null
      || e.accountCommittedAt !== null
      || e.committedAt !== null
      || e.acknowledgedAt !== null
      || e.refreshOutcome !== null
    ) {
      return 'UNAVAILABLE';
    }

    return current === initial
      ? 'HANDED_OFF'
      : 'SUPERSEDED';
  }

  if (e.successorOperationId !== null) {
    return 'UNAVAILABLE';
  }

  if (e.status === 'ACCOUNT_COMMITTED') {
    if (
      e.kind !== 'GOOGLE_ENROLLMENT'
      || !e.userId
      || e.sessionId !== null
      || !validTimestamp(e.accountCommittedAt)
      || e.accountCommittedAt < confirmedAt
      || e.committedAt !== null
      || e.acknowledgedAt !== null
      || e.resolvedAt !== null
      || e.refreshOutcome !== null
    ) {
      return 'UNAVAILABLE';
    }

    return current === initial
      ? 'ACCOUNT_COMMITTED'
      : 'SUPERSEDED';
  }

  if (
    e.status !== 'COMMITTED'
    && e.status !== 'ACKNOWLEDGED'
    && e.status !== 'RECOVERY_REQUIRED'
    && e.status !== 'RECOVERED'
  ) {
    return 'UNAVAILABLE';
  }

  // Challenge issuance has a separate acknowledgement
  // contract and must never be classified as a session.
  if (e.kind === 'GOOGLE_CHALLENGE') {
    return 'UNAVAILABLE';
  }

  if (
    !e.userId
    || !e.sessionId
    || !validTimestamp(e.committedAt)
    || e.committedAt < confirmedAt
  ) {
    return 'UNAVAILABLE';
  }

  if (e.kind === 'GOOGLE_ENROLLMENT') {
    if (
      !validTimestamp(e.accountCommittedAt)
      || e.accountCommittedAt < confirmedAt
      || e.accountCommittedAt > e.committedAt
    ) {
      return 'UNAVAILABLE';
    }
  } else if (e.accountCommittedAt !== null) {
    return 'UNAVAILABLE';
  }

  const refreshKind =
    e.kind === 'SESSION_REFRESH'
    || e.kind === 'SESSION_RESTORE';

  const replay =
    e.refreshOutcome === 'REFRESH_REPLAY_REVOKED';

  if (
    refreshKind
      ? (
        e.refreshOutcome !== 'REFRESH_ROTATED'
        && !replay
      )
      : e.refreshOutcome !== null
  ) {
    return 'UNAVAILABLE';
  }

  const committedRevision = initial + 1n;

  if (e.status === 'RECOVERED') {
    if (
      !validTimestamp(e.resolvedAt)
      || e.resolvedAt < e.committedAt
      || e.acknowledgedAt !== null
    ) {
      return 'UNAVAILABLE';
    }

    const recoveredRevision =
      committedRevision + (replay ? 0n : 1n);

    return current === recoveredRevision
      ? 'RECOVERED'
      : current > recoveredRevision
        ? 'SUPERSEDED'
        : 'UNAVAILABLE';
  }

  if (e.resolvedAt !== null) {
    return 'UNAVAILABLE';
  }

  if (e.status === 'ACKNOWLEDGED') {
    if (
      !validTimestamp(e.acknowledgedAt)
      || e.acknowledgedAt < e.committedAt
    ) {
      return 'UNAVAILABLE';
    }
  } else if (e.acknowledgedAt !== null) {
    return 'UNAVAILABLE';
  }

  if (current !== committedRevision) {
    return current > committedRevision
      ? 'SUPERSEDED'
      : 'UNAVAILABLE';
  }

  if (e.status === 'ACKNOWLEDGED') {
    return 'ACKNOWLEDGED';
  }

  return replay
    ? 'REPLAY_REVOKED'
    : 'SESSION_COMMITTED';
}
