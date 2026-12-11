import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  isCanonicalOneTimeTokenHash,
} from './one-time-token.service.js';

import {
  revokeAccountSessionsLocked,
} from '../session/session-account-revocation.policy.js';

const PURPOSE = 'PASSWORD_RESET' as const;

export type PasswordResetMutationOutcome =
  | Readonly<{ kind: 'INVALID' }>
  | Readonly<{ kind: 'RESET' }>;

const INVALID = Object.freeze({
  kind: 'INVALID',
} as const);

const RESET = Object.freeze({
  kind: 'RESET',
} as const);

function mutationFailure(): Error {
  return new Error('Password reset mutation failed.');
}

/**
 * Internal transaction helper.
 *
 * The caller must configure the transaction and hold
 * the corresponding User row lock before invocation.
 *
 * The new password must already have been validated
 * and hashed by the trusted password hashing service.
 *
 * Never expose this helper directly through HTTP.
 * Any thrown error must abort the enclosing transaction.
 */
export async function resetPasswordLocked(
  tx: Prisma.TransactionClient,
  userId: string,
  tokenHash: string,
  newPasswordHash: string,
): Promise<PasswordResetMutationOutcome> {
  if (
    !isValidUserId(userId) ||
    userId !== userId.toLowerCase() ||
    !isCanonicalOneTimeTokenHash(tokenHash) ||
    typeof newPasswordHash !== 'string' ||
    newPasswordHash.length === 0
  ) {
    throw mutationFailure();
  }

  const token = await tx.authToken.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      userId: true,
      purpose: true,
      createdAt: true,
      expiresAt: true,
      usedAt: true,
    },
  });

  if (
    token === null ||
    token.userId !== userId ||
    token.purpose !== PURPOSE ||
    token.usedAt !== null
  ) {
    return INVALID;
  }

  const account = await tx.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      passwordHash: true,
    },
  });

  if (
    account === null ||
    account.passwordHash === null
  ) {
    return INVALID;
  }

  if (
    account.id !== userId ||
    typeof account.passwordHash !== 'string' ||
    account.passwordHash.length === 0
  ) {
    throw mutationFailure();
  }

  const now = new Date();

  const createdAt = token.createdAt.getTime();
  const expiresAt = token.expiresAt.getTime();

  if (
    !Number.isFinite(createdAt) ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= createdAt
  ) {
    throw mutationFailure();
  }

  if (
    createdAt > now.getTime() ||
    expiresAt <= now.getTime()
  ) {
    return INVALID;
  }

  const consumed = await tx.authToken.updateMany({
    where: {
      id: token.id,
      userId,
      tokenHash,
      purpose: PURPOSE,
      usedAt: null,
      createdAt: { lte: now },
      expiresAt: { gt: now },
    },
    data: { usedAt: now },
  });

  if (consumed.count !== 1) {
    throw mutationFailure();
  }

  const updated = await tx.user.updateMany({
    where: {
      id: userId,
      passwordHash: account.passwordHash,
    },
    data: {
      passwordHash: newPasswordHash,
    },
  });

  if (updated.count !== 1) {
    throw mutationFailure();
  }

  await tx.authToken.updateMany({
    where: {
      userId,
      purpose: PURPOSE,
      usedAt: null,
    },
    data: { usedAt: now },
  });

  const revoked = await revokeAccountSessionsLocked(
    tx,
    userId,
  );

  if (
    !revoked ||
    revoked.kind !== 'ACCOUNT_SESSIONS_REVOKED' ||
    !Number.isSafeInteger(revoked.revokedCount) ||
    revoked.revokedCount < 0
  ) {
    throw mutationFailure();
  }

  return RESET;
}
