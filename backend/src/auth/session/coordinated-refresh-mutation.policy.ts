import { randomBytes } from 'node:crypto';

import {
  ConflictException,
} from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  LockedOperationFence,
} from '../operation/auth-operation-fencing.policy.js';

import {
  revalidateMutationBoundary,
} from '../operation/auth-operation-mutation-boundary.policy.js';

import type {
  RefreshTokenService,
} from './refresh-token.service.js';

import type {
  CreatedSessionCredentials,
} from './session-creation.service.js';

import type {
  LockedSessionSnapshot,
} from './session-revalidation.policy.js';

import {
  revalidateLockedSession,
} from './session-revalidation.policy.js';

import {
  isCanonicalRefreshToken,
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

import {
  lockRefreshTokenHash,
  isRefreshTokenHashAvailable,
} from './session-transaction.policy.js';

import {
  verifyLockedRefreshBinding,
  nextRefreshGeneration,
  isRefreshCookieSlot,
  isCoordinatedRefreshKind,
} from './coordinated-refresh-binding.policy.js';

export interface CoordinatedRefreshCredentials
  extends CreatedSessionCredentials {
  readonly refreshCookieSlot: string;
  readonly refreshGeneration: bigint;
}

function conflict(): ConflictException {
  return new ConflictException(
    'Authentication operation unavailable',
  );
}

/**
 * Caller owns the transaction and all required locks.
 *
 * Returned credentials must remain internal until
 * operation commitment and context advancement succeed.
 */
export async function replaceLockedCoordinatedRefreshToken(
  tx: Prisma.TransactionClient,
  refreshTokens: RefreshTokenService,
  fence: LockedOperationFence,
  session: LockedSessionSnapshot,
  presentedHash: unknown,
  presentedCookieSlot: unknown,
): Promise<CoordinatedRefreshCredentials> {
  if (
    !fence ||
    !isCoordinatedRefreshKind(fence.kind) ||
    !session ||
    !isCanonicalRefreshTokenHash(presentedHash) ||
    !isRefreshCookieSlot(presentedCookieSlot)
  ) {
    throw conflict();
  }

  const binding = await verifyLockedRefreshBinding(
    tx,
    fence,
    session.userId,
    session.sessionId,
    presentedHash,
    presentedCookieSlot,
  );

  if (binding.source !== 'CURRENT') {
    throw conflict();
  }

  const generation = nextRefreshGeneration(
    binding.currentGeneration,
  );

  const generated = refreshTokens.generate();
  const slot = randomBytes(32).toString('hex');

  if (
    !generated ||
    !isCanonicalRefreshToken(generated.token) ||
    !isCanonicalRefreshTokenHash(generated.tokenHash) ||
    generated.tokenHash === presentedHash ||
    refreshTokens.hashPresentedToken(generated.token) !==
      generated.tokenHash ||
    slot === presentedCookieSlot
  ) {
    throw conflict();
  }

  await lockRefreshTokenHash(
    tx,
    generated.tokenHash,
  );

  if (!await isRefreshTokenHashAvailable(
    tx,
    generated.tokenHash,
  )) {
    throw conflict();
  }

  const slots = await tx.$queryRaw<
    Array<{ available: boolean }>
  >`
    SELECT NOT EXISTS (
      SELECT 1 FROM "AuthSession"
      WHERE "refreshCookieSlot" = ${slot}
      UNION ALL
      SELECT 1 FROM "AuthRefreshTokenHistory"
      WHERE "refreshCookieSlot" = ${slot}
    ) AS available
  `;

  if (
    slots.length !== 1 ||
    slots[0]?.available !== true
  ) {
    throw conflict();
  }

  const confirmed = await verifyLockedRefreshBinding(
    tx,
    fence,
    session.userId,
    session.sessionId,
    presentedHash,
    presentedCookieSlot,
  );

  if (
    confirmed.source !== 'CURRENT' ||
    confirmed.currentGeneration !==
      binding.currentGeneration ||
    confirmed.currentCookieSlot !==
      binding.currentCookieSlot
  ) {
    throw conflict();
  }

  const clock = await tx.$queryRaw<
    Array<{ now: Date }>
  >`
    SELECT date_trunc(
      'milliseconds',
      clock_timestamp() AT TIME ZONE 'UTC'
    ) AS now
  `;

  const now = clock[0]?.now;

  if (
    clock.length !== 1 ||
    !(now instanceof Date) ||
    !Number.isFinite(now.getTime())
  ) {
    throw conflict();
  }

  const checked = await revalidateLockedSession(
    tx,
    session.userId,
    session.sessionId,
    presentedHash,
    now.getTime(),
  );

  if (
    checked.kind !== 'CURRENT' ||
    checked.session.userId !== session.userId ||
    checked.session.sessionId !== session.sessionId ||
    checked.session.createdAtMs !== session.createdAtMs ||
    checked.session.expiresAtMs !== session.expiresAtMs ||
    checked.session.lastUsedAtMs !== session.lastUsedAtMs
  ) {
    throw conflict();
  }

  await revalidateMutationBoundary(tx, fence);

  const history = await tx.authRefreshTokenHistory.create({
    data: {
      sessionId: session.sessionId,
      tokenHash: presentedHash,
      consumedAt: now,
      refreshCookieSlot: presentedCookieSlot,
      refreshGeneration: binding.currentGeneration,
      rotationOperationId: fence.operationId,
    },
    select: {
      sessionId: true,
      tokenHash: true,
      consumedAt: true,
      refreshCookieSlot: true,
      refreshGeneration: true,
      rotationOperationId: true,
    },
  });

  if (
    !history ||
    history.sessionId !== session.sessionId ||
    history.tokenHash !== presentedHash ||
    history.refreshCookieSlot !== presentedCookieSlot ||
    history.refreshGeneration !== binding.currentGeneration ||
    history.rotationOperationId !== fence.operationId ||
    !(history.consumedAt instanceof Date) ||
    history.consumedAt.getTime() !== now.getTime()
  ) {
    throw conflict();
  }

  const updated = await tx.authSession.update({
    where: {
      id: session.sessionId,
      userId: session.userId,
      browserContextId: fence.contextId,
      isContextAuthoritative: true,
      refreshTokenHash: presentedHash,
      refreshCookieSlot: presentedCookieSlot,
      refreshGeneration: binding.currentGeneration,
      revokedAt: null,
      expiresAt: { gt: now },
    },
    data: {
      refreshTokenHash: generated.tokenHash,
      refreshCookieSlot: slot,
      refreshGeneration: generation,
      lastUsedAt: now,
      updatedAt: now,
    },
    select: {
      id: true,
      userId: true,
      browserContextId: true,
      isContextAuthoritative: true,
      refreshTokenHash: true,
      refreshCookieSlot: true,
      refreshGeneration: true,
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
    updated.browserContextId !== fence.contextId ||
    updated.isContextAuthoritative !== true ||
    updated.refreshTokenHash !== generated.tokenHash ||
    updated.refreshCookieSlot !== slot ||
    updated.refreshGeneration !== generation ||
    updated.revokedAt !== null ||
    updated.createdAt.getTime() !== session.createdAtMs ||
    updated.expiresAt.getTime() !== session.expiresAtMs ||
    updated.lastUsedAt.getTime() !== now.getTime() ||
    updated.updatedAt.getTime() !== now.getTime()
  ) {
    throw conflict();
  }

  await revalidateMutationBoundary(tx, fence);

  const finalClock = await tx.$queryRaw<
    Array<{ now: Date }>
  >`
    SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS now
  `;

  if (
    finalClock.length !== 1 ||
    !(finalClock[0]?.now instanceof Date) ||
    !Number.isFinite(finalClock[0].now.getTime()) ||
    finalClock[0].now.getTime() < now.getTime() ||
    finalClock[0].now.getTime() >= session.expiresAtMs
  ) {
    throw conflict();
  }

  return Object.freeze({
    sessionId: updated.id,
    userId: updated.userId,
    refreshToken: generated.token,
    refreshCookieSlot: slot,
    refreshGeneration: generation,
    createdAt: updated.createdAt.toISOString(),
    expiresAt: updated.expiresAt.toISOString(),
  });
}
