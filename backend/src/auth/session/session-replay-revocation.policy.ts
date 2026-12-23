import {
  isLockedLegacyRefreshSession,
} from './legacy-refresh-isolation.policy.js';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

import {
  revalidateLockedSession,
} from './session-revalidation.policy.js';

import type {
  LockedSessionSnapshot,
} from './session-revalidation.policy.js';

export type ReplayRevocationOutcome =
  | Readonly<{ kind: 'INVALID' }>
  | Readonly<{ kind: 'DUPLICATE' }>
  | Readonly<{ kind: 'REVOKED' }>;

const INVALID = Object.freeze({
  kind: 'INVALID',
} as const);

const DUPLICATE = Object.freeze({
  kind: 'DUPLICATE',
} as const);

const REVOKED = Object.freeze({
  kind: 'REVOKED',
} as const);

const MAX_DATE_TIMESTAMP_MS =
  8_640_000_000_000_000;

function revocationFailure(): Error {
  return new Error(
    'Session replay revocation failed.',
  );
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

function matchesTimestamp(
  value: unknown,
  expected: number,
): boolean {
  return (
    value instanceof Date &&
    value.getTime() === expected
  );
}

/**
 * Internal transaction helper.
 *
 * The caller must already hold the associated User
 * and AuthSession row locks in the same transaction.
 *
 * The presented token must have been classified
 * as REPLAY before calling this helper.
 *
 * This helper never issues credentials.
 *
 * REVOKED is an internal transaction outcome,
 * not an authentication success.
 *
 * The enclosing service must allow the transaction
 * to commit before returning an authentication error.
 *
 * Any unexpected failure must propagate so the
 * transaction rolls back.
 */
export async function revokeLockedReplaySession(
  tx: Prisma.TransactionClient,
  session: LockedSessionSnapshot,
  presentedHash: unknown,
): Promise<ReplayRevocationOutcome> {
  if (
    !isValidUserId(session?.sessionId) ||
    !isValidUserId(session?.userId) ||
    session.sessionId !==
      session.sessionId.toLowerCase() ||
    session.userId !==
      session.userId.toLowerCase() ||
    !isCanonicalRefreshTokenHash(presentedHash) ||
    !isValidTimestamp(session.createdAtMs) ||
    !isValidTimestamp(session.expiresAtMs) ||
    !isValidTimestamp(session.lastUsedAtMs) ||
    session.expiresAtMs <= session.createdAtMs ||
    session.lastUsedAtMs < session.createdAtMs ||
    session.lastUsedAtMs >= session.expiresAtMs
  ) {
    throw revocationFailure();
  }

  if (
    !(await isLockedLegacyRefreshSession(
      tx,
      session.userId,
      session.sessionId,
    ))
  ) {
    return INVALID;
  }

  const checked = await revalidateLockedSession(
    tx,
    session.userId,
    session.sessionId,
    presentedHash,
    Date.now(),
  );

  if (checked.kind === 'INVALID') {
    return INVALID;
  }

  if (
    checked.session.sessionId !== session.sessionId ||
    checked.session.userId !== session.userId ||
    checked.session.createdAtMs !==
      session.createdAtMs ||
    checked.session.expiresAtMs !==
      session.expiresAtMs ||
    checked.session.lastUsedAtMs !==
      session.lastUsedAtMs
  ) {
    throw revocationFailure();
  }

  if (checked.kind === 'DUPLICATE') {
    return DUPLICATE;
  }

  if (checked.kind !== 'REPLAY') {
    throw revocationFailure();
  }

  // Obtain the current stored hash under the
  // already-held session row lock.
  const current = await tx.authSession.findUnique({
    where: {
      id: session.sessionId,
    },
    select: {
      id: true,
      userId: true,
      refreshTokenHash: true,
      createdAt: true,
      expiresAt: true,
      lastUsedAt: true,
      revokedAt: true,
    },
  });

  if (
    !current ||
    current.id !== session.sessionId ||
    current.userId !== session.userId ||
    !isCanonicalRefreshTokenHash(
      current.refreshTokenHash,
    ) ||
    current.refreshTokenHash === presentedHash ||
    current.revokedAt !== null ||
    !matchesTimestamp(
      current.createdAt,
      session.createdAtMs,
    ) ||
    !matchesTimestamp(
      current.expiresAt,
      session.expiresAtMs,
    ) ||
    !matchesTimestamp(
      current.lastUsedAt,
      session.lastUsedAtMs,
    )
  ) {
    throw revocationFailure();
  }

  const revokedAtMs = Date.now();

  if (
    !isValidTimestamp(revokedAtMs) ||
    revokedAtMs < session.lastUsedAtMs
  ) {
    throw revocationFailure();
  }

  if (revokedAtMs >= session.expiresAtMs) {
    return INVALID;
  }

  const revokedAt = new Date(revokedAtMs);

  const updated = await tx.authSession.update({
    where: {
      id: session.sessionId,
      userId: session.userId,
      refreshTokenHash: current.refreshTokenHash,
      browserContextId: null,
      AND: [
        { refreshCookieSlot: null },
        { creationOperationId: null },
      ],
      refreshGeneration: null,
      isContextAuthoritative: false,
      revokedAt: null,
      expiresAt: {
        gt: revokedAt,
      },
    },
    data: {
      revokedAt,
      updatedAt: revokedAt,
    },
    select: {
      id: true,
      userId: true,
      refreshTokenHash: true,
      createdAt: true,
      expiresAt: true,
      lastUsedAt: true,
      updatedAt: true,
      revokedAt: true,
    },
  });

  if (
    !updated ||
    updated.id !== session.sessionId ||
    updated.userId !== session.userId ||
    updated.refreshTokenHash !==
      current.refreshTokenHash ||
    !matchesTimestamp(
      updated.createdAt,
      session.createdAtMs,
    ) ||
    !matchesTimestamp(
      updated.expiresAt,
      session.expiresAtMs,
    ) ||
    !matchesTimestamp(
      updated.lastUsedAt,
      session.lastUsedAtMs,
    ) ||
    !matchesTimestamp(
      updated.updatedAt,
      revokedAtMs,
    ) ||
    !matchesTimestamp(
      updated.revokedAt,
      revokedAtMs,
    )
  ) {
    throw revocationFailure();
  }

  // Do not throw an authentication exception here.
  // The caller must commit this revocation first.
  return REVOKED;
}
