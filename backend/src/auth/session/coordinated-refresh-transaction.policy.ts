import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  LockedOperationFence,
} from '../operation/auth-operation-fencing.policy.js';

import {
  revalidateMutationBoundary,
} from '../operation/auth-operation-mutation-boundary.policy.js';

import {
  nextContextRevision,
} from '../operation/auth-operation-lifecycle.policy.js';

import {
  commitLockedRefreshOutcome,
} from '../operation/auth-refresh-outcome.policy.js';

import type {
  RefreshTokenService,
} from './refresh-token.service.js';

import type {
  LockedSessionSnapshot,
} from './session-revalidation.policy.js';

import {
  isCanonicalRefreshToken,
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

import {
  isCoordinatedRefreshKind,
  isRefreshCookieSlot,
  nextRefreshGeneration,
  verifyLockedRefreshBinding,
} from './coordinated-refresh-binding.policy.js';

import {
  replaceLockedCoordinatedRefreshToken,
} from './coordinated-refresh-mutation.policy.js';

import type {
  CoordinatedRefreshCredentials,
} from './coordinated-refresh-mutation.policy.js';

export interface CoordinatedRefreshResult {
  readonly session: CoordinatedRefreshCredentials;
  readonly contextRevision: bigint;
}

function unavailable(): ConflictException {
  return new ConflictException(
    'Authentication refresh transaction unavailable',
  );
}

/**
 * Internal transaction orchestration.
 *
 * Caller must establish the operation fence, verify
 * authentication evidence, enforce rate limits and
 * acquire the required context, operation, user and
 * session locks before invoking this helper.
 *
 * Only CURRENT credentials are accepted here.
 * Historical credential handling belongs to a separate
 * replay policy.
 *
 * Any failure must escape the enclosing transaction.
 * Credentials must not be published before commit.
 */
export async function completeLockedRefreshRotation(
  tx: Prisma.TransactionClient,
  refreshTokens: RefreshTokenService,
  fence: LockedOperationFence,
  session: LockedSessionSnapshot,
  presentedHash: unknown,
  presentedCookieSlot: unknown,
): Promise<CoordinatedRefreshResult> {
  if (
    !fence ||
    !isCoordinatedRefreshKind(fence.kind) ||
    !session ||
    !isCanonicalRefreshTokenHash(presentedHash) ||
    !isRefreshCookieSlot(presentedCookieSlot)
  ) {
    throw unavailable();
  }

  const expectedRevision = nextContextRevision(
    fence.revision,
  );

  await revalidateMutationBoundary(tx, fence);

  const binding = await verifyLockedRefreshBinding(
    tx,
    fence,
    session.userId,
    session.sessionId,
    presentedHash,
    presentedCookieSlot,
  );

  if (
    binding.source !== 'CURRENT' ||
    binding.userId !== session.userId ||
    binding.sessionId !== session.sessionId ||
    binding.contextId !== fence.contextId
  ) {
    throw unavailable();
  }

  const expectedGeneration = nextRefreshGeneration(
    binding.currentGeneration,
  );

  const rotated =
    await replaceLockedCoordinatedRefreshToken(
      tx,
      refreshTokens,
      fence,
      session,
      presentedHash,
      presentedCookieSlot,
    );

  if (
    !rotated ||
    rotated.userId !== session.userId ||
    rotated.sessionId !== session.sessionId ||
    !isCanonicalRefreshToken(rotated.refreshToken) ||
    !isRefreshCookieSlot(rotated.refreshCookieSlot) ||
    rotated.refreshCookieSlot === presentedCookieSlot ||
    rotated.refreshGeneration !== expectedGeneration ||
    Date.parse(rotated.createdAt) !== session.createdAtMs ||
    Date.parse(rotated.expiresAt) !== session.expiresAtMs
  ) {
    throw unavailable();
  }

  const currentHash = refreshTokens.hashPresentedToken(
    rotated.refreshToken,
  );

  if (
    !isCanonicalRefreshTokenHash(currentHash) ||
    currentHash === presentedHash
  ) {
    throw unavailable();
  }

  const contextRevision =
    await commitLockedRefreshOutcome(
      tx,
      fence,
      {
        userId: session.userId,
        sessionId: session.sessionId,
        previousHash: presentedHash,
        previousSlot: presentedCookieSlot,
        previousGeneration: binding.currentGeneration,
        currentHash,
        currentSlot: rotated.refreshCookieSlot,
        currentGeneration: rotated.refreshGeneration,
        createdAtMs: session.createdAtMs,
        expiresAtMs: session.expiresAtMs,
      },
    );

  if (contextRevision !== expectedRevision) {
    throw unavailable();
  }

  return Object.freeze({
    session: rotated,
    contextRevision,
  });
}
