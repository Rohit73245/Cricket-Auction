export type AuthOperationLifecycleStatus =
  | 'PREPARED'
  | 'PROCESSING'
  | 'ACCOUNT_COMMITTED'
  | 'COMMITTED'
  | 'ACKNOWLEDGED'
  | 'FAILED'
  | 'CANCELLED'
  | 'RECOVERY_REQUIRED'
  | 'RECOVERED'
  | 'HANDED_OFF';

export type AuthOperationLifecycleKind =
  | 'EMAIL_LOGIN'
  | 'GOOGLE_CHALLENGE'
  | 'GOOGLE_LOGIN'
  | 'GOOGLE_ENROLLMENT'
  | 'SESSION_RESTORE'
  | 'SESSION_REFRESH'
  | 'SESSION_LOGOUT'
  | 'PASSWORD_RESET'
  | 'SESSION_RECOVERY';

export const OPERATION_STATUSES = Object.freeze([
  'PREPARED',
  'PROCESSING',
  'ACCOUNT_COMMITTED',
  'COMMITTED',
  'ACKNOWLEDGED',
  'FAILED',
  'CANCELLED',
  'RECOVERY_REQUIRED',
  'RECOVERED',
  'HANDED_OFF',
] as const);

export const OPERATION_KINDS = Object.freeze([
  'EMAIL_LOGIN',
  'GOOGLE_CHALLENGE',
  'GOOGLE_LOGIN',
  'GOOGLE_ENROLLMENT',
  'SESSION_RESTORE',
  'SESSION_REFRESH',
  'SESSION_LOGOUT',
  'PASSWORD_RESET',
  'SESSION_RECOVERY',
] as const);

const TERMINAL_STATUSES:
  readonly AuthOperationLifecycleStatus[] = [
    'ACKNOWLEDGED',
    'FAILED',
    'CANCELLED',
    'RECOVERED',
    'HANDED_OFF',
  ];

const UNRESOLVED_STATUSES:
  readonly AuthOperationLifecycleStatus[] = [
    'PREPARED',
    'PROCESSING',
    'ACCOUNT_COMMITTED',
    'COMMITTED',
    'RECOVERY_REQUIRED',
  ];

const MAX_DATABASE_REVISION =
  9223372036854775807n;

const TRANSITIONS: Readonly<
  Record<
    AuthOperationLifecycleStatus,
    readonly AuthOperationLifecycleStatus[]
  >
> = {
  PREPARED: [
    'PROCESSING',
    'CANCELLED',
    'FAILED',
    'RECOVERY_REQUIRED',
  ],
  PROCESSING: [
    'HANDED_OFF',
    'ACCOUNT_COMMITTED',
    'COMMITTED',
    'FAILED',
    'RECOVERY_REQUIRED',
  ],
  ACCOUNT_COMMITTED: [
    'COMMITTED',
    'RECOVERY_REQUIRED',
  ],
  COMMITTED: [
    'ACKNOWLEDGED',
    'RECOVERY_REQUIRED',
  ],
  ACKNOWLEDGED: [],
  FAILED: [],
  CANCELLED: [],
  RECOVERY_REQUIRED: [
    'RECOVERED',
  ],
  RECOVERED: [],
  HANDED_OFF: [],
};

export function isOperationStatus(
  value: unknown,
): value is AuthOperationLifecycleStatus {
  return OPERATION_STATUSES.some(
    (status) => status === value,
  );
}

export function isOperationKind(
  value: unknown,
): value is AuthOperationLifecycleKind {
  return OPERATION_KINDS.some(
    (kind) => kind === value,
  );
}

export function isTerminalOperation(
  status: unknown,
): boolean {
  return (
    isOperationStatus(status) &&
    TERMINAL_STATUSES.includes(status)
  );
}

export function isUnresolvedOperation(
  status: unknown,
): boolean {
  return (
    isOperationStatus(status) &&
    UNRESOLVED_STATUSES.includes(status)
  );
}

/**
 * Structural transition eligibility only.
 *
 * Does not establish credential ownership,
 * authorization, mutation outcome, or recovery.
 *
 * FAILED requires separately verified absence
 * of a committed mutation.
 *
 * RECOVERED requires authoritative resolution.
 */
export function isOperationTransitionAllowed(
  kind: unknown,
  from: unknown,
  to: unknown,
): boolean {
  if (
    !isOperationKind(kind) ||
    !isOperationStatus(from) ||
    !isOperationStatus(to)
  ) {
    return false;
  }

  if (
    (
      from === 'ACCOUNT_COMMITTED' ||
      to === 'ACCOUNT_COMMITTED'
    ) &&
    kind !== 'GOOGLE_ENROLLMENT'
  ) {
    return false;
  }

  if (
    to === 'HANDED_OFF' &&
    kind !== 'GOOGLE_LOGIN'
  ) {
    return false;
  }

  return TRANSITIONS[from].includes(to);
}

export function isValidContextRevision(
  value: unknown,
): value is bigint {
  return (
    typeof value === 'bigint' &&
    value >= 0n &&
    value <= MAX_DATABASE_REVISION
  );
}

export function matchesContextRevision(
  expected: unknown,
  actual: unknown,
): boolean {
  return (
    isValidContextRevision(expected) &&
    isValidContextRevision(actual) &&
    expected === actual
  );
}

export function nextContextRevision(
  revision: unknown,
): bigint {
  if (
    !isValidContextRevision(revision) ||
    revision === MAX_DATABASE_REVISION
  ) {
    throw new RangeError(
      'Invalid authentication context revision',
    );
  }

  return revision + 1n;
}

function validDate(
  value: unknown,
): value is Date {
  return (
    value instanceof Date &&
    Number.isFinite(value.getTime())
  );
}

export function isRecoveryCredentialWithinLifetime(
  createdAt: unknown,
  expiresAt: unknown,
  now: unknown,
): boolean {
  if (
    !validDate(createdAt) ||
    !validDate(expiresAt) ||
    !validDate(now)
  ) {
    return false;
  }

  const created = createdAt.getTime();
  const expires = expiresAt.getTime();
  const current = now.getTime();

  return (
    expires - created === 86400000 &&
    current >= created &&
    current < expires
  );
}
