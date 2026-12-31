import { FRESH_SQUAD_BIDDING_MS } from './fresh-squad-live-timer.policy.js';
import {
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import type {
  AuthorizedAuctionActor,
} from './auction-transactional-authorization.js';

import {
  readLockedFreshSquadReauctionEligibility,
} from './fresh-squad-reauction-eligibility-prisma.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reject(): never {
  throw new ConflictException(
    'Active reauction recovery could not be reconciled.',
  );
}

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

/**
 * Read-only active reauction recovery.
 *
 * Caller must hold the parent auction lock through
 * WATCH authorization in the same transaction.
 *
 * Never settles, advances or resets the auction timer.
 */
export async function readLockedAuthorizedActiveFreshSquadReauction(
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

  const rounds = await tx.reauctionRound.findMany({
    where: {
      auctionId,
      status: 'ACTIVE',
    },
    take: 2,
  });

  if (rounds.length !== 1) {
    reject();
  }

  const round = rounds[0];

  if (
    !UUID.test(round.id) ||
    round.auctionId !== auctionId ||
    round.status !== 'ACTIVE' ||
    round.startedAt === null ||
    round.finalizedAt === null ||
    round.completedAt !== null
  ) {
    reject();
  }

  const verified =
    await readLockedFreshSquadReauctionEligibility(
      tx,
      auctionId,
      undefined,
      round.id,
    );

  const live = verified.activeState;

  if (
    verified.auctionId !== auctionId ||
    !live ||
    live.auctionId !== auctionId ||
    live.roundId !== round.id ||
    !UUID.test(live.liveAttemptId) ||
    !UUID.test(live.auctionPlayerId) ||
    live.queue.auctionId !== auctionId ||
    live.queue.roundId !== round.id ||
    live.queue.liveAttemptId !== live.liveAttemptId ||
    live.queue.auctionPlayerId !== live.auctionPlayerId ||
    live.bids.auctionId !== auctionId ||
    live.bids.attemptId !== live.liveAttemptId ||
    live.bids.auctionPlayerId !== live.auctionPlayerId ||
    live.leadingTeamId !== live.bids.leadingTeamId ||
    live.highestBid !== live.bids.highestBid
  ) {
    reject();
  }

  const start = live.queue.biddingStartedAtMs;
  const deadline = live.queue.biddingEndsAtMs;
  const now = Date.now();

  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(deadline) ||
    start <= 0 ||
    start > now ||
    deadline <= start ||
    deadline > now + FRESH_SQUAD_BIDDING_MS ||
    deadline > 8640000000000000 ||
    !Number.isSafeInteger(live.bids.validBidCount) ||
    live.bids.validBidCount < 0
  ) {
    reject();
  }

  const hasBid = live.bids.validBidCount > 0;

  if (hasBid) {
    if (
      typeof live.bids.leadingBidId !== 'string' ||
      !UUID.test(live.bids.leadingBidId) ||
      typeof live.leadingTeamId !== 'string' ||
      !UUID.test(live.leadingTeamId) ||
      typeof live.highestBid !== 'string' ||
      !/^(0|[1-9][0-9]{0,9})[.][0-9]{2}$/.test(
        live.highestBid,
      ) ||
      Number(live.highestBid) <= 0
    ) {
      reject();
    }
  } else if (
    live.bids.leadingBidId !== null ||
    live.leadingTeamId !== null ||
    live.highestBid !== null
  ) {
    reject();
  }

  assertAuthority(authenticated, actor, auctionId);

  return Object.freeze({
    auctionId,
    roundId: round.id,
    attemptId: live.liveAttemptId,
    auctionPlayerId: live.auctionPlayerId,
    status: 'ACTIVE' as const,
    phase: 'BIDDING' as const,
    emergencyPausedAt: null,
    remainingMs: Math.max(0, deadline - now),
    biddingEndsAt: new Date(deadline).toISOString(),
    preparationEndsAt: null,
    leadingBidId: live.bids.leadingBidId,
    leadingTeamId: live.leadingTeamId,
    highestBid: live.highestBid,
    validBidCount: live.bids.validBidCount,
    expired: deadline <= now,
    canAdvance: false as const,
  });
}
