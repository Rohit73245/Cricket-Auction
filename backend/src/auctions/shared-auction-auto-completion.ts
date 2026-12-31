import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  readOfficialFreshSquadPostSettlementState,
} from './shared-auction-squad-declaration-state.js';

import {
  assertSquadCompletionAllowed,
} from './shared-auction-squad-completion.policy.js';

/**
 * Internal automatic squad completion operation.
 *
 * Caller must hold the parent auction lock and execute
 * inside the same transaction as the validated winning
 * purchase, after purse deduction and SOLD persistence.
 *
 * This operation does not authorize users, open a new
 * transaction, activate players or complete the auction.
 */
export async function completeFreshSquadAtMaximum(
  tx: Prisma.TransactionClient,
  auctionId: string,
  teamId: string,
  settledPlayerId: string,
) {
  const state =
    await readOfficialFreshSquadPostSettlementState(
      tx,
      auctionId,
      teamId,
      settledPlayerId,
    );

  if (
    state.auctionId !== auctionId ||
    state.teamId !== teamId ||
    state.phase !== 'BIDDING' ||
    !state.ownerUserId
  ) {
    throw new ConflictException(
      'Invalid automatic squad completion state.',
    );
  }

  if (
    !Number.isSafeInteger(state.squadSize) ||
    state.squadSize < 0 ||
    !Number.isSafeInteger(state.minimumSquadSize) ||
    state.minimumSquadSize < 0 ||
    (
      state.maximumSquadSize !== null &&
      (
        !Number.isSafeInteger(state.maximumSquadSize) ||
        state.maximumSquadSize < state.minimumSquadSize ||
        state.squadSize > state.maximumSquadSize
      )
    ) ||
    state.hasOutstandingLeadingBid !== false ||
    state.hasOutstandingRtmObligation !== false ||
    typeof state.mandatoryCompositionSatisfied !== 'boolean'
  ) {
    throw new ConflictException(
      'Invalid post-settlement squad eligibility.',
    );
  }

  if (
    state.maximumSquadSize === null ||
    state.squadSize < state.maximumSquadSize
  ) {
    return null;
  }

  assertSquadCompletionAllowed(
    {
      squadSize: state.squadSize,
      minimumSquadSize: state.minimumSquadSize,
      maximumSquadSize: state.maximumSquadSize,
      mandatoryCompositionSatisfied:
        state.mandatoryCompositionSatisfied,
      hasUnresolvedLeadingBid:
        state.hasOutstandingLeadingBid,
      hasUnresolvedRtmObligation:
        state.hasOutstandingRtmObligation,
      alreadyCompleted: false,
    },
    'AUTO_MAXIMUM',
  );

  const completedAt = new Date();

  const updated = await tx.auctionTeam.updateMany({
    where: {
      id: teamId,
      auctionId,
      ownerUserId: state.ownerUserId,
      squadCompletedAt: null,
      squadCompletionSource: null,
    },
    data: {
      squadCompletedAt: completedAt,
      squadCompletionSource: 'AUTO_MAXIMUM',
    },
  });

  if (updated.count !== 1) {
    throw new ConflictException(
      'Squad state changed during automatic completion.',
    );
  }

  return Object.freeze({
    auctionId,
    teamId,
    squadCompleted: true as const,
    squadCompletedAt: completedAt.toISOString(),
    squadCompletionSource: 'AUTO_MAXIMUM' as const,
    squadSize: state.squadSize,
    overseasCount: state.overseasCount,
  });
}
