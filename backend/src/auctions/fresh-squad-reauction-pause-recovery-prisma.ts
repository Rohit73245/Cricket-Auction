import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  projectPausedFreshSquadReauction,
} from './fresh-squad-reauction-pause-recovery.policy.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reject(reason: string): never {
  throw new ConflictException(
    `Paused reauction recovery rejected: ${reason}`,
  );
}

/**
 * Internal read-only recovery adapter.
 *
 * Requires an authorized caller holding the auction parent
 * lock in the same transaction.
 *
 * The caller must independently verify bound snapshots,
 * completed-round history and financial reconciliation
 * before exposing this projection to participants.
 *
 * Never used to authorize bidding or settlement.
 */
export async function readLockedPausedFreshSquadReauction(
  tx: Prisma.TransactionClient,
  auctionId: string,
) {
  if (
    typeof auctionId !== 'string' ||
    !UUID.test(auctionId)
  ) {
    reject('invalid auction identity');
  }

  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  const now = new Date();

  if (
    !auction ||
    auction.id !== auctionId ||
    auction.mode !== 'EXISTING_LEAGUE' ||
    auction.format !== 'FRESH_SQUAD' ||
    auction.status !== 'PAUSED' ||
    auction.phase !== 'BIDDING' ||
    !auction.rulebookId ||
    !auction.datasetId ||
    !auction.configurationLockedAt ||
    !auction.queueFinalizedAt ||
    !auction.emergencyPausedAt ||
    auction.configurationLockedAt.getTime() >
      auction.queueFinalizedAt.getTime() ||
    auction.queueFinalizedAt.getTime() >
      auction.emergencyPausedAt.getTime() ||
    auction.emergencyPausedAt.getTime() >
      now.getTime() ||
    auction.finalReviewStartedAt !== null ||
    auction.finalReviewEndsAt !== null ||
    auction.preparationEndsAt !== null
  ) {
    reject('invalid parent auction state');
  }

  const rounds = await tx.reauctionRound.findMany({
    where: {
      auctionId,
      status: 'ACTIVE',
    },
    take: 2,
  });

  if (rounds.length !== 1) {
    reject('expected exactly one active round');
  }

  const round = rounds[0];

  if (
    !UUID.test(round.id) ||
    round.auctionId !== auctionId ||
    round.status !== 'ACTIVE' ||
    !round.finalizedAt ||
    !round.startedAt ||
    round.completedAt !== null ||
    round.finalizedAt.getTime() >
      round.startedAt.getTime() ||
    round.startedAt.getTime() >
      auction.emergencyPausedAt.getTime()
  ) {
    reject('invalid active round');
  }

  const originalLivePlayerCount =
    await tx.auctionPlayer.count({
      where: {
        auctionId,
        status: 'LIVE',
      },
    });

  if (originalLivePlayerCount !== 0) {
    reject('concurrent original live player');
  }

  const attempts = await tx.reauctionAttempt.findMany({
    where: {
      auctionId,
      status: 'LIVE',
    },
    take: 2,
  });

  if (attempts.length !== 1) {
    reject('expected exactly one live attempt');
  }

  const attempt = attempts[0];

  if (
    !UUID.test(attempt.id) ||
    attempt.auctionId !== auctionId ||
    attempt.roundId !== round.id ||
    attempt.status !== 'LIVE' ||
    attempt.auctionPlayerId !==
      auction.emergencyPausePlayerId ||
    !attempt.biddingStartedAt ||
    attempt.biddingStartedAt.getTime() <
      round.startedAt.getTime()
  ) {
    reject('invalid live attempt identity');
  }

  const original = await tx.auctionPlayer.findFirst({
    where: {
      id: attempt.auctionPlayerId,
      auctionId,
    },
  });

  if (
    !original ||
    original.id !== attempt.auctionPlayerId ||
    original.auctionId !== auctionId ||
    original.status !== 'UNSOLD' ||
    original.teamId !== null ||
    original.soldPrice !== null ||
    original.basePrice.toFixed(2) !==
      attempt.basePrice.toFixed(2)
  ) {
    reject('invalid original player reference');
  }

  const teams = await tx.auctionTeam.findMany({
    where: { auctionId },
    orderBy: { id: 'asc' },
  });

  if (teams.some(team => team.auctionId !== auctionId)) {
    reject('invalid team reference');
  }

  const bids = await tx.bid.findMany({
    where: {
      reauctionAttemptId: attempt.id,
    },
    orderBy: { id: 'asc' },
  });

  return projectPausedFreshSquadReauction({
    pause: {
      auctionId,
      roundId: round.id,
      roundStatus: round.status,
      originalLivePlayerCount,
      auction,
      attempts: attempts.map(row => ({
        ...row,
        soldPrice: row.soldPrice?.toFixed(2) ?? null,
      })),
      now,
    },
    basePrice: attempt.basePrice.toFixed(2),
    teams: teams.map(team => ({
      teamId: team.id,
      squadCompletedAt: team.squadCompletedAt,
    })),
    bids: bids.map(bid => ({
      ...bid,
      amount: bid.amount.toFixed(2),
    })),
  });
}
