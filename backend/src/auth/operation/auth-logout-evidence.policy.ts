import { hasLogoutOutcomeRevision } from './auth-logout-outcome.policy.js';

export interface LogoutEvidenceBinding {
  readonly operationId: string;
  readonly contextId: string;
  readonly userId: string;
  readonly sessionId: string;
  readonly originalRevision: bigint;
}

export interface LogoutCompletionEvidence extends LogoutEvidenceBinding {
  readonly kind: string;
  readonly status: string;
  readonly currentRevision: bigint;
  readonly sessionContextId: string;
  readonly sessionUserId: string;
  readonly sessionIsAuthoritative: boolean;
  readonly revokedAt: Date | null;
  readonly committedAt: Date | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function validId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function validDate(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

// Pure evidence validation only.
// The caller must independently authenticate credentials,
// retrieve authoritative database evidence, and enforce
// transaction and recovery boundaries.
export function matchesLogoutCompletionEvidence(
  expected: LogoutEvidenceBinding,
  evidence: LogoutCompletionEvidence,
  databaseNow: Date,
): boolean {
  if (!expected || !evidence || !validDate(databaseNow)) {
    return false;
  }

  const fields = ['operationId', 'contextId', 'userId', 'sessionId'] as const;

  for (const field of fields) {
    if (!validId(expected[field]) || evidence[field] !== expected[field]) {
      return false;
    }
  }

  if (
    evidence.originalRevision !== expected.originalRevision ||
    evidence.status !== 'LOGOUT_COMMITTED' ||
    !hasLogoutOutcomeRevision(
      evidence.kind,
      evidence.status,
      expected.originalRevision,
      evidence.currentRevision,
    ) ||
    evidence.sessionContextId !== expected.contextId ||
    evidence.sessionUserId !== expected.userId ||
    evidence.sessionIsAuthoritative !== false ||
    !validDate(evidence.revokedAt) ||
    !validDate(evidence.committedAt)
  ) {
    return false;
  }

  return (
    evidence.revokedAt.getTime() <= evidence.committedAt.getTime() &&
    evidence.committedAt.getTime() <= databaseNow.getTime()
  );
}
