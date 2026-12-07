export const SESSION_EXPIRY_POLICY = Object.freeze({
  minimumTtlSeconds: 3600,
  defaultTtlSeconds: 2592000,
  maximumTtlSeconds: 2592000,
  millisecondsPerSecond: 1000,
} as const);

/**
 * Calculate a fixed session expiry from a trusted
 * server-side creation timestamp.
 *
 * Never use this function to extend an existing session.
 *
 * Numeric timestamps are Unix epoch milliseconds.
 */
export function calculateSessionExpiry(
  createdAtMs: unknown,
  ttlSeconds: unknown,
): Date {
  if (
    typeof createdAtMs !== 'number'
    || !Number.isSafeInteger(createdAtMs)
    || createdAtMs <= 0
  ) {
    throw new TypeError(
      'Invalid session creation timestamp.',
    );
  }

  if (
    typeof ttlSeconds !== 'number'
    || !Number.isSafeInteger(ttlSeconds)
    || ttlSeconds < SESSION_EXPIRY_POLICY.minimumTtlSeconds
    || ttlSeconds > SESSION_EXPIRY_POLICY.maximumTtlSeconds
  ) {
    throw new TypeError(
      'Invalid session lifetime.',
    );
  }

  const expiresAtMs =
    createdAtMs
    + ttlSeconds
      * SESSION_EXPIRY_POLICY.millisecondsPerSecond;

  if (
    !Number.isSafeInteger(expiresAtMs)
    || expiresAtMs <= createdAtMs
  ) {
    throw new TypeError(
      'Invalid session expiry timestamp.',
    );
  }

  const expiresAt = new Date(expiresAtMs);

  if (!Number.isFinite(expiresAt.getTime())) {
    throw new TypeError(
      'Invalid session expiry timestamp.',
    );
  }

  return expiresAt;
}
