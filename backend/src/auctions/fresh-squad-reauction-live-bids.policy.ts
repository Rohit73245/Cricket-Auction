import { FRESH_SQUAD_BIDDING_MS } from './fresh-squad-live-timer.policy.js';
import { ConflictException } from '@nestjs/common';

import {
  exactAuctionMoney,
} from './shared-auction-rules.js';

type Bid = Readonly<{
  id: string;
  auctionId: string;
  auctionPlayerId: string;
  reauctionAttemptId: string | null;
  teamId: string;
  amount: string;
  status: 'VALID' | 'INVALID';
  createdAt: Date;
}>;

type Input = Readonly<{
  auctionId: string;
  attemptId: string;
  auctionPlayerId: string;
  basePrice: string;
  biddingStartedAtMs: number;
  biddingEndsAtMs: number;
  now: Date;
  teams: readonly Readonly<{
    teamId: string;
    squadCompletedAt: Date | null;
  }>[];
  bids: readonly Bid[];
}>;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reject(reason: string): never {
  throw new ConflictException(
    `Live reauction bid integrity rejected: ${reason}`,
  );
}

function timestamp(value: Date): number {
  if (
    !(value instanceof Date) ||
    !Number.isFinite(value.getTime())
  ) {
    reject('invalid timestamp');
  }

  return value.getTime();
}

/**
 * Read-only verification of persisted live-attempt bids.
 *
 * Does not authorize new bids, replay bid increments,
 * reconcile purses or perform settlement.
 */
export function verifyFreshSquadLiveReauctionBids(
  input: Input,
) {
  const now = timestamp(input.now);
  const start = input.biddingStartedAtMs;
  const end = input.biddingEndsAtMs;

  if (
    !UUID.test(input.auctionId) ||
    !UUID.test(input.attemptId) ||
    !UUID.test(input.auctionPlayerId) ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start > now ||
    end <= start ||
    end - now > FRESH_SQUAD_BIDDING_MS
  ) {
    reject('invalid live attempt context');
  }

  const base = exactAuctionMoney(input.basePrice);

  if (base <= 0n) {
    reject('invalid base price');
  }

  const teams = new Map<string, number | null>();

  for (const team of input.teams) {
    if (
      !UUID.test(team.teamId) ||
      teams.has(team.teamId)
    ) {
      reject('invalid team identity');
    }

    const completed = team.squadCompletedAt === null
      ? null
      : timestamp(team.squadCompletedAt);

    if (completed !== null && completed > now) {
      reject('future squad completion');
    }

    teams.set(team.teamId, completed);
  }

  if (teams.size < 2) {
    reject('insufficient teams');
  }

  const seen = new Set<string>();

  let leader: Bid | null = null;
  let highest = 0n;
  let leaderTime = 0;
  let validBidCount = 0;

  for (const bid of input.bids) {
    if (
      !UUID.test(bid.id) ||
      seen.has(bid.id) ||
      bid.auctionId !== input.auctionId ||
      bid.auctionPlayerId !== input.auctionPlayerId ||
      bid.reauctionAttemptId !== input.attemptId ||
      !teams.has(bid.teamId) ||
      (
        bid.status !== 'VALID' &&
        bid.status !== 'INVALID'
      )
    ) {
      reject('invalid bid identity or reference');
    }

    seen.add(bid.id);

    const created = timestamp(bid.createdAt);

    if (
      created < start ||
      created >= end ||
      created > now
    ) {
      reject('bid outside live bidding window');
    }

    const amount = exactAuctionMoney(bid.amount);

    if (amount <= 0n) {
      reject('nonpositive bid amount');
    }

    if (bid.status === 'INVALID') {
      continue;
    }

    if (amount < base) {
      reject('valid bid below base price');
    }

    const completed = teams.get(bid.teamId);

    if (
      completed !== null &&
      completed !== undefined &&
      created >= completed
    ) {
      reject('bid after squad completion');
    }

    validBidCount++;

    if (
      leader === null ||
      amount > highest ||
      (
        amount === highest &&
        (
          created < leaderTime ||
          (
            created === leaderTime &&
            bid.id < leader.id
          )
        )
      )
    ) {
      leader = bid;
      highest = amount;
      leaderTime = created;
    }
  }

  if (
    leader !== null &&
    teams.get(leader.teamId) !== null
  ) {
    reject('completed team retains unresolved leading bid');
  }

  return Object.freeze({
    auctionId: input.auctionId,
    attemptId: input.attemptId,
    auctionPlayerId: input.auctionPlayerId,
    leadingBidId: leader?.id ?? null,
    leadingTeamId: leader?.teamId ?? null,
    highestBid: leader?.amount ?? null,
    highestBidMinor: leader === null ? null : highest,
    validBidCount,
    totalBidCount: seen.size,
    expired: end <= now,
  });
}
