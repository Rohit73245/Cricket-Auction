import {
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  isValidUserId,
} from '../auth/account/account-id.policy.js';

import {
  lockSessionUser,
  lockAuthSession,
} from '../auth/session/session-transaction.policy.js';

export interface LockedAuctionActor {
  readonly userId: string;
  readonly sessionId: string;
  readonly emailVerified: boolean;
  readonly sessionExpiresAt: number;
}

function denied(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication credentials.',
  );
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Auction authorization temporarily unavailable.',
  );
}

function timestamp(value: unknown): number {
  if (!(value instanceof Date)) {
    throw unavailable();
  }

  const ms = value.getTime();

  if (!Number.isSafeInteger(ms) || ms <= 0) {
    throw unavailable();
  }

  return ms;
}

/**
 * Internal transaction helper.
 *
 * Authentication evidence must originate exclusively from
 * AuthenticatedSessionService.requireActiveSession().
 *
 * The caller must retain the transaction and its locks
 * until the authorized operation commits or rolls back.
 *
 * Acquire these locks before auction and team locks.
 */
export async function lockAndValidateAuctionActor(
  tx: Prisma.TransactionClient,
  authenticated: AuthenticatedSession,
): Promise<LockedAuctionActor> {
  if (
    !authenticated ||
    !authenticated.identity ||
    !authenticated.session
  ) {
    throw denied();
  }

  const { identity, session } = authenticated;

  if (
    !isValidUserId(identity.userId) ||
    !isValidUserId(identity.sessionId)
  ) {
    throw denied();
  }

  const userId = identity.userId.toLowerCase();
  const sessionId = identity.sessionId.toLowerCase();

  if (
    session.userId !== userId ||
    session.sessionId !== sessionId ||
    !Number.isSafeInteger(identity.expiresAt) ||
    identity.expiresAt <= Math.floor(Date.now() / 1000)
  ) {
    throw denied();
  }

  if (!await lockSessionUser(tx, userId)) {
    throw denied();
  }

  if (!await lockAuthSession(tx, userId, sessionId)) {
    throw denied();
  }

  const user = await tx.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      emailVerifiedAt: true,
    },
  });

  const current = await tx.authSession.findUnique({
    where: {
      id: sessionId,
      userId,
    },
    select: {
      id: true,
      userId: true,
      createdAt: true,
      expiresAt: true,
      lastUsedAt: true,
      updatedAt: true,
      revokedAt: true,
    },
  });

  if (
    !user ||
    user.id !== userId ||
    !current ||
    current.id !== sessionId ||
    current.userId !== userId ||
    current.revokedAt !== null
  ) {
    throw denied();
  }

  const now = Date.now();

  const created = timestamp(current.createdAt);
  const expires = timestamp(current.expiresAt);
  const lastUsed = timestamp(current.lastUsedAt);
  const updated = timestamp(current.updatedAt);

  if (
    !Number.isSafeInteger(now) ||
    now <= 0 ||
    expires <= created ||
    lastUsed < created ||
    lastUsed >= expires ||
    updated < lastUsed ||
    created > now ||
    lastUsed > now ||
    updated > now
  ) {
    throw unavailable();
  }

  if (
    expires <= now ||
    identity.expiresAt <= Math.floor(now / 1000)
  ) {
    throw denied();
  }

  let emailVerified = false;

  if (user.emailVerifiedAt !== null) {
    if (timestamp(user.emailVerifiedAt) > now) {
      throw unavailable();
    }

    emailVerified = true;
  }

  return Object.freeze({
    userId,
    sessionId,
    emailVerified,
    sessionExpiresAt: expires,
  });
}
