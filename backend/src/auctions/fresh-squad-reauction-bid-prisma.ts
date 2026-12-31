import { FRESH_SQUAD_BIDDING_MS } from './fresh-squad-live-timer.policy.js';
import { ConflictException } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';

import {
  readLockedFreshSquadReauctionEligibility,
} from './fresh-squad-reauction-eligibility-prisma.js';

import {
  validateAuctionSquadPurchase,
} from './shared-auction-rules.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reject(reason: string): never {
  throw new ConflictException(
    `Reauction bid rejected: ${reason}`,
  );
}

/**
 * Internal read-only validation.
 *
 * Caller must hold the auction parent lock and
 * authorize the team owner in the same transaction.
 *
 * Does not persist a bid, deduct purse, or reset a timer.
 */
export async function validateLockedFreshSquadReauctionBid(
  tx: Prisma.TransactionClient,
  input: {
    auctionId: string;
    roundId: string;
    attemptId: string;
    teamId: string;
    amount: unknown;
  },
) {
  for (const id of [
    input.auctionId,
    input.roundId,
    input.attemptId,
    input.teamId,
  ]) {
    if (typeof id !== 'string' || !UUID.test(id)) {
      reject('invalid identity');
    }
  }

  const state =
    await readLockedFreshSquadReauctionEligibility(
      tx,
      input.auctionId,
      undefined,
      input.roundId,
    );

  const live = state.activeState;

  if (
    state.auctionId !== input.auctionId ||
    !live ||
    live.liveAttemptId !== input.attemptId
  ) {
    reject('active attempt identity mismatch');
  }

  const team = state.trustedTeams.find(
    row => row.teamId === input.teamId,
  );

  if (!team || team.completed) {
    reject('team is unavailable or complete');
  }

  if (live.leadingTeamId === input.teamId) {
    reject('team already holds the leading bid');
  }

  const attempt = await tx.reauctionAttempt.findFirst({
    where: {
      id: input.attemptId,
      auctionId: input.auctionId,
      roundId: input.roundId,
      status: 'LIVE',
    },
  });

  if (
    !attempt ||
    attempt.id !== input.attemptId ||
    attempt.auctionId !== input.auctionId ||
    attempt.roundId !== input.roundId ||
    attempt.status !== 'LIVE' ||
    !attempt.biddingEndsAt ||
    attempt.biddingEndsAt.getTime() <= Date.now()
  ) {
    reject('attempt is unavailable or expired');
  }

  const candidate = state.verifiedCandidates.find(
    row => row.auctionPlayerId === attempt.auctionPlayerId,
  );

  if (!candidate) {
    reject('candidate is not in verified unsold inventory');
  }

  const amountMinor = validateAuctionSquadPurchase(
    state.rules,
    {
      amount: input.amount,
      basePrice: candidate.basePrice,
      previousBid: live.highestBid,
      remainingPurse: team.remainingPurse,
      currentSquadSize: team.currentSquadSize,
      currentOverseasPlayers: team.currentOverseasPlayers,
      candidateIsOverseas: candidate.isOverseas,
      minimumPlayerPrice: state.minimumPlayerPrice,
    },
  );

  if (attempt.biddingEndsAt.getTime() <= Date.now()) {
    reject('bidding deadline elapsed during validation');
  }

  return Object.freeze({
    auctionId: input.auctionId,
    roundId: input.roundId,
    attemptId: input.attemptId,
    auctionPlayerId: attempt.auctionPlayerId,
    teamId: input.teamId,
    amountMinor,
    previousBid: live.highestBid,
    biddingEndsAtMs: attempt.biddingEndsAt.getTime(),
  });
}

/**
 * Internal transaction operation.
 *
 * Requires a parent-locked, authorized transaction.
 * The caller must revalidate team-owner authority
 * before and after this operation.
 *
 * No purse deduction occurs until SOLD settlement.
 */
export async function persistLockedFreshSquadReauctionBid(
  tx: Prisma.TransactionClient,
  input: Parameters<
    typeof validateLockedFreshSquadReauctionBid
  >[1],
) {
  const validated =
    await validateLockedFreshSquadReauctionBid(tx, input);

  const acceptedAt = new Date();

  if (
    acceptedAt.getTime() >= validated.biddingEndsAtMs
  ) {
    reject('bidding deadline elapsed');
  }

  const amount =
    `${validated.amountMinor / 100n}.` +
    String(validated.amountMinor % 100n).padStart(2, '0');

  const nextDeadline = new Date(
    acceptedAt.getTime() + FRESH_SQUAD_BIDDING_MS,
  );

  const updated = await tx.reauctionAttempt.updateMany({
    where: {
      id: validated.attemptId,
      auctionId: validated.auctionId,
      roundId: validated.roundId,
      auctionPlayerId: validated.auctionPlayerId,
      status: 'LIVE',
      biddingEndsAt: new Date(
        validated.biddingEndsAtMs,
      ),
      completedAt: null,
      soldPrice: null,
      teamId: null,
    },
    data: {
      biddingEndsAt: nextDeadline,
    },
  });

  if (updated.count !== 1) {
    reject('live attempt changed during bidding');
  }

  const bid = await tx.bid.create({
    data: {
      auctionId: validated.auctionId,
      auctionPlayerId: validated.auctionPlayerId,
      reauctionAttemptId: validated.attemptId,
      teamId: validated.teamId,
      amount,
      status: 'VALID',
      createdAt: acceptedAt,
    },
  });

  if (
    !bid ||
    !UUID.test(bid.id) ||
    bid.auctionId !== validated.auctionId ||
    bid.auctionPlayerId !== validated.auctionPlayerId ||
    bid.reauctionAttemptId !== validated.attemptId ||
    bid.teamId !== validated.teamId ||
    bid.status !== 'VALID' ||
    bid.amount.toFixed(2) !== amount ||
    bid.createdAt.getTime() !== acceptedAt.getTime()
  ) {
    reject('persisted bid integrity mismatch');
  }

  return Object.freeze({
    auctionId: validated.auctionId,
    roundId: validated.roundId,
    attemptId: validated.attemptId,
    auctionPlayerId: validated.auctionPlayerId,
    bidId: bid.id,
    leadingTeamId: validated.teamId,
    highestBid: amount,
    acceptedAt: acceptedAt.toISOString(),
    biddingEndsAt: nextDeadline.toISOString(),
  });
}
