import {
  assertSharedAuctionMutationAllowed,
} from './shared-auction-mutation.policy.js';

import { ConflictException } from '@nestjs/common';

import {
  enterFreshSquadFinalReview,
} from './shared-auction-final-review-prisma.js';

import type {
  PrismaClient,
} from '../../generated/prisma/client.js';

import {
  isFreshSquadTimerExpired,
  planFreshSquadQueueProgression,
} from './fresh-squad-live-timer.policy.js';

export async function processFreshSquadPreparationTimer(
  prisma: Pick<PrismaClient, '$transaction'>,
  auctionId: string,
) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`
      SET LOCAL lock_timeout = '3s'
    `;

    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "Auction"
      WHERE "id" = CAST(${auctionId} AS uuid)
      FOR UPDATE
    `;

    if (locked.length !== 1) {
      return null;
    }

    const auction = await tx.auction.findUnique({
      where: { id: auctionId },
    });

    if (
      !auction ||
      auction.format !== 'FRESH_SQUAD' ||
      auction.mode !== 'EXISTING_LEAGUE' ||
      auction.status !== 'ACTIVE' ||
      auction.phase !== 'SET_PREPARATION'
    ) {
      return null;
    }

    assertSharedAuctionMutationAllowed(
      auction,
      'SET_PREPARATION',
    );

    if (
      auction.queueMode !== 'SET_WISE' ||
      !auction.configurationLockedAt ||
      !auction.queueFinalizedAt ||
      !auction.datasetId ||
      !auction.rulebookId ||
      !auction.preparationEndsAt ||
      auction.currentSetNumber === null ||
      !Number.isSafeInteger(auction.currentSetNumber) ||
      auction.currentSetNumber <= 0
    ) {
      throw new ConflictException(
        'Invalid Fresh Squad preparation state.',
      );
    }

    const now = new Date();

    if (!isFreshSquadTimerExpired(
      auction.preparationEndsAt,
      now,
    )) {
      return null;
    }

    const liveCount = await tx.auctionPlayer.count({
      where: {
        auctionId,
        status: 'LIVE',
      },
    });

    if (liveCount !== 0) {
      throw new ConflictException(
        'Unexpected live player during preparation.',
      );
    }

    const lifecycle = await enterFreshSquadFinalReview(
      tx,
      auctionId,
      { kind: 'LIVE' },
    );

    if (
      lifecycle.action === 'ENTER_FINAL_REVIEW' ||
      lifecycle.action === 'ALREADY_IN_FINAL_REVIEW'
    ) {
      if (
        lifecycle.auctionId !== auctionId ||
        lifecycle.phase !== 'FINAL_REVIEW' ||
        lifecycle.allowNewPlayerActivation !== false
      ) {
        throw new ConflictException(
          'Unexpected final review result.',
        );
      }

      return lifecycle;
    }

    if (
      lifecycle.action !== 'CONTINUE' ||
      lifecycle.allowNewPlayerActivation !== true
    ) {
      throw new ConflictException(
        'Preparation blocked by outstanding obligations.',
      );
    }

    const next = await tx.auctionPlayer.findFirst({
      where: {
        auctionId,
        status: 'QUEUED',
      },
      orderBy: {
        queueOrder: 'asc',
      },
    });

    if (
      !next ||
      next.setNumber !== auction.currentSetNumber ||
      next.teamId !== null ||
      next.soldPrice !== null ||
      next.biddingStartedAt !== null ||
      next.biddingEndsAt !== null ||
      next.completedAt !== null
    ) {
      throw new ConflictException(
        'Invalid first player of the prepared set.',
      );
    }

    const allocation =
      await tx.auctionPlayerAllocation.findUnique({
        where: {
          auctionId_playerId: {
            auctionId,
            playerId: next.playerId,
          },
        },
      });

    if (
      !allocation ||
      allocation.allocationType !== 'AUCTION_POOL'
    ) {
      throw new ConflictException(
        'Missing Fresh Squad player allocation.',
      );
    }

    const transition = planFreshSquadQueueProgression(
      'SET_WISE',
      auction.currentSetNumber,
      next,
      new Date(),
    );

    if (
      transition.phase !== 'BIDDING' ||
      transition.livePlayerId !== next.id ||
      !transition.biddingStartedAt ||
      !transition.biddingEndsAt
    ) {
      throw new ConflictException(
        'Invalid preparation transition.',
      );
    }

    const playerUpdate = await tx.auctionPlayer.updateMany({
      where: {
        id: next.id,
        auctionId,
        status: 'QUEUED',
        queueOrder: next.queueOrder,
        setNumber: auction.currentSetNumber,
        teamId: null,
        soldPrice: null,
        biddingStartedAt: null,
        biddingEndsAt: null,
        completedAt: null,
      },
      data: {
        status: 'LIVE',
        biddingStartedAt: transition.biddingStartedAt,
        biddingEndsAt: transition.biddingEndsAt,
      },
    });

    if (playerUpdate.count !== 1) {
      throw new ConflictException(
        'Prepared player state changed.',
      );
    }

    const auctionUpdate = await tx.auction.updateMany({
      where: {
        id: auctionId,
        format: 'FRESH_SQUAD',
        mode: 'EXISTING_LEAGUE',
        status: 'ACTIVE',
        phase: 'SET_PREPARATION',
        queueMode: 'SET_WISE',
        currentSetNumber: auction.currentSetNumber,
        preparationEndsAt: auction.preparationEndsAt,
        configurationLockedAt: auction.configurationLockedAt,
        queueFinalizedAt: auction.queueFinalizedAt,
        emergencyPausedAt: null,
        emergencyPauseRemainingMs: null,
        emergencyPausePhase: null,
        emergencyPausePlayerId: null,
        finalReviewStartedAt: null,
        finalReviewEndsAt: null,
      },
      data: {
        phase: 'BIDDING',
        preparationEndsAt: null,
      },
    });

    if (auctionUpdate.count !== 1) {
      throw new ConflictException(
        'Preparation auction state changed.',
      );
    }

    return Object.freeze({
      auctionId,
      phase: 'BIDDING' as const,
      currentSetNumber: auction.currentSetNumber,
      livePlayerId: next.id,
      biddingStartedAt:
        transition.biddingStartedAt.toISOString(),
      biddingEndsAt:
        transition.biddingEndsAt.toISOString(),
    });
  }, {
    isolationLevel: 'Serializable',
    maxWait: 5000,
    timeout: 15000,
  });
}
