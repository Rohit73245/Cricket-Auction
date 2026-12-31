import { ConflictException } from '@nestjs/common';

import {
  verifyFreshSquadActiveReauction,
} from './fresh-squad-reauction-active.policy.js';

import {
  verifyFreshSquadLiveReauctionBids,
} from './fresh-squad-reauction-live-bids.policy.js';

type QueueInput =
  Parameters<typeof verifyFreshSquadActiveReauction>[0];

type BidInput =
  Parameters<typeof verifyFreshSquadLiveReauctionBids>[0];

type Input = Readonly<{
  queue: QueueInput;
  teams: BidInput['teams'];
  liveBids: BidInput['bids'];
}>;

function reject(reason: string): never {
  throw new ConflictException(
    `Live reauction state rejected: ${reason}`,
  );
}

/**
 * Combines independently verified active queue and
 * live bid state using a single authoritative context.
 *
 * The caller must hold the parent auction lock and
 * independently reconcile historical purchases,
 * settled attempt bids, purses and bound snapshots.
 *
 * This function never authorizes or persists bids.
 */
export function verifyFreshSquadReauctionLiveState(
  input: Input,
) {
  const queue = verifyFreshSquadActiveReauction(
    input.queue,
  );

  const expectedTeams = new Set(input.queue.teamIds);
  const actualTeams = new Set(
    input.teams.map(team => team.teamId),
  );

  if (
    actualTeams.size !== input.teams.length ||
    actualTeams.size !== expectedTeams.size ||
    [...expectedTeams].some(id => !actualTeams.has(id))
  ) {
    reject('inconsistent queue and bid team identities');
  }

  const bids = verifyFreshSquadLiveReauctionBids({
    auctionId: queue.auctionId,
    attemptId: queue.liveAttemptId,
    auctionPlayerId: queue.auctionPlayerId,
    basePrice: queue.basePrice,
    biddingStartedAtMs: queue.biddingStartedAtMs,
    biddingEndsAtMs: queue.biddingEndsAtMs,
    now: input.queue.now,
    teams: input.teams,
    bids: input.liveBids,
  });

  if (queue.expired !== bids.expired) {
    reject('inconsistent timer state');
  }

  return Object.freeze({
    queue,
    bids,
    auctionId: queue.auctionId,
    roundId: queue.roundId,
    liveAttemptId: queue.liveAttemptId,
    auctionPlayerId: queue.auctionPlayerId,
    expired: queue.expired,
    leadingTeamId: bids.leadingTeamId,
    highestBid: bids.highestBid,
  });
}
