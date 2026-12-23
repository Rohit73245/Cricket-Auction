export const ANONYMOUS_CONTEXT_TTL_MS =
  24 * 60 * 60 * 1000;

export const OPERATION_RECOVERY_TTL_MS =
  24 * 60 * 60 * 1000;

export type BrowserContextLifecycleStatus =
  | 'PREPARED'
  | 'ACTIVE'
  | 'SUPERSEDED'
  | 'EXPIRED'
  | 'REVOKED';

export interface BrowserContextLifecycleSnapshot {
  readonly status: BrowserContextLifecycleStatus;
  readonly revision: bigint;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

function validTimestamp(value: unknown): value is Date {
  return (
    value instanceof Date &&
    Number.isFinite(value.getTime())
  );
}

function fixedExpiry(
  createdAt: Date,
  durationMs: number,
): Date {
  if (!validTimestamp(createdAt)) {
    throw new TypeError('Invalid authentication timestamp');
  }

  const expiresAt = new Date(
    createdAt.getTime() + durationMs,
  );

  if (!validTimestamp(expiresAt)) {
    throw new TypeError('Invalid authentication expiry');
  }

  return expiresAt;
}

export function anonymousContextExpiry(
  createdAt: Date,
): Date {
  return fixedExpiry(
    createdAt,
    ANONYMOUS_CONTEXT_TTL_MS,
  );
}

export function operationRecoveryExpiry(
  createdAt: Date,
): Date {
  return fixedExpiry(
    createdAt,
    OPERATION_RECOVERY_TTL_MS,
  );
}

export function isContextWithinLifetime(
  context: BrowserContextLifecycleSnapshot,
  now: Date,
): boolean {
  if (
    !context ||
    !validTimestamp(context.createdAt) ||
    !validTimestamp(context.expiresAt) ||
    !validTimestamp(now) ||
    typeof context.revision !== 'bigint' ||
    context.revision < 0n
  ) {
    return false;
  }

  const created = context.createdAt.getTime();
  const expires = context.expiresAt.getTime();
  const current = now.getTime();

  return (
    expires > created &&
    current >= created &&
    current < expires
  );
}

export function isContextConfirmationEligible(
  context: BrowserContextLifecycleSnapshot,
  now: Date,
): boolean {
  return (
    isContextWithinLifetime(context, now) &&
    context.status === 'PREPARED'
  );
}

export function isContextActiveWithinLifetime(
  context: BrowserContextLifecycleSnapshot,
  now: Date,
): boolean {
  return (
    isContextWithinLifetime(context, now) &&
    context.status === 'ACTIVE'
  );
}
