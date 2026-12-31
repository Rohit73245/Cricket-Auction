import { FRESH_SQUAD_BIDDING_MS } from './fresh-squad-live-timer.policy.js';
import {
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import type {
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  authorizeAuctionTransaction,
  type AuthorizedAuctionActor,
} from './auction-transactional-authorization.js';

import {
  readLockedPausedFreshSquadReauction,
} from './fresh-squad-reauction-pause-recovery-prisma.js';

import {
  readLockedPausedFreshSquadReauctionEligibility,
} from './fresh-squad-reauction-eligibility-prisma.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertAuthority(
  authenticated: AuthenticatedSession,
  actor: AuthorizedAuctionActor,
  auctionId: string,
): void {
  const now = Date.now();

  if (
    actor.auctionId !== auctionId ||
    actor.permission !== 'WATCH' ||
    actor.teamId !== null ||
    actor.emailVerified !== true ||
    actor.userId !== authenticated.identity.userId ||
    actor.sessionId !== authenticated.identity.sessionId ||
    !Number.isSafeInteger(actor.sessionExpiresAt) ||
    actor.sessionExpiresAt <= now ||
    !Number.isSafeInteger(authenticated.identity.expiresAt) ||
    authenticated.identity.expiresAt <= Math.floor(now / 1000)
  ) {
    throw new ForbiddenException(
      'Auction recovery authority unavailable.',
    );
  }
}

function reject(): never {
  throw new ConflictException(
    'Paused reauction recovery could not be reconciled.',
  );
}

/**
 * Internal WATCH-authorized paused reauction recovery.
 *
 * All reads execute under the existing parent lock.
 * No mutations, private requests or raw financial
 * reconciliation records are exposed.
 *
 * Not registered as a public endpoint.
 */
export async function readAuthorizedPausedFreshSquadReauction(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
) {
  if (
    typeof auctionId !== 'string' ||
    !UUID.test(auctionId)
  ) {
    reject();
  }

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`
      SET LOCAL lock_timeout = '3s'
    `;

    const actor = await authorizeAuctionTransaction(
      tx,
      authenticated,
      {
        auctionId,
        permission: 'WATCH',
      },
    );

    return readLockedAuthorizedPausedFreshSquadReauction(
      tx,
      authenticated,
      actor,
      auctionId,
    );

  }, {
    isolationLevel: 'Serializable',
    maxWait: 5000,
    timeout: 15000,
  });
}


/**
 * Internal transaction-local recovery.
 *
 * Caller must already hold the auction parent lock
 * obtained through WATCH authorization in this same
 * serializable transaction.
 *
 * Never opens a nested transaction or permits writes.
 */
export async function readLockedAuthorizedPausedFreshSquadReauction(
  tx: Prisma.TransactionClient,
  authenticated: AuthenticatedSession,
  actor: AuthorizedAuctionActor,
  auctionId: string,
) {
  if (
    typeof auctionId !== 'string' ||
    !UUID.test(auctionId)
  ) {
    reject();
  }

  assertAuthority(authenticated, actor, auctionId);

  const projection =
    await readLockedPausedFreshSquadReauction(
      tx, auctionId,
    );

  const pausedAt = new Date(
    projection.emergencyPausedAt,
  );

  if (
    projection.auctionId !== auctionId ||
    projection.status !== 'PAUSED' ||
    projection.phase !== 'BIDDING' ||
    projection.canAdvance !== false ||
    projection.biddingEndsAt !== null ||
    projection.preparationEndsAt !== null ||
    !UUID.test(projection.roundId) ||
    !UUID.test(projection.attemptId) ||
    !UUID.test(projection.auctionPlayerId) ||
    !Number.isSafeInteger(pausedAt.getTime()) ||
    pausedAt.getTime() <= 0 ||
    pausedAt.getTime() > Date.now() ||
    !Number.isSafeInteger(projection.remainingMs) ||
    projection.remainingMs <= 0 ||
    projection.remainingMs > FRESH_SQUAD_BIDDING_MS
  ) {
    reject();
  }

  const verified =
    await readLockedPausedFreshSquadReauctionEligibility(
      tx,
      auctionId,
      projection.roundId,
      pausedAt,
    );

  const live = verified.activeState;

  if (
    verified.auctionId !== auctionId ||
    !live ||
    live.auctionId !== auctionId ||
    live.roundId !== projection.roundId ||
    live.liveAttemptId !== projection.attemptId ||
    live.auctionPlayerId !== projection.auctionPlayerId ||
    live.expired !== false ||
    live.leadingTeamId !== projection.leadingTeamId ||
    live.highestBid !== projection.highestBid ||
    live.bids.leadingBidId !== projection.leadingBidId ||
    live.bids.validBidCount !== projection.validBidCount ||
    live.queue.biddingEndsAtMs - pausedAt.getTime() !==
      projection.remainingMs
  ) {
    reject();
  }

  assertAuthority(authenticated, actor, auctionId);

  return Object.freeze({
    auctionId: projection.auctionId,
    roundId: projection.roundId,
    attemptId: projection.attemptId,
    auctionPlayerId: projection.auctionPlayerId,
    status: projection.status,
    phase: projection.phase,
    emergencyPausedAt: projection.emergencyPausedAt,
    remainingMs: projection.remainingMs,
    biddingEndsAt: null,
    preparationEndsAt: null,
    leadingBidId: projection.leadingBidId,
    leadingTeamId: projection.leadingTeamId,
    highestBid: projection.highestBid,
    validBidCount: projection.validBidCount,
    canAdvance: false as const,
  });

}
