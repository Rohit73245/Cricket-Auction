import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

export type AccountSessionRevocationOutcome = Readonly<{
  kind: 'ACCOUNT_SESSIONS_REVOKED';
  revokedCount: number;
}>;

const MAX_DATE_TIMESTAMP_MS =
  8_640_000_000_000_000;

function revocationFailure(): Error {
  return new Error('Account session revocation failed.');
}

function isValidTimestamp(
  value: unknown,
): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= MAX_DATE_TIMESTAMP_MS
  );
}

/**
 * Internal transaction-compatible revocation helper.
 *
 * Preconditions:
 * - The caller owns the enclosing transaction.
 * - The transaction has been configured.
 * - The caller already holds the matching User row lock.
 *
 * All session creation and mutation workflows must
 * respect the established User-first locking policy.
 *
 * Revoke all currently nonrevoked sessions belonging
 * to this account, including expired sessions.
 *
 * Preserve previously revoked sessions, credential
 * hashes, fixed expiration and refresh-token history.
 *
 * This helper does not acquire another User lock,
 * start a nested transaction or commit independently.
 *
 * The returned outcome is provisional until the
 * enclosing transaction commits successfully.
 */
export async function revokeAccountSessionsLocked(
  tx: Prisma.TransactionClient,
  userId: unknown,
): Promise<AccountSessionRevocationOutcome> {
  if (!isValidUserId(userId)) {
    throw revocationFailure();
  }

  const normalizedUserId = userId.toLowerCase();

  // The caller must have acquired the User lock
  // before invoking this helper.
  const nowMs = Date.now();

  if (!isValidTimestamp(nowMs)) {
    throw revocationFailure();
  }

  const revokedAt = new Date(nowMs);

  const result = await tx.authSession.updateMany({
    where: {
      userId: normalizedUserId,
      revokedAt: null,
    },
    data: {
      revokedAt,
      updatedAt: revokedAt,
    },
  });

  if (
    !result ||
    !Number.isSafeInteger(result.count) ||
    result.count < 0
  ) {
    throw revocationFailure();
  }

  return Object.freeze({
    kind: 'ACCOUNT_SESSIONS_REVOKED',
    revokedCount: result.count,
  });
}
