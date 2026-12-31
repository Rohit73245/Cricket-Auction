import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  readOfficialFreshSquadAllTeamsState,
} from './shared-auction-all-teams-state.js';

import {
  FINAL_REVIEW_DURATION_MS,
  planSquadCompletionTransition,
} from './shared-auction-final-review.policy.js';

import {
  assertSharedAuctionMutationAllowed,
} from './shared-auction-mutation.policy.js';

type ReadContext = NonNullable<
  Parameters<
    typeof readOfficialFreshSquadAllTeamsState
  >[2]
>;

function reject(reason: string): never {
  throw new ConflictException(
    `Invalid final review transition: ${reason}.`,
  );
}

function validDate(value: unknown): value is Date {
  return (
    value instanceof Date &&
    Number.isFinite(value.getTime())
  );
}

export type FinalReviewEntryResult =
  | {
      readonly action: 'CONTINUE';
      readonly allowNewPlayerActivation: true;
    }
  | {
      readonly action: 'RESOLVE_OUTSTANDING';
      readonly allowNewPlayerActivation: false;
    }
  | {
      readonly action:
        | 'ENTER_FINAL_REVIEW'
        | 'ALREADY_IN_FINAL_REVIEW';
      readonly allowNewPlayerActivation: false;
      readonly auctionId: string;
      readonly phase: 'FINAL_REVIEW';
      readonly finalReviewStartedAt: string;
      readonly finalReviewEndsAt: string;
      readonly durationMs: number;
    };

/**
 * Internal lifecycle adapter.
 *
 * The caller must already hold the parent auction
 * lock and supply the same transaction used for
 * declaration or settlement.
 *
 * No independent transaction is opened here.
 * No user authorization or event publication occurs.
 *
 * This adapter does not close an auction or classify
 * unpresented players.
 */
export async function enterFreshSquadFinalReview(
  tx: Prisma.TransactionClient,
  auctionId: string,
  context: ReadContext = { kind: 'LIVE' },
): Promise<FinalReviewEntryResult> {
  if (
    typeof auctionId !== 'string' ||
    auctionId.length === 0 ||
    auctionId.trim() !== auctionId ||
    !context ||
    (
      context.kind !== 'LIVE' &&
      context.kind !== 'POST_SETTLEMENT'
    ) ||
    (
      context.kind === 'POST_SETTLEMENT' &&
      (
        typeof context.settledPlayerId !== 'string' ||
        context.settledPlayerId.length === 0 ||
        context.settledPlayerId.trim() !==
          context.settledPlayerId
      )
    )
  ) {
    reject('invalid request context');
  }

  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  if (
    !auction ||
    auction.id !== auctionId ||
    auction.format !== 'FRESH_SQUAD' ||
    auction.mode !== 'EXISTING_LEAGUE' ||
    auction.status !== 'ACTIVE' ||
    !validDate(auction.configurationLockedAt) ||
    !validDate(auction.queueFinalizedAt) ||
    auction.queueFinalizedAt.getTime() <
      auction.configurationLockedAt.getTime() ||
    !auction.datasetId ||
    !auction.rulebookId
  ) {
    reject('invalid locked Fresh Squad auction');
  }

  // A retry must never restart or extend the timer.
  // Existing review metadata is returned without
  // modifying the auction.
  if (auction.phase === 'FINAL_REVIEW') {
    const started = auction.finalReviewStartedAt;
    const ends = auction.finalReviewEndsAt;

    if (
      !validDate(started) ||
      !validDate(ends) ||
      started.getTime() > Date.now() ||
      ends.getTime() - started.getTime() !==
        FINAL_REVIEW_DURATION_MS ||
      auction.preparationEndsAt !== null ||
      auction.emergencyPausedAt !== null ||
      auction.emergencyPauseRemainingMs !== null ||
      auction.emergencyPausePhase !== null ||
      auction.emergencyPausePlayerId !== null
    ) {
      reject('invalid persisted final review');
    }

    const liveCount = await tx.auctionPlayer.count({
      where: {
        auctionId,
        status: 'LIVE',
      },
    });

    if (liveCount !== 0) {
      reject('unexpected live player during final review');
    }

    return Object.freeze({
      action: 'ALREADY_IN_FINAL_REVIEW',
      allowNewPlayerActivation: false,
      auctionId,
      phase: 'FINAL_REVIEW',
      finalReviewStartedAt: started.toISOString(),
      finalReviewEndsAt: ends.toISOString(),
      durationMs: FINAL_REVIEW_DURATION_MS,
    });
  }

  if (
    auction.phase !== 'BIDDING' &&
    auction.phase !== 'SET_PREPARATION'
  ) {
    reject('unsupported entry phase');
  }

  assertSharedAuctionMutationAllowed(
    auction,
    auction.phase,
  );

  if (
    auction.finalReviewStartedAt !== null ||
    auction.finalReviewEndsAt !== null
  ) {
    reject('unexpected existing review metadata');
  }

  const state =
    await readOfficialFreshSquadAllTeamsState(
      tx,
      auctionId,
      context,
    );

  if (
    state.auctionId !== auctionId ||
    state.phase !== auction.phase
  ) {
    reject('inconsistent trusted completion state');
  }

  const transition = planSquadCompletionTransition(
    state,
    new Date(),
  );

  if (transition.action !== 'ENTER_FINAL_REVIEW') {
    return transition;
  }

  const liveCount = await tx.auctionPlayer.count({
    where: {
      auctionId,
      status: 'LIVE',
    },
  });

  if (liveCount !== 0) {
    reject('unresolved live player');
  }

  const started = new Date(
    transition.finalReviewStartedAt,
  );

  const ends = new Date(
    transition.finalReviewEndsAt,
  );

  // Compare-and-set protects the exact source state.
  // All lifecycle writers must share the parent lock.
  const updated = await tx.auction.updateMany({
    where: {
      id: auctionId,
      format: 'FRESH_SQUAD',
      mode: 'EXISTING_LEAGUE',
      status: 'ACTIVE',
      phase: auction.phase,
      configurationLockedAt:
        auction.configurationLockedAt,
      queueFinalizedAt:
        auction.queueFinalizedAt,
      datasetId: auction.datasetId,
      rulebookId: auction.rulebookId,
      currentSetNumber: auction.currentSetNumber,
      preparationEndsAt: auction.preparationEndsAt,
      finalReviewStartedAt: null,
      finalReviewEndsAt: null,
      emergencyPausedAt: null,
      emergencyPauseRemainingMs: null,
      emergencyPausePhase: null,
      emergencyPausePlayerId: null,
    },
    data: {
      phase: 'FINAL_REVIEW',
      currentSetNumber: null,
      preparationEndsAt: null,
      finalReviewStartedAt: started,
      finalReviewEndsAt: ends,
    },
  });

  if (updated.count !== 1) {
    reject('auction state changed before review entry');
  }

  return Object.freeze({
    ...transition,
    auctionId,
  });
}
