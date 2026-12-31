import { ConflictException } from '@nestjs/common';

import {
  recoverFreshSquadReauctionPause,
} from './fresh-squad-reauction-pause.policy.js';

import {
  verifyFreshSquadLiveReauctionBids,
} from './fresh-squad-reauction-live-bids.policy.js';

type PauseInput =
  Parameters<typeof recoverFreshSquadReauctionPause>[0];

type BidInput =
  Parameters<typeof verifyFreshSquadLiveReauctionBids>[0];

type Input = Readonly<{
  pause: PauseInput;
  basePrice: string;
  teams: BidInput['teams'];
  bids: BidInput['bids'];
}>;

/**
 * Internal read-only recovery projection.
 *
 * Caller must authorize WATCH access, hold the parent
 * auction lock and independently verify bound snapshots,
 * original inventory, round history and financial state.
 *
 * This policy does not authorize access or enable writes.
 */
export function projectPausedFreshSquadReauction(
  input: Input,
) {
  const recovered =
    recoverFreshSquadReauctionPause(input.pause);

  const attempt = input.pause.attempts[0];

  const pausedAt = input.pause.auction.emergencyPausedAt;

  if (
    pausedAt === null ||
    attempt.biddingStartedAt === null ||
    attempt.biddingEndsAt === null
  ) {
    throw new ConflictException(
      'Incomplete persisted reauction pause state.',
    );
  }

  // Evaluate accepted bids against the frozen clock,
  // never against the reconnect wall-clock time.
  const bids = verifyFreshSquadLiveReauctionBids({
    auctionId: recovered.auctionId,
    attemptId: recovered.attemptId,
    auctionPlayerId: recovered.auctionPlayerId,
    basePrice: input.basePrice,
    biddingStartedAtMs:
      attempt.biddingStartedAt.getTime(),
    biddingEndsAtMs:
      attempt.biddingEndsAt.getTime(),
    now: pausedAt,
    teams: input.teams,
    bids: input.bids,
  });

  if (bids.expired) {
    throw new ConflictException(
      'Paused reauction has an invalid frozen deadline.',
    );
  }

  return Object.freeze({
    auctionId: recovered.auctionId,
    roundId: recovered.roundId,
    attemptId: recovered.attemptId,
    auctionPlayerId: recovered.auctionPlayerId,

    status: 'PAUSED' as const,
    phase: 'BIDDING' as const,

    emergencyPausedAt: recovered.emergencyPausedAt,
    remainingMs: recovered.remainingMs,

    biddingEndsAt: null,
    preparationEndsAt: null,

    leadingBidId: bids.leadingBidId,
    leadingTeamId: bids.leadingTeamId,
    highestBid: bids.highestBid,

    validBidCount: bids.validBidCount,

    canAdvance: false as const,
  });
}
