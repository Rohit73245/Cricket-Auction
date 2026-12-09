import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  AUTH_INDIVIDUAL_RATE_LIMITS,
  AUTH_RATE_LIMIT_WINDOW,
} from './auth-rate-limit.policy.js';

const ACCOUNT_KEY_PREFIX = 'account:';

export const ACCOUNT_LOGIN_RATE_LIMIT = Object.freeze({
  failureLimit: AUTH_INDIVIDUAL_RATE_LIMITS.login.limit,
  failureWindowMs: AUTH_INDIVIDUAL_RATE_LIMITS.login.ttl,
  reservationTtlMs: AUTH_RATE_LIMIT_WINDOW.ONE_MINUTE_MS,
  cleanupIntervalMs: 300_000,
  cleanupMaximumBatchSize: 500,
  lockTimeoutMs: 3_000,
});

/**
 * Accepts only a permanent, resolved User UUID.
 * Never pass a raw login identifier to this function.
 */
export function createAccountLoginThrottleKey(
  userId: unknown,
): string {
  if (!isValidUserId(userId)) {
    throw new TypeError('Invalid account login rate-limit identity.');
  }

  return ACCOUNT_KEY_PREFIX + userId.toLowerCase();
}

/**
 * Only canonical lowercase account keys are accepted.
 * The reserved unknown-account namespace is not used.
 */
export function isAccountLoginThrottleKey(
  value: unknown,
): value is string {
  if (
    typeof value !== 'string' ||
    value.length !== ACCOUNT_KEY_PREFIX.length + 36 ||
    !value.startsWith(ACCOUNT_KEY_PREFIX)
  ) {
    return false;
  }

  const userId = value.slice(ACCOUNT_KEY_PREFIX.length);

  return (
    isValidUserId(userId) &&
    userId === userId.toLowerCase()
  );
}

function isValidCount(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

/**
 * Active reservations consume temporary capacity.
 * Counts must be obtained under the account limiter lock.
 */
export function hasAccountLoginCapacity(
  activeFailures: unknown,
  activeReservations: unknown,
): boolean {
  if (
    !isValidCount(activeFailures) ||
    !isValidCount(activeReservations)
  ) {
    throw new TypeError('Invalid account login rate-limit count.');
  }

  const limit = ACCOUNT_LOGIN_RATE_LIMIT.failureLimit;

  return (
    activeFailures < limit &&
    activeReservations < limit - activeFailures
  );
}

function requireTimestamp(value: unknown): number {
  if (!(value instanceof Date)) {
    throw new TypeError('Invalid account login rate-limit timestamp.');
  }

  const timestamp = Date.prototype.getTime.call(value);

  if (!Number.isSafeInteger(timestamp)) {
    throw new TypeError('Invalid account login rate-limit timestamp.');
  }

  return timestamp;
}

function addDuration(
  timestamp: unknown,
  durationMs: number,
): Date {
  const result = new Date(
    requireTimestamp(timestamp) + durationMs,
  );

  requireTimestamp(result);

  return result;
}

/**
 * Callers must supply authoritative database time.
 * These helpers never read the application clock.
 */
export function getLoginReservationExpiry(
  createdAt: unknown,
): Date {
  return addDuration(
    createdAt,
    ACCOUNT_LOGIN_RATE_LIMIT.reservationTtlMs,
  );
}

export function getLoginFailureExpiry(
  failedAt: unknown,
): Date {
  return addDuration(
    failedAt,
    ACCOUNT_LOGIN_RATE_LIMIT.failureWindowMs,
  );
}

/**
 * A reservation is valid from creation, inclusive,
 * until its expiry, exclusive.
 */
export function isLoginReservationActive(
  createdAt: unknown,
  expiresAt: unknown,
  now: unknown,
): boolean {
  const created = requireTimestamp(createdAt);
  const expires = requireTimestamp(expiresAt);
  const current = requireTimestamp(now);

  if (
    expires - created !==
    ACCOUNT_LOGIN_RATE_LIMIT.reservationTtlMs
  ) {
    throw new TypeError('Invalid account login reservation duration.');
  }

  return current >= created && current < expires;
}
