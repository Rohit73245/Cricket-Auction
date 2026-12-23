const MAX_REVISION = 9223372036854775807n;

function revision(value: unknown): bigint | null {
  if (
    typeof value !== 'string' ||
    !/^[1-9][0-9]{0,18}$(?![\s\S])/.test(value)
  ) {
    return null;
  }

  const parsed = BigInt(value);

  return parsed <= MAX_REVISION ? parsed : null;
}

export function hasAuthoritativeStatusRevision(
  kind: unknown,
  outcome: unknown,
  persistedRevision: unknown,
  originalRevision: unknown,
  currentRevision: unknown,
): boolean {
  const persisted = revision(persistedRevision);
  const original = revision(originalRevision);
  const current = revision(currentRevision);

  if (
    persisted === null ||
    original === null ||
    current === null ||
    persisted < original ||
    current < persisted
  ) {
    return false;
  }

  const advance = current - original;
  const rotation =
    kind === 'SESSION_REFRESH' ||
    kind === 'SESSION_RESTORE';

  switch (outcome) {
    case 'PENDING':
      return isReconciliationKind(kind) && advance === 0n;
    case 'FAILED':
      return kind === 'EMAIL_LOGIN' && advance === 0n;
    case 'ACCOUNT_COMMITTED':
      return kind === 'GOOGLE_ENROLLMENT' && advance === 0n;
    case 'HANDED_OFF':
      return kind === 'GOOGLE_LOGIN' && advance === 0n;
    case 'SESSION_COMMITTED':
    case 'ACKNOWLEDGED':
      return isReconciliationKind(kind) &&
        kind !== 'GOOGLE_CHALLENGE' &&
        advance === 1n;
    case 'REPLAY_REVOKED':
      return rotation && advance === 1n;
    case 'RECOVERED':
      return isReconciliationKind(kind) &&
        kind !== 'GOOGLE_CHALLENGE' &&
        (advance === 2n || (rotation && advance === 1n));
    case 'SUPERSEDED':
      return isReconciliationKind(kind) && advance > 0n;
    default:
      return false;
  }
}

function isReconciliationKind(kind: unknown): boolean {
  return kind === 'EMAIL_LOGIN' ||
    kind === 'GOOGLE_CHALLENGE' ||
    kind === 'GOOGLE_LOGIN' ||
    kind === 'GOOGLE_ENROLLMENT' ||
    kind === 'SESSION_REFRESH' ||
    kind === 'SESSION_RESTORE';
}

/**
 * Validates authoritative revision evidence for recoverable
 * session-operation outcomes. This is not authorization.
 * The server must independently authenticate every mutation.
 */
export function hasAuthoritativeRecoveryRevision(
  kind: unknown,
  outcome: unknown,
  persistedRevision: unknown,
  originalRevision: unknown,
  currentRevision: unknown,
): boolean {
  const persisted = revision(persistedRevision);
  const original = revision(originalRevision);
  const current = revision(currentRevision);

  if (
    persisted === null ||
    original === null ||
    current === null ||
    current < persisted ||
    persisted < original
  ) {
    return false;
  }

  const rotation =
    kind === 'SESSION_REFRESH' ||
    kind === 'SESSION_RESTORE';

  const sessionOperation =
    rotation ||
    kind === 'EMAIL_LOGIN' ||
    kind === 'GOOGLE_LOGIN' ||
    kind === 'GOOGLE_ENROLLMENT';

  if (!sessionOperation) {
    return false;
  }

  const advance = current - original;
  const persistedAdvance = persisted - original;

  switch (outcome) {
    case 'ACCOUNT_COMMITTED':
      return kind === 'GOOGLE_ENROLLMENT' &&
        advance === 0n &&
        persistedAdvance === 0n;

    case 'SESSION_COMMITTED':
      return advance === 1n &&
        persistedAdvance <= 1n;

    case 'REPLAY_REVOKED':
      return rotation &&
        advance === 1n &&
        persistedAdvance <= 1n;

    case 'RECOVERED':
      return (
        advance === 2n ||
        (rotation && advance === 1n)
      ) && persistedAdvance <= 1n;

    default:
      return false;
  }
}
