import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  readLockedFreshSquadReauctionEligibility,
} from './fresh-squad-reauction-eligibility-prisma.js';

import {
  planSquadCompletionTransition,
} from './shared-auction-final-review.policy.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reject(reason: string): never {
  throw new ConflictException(
    `Reauction final review rejected: ${reason}.`,
  );
}

function validDate(value: unknown): value is Date {
  return value instanceof Date &&
    Number.isFinite(value.getTime());
}

/**
 * Internal transition for an already parent-locked,
 * serializable auction transaction.
 *
 * All outstanding attempts must have been resolved
 * before calling this function.
 *
 * Does not authorize a caller, settle an attempt,
 * omit queued attempts, or close an auction.
 */
export async function enterLockedReauctionFinalReview(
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
    auction.status !== 'ACTIVE' ||
    auction.phase !== 'BIDDING' ||
    !auction.rulebookId ||
    !auction.datasetId ||
    !validDate(auction.configurationLockedAt) ||
    !validDate(auction.queueFinalizedAt) ||
    auction.configurationLockedAt.getTime() >
      auction.queueFinalizedAt.getTime() ||
    auction.queueFinalizedAt.getTime() > now.getTime() ||
    auction.emergencyPausedAt !== null ||
    auction.emergencyPauseRemainingMs !== null ||
    auction.emergencyPausePhase !== null ||
    auction.emergencyPausePlayerId !== null ||
    auction.preparationEndsAt !== null ||
    auction.finalReviewStartedAt !== null ||
    auction.finalReviewEndsAt !== null
  ) {
    reject('invalid locked auction state');
  }

  const openRounds = await tx.reauctionRound.count({
    where: {
      auctionId,
      status: {
        in: ['DRAFT', 'FINALIZED', 'ACTIVE'],
      },
    },
  });

  const unresolvedAttempts =
    await tx.reauctionAttempt.count({
      where: {
        auctionId,
        status: { in: ['QUEUED', 'LIVE'] },
      },
    });

  const unresolvedOriginalPlayers =
    await tx.auctionPlayer.count({
      where: {
        auctionId,
        status: {
          notIn: ['SOLD', 'UNSOLD'],
        },
      },
    });

  if (
    openRounds !== 0 ||
    unresolvedAttempts !== 0 ||
    unresolvedOriginalPlayers !== 0
  ) {
    reject('unresolved auction inventory');
  }

  const state =
    await readLockedFreshSquadReauctionEligibility(
      tx,
      auctionId,
    );

  if (
    state.auctionId !== auctionId ||
    state.activeState !== null ||
    !Array.isArray(state.trustedTeams) ||
    state.trustedTeams.length < 2 ||
    state.totalTeamCount !== state.trustedTeams.length ||
    state.completedTeamCount !== state.totalTeamCount ||
    state.trustedTeams.some(team => team.completed !== true) ||
    state.trustedTeams.some(team =>
      typeof team.teamId !== 'string' ||
      !UUID.test(team.teamId)
    ) ||
    new Set(
      state.trustedTeams.map(team => team.teamId),
    ).size !== state.totalTeamCount
  ) {
    reject('unverified squad completion');
  }

  const transition = planSquadCompletionTransition({
    totalTeamCount: state.totalTeamCount,
    completedTeamCount: state.completedTeamCount,
    incompleteTeamCount: 0,
    allTeamsCompleted: true,
    stopNewPlayerActivation: true,
    readyForFinalReview: true,
    hasOutstandingSettlement: false,
    hasOutstandingRtmObligation: false,
  }, new Date());

  if (transition.action !== 'ENTER_FINAL_REVIEW') {
    reject('invalid completion transition');
  }

  const startedAt =
    new Date(transition.finalReviewStartedAt);

  const endsAt =
    new Date(transition.finalReviewEndsAt);

  const updated = await tx.auction.updateMany({
    where: {
      id: auctionId,
      mode: 'EXISTING_LEAGUE',
      format: 'FRESH_SQUAD',
      status: 'ACTIVE',
      phase: 'BIDDING',
      rulebookId: auction.rulebookId,
      datasetId: auction.datasetId,
      configurationLockedAt:
        auction.configurationLockedAt,
      queueFinalizedAt: auction.queueFinalizedAt,
      currentSetNumber: auction.currentSetNumber,
      emergencyPausedAt: null,
      emergencyPauseRemainingMs: null,
      emergencyPausePhase: null,
      emergencyPausePlayerId: null,
      preparationEndsAt: null,
      finalReviewStartedAt: null,
      finalReviewEndsAt: null,
    },
    data: {
      phase: 'FINAL_REVIEW',
      currentSetNumber: null,
      finalReviewStartedAt: startedAt,
      finalReviewEndsAt: endsAt,
    },
  });

  if (updated.count !== 1) {
    reject('auction changed during transition');
  }

  const persisted = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  if (
    !persisted ||
    persisted.id !== auctionId ||
    persisted.status !== 'ACTIVE' ||
    persisted.phase !== 'FINAL_REVIEW' ||
    persisted.currentSetNumber !== null ||
    persisted.mode !== auction.mode ||
    persisted.format !== auction.format ||
    persisted.configurationLockedAt?.getTime() !==
      auction.configurationLockedAt.getTime() ||
    persisted.queueFinalizedAt?.getTime() !==
      auction.queueFinalizedAt.getTime() ||
    persisted.rulebookId !== auction.rulebookId ||
    persisted.datasetId !== auction.datasetId ||
    persisted.emergencyPausedAt !== null ||
    persisted.emergencyPauseRemainingMs !== null ||
    persisted.emergencyPausePhase !== null ||
    persisted.emergencyPausePlayerId !== null ||
    persisted.preparationEndsAt !== null ||
    persisted.finalReviewStartedAt?.getTime() !==
      startedAt.getTime() ||
    persisted.finalReviewEndsAt?.getTime() !==
      endsAt.getTime()
  ) {
    reject('persisted transition mismatch');
  }

  return Object.freeze({
    auctionId,
    ...transition,
  });
}


/**
 * Internal operation. Caller must hold the parent lock.
 * Cancellation is permitted only after independently
 * verifying that every squad is complete.
 */
export async function cancelCompletedSquadsDraft(
  tx: Prisma.TransactionClient,
  auctionId: string,
  roundId: string,
): Promise<void> {
  if (!UUID.test(auctionId) || !UUID.test(roundId)) {
    reject('invalid draft termination identity');
  }

  const state =
    await readLockedFreshSquadReauctionEligibility(
      tx,
      auctionId,
    );

  if (
    state.auctionId !== auctionId ||
    state.totalTeamCount < 2 ||
    state.completedTeamCount !== state.totalTeamCount ||
    state.trustedTeams.length !== state.totalTeamCount ||
    state.trustedTeams.some(team => team.completed !== true) ||
    new Set(state.trustedTeams.map(team => team.teamId)).size !==
      state.totalTeamCount ||
    state.activeState !== null ||
    state.finalizedQueue.length !== 0
  ) {
    reject('draft termination requires completed squads');
  }

  const rounds = await tx.reauctionRound.findMany({
    where: {
      auctionId,
      status: { in: ['DRAFT', 'FINALIZED', 'ACTIVE'] },
    },
    take: 2,
  });

  const round = rounds[0];
  const now = new Date();

  if (
    rounds.length !== 1 ||
    !round ||
    round.id !== roundId ||
    round.auctionId !== auctionId ||
    round.status !== 'DRAFT' ||
    round.finalizedAt !== null ||
    round.startedAt !== null ||
    round.completedAt !== null ||
    !validDate(round.createdAt) ||
    round.createdAt.getTime() > now.getTime()
  ) {
    reject('invalid draft termination state');
  }

  const attempts = await tx.reauctionAttempt.count({
    where: { roundId },
  });

  if (attempts !== 0) {
    reject('draft contains attempts');
  }

  const changed = await tx.reauctionRound.updateMany({
    where: {
      id: roundId,
      auctionId,
      status: 'DRAFT',
      createdAt: round.createdAt,
      finalizedAt: null,
      startedAt: null,
      completedAt: null,
    },
    data: {
      status: 'CANCELLED',
      completedAt: now,
    },
  });

  if (changed.count !== 1) {
    reject('draft changed during termination');
  }

  const persisted = await tx.reauctionRound.findUnique({
    where: { id: roundId },
  });

  if (
    !persisted ||
    persisted.id !== roundId ||
    persisted.auctionId !== auctionId ||
    persisted.status !== 'CANCELLED' ||
    persisted.finalizedAt !== null ||
    persisted.startedAt !== null ||
    persisted.createdAt.getTime() !== round.createdAt.getTime() ||
    persisted.completedAt?.getTime() !== now.getTime()
  ) {
    reject('persisted draft termination mismatch');
  }
}

