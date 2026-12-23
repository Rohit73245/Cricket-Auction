import { isValidContextRevision } from './auth-operation-lifecycle.policy.js';

import { classifyOperationStatus } from './auth-operation-status.policy.js';

export const AUTH_OPERATION_RETENTION_PERIOD_MS = 30 * 24 * 60 * 60 * 1000;

const OPERATION_RECOVERY_LIFETIME_MS = 24 * 60 * 60 * 1000;

const CANCELLABLE_KINDS = Object.freeze([
  'EMAIL_LOGIN',
  'GOOGLE_CHALLENGE',
  'GOOGLE_LOGIN',
  'SESSION_REFRESH',
  'SESSION_RESTORE',
]);

export interface AuthOperationRetentionEvidence {
  readonly kind: unknown;
  readonly status: unknown;
  readonly refreshOutcome: unknown;
  readonly expectedContextRevision: unknown;
  readonly currentContextRevision: unknown;
  readonly createdAtMs: unknown;
  readonly expiresAtMs: unknown;
  readonly processingDeadlineAtMs: unknown;
  readonly credentialConfirmedAtMs: unknown;
  readonly accountCommittedAtMs: unknown;
  readonly committedAtMs: unknown;
  readonly acknowledgedAtMs: unknown;
  readonly resolvedAtMs: unknown;
  readonly successorOperationId: unknown;
  readonly userId: unknown;
  readonly sessionId: unknown;
  readonly hasProtectedReference: unknown;
}

function isValidEpochMillis(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number.isFinite(value);
}

function dateFromEpochMillis(value: unknown): Date | null {
  if (!isValidEpochMillis(value)) {
    return null;
  }

  const date = new Date(value);

  return Number.isFinite(date.getTime()) ? date : null;
}

function isCancellableKind(kind: unknown): boolean {
  return CANCELLABLE_KINDS.some((candidate) => candidate === kind);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isConsistentCancellation(
  evidence: AuthOperationRetentionEvidence,
  createdAt: Date,
  expiresAt: Date,
  terminalAt: Date,
  now: Date,
): boolean {
  return (
    evidence.status === 'CANCELLED' &&
    isCancellableKind(evidence.kind) &&
    evidence.credentialConfirmedAtMs === null &&
    evidence.processingDeadlineAtMs === null &&
    evidence.accountCommittedAtMs === null &&
    evidence.committedAtMs === null &&
    evidence.acknowledgedAtMs === null &&
    evidence.userId === null &&
    evidence.sessionId === null &&
    evidence.successorOperationId === null &&
    evidence.refreshOutcome === null &&
    isValidContextRevision(evidence.expectedContextRevision) &&
    isValidContextRevision(evidence.currentContextRevision) &&
    evidence.currentContextRevision >= evidence.expectedContextRevision &&
    terminalAt >= createdAt &&
    terminalAt < expiresAt &&
    terminalAt <= now
  );
}

export function isAuthOperationRetentionEligible(
  evidence: AuthOperationRetentionEvidence,
  databaseNowMs: unknown,
): boolean {
  // Valid successful outcomes have restrictive session/history references.
  if (
    !evidence ||
    !isValidEpochMillis(databaseNowMs) ||
    evidence.hasProtectedReference !== false ||
    (evidence.status !== 'FAILED' && evidence.status !== 'CANCELLED') ||
    evidence.processingDeadlineAtMs !== null ||
    evidence.successorOperationId !== null
  ) {
    return false;
  }

  const createdAt = dateFromEpochMillis(evidence.createdAtMs);
  const expiresAt = dateFromEpochMillis(evidence.expiresAtMs);
  const now = dateFromEpochMillis(databaseNowMs);

  if (
    !createdAt ||
    !expiresAt ||
    !now ||
    expiresAt.getTime() - createdAt.getTime() !==
      OPERATION_RECOVERY_LIFETIME_MS ||
    expiresAt > now
  ) {
    return false;
  }

  const terminalAt = dateFromEpochMillis(evidence.resolvedAtMs);

  if (
    !terminalAt ||
    terminalAt < createdAt ||
    terminalAt >= expiresAt ||
    terminalAt.getTime() > databaseNowMs - AUTH_OPERATION_RETENTION_PERIOD_MS
  ) {
    return false;
  }

  if (evidence.status === 'CANCELLED') {
    return isConsistentCancellation(
      evidence,
      createdAt,
      expiresAt,
      terminalAt,
      now,
    );
  }

  const credentialConfirmedAt = dateFromEpochMillis(
    evidence.credentialConfirmedAtMs,
  );
  const accountCommittedAt =
    evidence.accountCommittedAtMs === null
      ? null
      : dateFromEpochMillis(evidence.accountCommittedAtMs);
  const committedAt =
    evidence.committedAtMs === null
      ? null
      : dateFromEpochMillis(evidence.committedAtMs);
  const acknowledgedAt =
    evidence.acknowledgedAtMs === null
      ? null
      : dateFromEpochMillis(evidence.acknowledgedAtMs);
  const resolvedAt =
    evidence.resolvedAtMs === null
      ? null
      : dateFromEpochMillis(evidence.resolvedAtMs);

  if (
    !credentialConfirmedAt ||
    (evidence.accountCommittedAtMs !== null && !accountCommittedAt) ||
    (evidence.committedAtMs !== null && !committedAt) ||
    (evidence.acknowledgedAtMs !== null && !acknowledgedAt) ||
    (evidence.resolvedAtMs !== null && !resolvedAt) ||
    evidence.refreshOutcome === 'REFRESH_REPLAY_REVOKED' ||
    !isNullableString(evidence.successorOperationId) ||
    !isNullableString(evidence.userId) ||
    !isNullableString(evidence.sessionId)
  ) {
    return false;
  }

  // Validate persisted outcome structure at its last valid instant,
  // without treating the expired operation as recoverable now.
  const validationNow = dateFromEpochMillis(expiresAt.getTime() - 1);

  if (!validationNow) {
    return false;
  }

  const outcome = classifyOperationStatus({
    kind: evidence.kind,
    status: evidence.status,
    refreshOutcome: evidence.refreshOutcome,
    expectedContextRevision: evidence.expectedContextRevision,
    currentContextRevision: evidence.currentContextRevision,
    requestedContextRevision: evidence.expectedContextRevision,
    createdAt,
    expiresAt,
    credentialConfirmedAt,
    accountCommittedAt,
    committedAt,
    acknowledgedAt,
    resolvedAt,
    successorOperationId: evidence.successorOperationId,
    userId: evidence.userId,
    sessionId: evidence.sessionId,
    now: validationNow,
  });

  return outcome === 'FAILED' || outcome === 'SUPERSEDED';
}
