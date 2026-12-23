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
  isCanonicalRefreshToken,
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

import type {
  RefreshTokenService,
} from './refresh-token.service.js';

import type {
  CreatedSessionCredentials,
} from './session-creation.service.js';

import {
  revalidateLockedSession,
} from './session-revalidation.policy.js';

import type {
  LockedSessionSnapshot,
} from './session-revalidation.policy.js';

import {
  lockRefreshTokenHash,
  isRefreshTokenHashAvailable,
} from './session-transaction.policy.js';

export type RotationMutationOutcome =
  | Readonly<{ kind: 'INVALID' }>
  | Readonly<{
      kind: 'ROTATED';
      credentials: CreatedSessionCredentials;
    }>;

const INVALID = Object.freeze({
  kind: 'INVALID',
} as const);

function mutationFailure(): Error {
  return new Error('Session rotation mutation failed.');
}

/**
 * Internal transaction helper.
 *
 * The caller must hold the associated User and AuthSession
 * row locks and must have classified the presented token
 * as CURRENT.
 *
 * The caller owns the transaction and must allow failures
 * to propagate so all mutations are rolled back.
 *
 * Returned credentials must not leave the enclosing
 * service until the transaction successfully commits.
 */
export async function replaceLockedRefreshToken(
  tx: Prisma.TransactionClient,
  refreshTokens: RefreshTokenService,
  session: LockedSessionSnapshot,
  presentedHash: unknown,
): Promise<RotationMutationOutcome> {
  if (
    !isValidUserId(session?.sessionId) ||
    !isValidUserId(session?.userId) ||
    !isCanonicalRefreshTokenHash(presentedHash)
  ) {
    throw mutationFailure();
  }

  const generated = refreshTokens.generate();

  if (
    !generated ||
    !isCanonicalRefreshToken(generated.token) ||
    !isCanonicalRefreshTokenHash(generated.tokenHash) ||
    generated.tokenHash === presentedHash ||
    refreshTokens.hashPresentedToken(
      generated.token,
    ) !== generated.tokenHash
  ) {
    throw mutationFailure();
  }

  await lockRefreshTokenHash(
    tx,
    generated.tokenHash,
  );

  const available =
    await isRefreshTokenHashAvailable(
      tx,
      generated.tokenHash,
    );

  if (!available) {
    throw mutationFailure();
  }

  // The candidate hash lock may have blocked.
  // Revalidate using fresh trusted server time.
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
    checked.kind !== 'CURRENT' ||
    checked.session.sessionId !== session.sessionId ||
    checked.session.userId !== session.userId ||
    checked.session.createdAtMs !== session.createdAtMs ||
    checked.session.expiresAtMs !== session.expiresAtMs ||
    checked.session.lastUsedAtMs !== session.lastUsedAtMs
  ) {
    throw mutationFailure();
  }

  // Obtain the final timestamp after all blocking reads.
  const mutationAtMs = Date.now();

  if (
    !Number.isSafeInteger(mutationAtMs) ||
    mutationAtMs < checked.session.lastUsedAtMs ||
    mutationAtMs > 8_640_000_000_000_000
  ) {
    throw mutationFailure();
  }

  if (mutationAtMs >= checked.session.expiresAtMs) {
    return INVALID;
  }

  const mutationAt = new Date(mutationAtMs);

  const history =
    await tx.authRefreshTokenHistory.create({
      data: {
        sessionId: session.sessionId,
        tokenHash: presentedHash,
        consumedAt: mutationAt,
      },
      select: {
        id: true,
        sessionId: true,
        tokenHash: true,
        consumedAt: true,
      },
    });

  if (
    !history ||
    !isValidUserId(history.id) ||
    history.sessionId !== session.sessionId ||
    history.tokenHash !== presentedHash ||
    !(history.consumedAt instanceof Date) ||
    history.consumedAt.getTime() !== mutationAtMs
  ) {
    throw mutationFailure();
  }

  const updated = await tx.authSession.update({
    where: {
      id: session.sessionId,
      userId: session.userId,
      refreshTokenHash: presentedHash,
      browserContextId: null,
      AND: [
        { refreshCookieSlot: null },
        { creationOperationId: null },
      ],
      refreshGeneration: null,
      isContextAuthoritative: false,
      revokedAt: null,
      expiresAt: {
        gt: mutationAt,
      },
    },
    data: {
      refreshTokenHash: generated.tokenHash,
      lastUsedAt: mutationAt,
      updatedAt: mutationAt,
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
    updated.refreshTokenHash !== generated.tokenHash ||
    updated.revokedAt !== null ||
    !(updated.createdAt instanceof Date) ||
    !(updated.expiresAt instanceof Date) ||
    !(updated.lastUsedAt instanceof Date) ||
    !(updated.updatedAt instanceof Date) ||
    updated.createdAt.getTime() !== session.createdAtMs ||
    updated.expiresAt.getTime() !== session.expiresAtMs ||
    updated.lastUsedAt.getTime() !== mutationAtMs ||
    updated.updatedAt.getTime() !== mutationAtMs
  ) {
    throw mutationFailure();
  }

  const credentials: CreatedSessionCredentials =
    Object.freeze({
      sessionId: updated.id,
      userId: updated.userId,
      refreshToken: generated.token,
      createdAt: updated.createdAt.toISOString(),
      expiresAt: updated.expiresAt.toISOString(),
    });

  return Object.freeze({
    kind: 'ROTATED',
    credentials,
  });
}
