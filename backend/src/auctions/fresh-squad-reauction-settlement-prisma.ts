import {
  finishLockedReauctionQueueForReview,
} from './fresh-squad-reauction-terminal-queue-prisma.js';

import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  readLockedFreshSquadReauctionEligibility,
} from './fresh-squad-reauction-eligibility-prisma.js';

import {
  validateFreshSquadReauctionSettlement,
} from './fresh-squad-reauction-settlement.policy.js';

import {
  planFreshSquadReauctionProgression,
} from './fresh-squad-reauction-progression.policy.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reject(reason: string): never {
  throw new ConflictException(
    `Reauction transaction rejected: ${reason}`,
  );
}

/**
 * Internal settlement operation.
 *
 * Requires a serializable transaction and the
 * auction parent lock.
 *
 * The caller must allow every exception to escape
 * the transaction so that all writes roll back.
 *
 * No public endpoint or scheduler is enabled.
 */
export async function settleLockedFreshSquadReauctionAttempt(
  tx: Prisma.TransactionClient,
  input: {
    auctionId: string;
    roundId: string;
    attemptId: string;
  },
) {
  for (const value of [
    input.auctionId,
    input.roundId,
    input.attemptId,
  ]) {
    if (
      typeof value !== 'string' ||
      !UUID.test(value)
    ) {
      reject('invalid settlement identity');
    }
  }

  const state =
    await readLockedFreshSquadReauctionEligibility(
      tx,
      input.auctionId,
      undefined,
      input.roundId,
    );

  const now = new Date();

  const decision =
    validateFreshSquadReauctionSettlement(
      state,
      {
        ...input,
        now,
      },
    );

  const round = await tx.reauctionRound.findFirst({
    where: {
      id: input.roundId,
      auctionId: input.auctionId,
      status: 'ACTIVE',
    },
  });

  if (
    !round ||
    round.id !== input.roundId ||
    round.auctionId !== input.auctionId ||
    round.status !== 'ACTIVE' ||
    !round.startedAt ||
    !round.finalizedAt ||
    round.completedAt !== null
  ) {
    reject('active round unavailable');
  }

  const attempts = await tx.reauctionAttempt.findMany({
    where: {
      auctionId: input.auctionId,
      roundId: input.roundId,
    },
    orderBy: {
      queueOrder: 'asc',
    },
  });

  if (attempts.some(attempt =>
    attempt.auctionId !== input.auctionId ||
    attempt.roundId !== input.roundId
  )) {
    reject('foreign attempt in settlement queue');
  }

  const liveAttempts = attempts.filter(
    attempt => attempt.status === 'LIVE',
  );

  if (
    liveAttempts.length !== 1 ||
    liveAttempts[0].id !== input.attemptId
  ) {
    reject('live attempt identity mismatch');
  }

  const live = liveAttempts[0];

  if (
    live.auctionPlayerId !== decision.auctionPlayerId ||
    !live.biddingStartedAt ||
    !live.biddingEndsAt ||
    live.biddingEndsAt.getTime() !==
      decision.biddingEndsAtMs ||
    live.completedAt !== null ||
    live.teamId !== null ||
    live.soldPrice !== null
  ) {
    reject('live attempt changed');
  }

  const completedBefore = state.trustedTeams.filter(
    team => team.completed,
  ).length;

  let autoComplete = false;

  if (decision.status === 'SOLD') {
    const winner = state.trustedTeams.find(
      team => team.teamId === decision.teamId,
    );

    if (!winner || winner.completed) {
      reject('winning team unavailable');
    }

    const maximum = state.rules.maximumSquadSize;

    autoComplete =
      maximum !== null &&
      winner.currentSquadSize + 1 === maximum;

    if (
      autoComplete &&
      winner.currentSquadSize + 1 <
        state.rules.minimumSquadSize
    ) {
      reject('maximum squad violates minimum size');
    }
  }

  const completedAfter =
    completedBefore + (autoComplete ? 1 : 0);

  const plannedQueue = attempts.map(attempt => ({
    id: attempt.id,
    queueOrder: attempt.queueOrder,
    status:
      attempt.id === input.attemptId
        ? decision.status
        : attempt.status,
  }));

  const progression =
    planFreshSquadReauctionProgression({
      roundStatus: 'ACTIVE',
      emergencyPaused: false,
      totalTeams: state.trustedTeams.length,
      completedTeams: completedAfter,
      attempts: plannedQueue,
    });


  if (
    progression.action !== 'ACTIVATE_NEXT' &&
    progression.action !== 'ROUND_COMPLETE' &&
    progression.action !== 'FINAL_REVIEW_REQUIRED'
  ) {
    reject('unsupported settlement progression');
  }

  if (decision.status === 'SOLD') {
    const purseUpdate = await tx.auctionTeam.updateMany({
      where: {
        id: decision.teamId,
        auctionId: input.auctionId,
        remainingPurse:
          decision.remainingPurseBefore,
        squadCompletedAt: null,
        squadCompletionSource: null,
      },
      data: {
        remainingPurse:
          decision.remainingPurseAfter,
        ...(autoComplete
          ? {
              squadCompletedAt: now,
              squadCompletionSource:
                'AUTO_MAXIMUM' as const,
            }
          : {}),
      },
    });

    if (purseUpdate.count !== 1) {
      reject('winning team purse changed');
    }
  }

  const settled = await tx.reauctionAttempt.updateMany({
    where: {
      id: input.attemptId,
      auctionId: input.auctionId,
      roundId: input.roundId,
      auctionPlayerId: decision.auctionPlayerId,
      status: 'LIVE',
      biddingStartedAt: live.biddingStartedAt,
      biddingEndsAt: live.biddingEndsAt,
      completedAt: null,
      teamId: null,
      soldPrice: null,
    },
    data: {
      status: decision.status,
      teamId: decision.teamId,
      soldPrice: decision.soldPrice,
      completedAt: now,
    },
  });

  if (settled.count !== 1) {
    reject('attempt settlement compare-and-set failed');
  }

  function verifyTeamAccounting(
    verified: Awaited<
      ReturnType<typeof readLockedFreshSquadReauctionEligibility>
    >,
  ): void {
    if (
      verified.auctionId !== input.auctionId ||
      verified.trustedTeams.length !== state.trustedTeams.length ||
      verified.trustedTeams.filter(team => team.completed).length !==
        completedAfter
    ) {
      reject('post-settlement team count mismatch');
    }

    for (const before of state.trustedTeams) {
      const matches = verified.trustedTeams.filter(
        team => team.teamId === before.teamId,
      );

      if (matches.length !== 1) {
        reject('post-settlement team identity mismatch');
      }

      const after = matches[0];
      const purchased =
        decision.status === 'SOLD' &&
        decision.teamId === before.teamId;

      const candidate = state.verifiedCandidates.find(
        player =>
          player.auctionPlayerId === decision.auctionPlayerId,
      );

      if (purchased && !candidate) {
        reject('settled candidate unavailable');
      }

      const expectedSize =
        before.currentSquadSize + (purchased ? 1 : 0);

      const expectedOverseas =
        before.currentOverseasPlayers +
        (purchased && candidate?.isOverseas === true ? 1 : 0);

      const expectedPurse =
        purchased
          ? decision.remainingPurseAfter
          : before.remainingPurse;

      const expectedCompleted =
        before.completed || (purchased && autoComplete);

      if (
        after.currentSquadSize !== expectedSize ||
        after.currentOverseasPlayers !== expectedOverseas ||
        after.remainingPurse !== expectedPurse ||
        after.completed !== expectedCompleted
      ) {
        reject('post-settlement team accounting mismatch');
      }
    }
  }

  let nextAttemptId: string | null = null;
  let nextDeadline: Date | null = null;

  if (progression.action === 'ACTIVATE_NEXT') {
    const next = attempts.find(
      attempt => attempt.id === progression.attemptId,
    );

    if (
      !next ||
      next.status !== 'QUEUED' ||
      next.queueOrder !== live.queueOrder + 1 ||
      next.teamId !== null ||
      next.soldPrice !== null ||
      next.biddingStartedAt !== null ||
      next.biddingEndsAt !== null ||
      next.completedAt !== null
    ) {
      reject('next attempt is not pristine');
    }

    const nextStart = new Date();

    nextDeadline = new Date(
      nextStart.getTime() +
      progression.biddingDurationMs,
    );

    const activated =
      await tx.reauctionAttempt.updateMany({
        where: {
          id: next.id,
          auctionId: input.auctionId,
          roundId: input.roundId,
          auctionPlayerId: next.auctionPlayerId,
          queueOrder: next.queueOrder,
          status: 'QUEUED',
          teamId: null,
          soldPrice: null,
          biddingStartedAt: null,
          biddingEndsAt: null,
          completedAt: null,
        },
        data: {
          status: 'LIVE',
          biddingStartedAt: nextStart,
          biddingEndsAt: nextDeadline,
        },
      });

    if (activated.count !== 1) {
      reject('next attempt activation failed');
    }

    nextAttemptId = next.id;

    const verified =
      await readLockedFreshSquadReauctionEligibility(
        tx,
        input.auctionId,
        undefined,
        input.roundId,
      );

    if (
      verified.auctionId !== input.auctionId ||
      !verified.activeState ||
      verified.activeState.auctionId !== input.auctionId ||
      verified.activeState.roundId !== input.roundId ||
      verified.activeState.auctionPlayerId !== next.auctionPlayerId ||
      verified.activeState.queue.biddingEndsAtMs !==
        nextDeadline.getTime() ||
      verified.activeState.expired !== false ||
      verified.activeState.liveAttemptId !== next.id ||
      verified.activeState.leadingTeamId !== null ||
      verified.activeState.highestBid !== null
    ) {
      reject('post-settlement live state mismatch');
    }

    verifyTeamAccounting(verified);
  } else if (progression.action === 'FINAL_REVIEW_REQUIRED') {
    await finishLockedReauctionQueueForReview(
      tx,
      {
        auctionId: input.auctionId,
        roundId: input.roundId,
      },
      async () => {
        const verified =
          await readLockedFreshSquadReauctionEligibility(
            tx,
            input.auctionId,
          );

        if (
          verified.auctionId !== input.auctionId ||
          verified.activeState !== null
        ) {
          reject('terminal settlement state mismatch');
        }

        verifyTeamAccounting(verified);
      },
    );
  } else {
    const completed =
      await tx.reauctionRound.updateMany({
        where: {
          id: input.roundId,
          auctionId: input.auctionId,
          status: 'ACTIVE',
          startedAt: round.startedAt,
          finalizedAt: round.finalizedAt,
          completedAt: null,
        },
        data: {
          status: 'COMPLETED',
          completedAt: now,
        },
      });

    if (completed.count !== 1) {
      reject('round completion failed');
    }

    const verified =
      await readLockedFreshSquadReauctionEligibility(
        tx,
        input.auctionId,
      );

    if (
      verified.auctionId !== input.auctionId ||
      verified.activeState !== null
    ) {
      reject('post-settlement round state mismatch');
    }

    verifyTeamAccounting(verified);
  }

  return Object.freeze({
    auctionId: input.auctionId,
    roundId: input.roundId,
    attemptId: input.attemptId,
    auctionPlayerId: decision.auctionPlayerId,
    status: decision.status,
    teamId: decision.teamId,
    soldPrice: decision.soldPrice,
    winningBidId: decision.winningBidId,
    autoCompletedTeam: autoComplete,
    completedAt: now.toISOString(),
    nextAttemptId,
    nextBiddingEndsAt:
      nextDeadline?.toISOString() ?? null,
    roundCompleted:
      progression.action === 'ROUND_COMPLETE' ||
      progression.action === 'FINAL_REVIEW_REQUIRED',
  });
}
