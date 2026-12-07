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
  classifyConsumedRefreshToken,
  isSessionExpiredAt,
} from './session-replay.policy.js';

import {
  identifyRefreshToken,
} from './session-transaction.policy.js';

export type LockedSessionSnapshot = Readonly<{
  sessionId: string;
  userId: string;
  createdAtMs: number;
  expiresAtMs: number;
  lastUsedAtMs: number;
}>;

export type LockedSessionRevalidation =
  | Readonly<{ kind: 'INVALID' }>
  | Readonly<{
      kind: 'CURRENT' | 'DUPLICATE' | 'REPLAY';
      session: LockedSessionSnapshot;
    }>;

const INVALID = Object.freeze({
  kind: 'INVALID',
} as const);

function timestamp(value: unknown): number {
  if (!(value instanceof Date)) {
    throw new Error('Invalid stored session state.');
  }

  const result = value.getTime();

  if (
    !Number.isSafeInteger(result) ||
    result <= 0
  ) {
    throw new Error('Invalid stored session state.');
  }

  return result;
}

/**
 * The caller must already hold the associated User
 * and AuthSession row locks in the same transaction.
 *
 * Initial token identification is provisional.
 * Revalidation must use fresh database state.
 *
 * This helper performs no database mutations.
 */
export async function revalidateLockedSession(
  tx: Prisma.TransactionClient,
  userId: unknown,
  sessionId: unknown,
  presentedHash: unknown,
  nowMs: unknown,
): Promise<LockedSessionRevalidation> {
  if (
    !isValidUserId(userId) ||
    !isValidUserId(sessionId) ||
    !isCanonicalRefreshTokenHash(presentedHash)
  ) {
    throw new TypeError('Invalid session revalidation input.');
  }

  if (
    typeof nowMs !== 'number' ||
    !Number.isSafeInteger(nowMs) ||
    nowMs <= 0 ||
    nowMs > 8_640_000_000_000_000
  ) {
    throw new TypeError('Invalid session revalidation timestamp.');
  }

  const normalizedUserId = userId.toLowerCase();
  const normalizedSessionId = sessionId.toLowerCase();

  const row = await tx.authSession.findUnique({
    where: {
      id: normalizedSessionId,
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

  if (!row) {
    return INVALID;
  }

  if (
    row.id !== normalizedSessionId ||
    row.userId !== normalizedUserId ||
    !isCanonicalRefreshTokenHash(
      row.refreshTokenHash,
    )
  ) {
    throw new Error('Invalid stored session state.');
  }

  const createdAtMs = timestamp(row.createdAt);
  const expiresAtMs = timestamp(row.expiresAt);
  const lastUsedAtMs = timestamp(row.lastUsedAt);

  if (
    expiresAtMs <= createdAtMs ||
    lastUsedAtMs < createdAtMs ||
    lastUsedAtMs >= expiresAtMs ||
    createdAtMs > nowMs ||
    lastUsedAtMs > nowMs
  ) {
    throw new Error('Invalid stored session state.');
  }

  if (row.revokedAt !== null) {
    const revokedAtMs = timestamp(row.revokedAt);

    if (
      revokedAtMs < lastUsedAtMs ||
      revokedAtMs > nowMs
    ) {
      throw new Error('Invalid stored session state.');
    }

    return INVALID;
  }

  if (isSessionExpiredAt(expiresAtMs, nowMs)) {
    return INVALID;
  }

  const identified = await identifyRefreshToken(
    tx,
    presentedHash,
  );

  if (!identified) {
    if (row.refreshTokenHash === presentedHash) {
      throw new Error('Invalid stored session state.');
    }

    return INVALID;
  }

  if (
    identified.sessionId !== normalizedSessionId ||
    identified.userId !== normalizedUserId
  ) {
    throw new Error('Invalid stored session state.');
  }

  const session = Object.freeze({
    sessionId: normalizedSessionId,
    userId: normalizedUserId,
    createdAtMs,
    expiresAtMs,
    lastUsedAtMs,
  });

  if (identified.source === 'CURRENT') {
    if (row.refreshTokenHash !== presentedHash) {
      throw new Error('Invalid stored session state.');
    }

    return Object.freeze({
      kind: 'CURRENT',
      session,
    });
  }

  if (row.refreshTokenHash === presentedHash) {
    throw new Error('Invalid stored session state.');
  }

  const historical =
    await tx.authRefreshTokenHistory.findUnique({
      where: {
        tokenHash: presentedHash,
      },
      select: {
        sessionId: true,
        tokenHash: true,
        consumedAt: true,
      },
    });

  if (
    !historical ||
    historical.sessionId !== normalizedSessionId ||
    historical.tokenHash !== presentedHash
  ) {
    throw new Error('Invalid stored session state.');
  }

  const consumedAtMs = timestamp(
    historical.consumedAt,
  );

  if (
    consumedAtMs < createdAtMs ||
    consumedAtMs > lastUsedAtMs ||
    consumedAtMs >= expiresAtMs
  ) {
    throw new Error('Invalid stored session state.');
  }

  return Object.freeze({
    kind: classifyConsumedRefreshToken(
      consumedAtMs,
      nowMs,
    ),
    session,
  });
}
