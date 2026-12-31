import {
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import type {
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  authorizeAuctionTransaction,
  type AuthorizedAuctionActor,
} from './auction-transactional-authorization.js';

import {
  readLockedFreshSquadReauctionEligibility,
} from './fresh-squad-reauction-eligibility-prisma.js';

import {
  planFreshSquadReauctionPause,
  planFreshSquadReauctionResume,
} from './fresh-squad-reauction-pause.policy.js';

import {
  capturePausedReauctionBidHistory,
  assertPausedReauctionBidHistoryUnchanged,
} from './fresh-squad-reauction-pause-bids.policy.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Request = Readonly<{
  auctionId: string;
  roundId: string;
  attemptId: string;
  action: 'PAUSE' | 'RESUME';
}>;

function reject(reason: string): never {
  throw new ConflictException(
    `Reauction emergency control rejected: ${reason}`,
  );
}

function assertAuthority(
  authenticated: AuthenticatedSession,
  actor: AuthorizedAuctionActor,
  auctionId: string,
) {
  const now = Date.now();

  if (
    actor.auctionId !== auctionId ||
    actor.permission !== 'CONTROL' ||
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
      'Invalid or expired reauction host authority.',
    );
  }
}

/**
 * Internal emergency control.
 *
 * Uses the existing authorization lock order.
 * All writes belong to one serializable transaction.
 *
 * Original player results, bids, purses and queue
 * positions are never modified by this operation.
 *
 * Database fences and public routing remain disabled
 * for reauction writes until lifecycle integration.
 */
export async function controlAuthorizedFreshSquadReauctionPause(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  input: Request,
) {
  const request = Object.freeze({
    auctionId: input.auctionId,
    roundId: input.roundId,
    attemptId: input.attemptId,
    action: input.action,
  });

  for (const value of [
    request.auctionId,
    request.roundId,
    request.attemptId,
  ]) {
    if (
      typeof value !== 'string' ||
      !UUID.test(value)
    ) {
      reject('invalid request identity');
    }
  }

  if (
    request.action !== 'PAUSE' &&
    request.action !== 'RESUME'
  ) {
    reject('invalid emergency action');
  }

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`
      SET LOCAL lock_timeout = '3s'
    `;

    const actor = await authorizeAuctionTransaction(
      tx,
      authenticated,
      {
        auctionId: request.auctionId,
        permission: 'CONTROL',
      },
    );

    assertAuthority(
      authenticated,
      actor,
      request.auctionId,
    );

    const auction = await tx.auction.findUnique({
      where: { id: request.auctionId },
    });

    if (
      !auction ||
      auction.id !== request.auctionId ||
      auction.hostUserId !== actor.userId
    ) {
      throw new ForbiddenException(
        'Reauction emergency control requires the host.',
      );
    }

    if (
      auction.mode !== 'EXISTING_LEAGUE' ||
      auction.format !== 'FRESH_SQUAD' ||
      auction.phase !== 'BIDDING' ||
      !auction.configurationLockedAt ||
      !auction.queueFinalizedAt ||
      !auction.rulebookId ||
      !auction.datasetId ||
      auction.finalReviewStartedAt !== null ||
      auction.finalReviewEndsAt !== null ||
      auction.preparationEndsAt !== null ||
      auction.status !== (
        request.action === 'PAUSE'
          ? 'ACTIVE'
          : 'PAUSED'
      )
    ) {
      reject('invalid parent auction state');
    }

    const rounds = await tx.reauctionRound.findMany({
      where: {
        auctionId: request.auctionId,
        status: 'ACTIVE',
      },
      take: 2,
    });

    if (
      rounds.length !== 1 ||
      rounds[0].id !== request.roundId ||
      rounds[0].auctionId !== request.auctionId ||
      rounds[0].status !== 'ACTIVE' ||
      !rounds[0].startedAt ||
      !rounds[0].finalizedAt ||
      rounds[0].completedAt !== null
    ) {
      reject('invalid active round');
    }

    const originalLivePlayerCount =
      await tx.auctionPlayer.count({
        where: {
          auctionId: request.auctionId,
          status: 'LIVE',
        },
      });

    const attempts = await tx.reauctionAttempt.findMany({
      where: {
        auctionId: request.auctionId,
        status: 'LIVE',
      },
      take: 2,
    });

    if (
      originalLivePlayerCount !== 0 ||
      attempts.length !== 1 ||
      attempts[0].id !== request.attemptId ||
      attempts[0].auctionId !== request.auctionId ||
      attempts[0].roundId !== request.roundId
    ) {
      reject('invalid live attempt identity');
    }

    const attempt = attempts[0];

    const original = await tx.auctionPlayer.findFirst({
      where: {
        id: attempt.auctionPlayerId,
        auctionId: request.auctionId,
      },
    });

    if (
      !original ||
      original.id !== attempt.auctionPlayerId ||
      original.auctionId !== request.auctionId ||
      original.status !== 'UNSOLD' ||
      original.teamId !== null ||
      original.soldPrice !== null ||
      original.basePrice.toFixed(2) !==
        attempt.basePrice.toFixed(2)
    ) {
      reject('invalid original player reference');
    }

    const originalState = {
      id: request.auctionId,
      hostUserId: actor.userId,
      mode: auction.mode,
      format: auction.format,
      status: auction.status,
      phase: auction.phase,
      rulebookId: auction.rulebookId,
      datasetId: auction.datasetId,
      configurationLockedAt:
        auction.configurationLockedAt,
      queueFinalizedAt: auction.queueFinalizedAt,
      preparationEndsAt: null,
      finalReviewStartedAt: null,
      finalReviewEndsAt: null,
      emergencyPausedAt: auction.emergencyPausedAt,
      emergencyPauseRemainingMs:
        auction.emergencyPauseRemainingMs,
      emergencyPausePhase:
        auction.emergencyPausePhase,
      emergencyPausePlayerId:
        auction.emergencyPausePlayerId,
    } satisfies Prisma.AuctionWhereInput;

    const policyInput = {
      auctionId: request.auctionId,
      roundId: request.roundId,
      roundStatus: rounds[0].status,
      originalLivePlayerCount,
      auction,
      attempts: [{
        ...attempt,
        soldPrice: attempt.soldPrice?.toFixed(2) ?? null,
      }],
    };

    if (request.action === 'PAUSE') {
      const verified =
        await readLockedFreshSquadReauctionEligibility(
          tx,
          request.auctionId,
          undefined,
          request.roundId,
        );

      const live = verified.activeState;

      if (
        verified.auctionId !== request.auctionId ||
        !live ||
        live.roundId !== request.roundId ||
        live.liveAttemptId !== request.attemptId ||
        live.auctionPlayerId !== attempt.auctionPlayerId ||
        live.expired ||
        live.queue.biddingEndsAtMs !==
          attempt.biddingEndsAt?.getTime()
      ) {
        reject('authoritative live state mismatch');
      }

      assertAuthority(
        authenticated,
        actor,
        request.auctionId,
      );

      const plan = planFreshSquadReauctionPause({
        ...policyInput,
        now: new Date(),
      });

      const updated = await tx.auction.updateMany({
        where: originalState,
        data: {
          status: 'PAUSED',
          emergencyPausedAt:
            new Date(plan.emergencyPausedAt),
          emergencyPauseRemainingMs:
            plan.remainingMs,
          emergencyPausePhase: 'BIDDING',
          emergencyPausePlayerId:
            plan.auctionPlayerId,
        },
      });

      if (updated.count !== 1) {
        reject('pause compare-and-set failed');
      }

      assertAuthority(
        authenticated,
        actor,
        request.auctionId,
      );

      return Object.freeze({
        ...plan,
        leadingTeamId: live.leadingTeamId,
        highestBid: live.highestBid,
        leadingBidId: live.bids.leadingBidId,
      });
    }

    if (!auction.emergencyPausedAt) {
      reject('missing persisted pause timestamp');
    }

    const unexpectedBids = await tx.bid.count({
      where: {
        reauctionAttemptId: request.attemptId,
        createdAt: {
          gt: auction.emergencyPausedAt,
        },
      },
    });

    if (unexpectedBids !== 0) {
      reject('unexpected bid during emergency pause');
    }

    assertAuthority(
      authenticated,
      actor,
      request.auctionId,
    );

    const plan = planFreshSquadReauctionResume({
      ...policyInput,
      now: new Date(),
    });

    if (
      !attempt.biddingStartedAt ||
      !attempt.biddingEndsAt
    ) {
      reject('missing historical timer');
    }

    const historicalContext = {
      auctionId: request.auctionId,
      auctionPlayerId: attempt.auctionPlayerId,
      attemptId: request.attemptId,
      basePrice: attempt.basePrice.toFixed(2),
      biddingStartedAt: attempt.biddingStartedAt,
      historicalDeadline: attempt.biddingEndsAt,
      pausedAt: auction.emergencyPausedAt,
    };

    const captureHistory = async () => {
      const rows = await tx.bid.findMany({
        where: {
          reauctionAttemptId: request.attemptId,
        },
        orderBy: { id: 'asc' },
      });

      return capturePausedReauctionBidHistory({
        ...historicalContext,
        bids: rows.map(row => ({
          ...row,
          amount: row.amount.toFixed(2),
        })),
      });
    };

    const historyBefore = await captureHistory();

    const restoredDeadline =
      new Date(plan.biddingEndsAt);

    const timerUpdate =
      await tx.reauctionAttempt.updateMany({
        where: {
          id: request.attemptId,
          auctionId: request.auctionId,
          roundId: request.roundId,
          auctionPlayerId: attempt.auctionPlayerId,
          status: 'LIVE',
          biddingStartedAt: attempt.biddingStartedAt,
          biddingEndsAt: attempt.biddingEndsAt,
          completedAt: null,
          teamId: null,
          soldPrice: null,
        },
        data: {
          biddingEndsAt: restoredDeadline,
        },
      });

    if (timerUpdate.count !== 1) {
      reject('resume timer compare-and-set failed');
    }

    assertAuthority(
      authenticated,
      actor,
      request.auctionId,
    );

    const parentUpdate = await tx.auction.updateMany({
      where: originalState,
      data: {
        status: 'ACTIVE',
        emergencyPausedAt: null,
        emergencyPauseRemainingMs: null,
        emergencyPausePhase: null,
        emergencyPausePlayerId: null,
      },
    });

    if (parentUpdate.count !== 1) {
      reject('resume parent compare-and-set failed');
    }

    const verified =
      await readLockedFreshSquadReauctionEligibility(
        tx,
        request.auctionId,
        undefined,
        request.roundId,
      );

    const live = verified.activeState;

    if (
      verified.auctionId !== request.auctionId ||
      !live ||
      live.roundId !== request.roundId ||
      live.liveAttemptId !== request.attemptId ||
      live.auctionPlayerId !== attempt.auctionPlayerId ||
      live.queue.biddingEndsAtMs !==
        restoredDeadline.getTime()
    ) {
      reject('post-resume integrity verification failed');
    }

    const historyAfter = await captureHistory();

    assertPausedReauctionBidHistoryUnchanged(
      historyBefore,
      historyAfter,
    );

    if (
      live.leadingTeamId !== historyBefore.leadingTeamId ||
      live.highestBid !== historyBefore.highestBid ||
      live.bids.leadingBidId !== historyBefore.leadingBidId ||
      live.bids.validBidCount !== historyBefore.validBidCount
    ) {
      reject('post-resume winning bid mismatch');
    }

    assertAuthority(
      authenticated,
      actor,
      request.auctionId,
    );

    return Object.freeze({
      ...plan,
      leadingTeamId: live.leadingTeamId,
      highestBid: live.highestBid,
      leadingBidId: live.bids.leadingBidId,
    });
  }, {
    isolationLevel: 'Serializable',
    maxWait: 5000,
    timeout: 15000,
  });
}
