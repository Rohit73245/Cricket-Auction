import {
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  GOOGLE_CHALLENGE_SECRET_POLICY,
} from './google-challenge-secret.service.js';

export type GoogleChallengeTiming = Readonly<{
  remainingMs: number;
  observedAtMs: number;
}>;

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Google authentication is temporarily unavailable.',
  );
}

const MAXIMUM_MS =
  GOOGLE_CHALLENGE_SECRET_POLICY.ttlSeconds * 1000;

function validMonotonicTime(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER
  );
}

/**
 * The monotonic observation must be captured immediately
 * before requesting the authoritative database time.
 *
 * This conservatively includes database response latency.
 * Timing metadata is internal and must never be serialized
 * into the public authentication response.
 */
export function createGoogleChallengeTiming(
  expiresAtMs: unknown,
  databaseNowMs: unknown,
  observedAtMs: unknown,
): GoogleChallengeTiming {
  if (
    typeof expiresAtMs !== 'number' ||
    typeof databaseNowMs !== 'number' ||
    !Number.isSafeInteger(expiresAtMs) ||
    !Number.isSafeInteger(databaseNowMs) ||
    databaseNowMs <= 0 ||
    !validMonotonicTime(observedAtMs)
  ) {
    throw unavailable();
  }

  const remainingMs = expiresAtMs - databaseNowMs;

  if (
    remainingMs <= 0 ||
    remainingMs > MAXIMUM_MS
  ) {
    throw unavailable();
  }

  return Object.freeze({
    remainingMs,
    observedAtMs,
  });
}

/**
 * Calculate a conservative whole-second cookie lifetime.
 * No application wall-clock timestamp is consulted.
 */
export function googleChallengeCookieMaxAge(
  timing: GoogleChallengeTiming,
  nowMs: number = performance.now(),
): number {
  if (
    !timing ||
    !Number.isSafeInteger(timing.remainingMs) ||
    timing.remainingMs <= 0 ||
    timing.remainingMs > MAXIMUM_MS ||
    !validMonotonicTime(timing.observedAtMs) ||
    !validMonotonicTime(nowMs) ||
    nowMs < timing.observedAtMs
  ) {
    throw unavailable();
  }

  const elapsedMs = nowMs - timing.observedAtMs;

  const maxAge = Math.floor(
    (timing.remainingMs - elapsedMs) / 1000,
  ) * 1000;

  if (!Number.isFinite(maxAge) || maxAge <= 0) {
    throw unavailable();
  }

  return maxAge;
}
