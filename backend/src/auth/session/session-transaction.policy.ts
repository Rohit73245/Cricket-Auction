import { isValidUserId } from '../account/account-id.policy.js';

import {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

export const SESSION_TRANSACTION_POLICY = Object.freeze({
  maxWaitMs: 5000,
  timeoutMs: 10000,
  refreshHashLockNamespace: 1129464148,
} as const);

export const SESSION_TRANSACTION_OPTIONS = Object.freeze({
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  maxWait: SESSION_TRANSACTION_POLICY.maxWaitMs,
  timeout: SESSION_TRANSACTION_POLICY.timeoutMs,
});

export async function configureSessionTransaction(
  tx: Prisma.TransactionClient,
): Promise<void> {
  await tx.$executeRaw`
    SET LOCAL lock_timeout = '3s'
  `;
}

/**
 * All session creation and credential-changing workflows
 * must coordinate using the same user row lock.
 */
export async function lockSessionUser(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "User"
    WHERE "id" = ${userId}::uuid
    FOR UPDATE
  `;

  return rows.length === 1;
}

/**
 * Serialize allocation of a candidate refresh-token hash.
 *
 * The lock is transaction-scoped and automatically released
 * on commit or rollback.
 *
 * Creation and rotation must both use this helper before
 * allocating a new refresh-token hash.
 *
 * Hash-key collisions only cause additional serialization.
 * Actual uniqueness is checked using the complete hash.
 */
export async function lockRefreshTokenHash(
  tx: Prisma.TransactionClient,
  tokenHash: string,
): Promise<void> {
  if (!isCanonicalRefreshTokenHash(tokenHash)) {
    throw new TypeError('Invalid refresh token hash.');
  }

  await tx.$queryRaw<Array<{ acquired: number }>>`
    SELECT 1::integer AS acquired
    FROM pg_advisory_xact_lock(
      ${SESSION_TRANSACTION_POLICY.refreshHashLockNamespace}::integer,
      hashtext(${tokenHash}::text)
    )
  `;
}

/**
 * Must be called after acquiring the candidate hash lock
 * in the same ReadCommitted transaction.
 */
export async function isRefreshTokenHashAvailable(
  tx: Prisma.TransactionClient,
  tokenHash: string,
): Promise<boolean> {
  if (!isCanonicalRefreshTokenHash(tokenHash)) {
    throw new TypeError('Invalid refresh token hash.');
  }

  const current = await tx.authSession.findUnique({
    where: {
      refreshTokenHash: tokenHash,
    },
    select: {
      id: true,
    },
  });

  if (current !== null) {
    return false;
  }

  const historical = await tx.authRefreshTokenHistory.findUnique({
    where: {
      tokenHash,
    },
    select: {
      id: true,
    },
  });

  return historical === null;
}


export type RefreshTokenIdentification = Readonly<{
  sessionId: string;
  userId: string;
  source: 'CURRENT' | 'HISTORICAL';
}>;

/**
 * Identify the presented hash using one statement snapshot.
 *
 * This is an initial identification only. The caller must
 * acquire the user and session locks and revalidate the
 * presented hash before making any authentication decision.
 */
export async function identifyRefreshToken(
  tx: Prisma.TransactionClient,
  tokenHash: unknown,
): Promise<RefreshTokenIdentification | null> {
  if (!isCanonicalRefreshTokenHash(tokenHash)) {
    throw new TypeError('Invalid refresh token hash.');
  }

  const rows = await tx.$queryRaw<
    Array<RefreshTokenIdentification>
  >`
    SELECT
      s."id" AS "sessionId",
      s."userId" AS "userId",
      'CURRENT'::text AS "source"
    FROM "AuthSession" AS s
    WHERE s."refreshTokenHash" = ${tokenHash}

    UNION ALL

    SELECT
      s."id" AS "sessionId",
      s."userId" AS "userId",
      'HISTORICAL'::text AS "source"
    FROM "AuthRefreshTokenHistory" AS h
    INNER JOIN "AuthSession" AS s
      ON s."id" = h."sessionId"
    WHERE h."tokenHash" = ${tokenHash}
  `;

  if (rows.length === 0) {
    return null;
  }

  if (rows.length !== 1) {
    throw new Error('Invalid refresh token identification.');
  }

  const row = rows[0];

  if (
    !row ||
    !isValidUserId(row.sessionId) ||
    !isValidUserId(row.userId) ||
    (row.source !== 'CURRENT' &&
      row.source !== 'HISTORICAL')
  ) {
    throw new Error('Invalid refresh token identification.');
  }

  return Object.freeze({
    sessionId: row.sessionId.toLowerCase(),
    userId: row.userId.toLowerCase(),
    source: row.source,
  });
}

/**
 * Acquire the session row lock after locking its user.
 *
 * The caller must re-read the session and presented token
 * after this lock succeeds.
 */
export async function lockAuthSession(
  tx: Prisma.TransactionClient,
  userId: unknown,
  sessionId: unknown,
): Promise<boolean> {
  if (
    !isValidUserId(userId) ||
    !isValidUserId(sessionId)
  ) {
    throw new TypeError('Invalid session identity.');
  }

  const normalizedUserId = userId.toLowerCase();
  const normalizedSessionId = sessionId.toLowerCase();

  const rows = await tx.$queryRaw<
    Array<{ id: string }>
  >`
    SELECT "id"
    FROM "AuthSession"
    WHERE "id" = ${normalizedSessionId}::uuid
      AND "userId" = ${normalizedUserId}::uuid
    FOR UPDATE
  `;

  if (rows.length === 0) {
    return false;
  }

  if (
    rows.length !== 1 ||
    rows[0]?.id !== normalizedSessionId
  ) {
    throw new Error('Invalid session lock result.');
  }

  return true;
}
