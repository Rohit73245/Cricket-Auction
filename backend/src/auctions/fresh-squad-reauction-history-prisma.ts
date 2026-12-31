import { FRESH_SQUAD_BIDDING_MS } from './fresh-squad-live-timer.policy.js';
import { ConflictException } from '@nestjs/common';

import type { Prisma } from '../../generated/prisma/client.js';

import {
  reconcileFreshSquadReauctionAccounting,
} from './fresh-squad-reauction-accounting.policy.js';

import {
  verifyFreshSquadReauctionBidHistory,
} from './fresh-squad-reauction-bid-history.policy.js';

import {
  exactSnapshotDecimal,
} from './auction-snapshot-publication-prisma.js';

import {
  verifyFreshSquadReauctionLiveState,
} from './fresh-squad-reauction-live-state.policy.js';

type AccountingInput =
  Parameters<typeof reconcileFreshSquadReauctionAccounting>[0];

type BidInput =
  Parameters<typeof verifyFreshSquadReauctionBidHistory>[0];

type Input = Readonly<{
  auctionId: string;
  allowCurrentDraft?: boolean;
  expectedFinalizedRoundId?: string;
  expectedActiveRoundId?: string;
  originalResults: AccountingInput['originalResults'];
  teams: readonly (
    AccountingInput['teams'][number] &
    BidInput['teams'][number]
  )[];
}>;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reject(reason: string): never {
  throw new ConflictException(reason);
}

function requiredHistoricalMoney(
  value: Parameters<typeof exactSnapshotDecimal>[0],
): string {
  const normalized = exactSnapshotDecimal(value);

  if (
    normalized === null ||
    !/^(0|[1-9][0-9]{0,9})[.][0-9]{2}$/.test(normalized)
  ) {
    reject('Missing or invalid historical monetary value');
  }

  return normalized;
}

function timestamp(value: Date | null): number {
  if (
    !(value instanceof Date) ||
    !Number.isFinite(value.getTime())
  ) {
    reject('Invalid historical round timestamp');
  }

  return value.getTime();
}

/**
 * Internal read-only historical reconciliation.
 *
 * Caller must already hold the parent auction lock and
 * independently verify the original auction inventory,
 * original bid history, team ownership and bound snapshots.
 *
 * Open rounds fail closed by default. An explicitly allowed
 * final DRAFT must be pristine and contain no attempts.
 * FINALIZED requires an exact expected round identity and
 * a pristine immutable queue. ACTIVE rounds remain rejected.
 */
export async function readLockedCompletedReauctionHistory(
  tx: Prisma.TransactionClient,
  input: Input,
) {
  return readVerifiedReauctionHistory(tx, input, new Date());
}

/**
 * Internal read-only paused recovery context.
 *
 * Caller must hold the parent auction lock, enforce WATCH
 * authorization and independently verify persisted pause
 * metadata and the permanently bound official snapshots.
 *
 * This function does not authorize mutations or resume timers.
 */
export async function readLockedPausedReauctionHistory(
  tx: Prisma.TransactionClient,
  input: Input,
  pausedAt: Date,
) {
  const wallClock = Date.now();

  if (
    !UUID.test(input.auctionId) ||
    !(pausedAt instanceof Date) ||
    !Number.isSafeInteger(pausedAt.getTime()) ||
    pausedAt.getTime() <= 0 ||
    pausedAt.getTime() > wallClock ||
    typeof input.expectedActiveRoundId !== 'string' ||
    !UUID.test(input.expectedActiveRoundId) ||
    input.allowCurrentDraft === true ||
    input.expectedFinalizedRoundId !== undefined
  ) {
    reject('Invalid frozen historical recovery context');
  }

  const frozenTime = new Date(pausedAt.getTime());

  const auction = await tx.auction.findUnique({
    where: { id: input.auctionId },
    select: {
      id: true,
      status: true,
      phase: true,
      mode: true,
      format: true,
      emergencyPausedAt: true,
      emergencyPausePhase: true,
      emergencyPauseRemainingMs: true,
      emergencyPausePlayerId: true,
      preparationEndsAt: true,
      finalReviewStartedAt: true,
      finalReviewEndsAt: true,
    },
  });

  if (
    !auction ||
    auction.id !== input.auctionId ||
    auction.status !== 'PAUSED' ||
    auction.phase !== 'BIDDING' ||
    auction.mode !== 'EXISTING_LEAGUE' ||
    auction.format !== 'FRESH_SQUAD' ||
    !(auction.emergencyPausedAt instanceof Date) ||
    auction.emergencyPausedAt.getTime() !== frozenTime.getTime() ||
    auction.emergencyPausePhase !== 'BIDDING' ||
    typeof auction.emergencyPausePlayerId !== 'string' ||
    !UUID.test(auction.emergencyPausePlayerId) ||
    typeof auction.emergencyPauseRemainingMs !== 'number' ||
    !Number.isSafeInteger(auction.emergencyPauseRemainingMs) ||
    auction.emergencyPauseRemainingMs <= 0 ||
    auction.emergencyPauseRemainingMs > FRESH_SQUAD_BIDDING_MS ||
    auction.preparationEndsAt !== null ||
    auction.finalReviewStartedAt !== null ||
    auction.finalReviewEndsAt !== null
  ) {
    reject('Invalid persisted frozen historical state');
  }

  const history = await readVerifiedReauctionHistory(
    tx,
    input,
    frozenTime,
  );

  const live = history.activeState;

  if (
    !live ||
    history.auctionId !== auction.id ||
    history.currentActiveId !== input.expectedActiveRoundId ||
    live.auctionPlayerId !== auction.emergencyPausePlayerId ||
    live.expired ||
    live.queue.biddingEndsAtMs - frozenTime.getTime() !==
      auction.emergencyPauseRemainingMs
  ) {
    reject('Frozen historical recovery identity mismatch');
  }

  return history;
}

async function readVerifiedReauctionHistory(
  tx: Prisma.TransactionClient,
  input: Input,
  now: Date,
) {
  if (!UUID.test(input.auctionId)) {
    reject('Invalid historical auction identity');
  }


  const rounds = await tx.reauctionRound.findMany({
    where: { auctionId: input.auctionId },
    orderBy: { roundNumber: 'asc' },
  });

  const roundIds = new Set<string>();

  const completedRounds = new Map<
    string,
    (typeof rounds)[number]
  >();

  let previousCompletedAt = 0;
  let currentDraftId: string | null = null;
  let currentFinalizedId: string | null = null;
  let currentActiveRound: (typeof rounds)[number] | null = null;

  if (
    input.expectedActiveRoundId !== undefined &&
    (
      !UUID.test(input.expectedActiveRoundId) ||
      input.allowCurrentDraft === true ||
      input.expectedFinalizedRoundId !== undefined
    )
  ) {
    reject('Invalid active history authorization');
  }

  if (
    input.expectedFinalizedRoundId !== undefined &&
    (
      !UUID.test(input.expectedFinalizedRoundId) ||
      input.allowCurrentDraft === true
    )
  ) {
    reject('Invalid finalized history authorization');
  }

  for (let index = 0; index < rounds.length; index++) {
    const round = rounds[index];

    if (
      round.auctionId !== input.auctionId ||
      !UUID.test(round.id) ||
      roundIds.has(round.id) ||
      round.roundNumber !== index + 1
    ) {
      reject('Invalid historical round identity');
    }

    roundIds.add(round.id);

    const created = timestamp(round.createdAt);

    if (round.status === 'DRAFT') {
      if (
        input.allowCurrentDraft !== true ||
        currentDraftId !== null ||
        index !== rounds.length - 1 ||
        created < previousCompletedAt ||
        created > now.getTime() ||
        round.finalizedAt !== null ||
        round.startedAt !== null ||
        round.completedAt !== null
      ) {
        reject('Invalid current historical draft');
      }

      currentDraftId = round.id;
      continue;
    }

    if (round.status === 'FINALIZED') {
      if (
        round.id !== input.expectedFinalizedRoundId ||
        currentFinalizedId !== null ||
        index !== rounds.length - 1 ||
        created < previousCompletedAt ||
        timestamp(round.finalizedAt) < created ||
        timestamp(round.finalizedAt) > now.getTime() ||
        round.startedAt !== null ||
        round.completedAt !== null
      ) {
        reject('Invalid current finalized round');
      }

      currentFinalizedId = round.id;
      continue;
    }

    if (round.status === 'ACTIVE' &&
        input.expectedActiveRoundId !== undefined) {
      if (
        round.id !== input.expectedActiveRoundId ||
        currentActiveRound !== null ||
        index !== rounds.length - 1 ||
        created < previousCompletedAt ||
        timestamp(round.finalizedAt) < created ||
        timestamp(round.startedAt) <
          timestamp(round.finalizedAt) ||
        timestamp(round.startedAt) > now.getTime() ||
        round.completedAt !== null
      ) {
        reject('Invalid current active round');
      }

      currentActiveRound = round;
      continue;
    }

    const completed = timestamp(round.completedAt);

    if (
      created < previousCompletedAt ||
      completed < created ||
      completed > now.getTime()
    ) {
      reject('Invalid historical round chronology');
    }

    if (round.status === 'CANCELLED') {
      if (
        round.finalizedAt !== null ||
        round.startedAt !== null
      ) {
        reject('Cancelled round contains activation data');
      }
    } else if (round.status === 'COMPLETED') {
      const finalized = timestamp(round.finalizedAt);
      const started = round.startedAt === null
        ? finalized
        : timestamp(round.startedAt);

      if (
        finalized < created ||
        started < finalized ||
        completed < started
      ) {
        reject('Invalid completed round lifecycle');
      }

      completedRounds.set(round.id, round);
    } else {
      reject('Open reauction round requires live-state reader');
    }

    previousCompletedAt = completed;
  }

  if (
    input.expectedFinalizedRoundId !== undefined &&
    currentFinalizedId !== input.expectedFinalizedRoundId
  ) {
    reject('Expected finalized round is missing');
  }

  if (
    input.expectedActiveRoundId !== undefined &&
    currentActiveRound?.id !== input.expectedActiveRoundId
  ) {
    reject('Expected active round is missing');
  }

  const playerIds = input.originalResults.map(
    player => player.auctionPlayerId,
  );

  const teamIds = input.teams.map(team => team.teamId);

  const attempts = await tx.reauctionAttempt.findMany({
    where: {
      OR: [
        { auctionId: input.auctionId },
        { roundId: { in: [...roundIds] } },
        { auctionPlayerId: { in: playerIds } },
        { teamId: { in: teamIds } },
      ],
    },
    orderBy: [
      { roundId: 'asc' },
      { queueOrder: 'asc' },
    ],
  });

  const attemptsByRound = new Map<
    string,
    (typeof attempts)[number][]
  >();

  const attemptIds = new Set<string>();

  const accountingAttempts:
    AccountingInput['attempts'][number][] = [];

  const bidAttempts:
    BidInput['attempts'][number][] = [];

  const finalizedAttempts: (typeof attempts)[number][] = [];
  const finalizedPlayerIds = new Set<string>();
  const activeAttempts: (typeof attempts)[number][] = [];

  for (const attempt of attempts) {
    if (
      currentFinalizedId !== null &&
      attempt.roundId === currentFinalizedId
    ) {
      const original = input.originalResults.find(
        player => player.auctionPlayerId === attempt.auctionPlayerId,
      );

      if (
        attempt.auctionId !== input.auctionId ||
        !UUID.test(attempt.id) ||
        attemptIds.has(attempt.id) ||
        finalizedPlayerIds.has(attempt.auctionPlayerId) ||
        !original ||
        original.status !== 'UNSOLD' ||
        requiredHistoricalMoney(attempt.basePrice) !== original.basePrice ||
        attempt.status !== 'QUEUED' ||
        attempt.teamId !== null ||
        attempt.soldPrice !== null ||
        attempt.biddingStartedAt !== null ||
        attempt.biddingEndsAt !== null ||
        attempt.completedAt !== null
      ) {
        reject('Invalid finalized reauction attempt');
      }

      attemptIds.add(attempt.id);
      finalizedPlayerIds.add(attempt.auctionPlayerId);
      finalizedAttempts.push(attempt);
      continue;
    }
    const belongsToActive =
      currentActiveRound !== null &&
      attempt.roundId === currentActiveRound.id;

    if (belongsToActive) {
      if (
        attempt.auctionId !== input.auctionId ||
        !UUID.test(attempt.id) ||
        attemptIds.has(attempt.id)
      ) {
        reject('Invalid active attempt identity');
      }

      activeAttempts.push(attempt);

      if (
        attempt.status === 'LIVE' ||
        attempt.status === 'QUEUED'
      ) {
        attemptIds.add(attempt.id);
        continue;
      }

      if (
        attempt.status !== 'SOLD' &&
        attempt.status !== 'UNSOLD'
      ) {
        reject('Invalid active attempt status');
      }
    }

    const round = belongsToActive
      ? currentActiveRound
      : completedRounds.get(attempt.roundId);

    if (
      !round ||
      attempt.auctionId !== input.auctionId ||
      !UUID.test(attempt.id) ||
      attemptIds.has(attempt.id)
    ) {
      reject('Attempt references invalid completed round');
    }

    attemptIds.add(attempt.id);

    if (
      attempt.status !== 'SOLD' &&
      attempt.status !== 'UNSOLD' &&
      attempt.status !== 'NOT_AUCTIONED'
    ) {
      reject('Completed round contains unresolved attempt');
    }

    if (attempt.status !== 'NOT_AUCTIONED') {
      if (
        timestamp(attempt.biddingStartedAt) <
          timestamp(round.startedAt) ||
        timestamp(attempt.completedAt) >
          (belongsToActive
            ? now.getTime()
            : timestamp(round.completedAt))
      ) {
        reject('Attempt outside historical round window');
      }
    }

    const basePrice = requiredHistoricalMoney(
      attempt.basePrice,
    );

    const soldPrice = attempt.soldPrice === null
      ? null
      : requiredHistoricalMoney(attempt.soldPrice);

    accountingAttempts.push({
      attemptId: attempt.id,
      auctionPlayerId: attempt.auctionPlayerId,
      roundNumber: round.roundNumber,
      status: attempt.status,
      basePrice,
      soldPrice,
      teamId: attempt.teamId,
    });

    bidAttempts.push({
      attemptId: attempt.id,
      auctionId: attempt.auctionId,
      auctionPlayerId: attempt.auctionPlayerId,
      status: attempt.status,
      basePrice,
      soldPrice,
      teamId: attempt.teamId,
      biddingStartedAt: attempt.biddingStartedAt,
      biddingEndsAt: attempt.biddingEndsAt,
      completedAt: attempt.completedAt,
    });

    const group = attemptsByRound.get(round.id) ?? [];

    group.push(attempt);

    attemptsByRound.set(round.id, group);
  }

  for (const round of completedRounds.values()) {
    const group = attemptsByRound.get(round.id);

    if (!group?.length) {
      reject('Completed round has no attempts');
    }

    group.sort((a, b) => a.queueOrder - b.queueOrder);

    let omittedSeen = false;
    let previousEnd = timestamp(
      round.startedAt ?? round.finalizedAt,
    );

    for (let index = 0; index < group.length; index++) {
      const attempt = group[index];

      if (attempt.queueOrder !== index + 1) {
        reject('Invalid historical queue order');
      }

      if (attempt.status === 'NOT_AUCTIONED') {
        omittedSeen = true;
      } else {
        if (
          omittedSeen ||
          timestamp(attempt.biddingStartedAt) <
            previousEnd
        ) {
          reject('Historical attempts overlap or skip queue');
        }

        previousEnd = timestamp(attempt.completedAt);
      }
    }
  }

  if (currentFinalizedId !== null) {
    finalizedAttempts.sort((a, b) => a.queueOrder - b.queueOrder);

    if (
      finalizedAttempts.length === 0 ||
      finalizedAttempts.some(
        (attempt, index) => attempt.queueOrder !== index + 1,
      )
    ) {
      reject('Invalid finalized queue order');
    }
  }

  // NOT_AUCTIONED is reserved for terminal queue omission.
  // A subsequent round after such an omission is invalid.
  for (const attempt of accountingAttempts) {
    if (
      attempt.status === 'NOT_AUCTIONED' &&
      attempt.roundNumber !== rounds.length
    ) {
      reject('Historical round exists after terminal queue omission');
    }
  }

  const bids = await tx.bid.findMany({
    where: {
      reauctionAttemptId: { not: null },
      OR: [
        { auctionId: input.auctionId },
        { reauctionAttemptId: { in: [...attemptIds] } },
        { auctionPlayerId: { in: playerIds } },
        { teamId: { in: teamIds } },
      ],
    },
    orderBy: [
      { createdAt: 'asc' },
      { id: 'asc' },
    ],
  });

  const finalizedAttemptIds = new Set(
    finalizedAttempts.map(attempt => attempt.id),
  );

  if (
    bids.some(bid =>
      bid.reauctionAttemptId !== null &&
      finalizedAttemptIds.has(bid.reauctionAttemptId),
    )
  ) {
    reject('Finalized queue contains premature bids');
  }

  // Bid identities must remain unique across historical
  // and active attempts, including invalid bids.
  const globalBidIds = new Set<string>();

  for (const bid of bids) {
    if (
      !UUID.test(bid.id) ||
      globalBidIds.has(bid.id)
    ) {
      reject('Duplicate or invalid global bid identity');
    }

    globalBidIds.add(bid.id);
  }

  let activeState:
    ReturnType<typeof verifyFreshSquadReauctionLiveState> |
    null = null;

  const activeLiveIds = new Set(
    activeAttempts
      .filter(attempt => attempt.status === 'LIVE')
      .map(attempt => attempt.id),
  );

  if (currentActiveRound !== null) {
    const unavailablePlayers = new Set<string>();

    for (const attempt of accountingAttempts) {
      if (
        attempt.roundNumber < currentActiveRound.roundNumber &&
        (
          attempt.status === 'SOLD' ||
          attempt.status === 'NOT_AUCTIONED'
        )
      ) {
        unavailablePlayers.add(attempt.auctionPlayerId);
      }
    }

    activeState = verifyFreshSquadReauctionLiveState({
      queue: {
        auctionId: input.auctionId,
        expectedRoundId: currentActiveRound.id,
        round: currentActiveRound,
        attempts: activeAttempts.map(attempt => ({
          ...attempt,
          basePrice: requiredHistoricalMoney(
            attempt.basePrice,
          ),
          soldPrice: attempt.soldPrice === null
            ? null
            : requiredHistoricalMoney(attempt.soldPrice),
        })),
        originalResults: input.originalResults,
        previouslyPurchasedPlayerIds: [
          ...unavailablePlayers,
        ],
        teamIds,
        now,
      },
      teams: input.teams,
      liveBids: bids
        .filter(bid =>
          bid.reauctionAttemptId !== null &&
          activeLiveIds.has(bid.reauctionAttemptId),
        )
        .map(bid => ({
          id: bid.id,
          auctionId: bid.auctionId,
          auctionPlayerId: bid.auctionPlayerId,
          reauctionAttemptId: bid.reauctionAttemptId,
          teamId: bid.teamId,
          amount: requiredHistoricalMoney(bid.amount),
          status: bid.status,
          createdAt: bid.createdAt,
        })),
    });
  }

  const verifiedBids =
    verifyFreshSquadReauctionBidHistory({
      auctionId: input.auctionId,
      attempts: bidAttempts,
      teams: input.teams,
      now,
      bids: bids
        .filter(bid =>
          bid.reauctionAttemptId === null ||
          !activeLiveIds.has(bid.reauctionAttemptId),
        )
        .map(bid => ({
        id: bid.id,
        auctionId: bid.auctionId,
        auctionPlayerId: bid.auctionPlayerId,
        reauctionAttemptId: bid.reauctionAttemptId,
        teamId: bid.teamId,
        amount: requiredHistoricalMoney(bid.amount),
        status: bid.status,
        createdAt: bid.createdAt,
      })),
    });

  const accounting =
    reconcileFreshSquadReauctionAccounting({
      originalResults: input.originalResults,
      attempts: accountingAttempts,
      teams: input.teams,
    });

  const purchased = new Set(
    accounting.flatMap(team => team.purchasedPlayerIds),
  );

  const retired = new Set(
    accountingAttempts
      .filter(attempt => attempt.status === 'NOT_AUCTIONED')
      .map(attempt => attempt.auctionPlayerId),
  );

  const remainingUnsoldPlayerIds =
    input.originalResults
      .filter(player =>
        player.status === 'UNSOLD' &&
        !purchased.has(player.auctionPlayerId) &&
        !retired.has(player.auctionPlayerId),
      )
      .map(player => player.auctionPlayerId)
      .sort();

  const remaining = new Set(remainingUnsoldPlayerIds);

  if (
    finalizedAttempts.some(
      attempt => !remaining.has(attempt.auctionPlayerId),
    )
  ) {
    reject('Finalized queue contains retired or purchased player');
  }

  return Object.freeze({
    auctionId: input.auctionId,
    currentFinalizedId,
    currentActiveId: currentActiveRound?.id ?? null,
    activeState,
    finalizedQueue: Object.freeze(
      finalizedAttempts.map(attempt => Object.freeze({
        id: attempt.id,
        auctionPlayerId: attempt.auctionPlayerId,
        queueOrder: attempt.queueOrder,
        status: attempt.status,
        basePrice: requiredHistoricalMoney(attempt.basePrice),
      })),
    ),
    roundCount: rounds.length,
    completedRoundCount: completedRounds.size,
    currentDraftId,
    attemptCount: attempts.length,
    accounting,
    verifiedBids,
    remainingUnsoldPlayerIds:
      Object.freeze(remainingUnsoldPlayerIds),
  });
}
