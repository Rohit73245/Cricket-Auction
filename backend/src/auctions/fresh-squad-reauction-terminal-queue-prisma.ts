import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  planFreshSquadReauctionProgression,
} from './fresh-squad-reauction-progression.policy.js';

import {
  enterLockedReauctionFinalReview,
} from './fresh-squad-reauction-final-review-prisma.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reject(reason: string): never {
  throw new ConflictException(
    `Terminal reauction queue rejected: ${reason}.`,
  );
}

function timestamp(value: unknown): number {
  if (
    !(value instanceof Date) ||
    !Number.isFinite(value.getTime())
  ) {
    reject('invalid timestamp');
  }

  return value.getTime();
}

/**
 * Internal parent-locked transaction operation.
 *
 * Caller must already have settled the live attempt
 * and persisted the final squad completion.
 *
 * Any failure must abort the entire transaction.
 */
export async function finishLockedReauctionQueueForReview(
  tx: Prisma.TransactionClient,
  input: {
    auctionId: string;
    roundId: string;
    allowUnstartedFinalized?: true;
  },
  verifyAccounting: () => Promise<void>,
) {
  if (
    typeof verifyAccounting !== 'function' ||
    !input ||
    typeof input.auctionId !== 'string' ||
    typeof input.roundId !== 'string' ||
    !UUID.test(input.auctionId) ||
    !UUID.test(input.roundId)
  ) {
    reject('invalid identity');
  }

  const { auctionId, roundId } = input;

  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  if (
    !auction ||
    auction.id !== auctionId ||
    auction.mode !== 'EXISTING_LEAGUE' ||
    auction.format !== 'FRESH_SQUAD' ||
    auction.status !== 'ACTIVE' ||
    auction.phase !== 'BIDDING' ||
    auction.emergencyPausedAt !== null ||
    auction.emergencyPauseRemainingMs !== null ||
    auction.emergencyPausePhase !== null ||
    auction.emergencyPausePlayerId !== null ||
    auction.finalReviewStartedAt !== null ||
    auction.finalReviewEndsAt !== null ||
    auction.preparationEndsAt !== null
  ) {
    reject('invalid parent state');
  }

  const rounds = await tx.reauctionRound.findMany({
    where: {
      auctionId,
      status: {
        in: ['DRAFT', 'FINALIZED', 'ACTIVE'],
      },
    },
    take: 2,
  });

  if (
    rounds.length !== 1 ||
    rounds[0].id !== roundId ||
    rounds[0].auctionId !== auctionId ||
    rounds[0].status !== (
      input.allowUnstartedFinalized === true
        ? 'FINALIZED'
        : 'ACTIVE'
    ) ||
    rounds[0].completedAt !== null
  ) {
    reject('invalid active round');
  }

  const round = rounds[0];
  const now = new Date();

  if (
    timestamp(round.finalizedAt) > now.getTime() ||
    (
      round.status === 'FINALIZED'
        ? round.startedAt !== null
        : (
          timestamp(round.finalizedAt) >
            timestamp(round.startedAt) ||
          timestamp(round.startedAt) > now.getTime()
        )
    )
  ) {
    reject('invalid round chronology');
  }

  const teams = await tx.auctionTeam.findMany({
    where: { auctionId },
    select: {
      id: true,
      auctionId: true,
      squadCompletedAt: true,
      squadCompletionSource: true,
    },
  });

  if (
    teams.length < 2 ||
    new Set(teams.map(team => team.id)).size !==
      teams.length ||
    teams.some(team =>
      team.auctionId !== auctionId ||
      !UUID.test(team.id) ||
      (
        team.squadCompletionSource !== 'DECLARE' &&
        team.squadCompletionSource !== 'AUTO_MAXIMUM'
      ) ||
      team.squadCompletedAt === null ||
      timestamp(team.squadCompletedAt) > now.getTime()
    )
  ) {
    reject('all squads must be completed');
  }

  const attempts = await tx.reauctionAttempt.findMany({
    where: { auctionId, roundId },
    orderBy: { queueOrder: 'asc' },
  });

  if (
    attempts.some(attempt =>
      attempt.auctionId !== auctionId ||
      attempt.roundId !== roundId ||
      !UUID.test(attempt.auctionPlayerId)
    ) ||
    new Set(
      attempts.map(attempt => attempt.auctionPlayerId),
    ).size !== attempts.length
  ) {
    reject('invalid attempt inventory');
  }

  const plan = planFreshSquadReauctionProgression({
    roundStatus: round.status,
    emergencyPaused: false,
    totalTeams: teams.length,
    completedTeams: teams.length,
    attempts,
  });

  if (plan.action !== 'FINAL_REVIEW_REQUIRED') {
    reject('outstanding settlement or invalid progression');
  }

  const omitted = attempts.filter(
    attempt => attempt.status === 'QUEUED',
  );

  if (
    omitted.length !== plan.notAuctionedAttemptIds.length ||
    omitted.some(attempt =>
      !plan.notAuctionedAttemptIds.includes(attempt.id) ||
      attempt.biddingStartedAt !== null ||
      attempt.biddingEndsAt !== null ||
      attempt.completedAt !== null ||
      attempt.teamId !== null ||
      attempt.soldPrice !== null
    )
  ) {
    reject('queued attempts are not pristine');
  }

  if (omitted.length > 0) {
    const bidCount = await tx.bid.count({
      where: {
        reauctionAttemptId: {
          in: omitted.map(attempt => attempt.id),
        },
      },
    });

    if (bidCount !== 0) {
      reject('unpresented attempts contain bids');
    }
  }

  for (const attempt of omitted) {
    const changed = await tx.reauctionAttempt.updateMany({
      where: {
        id: attempt.id,
        auctionId,
        roundId,
        auctionPlayerId: attempt.auctionPlayerId,
        queueOrder: attempt.queueOrder,
        status: 'QUEUED',
        biddingStartedAt: null,
        biddingEndsAt: null,
        completedAt: null,
        teamId: null,
        soldPrice: null,
      },
      data: {
        status: 'NOT_AUCTIONED',
      },
    });

    if (changed.count !== 1) {
      reject('queued attempt changed');
    }
  }

  const completed = await tx.reauctionRound.updateMany({
    where: {
      id: roundId,
      auctionId,
      status: round.status,
      finalizedAt: round.finalizedAt,
      startedAt: round.startedAt,
      completedAt: null,
    },
    data: {
      status: 'COMPLETED',
      completedAt: now,
    },
  });

  if (completed.count !== 1) {
    reject('active round changed');
  }

  // Verify reconstructed post-settlement accounting while
  // the parent remains in its original BIDDING phase.
  await verifyAccounting();

  const review = await enterLockedReauctionFinalReview(
    tx,
    auctionId,
  );

  return Object.freeze({
    auctionId,
    roundId,
    roundCompleted: true as const,
    notAuctionedAttemptIds: Object.freeze(
      omitted.map(attempt => attempt.id),
    ),
    nextAttemptId: null,
    finalReview: review,
  });
}
