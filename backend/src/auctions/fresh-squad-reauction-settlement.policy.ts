import { ConflictException } from '@nestjs/common';

import {
  exactAuctionMoney,
  auctionBidAmountToMinorUnits,
  validateAcceptedAuctionPurchase,
} from './shared-auction-rules.js';

import type {
  readLockedFreshSquadReauctionEligibility,
} from './fresh-squad-reauction-eligibility-prisma.js';

type State = Awaited<ReturnType<
  typeof readLockedFreshSquadReauctionEligibility
>>;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reject(reason: string): never {
  throw new ConflictException(
    `Reauction settlement rejected: ${reason}`,
  );
}

function decimal(amount: bigint): string {
  return `${amount / 100n}.` +
    String(amount % 100n).padStart(2, '0');
}

/**
 * Pure settlement validation of an authoritative snapshot.
 * The caller must hold the auction parent lock.
 * No persistence or authorization is performed here.
 */
export function validateFreshSquadReauctionSettlement(
  state: State,
  input: {
    auctionId: string;
    roundId: string;
    attemptId: string;
    now: Date;
  },
) {
  for (const id of [
    input.auctionId,
    input.roundId,
    input.attemptId,
  ]) {
    if (typeof id !== 'string' || !UUID.test(id)) {
      reject('invalid identity');
    }
  }

  const live = state.activeState;

  if (
    !live ||
    state.auctionId !== input.auctionId ||
    live.auctionId !== input.auctionId ||
    live.roundId !== input.roundId ||
    live.liveAttemptId !== input.attemptId
  ) {
    reject('active settlement identity mismatch');
  }

  const now = input.now.getTime();

  if (
    !Number.isFinite(now) ||
    !Number.isSafeInteger(live.queue.biddingEndsAtMs) ||
    !live.expired ||
    now < live.queue.biddingEndsAtMs
  ) {
    reject('bidding timer has not expired');
  }

  const candidates = state.verifiedCandidates.filter(
    row => row.auctionPlayerId === live.auctionPlayerId,
  );

  if (
    candidates.length !== 1 ||
    candidates[0].basePrice !== live.queue.basePrice
  ) {
    reject('verified candidate mismatch');
  }

  const candidate = candidates[0];

  const identity = {
    auctionId: input.auctionId,
    roundId: input.roundId,
    attemptId: input.attemptId,
    auctionPlayerId: live.auctionPlayerId,
    biddingEndsAtMs: live.queue.biddingEndsAtMs,
    completedAtMs: now,
  };

  if (
    live.leadingTeamId === null &&
    live.highestBid === null
  ) {
    if (
      live.bids.leadingBidId !== null ||
      live.bids.validBidCount !== 0
    ) {
      reject('inconsistent unsold result');
    }

    return Object.freeze({
      ...identity,
      status: 'UNSOLD' as const,
      teamId: null,
      soldPrice: null,
      winningBidId: null,
      remainingPurseBefore: null,
      remainingPurseAfter: null,
    });
  }

  if (
    !live.leadingTeamId ||
    !live.highestBid ||
    !live.bids.leadingBidId ||
    !UUID.test(live.bids.leadingBidId) ||
    live.bids.validBidCount < 1 ||
    live.bids.leadingTeamId !== live.leadingTeamId ||
    live.bids.highestBid !== live.highestBid
  ) {
    reject('inconsistent winning bid');
  }

  const teams = state.trustedTeams.filter(
    team => team.teamId === live.leadingTeamId,
  );

  if (teams.length !== 1 || teams[0].completed) {
    reject('winning team unavailable or complete');
  }

  const team = teams[0];

  // Convert the persisted decimal amount only at the shared
  // numeric validator boundary, preserving exact minor units.
  const persistedMinor = exactAuctionMoney(live.highestBid);
  const numericAmount = Number(live.highestBid);

  if (
    !Number.isFinite(numericAmount) ||
    numericAmount <= 0 ||
    auctionBidAmountToMinorUnits(numericAmount) !== persistedMinor
  ) {
    reject('winning amount cannot be represented exactly');
  }

  const amountMinor = validateAcceptedAuctionPurchase(
    state.rules,
    {
      amount: numericAmount,
      basePrice: candidate.basePrice,
      remainingPurse: team.remainingPurse,
      currentSquadSize: team.currentSquadSize,
      currentOverseasPlayers: team.currentOverseasPlayers,
      candidateIsOverseas: candidate.isOverseas,
      minimumPlayerPrice: state.minimumPlayerPrice,
    },
  );

  if (
    amountMinor !== exactAuctionMoney(live.highestBid) ||
    amountMinor !== live.bids.highestBidMinor
  ) {
    reject('winning amount mismatch');
  }

  const remaining =
    exactAuctionMoney(team.remainingPurse) - amountMinor;

  if (remaining < 0n) {
    reject('negative remaining purse');
  }

  return Object.freeze({
    ...identity,
    status: 'SOLD' as const,
    teamId: team.teamId,
    soldPrice: decimal(amountMinor),
    winningBidId: live.bids.leadingBidId,
    remainingPurseBefore: team.remainingPurse,
    remainingPurseAfter: decimal(remaining),
  });
}
