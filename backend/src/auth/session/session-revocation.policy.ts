import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

export type SingleSessionRevocationOutcome =
  | Readonly<{ kind: 'REVOKED' }>
  | Readonly<{ kind: 'ALREADY_REVOKED' }>;

const REVOKED = Object.freeze({
  kind: 'REVOKED',
} as const);

const ALREADY_REVOKED = Object.freeze({
  kind: 'ALREADY_REVOKED',
} as const);

const MAX_DATE_TIMESTAMP_MS =
  8_640_000_000_000_000;

function revocationFailure(): Error {
  return new Error('Session revocation failed.');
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

function timestamp(value: unknown): number {
  if (!(value instanceof Date)) {
    throw revocationFailure();
  }

  const result = value.getTime();

  if (!isValidTimestamp(result)) {
    throw revocationFailure();
  }

  return result;
}

function matchesTimestamp(
  value: unknown,
  expected: number,
): boolean {
  return (
    value instanceof Date &&
    value.getTime() === expected
  );
}

const SESSION_PROJECTION = {
  id: true,
  userId: true,
  refreshTokenHash: true,
  createdAt: true,
  expiresAt: true,
  lastUsedAt: true,
  updatedAt: true,
  revokedAt: true,
} as const;

/**
 * Internal transaction helper.
 *
 * The caller must already hold the associated User
 * and AuthSession row locks in the same transaction.
 *
 * This operation does not require an unexpired session.
 * Expired sessions may be explicitly revoked.
 *
 * Existing revocation timestamps are preserved.
 *
 * Outcomes are provisional until the enclosing
 * transaction commits successfully.
 *
 * Unexpected failures must propagate to the caller
 * so the enclosing transaction can roll back.
 */
export function revokeLockedSession(
  tx: Prisma.TransactionClient,
  userId: unknown,
  sessionId: unknown,
): Promise<SingleSessionRevocationOutcome>;

export function revokeLockedSession(
  tx: Prisma.TransactionClient,
  userId: unknown,
  sessionId: unknown,
  requireActive: true,
): Promise<SingleSessionRevocationOutcome | null>;

export async function revokeLockedSession(
  tx: Prisma.TransactionClient,
  userId: unknown,
  sessionId: unknown,
  requireActive = false,
): Promise<SingleSessionRevocationOutcome | null> {
  if (
    !isValidUserId(userId) ||
    !isValidUserId(sessionId)
  ) {
    throw revocationFailure();
  }

  const normalizedUserId = userId.toLowerCase();
  const normalizedSessionId = sessionId.toLowerCase();

  const row = await tx.authSession.findUnique({
    where: {
      id: normalizedSessionId,
      userId: normalizedUserId,
    },
    select: SESSION_PROJECTION,
  });

  if (
    !row ||
    row.id !== normalizedSessionId ||
    row.userId !== normalizedUserId ||
    !isCanonicalRefreshTokenHash(
      row.refreshTokenHash,
    )
  ) {
    throw revocationFailure();
  }

  const createdAtMs = timestamp(row.createdAt);
  const expiresAtMs = timestamp(row.expiresAt);
  const lastUsedAtMs = timestamp(row.lastUsedAt);
  const updatedAtMs = timestamp(row.updatedAt);

  // Read trusted time after the locked database read.
  const nowMs = Date.now();

  if (
    !isValidTimestamp(nowMs) ||
    expiresAtMs <= createdAtMs ||
    lastUsedAtMs < createdAtMs ||
    lastUsedAtMs >= expiresAtMs ||
    updatedAtMs < lastUsedAtMs ||
    createdAtMs > nowMs ||
    lastUsedAtMs > nowMs ||
    updatedAtMs > nowMs
  ) {
    throw revocationFailure();
  }

  if (row.revokedAt !== null) {
    const existingRevokedAtMs =
      timestamp(row.revokedAt);

    if (
      existingRevokedAtMs < lastUsedAtMs ||
      existingRevokedAtMs > updatedAtMs ||
      existingRevokedAtMs > nowMs
    ) {
      throw revocationFailure();
    }

    return requireActive ? null : ALREADY_REVOKED;
  }

  // Restricted logout requires an active session at
  // the final locked revocation decision.
  if (requireActive && nowMs >= expiresAtMs) {
    return null;
  }

  const revokedAt = new Date(nowMs);

  const updated = await tx.authSession.update({
    where: {
      id: normalizedSessionId,
      userId: normalizedUserId,
      refreshTokenHash: row.refreshTokenHash,
      revokedAt: null,
    },
    data: {
      revokedAt,
      updatedAt: revokedAt,
    },
    select: SESSION_PROJECTION,
  });

  if (
    !updated ||
    updated.id !== normalizedSessionId ||
    updated.userId !== normalizedUserId ||
    updated.refreshTokenHash !== row.refreshTokenHash ||
    !matchesTimestamp(
      updated.createdAt,
      createdAtMs,
    ) ||
    !matchesTimestamp(
      updated.expiresAt,
      expiresAtMs,
    ) ||
    !matchesTimestamp(
      updated.lastUsedAt,
      lastUsedAtMs,
    ) ||
    !matchesTimestamp(
      updated.updatedAt,
      nowMs,
    ) ||
    !matchesTimestamp(
      updated.revokedAt,
      nowMs,
    )
  ) {
    throw revocationFailure();
  }

  return REVOKED;
}
