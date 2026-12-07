import { REFRESH_TOKEN_POLICY } from './refresh-token.policy.js';

export type ConsumedRefreshTokenClassification =
  | 'DUPLICATE'
  | 'REPLAY';

const MAX_DATE_TIMESTAMP_MS = 8_640_000_000_000_000;

function isValidTimestamp(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= MAX_DATE_TIMESTAMP_MS
  );
}

export function classifyConsumedRefreshToken(
  consumedAtMs: unknown,
  nowMs: unknown,
): ConsumedRefreshTokenClassification {
  if (
    !isValidTimestamp(consumedAtMs) ||
    !isValidTimestamp(nowMs)
  ) {
    throw new TypeError('Invalid refresh replay timestamp.');
  }

  const elapsedMs = nowMs - consumedAtMs;

  if (!Number.isSafeInteger(elapsedMs) || elapsedMs < 0) {
    throw new TypeError('Invalid refresh replay timestamp.');
  }

  return elapsedMs <=
    REFRESH_TOKEN_POLICY.concurrentRefreshToleranceMs
    ? 'DUPLICATE'
    : 'REPLAY';
}

export function isSessionExpiredAt(
  expiresAtMs: unknown,
  nowMs: unknown,
): boolean {
  if (
    !isValidTimestamp(expiresAtMs) ||
    !isValidTimestamp(nowMs)
  ) {
    throw new TypeError('Invalid session expiry timestamp.');
  }

  return nowMs >= expiresAtMs;
}
