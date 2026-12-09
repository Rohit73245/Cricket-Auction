import {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  isAccountLoginThrottleKey,
} from './account-login-rate-limit.policy.js';

import {
  configureSessionTransaction,
  SESSION_TRANSACTION_OPTIONS,
} from '../session/session-transaction.policy.js';

export const ACCOUNT_LOGIN_TRANSACTION_OPTIONS =
  SESSION_TRANSACTION_OPTIONS;

export const MAX_LOGIN_FAILURE_SEQUENCE =
  9_223_372_036_854_775_807n;

export type LockedLoginThrottle = Readonly<{
  key: string;
  sequence: bigint;
}>;

function requireThrottleKey(
  value: unknown,
): asserts value is string {
  if (!isAccountLoginThrottleKey(value)) {
    throw new TypeError(
      'Invalid account login throttle key.',
    );
  }
}

export function isValidLoginFailureSequence(
  value: unknown,
): value is bigint {
  return (
    typeof value === 'bigint' &&
    value >= 0n &&
    value <= MAX_LOGIN_FAILURE_SEQUENCE
  );
}

export function nextLoginFailureSequence(
  current: unknown,
): bigint {
  if (
    !isValidLoginFailureSequence(current) ||
    current === MAX_LOGIN_FAILURE_SEQUENCE
  ) {
    throw new TypeError(
      'Invalid account login failure sequence.',
    );
  }

  return current + 1n;
}

export async function configureAccountLoginTransaction(
  tx: Prisma.TransactionClient,
): Promise<void> {
  await configureSessionTransaction(tx);
}

/**
 * Read authoritative PostgreSQL wall-clock time.
 *
 * Call after acquiring the relevant account limiter lock.
 * Millisecond truncation matches TIMESTAMP(3) storage.
 * Epoch milliseconds avoid database timezone ambiguity.
 */
export async function readAccountLoginDatabaseTime(
  tx: Prisma.TransactionClient,
): Promise<Date> {
  const rows = await tx.$queryRaw<
    Array<{ epochMs: bigint }>
  >`
    SELECT
      floor(
        extract(epoch FROM clock_timestamp()) * 1000
      )::bigint AS "epochMs"
  `;

  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    typeof rows[0]?.epochMs !== 'bigint'
  ) {
    throw new Error(
      'Invalid account login database time.',
    );
  }

  const milliseconds = Number(rows[0].epochMs);

  if (
    !Number.isSafeInteger(milliseconds) ||
    milliseconds <= 0
  ) {
    throw new Error(
      'Invalid account login database time.',
    );
  }

  const result = new Date(milliseconds);

  if (result.getTime() !== milliseconds) {
    throw new Error(
      'Invalid account login database time.',
    );
  }

  return result;
}

/**
 * Create a stable limiter parent if one does not exist.
 *
 * The caller must first lock and verify the resolved User.
 * Never call this helper for an unknown login identifier.
 * Existing parents and their sequences are never reset.
 */
export async function ensureAccountLoginThrottle(
  tx: Prisma.TransactionClient,
  key: unknown,
): Promise<void> {
  requireThrottleKey(key);

  const inserted = await tx.$executeRaw`
    INSERT INTO "AuthLoginThrottle" (
      "key",
      "sequence",
      "createdAt",
      "updatedAt"
    )
    SELECT
      ${key},
      0::bigint,
      limiter_clock.value,
      limiter_clock.value
    FROM (
      SELECT date_trunc(
        'milliseconds',
        clock_timestamp() AT TIME ZONE 'UTC'
      ) AS value
    ) AS limiter_clock
    ON CONFLICT ("key") DO NOTHING
  `;

  if (inserted !== 0 && inserted !== 1) {
    throw new Error(
      'Invalid account login throttle creation result.',
    );
  }
}

/**
 * Lock an existing account limiter parent.
 *
 * All attempt mutations must coordinate through this lock.
 * When a User lock is also needed, acquire it first.
 * Never acquire a User lock after this limiter lock.
 */
export async function lockAccountLoginThrottle(
  tx: Prisma.TransactionClient,
  key: unknown,
): Promise<LockedLoginThrottle | null> {
  requireThrottleKey(key);

  const rows = await tx.$queryRaw<
    Array<{ key: string; sequence: bigint }>
  >`
    SELECT "key", "sequence"
    FROM "AuthLoginThrottle"
    WHERE "key" = ${key}
    FOR UPDATE
  `;

  if (!Array.isArray(rows)) {
    throw new Error(
      'Invalid account login throttle lock result.',
    );
  }

  if (rows.length === 0) {
    return null;
  }

  if (
    rows.length !== 1 ||
    rows[0]?.key !== key ||
    !isValidLoginFailureSequence(rows[0]?.sequence)
  ) {
    throw new Error(
      'Invalid account login throttle lock result.',
    );
  }

  return Object.freeze({
    key: rows[0].key,
    sequence: rows[0].sequence,
  });
}
