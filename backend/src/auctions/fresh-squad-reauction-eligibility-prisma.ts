import { FRESH_SQUAD_BIDDING_MS } from './fresh-squad-live-timer.policy.js';
import {
  verifyFinalReviewReauctionRequestHistory,
} from './fresh-squad-reauction-request-history.policy.js';

import {
  loadBoundFinalReviewFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  loadBoundLiveFreshSquadSnapshots,
  loadBoundPausedFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  exactAuctionMoney,
  normalizeSharedAuctionRules,
} from './shared-auction-rules.js';

import {
  exactSnapshotDecimal,
} from './auction-snapshot-publication-prisma.js';

import {
  isSquadCompleted,
} from './shared-auction-completed-team.policy.js';

import {
  evaluateFreshSquadReauctionEligibility,
  type ReauctionCandidate,
  type ReauctionTeam,
} from './fresh-squad-reauction-eligibility.policy.js';

import {
  buildFreshSquadInitializationPlan,
} from './fresh-squad-initialization-plan.js';

import {
  readLockedCompletedReauctionHistory,
  readLockedPausedReauctionHistory,
} from './fresh-squad-reauction-history-prisma.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reject(reason: string): never {
  throw new ConflictException(
    `Reauction eligibility rejected: ${reason}`,
  );
}

function money(
  value: Parameters<typeof exactSnapshotDecimal>[0],
): string {
  const result = exactSnapshotDecimal(value);

  if (typeof result !== 'string') {
    reject('invalid monetary value');
  }

  exactAuctionMoney(result);

  return result;
}

function validDate(value: unknown): value is Date {
  return value instanceof Date &&
    Number.isFinite(value.getTime());
}

/**
 * Internal read-only adapter for exhausted original queues.
 *
 * Caller must hold the auction parent lock and retain the
 * same transaction through any subsequent decision.
 *
 * Not an authorization boundary or public endpoint.
 * Does not select, queue or activate any player.
 */
export async function readLockedFreshSquadReauctionEligibility(
  tx: Prisma.TransactionClient,
  auctionId: string,
  expectedFinalizedRoundId?: string,
  expectedActiveRoundId?: string,
) {
  return readVerifiedFreshSquadReauctionEligibility(
    tx,
    auctionId,
    expectedFinalizedRoundId,
    expectedActiveRoundId,
  );
}

/**
 * Internal read-only recovery context.
 * Never use as bidding or settlement authorization.
 */
export async function readLockedPausedFreshSquadReauctionEligibility(
  tx: Prisma.TransactionClient,
  auctionId: string,
  expectedActiveRoundId: string,
  pausedAt: Date,
) {
  if (
    typeof expectedActiveRoundId !== 'string' ||
    !UUID.test(expectedActiveRoundId) ||
    !validDate(pausedAt) ||
    pausedAt.getTime() <= 0 ||
    pausedAt.getTime() > Date.now()
  ) {
    reject('invalid paused recovery context');
  }

  return readVerifiedFreshSquadReauctionEligibility(
    tx,
    auctionId,
    undefined,
    expectedActiveRoundId,
    new Date(pausedAt.getTime()),
  );
}

async function readVerifiedFreshSquadReauctionEligibility(
  tx: Prisma.TransactionClient,
  auctionId: string,
  expectedFinalizedRoundId?: string,
  expectedActiveRoundId?: string,
  pausedAt?: Date,
  finalReview = false,
) {
  if (
    typeof auctionId !== 'string' ||
    auctionId.length !== 36 ||
    !UUID.test(auctionId)
  ) {
    reject('invalid auction identifier');
  }

  if (
    expectedActiveRoundId !== undefined &&
    (
      !UUID.test(expectedActiveRoundId) ||
      expectedFinalizedRoundId !== undefined
    )
  ) {
    reject('invalid active round read mode');
  }

  if (
    finalReview &&
    (
      pausedAt !== undefined ||
      expectedActiveRoundId !== undefined ||
      expectedFinalizedRoundId !== undefined
    )
  ) {
    reject('invalid final review accounting context');
  }

  const snapshot = finalReview
    ? await loadBoundFinalReviewFreshSquadSnapshots(tx, auctionId)
    : pausedAt === undefined
    ? await loadBoundLiveFreshSquadSnapshots(tx, auctionId)
    : await loadBoundPausedFreshSquadSnapshots(tx, auctionId);

  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  const now = pausedAt?.getTime() ?? Date.now();

  if (
    !auction ||
    auction.id !== auctionId ||
    auction.format !== 'FRESH_SQUAD' ||
    auction.mode !== 'EXISTING_LEAGUE' ||
    auction.status !== (
      pausedAt === undefined ? 'ACTIVE' : 'PAUSED'
    ) ||
    auction.phase !== (finalReview ? 'FINAL_REVIEW' : 'BIDDING') ||
    !validDate(auction.configurationLockedAt) ||
    !validDate(auction.queueFinalizedAt) ||
    auction.configurationLockedAt.getTime() >
      auction.queueFinalizedAt.getTime() ||
    auction.queueFinalizedAt.getTime() > now ||
    (
      pausedAt === undefined
        ? auction.emergencyPausedAt !== null ||
          auction.emergencyPauseRemainingMs !== null ||
          auction.emergencyPausePhase !== null ||
          auction.emergencyPausePlayerId !== null
        : !validDate(auction.emergencyPausedAt) ||
          auction.emergencyPausedAt.getTime() !== now ||
          auction.emergencyPausePhase !== 'BIDDING' ||
          typeof auction.emergencyPausePlayerId !== 'string' ||
          !UUID.test(auction.emergencyPausePlayerId) ||
          typeof auction.emergencyPauseRemainingMs !== 'number' ||
          !Number.isSafeInteger(auction.emergencyPauseRemainingMs) ||
          auction.emergencyPauseRemainingMs <= 0 ||
          auction.emergencyPauseRemainingMs > FRESH_SQUAD_BIDDING_MS
    ) ||
    (
      finalReview
        ? !validDate(auction.finalReviewStartedAt) ||
          !validDate(auction.finalReviewEndsAt) ||
          auction.finalReviewStartedAt.getTime() > now ||
          auction.finalReviewStartedAt.getTime() <
            auction.queueFinalizedAt.getTime() ||
          auction.finalReviewEndsAt.getTime() -
            auction.finalReviewStartedAt.getTime() !== 60000 ||
          auction.currentSetNumber !== null
        : auction.finalReviewStartedAt !== null ||
          auction.finalReviewEndsAt !== null
    ) ||
    auction.preparationEndsAt !== null
  ) {
    reject('invalid exhausted auction state');
  }

  if (
    (snapshot.rulebook.minimumLocalPlayers ?? 0) > 0 ||
    (snapshot.rulebook.minimumUnder22Players ?? 0) > 0
  ) {
    reject('unsupported additional squad requirements');
  }

  const rules = normalizeSharedAuctionRules(
    snapshot.rulebook,
  );

  const inventory = new Map(
    snapshot.players.map(row => [row.playerId, row]),
  );

  if (
    inventory.size === 0 ||
    inventory.size !== snapshot.players.length
  ) {
    reject('invalid verified inventory');
  }

  if (
    auction.queueMode !== 'ALL_PLAYERS' &&
    auction.queueMode !== 'SET_WISE'
  ) {
    reject('invalid finalized queue mode');
  }

  const excluded = auction.excludedPlayerIds;

  if (
    !Array.isArray(excluded) ||
    !excluded.every(
      (id): id is string =>
        typeof id === 'string' && UUID.test(id),
    ) ||
    new Set(excluded).size !== excluded.length
  ) {
    reject('invalid locked player exclusions');
  }

  const expected = buildFreshSquadInitializationPlan({
    datasetId: snapshot.dataset.id,
    datasetPlayers: snapshot.players,
    excludedPlayerIds: excluded,
    queueMode: auction.queueMode,
  });

  const expectedByPlayer = new Map(
    expected.players.map(row => [row.playerId, row]),
  );

  if (
    expected.datasetId !== snapshot.dataset.id ||
    expected.queueMode !== auction.queueMode ||
    expected.playerCount === 0 ||
    expected.playerCount !== expected.players.length ||
    expectedByPlayer.size !== expected.playerCount
  ) {
    reject('invalid reconstructed inventory');
  }

  const selected = auction.selectedTeams;

  const officialTeams = new Set(
    snapshot.teams.map(team => team.teamCode),
  );

  if (
    !Array.isArray(selected) ||
    selected.length < 2 ||
    !selected.every(
      (code): code is string =>
        typeof code === 'string' &&
        code.length > 0 &&
        code.trim() === code,
    ) ||
    new Set(selected).size !== selected.length ||
    officialTeams.size !== snapshot.teams.length ||
    selected.some(code => !officialTeams.has(code))
  ) {
    reject('invalid locked official team selection');
  }

  const selectedCodes = new Set(selected);

  const players = await tx.auctionPlayer.findMany({
    where: { auctionId },
    orderBy: { queueOrder: 'asc' },
  });

  const allocations =
    await tx.auctionPlayerAllocation.findMany({
      where: { auctionId },
    });

  const retained =
    await tx.auctionRetainedPlayer.findMany({
      where: { auctionId },
    });

  const teams = await tx.auctionTeam.findMany({
    where: { auctionId },
    orderBy: { id: 'asc' },
  });

  if (
    retained.length !== 0 ||
    players.length !== expected.playerCount ||
    allocations.length !== expected.playerCount ||
    teams.length !== selectedCodes.size
  ) {
    reject('invalid auction inventory or teams');
  }

  const allocated = new Set<string>();

  for (const row of allocations) {
    if (
      row.auctionId !== auctionId ||
      row.allocationType !== 'AUCTION_POOL' ||
      !inventory.has(row.playerId) ||
      !expectedByPlayer.has(row.playerId) ||
      allocated.has(row.playerId)
    ) {
      reject('invalid player allocation');
    }

    allocated.add(row.playerId);
  }

  const teamIds = new Set<string>();
  const teamCodes = new Set<string>();

  const squads = new Map<string, {
    size: number;
    overseas: number;
    spent: bigint;
  }>();

  for (const team of teams) {
    if (
      team.auctionId !== auctionId ||
      !UUID.test(team.id) ||
      !team.ownerUserId ||
      !UUID.test(team.ownerUserId) ||
      !selectedCodes.has(team.teamCode) ||
      teamIds.has(team.id) ||
      teamCodes.has(team.teamCode) ||
      exactAuctionMoney(money(team.totalPurse)) !==
        rules.teamPurse ||
      exactAuctionMoney(money(team.retentionDeduction)) !== 0n ||
      team.retentionInitializedAt !== null
    ) {
      reject('invalid participating team');
    }

    teamIds.add(team.id);
    teamCodes.add(team.teamCode);

    squads.set(team.id, {
      size: 0,
      overseas: 0,
      spent: 0n,
    });
  }

  const seenPlayers = new Set<string>();
  const seenRows = new Set<string>();
  const seenPositions = new Set<number>();

  const candidates: ReauctionCandidate[] = [];

  let minimumPrice: bigint | null = null;

  for (const row of players) {
    const official = inventory.get(row.playerId);
    const baseline = expectedByPlayer.get(row.playerId);

    if (!baseline) {
      reject('player outside reconstructed inventory');
    }

    if (
      row.officialSerial !== baseline.officialSerial ||
      row.setNumber !== baseline.setNumber ||
      row.setCode !== baseline.setCode ||
      row.setAssignmentSource !== baseline.setAssignmentSource
    ) {
      reject('protected player metadata differs');
    }

    if (
      row.auctionId !== auctionId ||
      !official ||
      !allocated.has(row.playerId) ||
      seenPlayers.has(row.playerId) ||
      !UUID.test(row.id) ||
      seenRows.has(row.id) ||
      !Number.isSafeInteger(row.queueOrder) ||
      seenPositions.has(row.queueOrder) ||
      (
        row.status !== 'SOLD' &&
        row.status !== 'UNSOLD'
      ) ||
      !validDate(row.biddingStartedAt) ||
      !validDate(row.biddingEndsAt) ||
      !validDate(row.completedAt) ||
      row.biddingStartedAt.getTime() <
        auction.queueFinalizedAt.getTime() ||
      row.biddingEndsAt.getTime() <
        row.biddingStartedAt.getTime() ||
      row.completedAt.getTime() <
        row.biddingEndsAt.getTime() ||
      row.completedAt.getTime() > now
    ) {
      reject('invalid exhausted player record');
    }

    seenPlayers.add(row.playerId);
    seenRows.add(row.id);
    seenPositions.add(row.queueOrder);

    const basePrice = money(row.basePrice);
    const price = exactAuctionMoney(basePrice);

    if (
      price <= 0n ||
      basePrice !== baseline.basePrice ||
      typeof official.basePrice !== 'string' ||
      price !== exactAuctionMoney(
        official.basePrice,
      )
    ) {
      reject('official base price mismatch');
    }

    if (minimumPrice === null || price < minimumPrice) {
      minimumPrice = price;
    }

    const overseas = official.isOverseas;

    if (
      typeof overseas !== 'boolean' &&
      rules.maximumOverseasPlayers !== null
    ) {
      reject('unknown overseas classification');
    }

    if (row.status === 'UNSOLD') {
      if (row.teamId !== null || row.soldPrice !== null) {
        reject('invalid unsold player assignment');
      }

      candidates.push({
        auctionPlayerId: row.id,
        status: 'UNSOLD',
        belongsToFinalizedPool: true,
        basePrice,
        isOverseas: overseas ?? null,
      });

      continue;
    }

    const squad = row.teamId
      ? squads.get(row.teamId)
      : undefined;

    if (!squad || row.soldPrice === null) {
      reject('invalid sold player assignment');
    }

    const soldPrice = exactAuctionMoney(
      money(row.soldPrice),
    );

    if (soldPrice < price) {
      reject('invalid sold player price');
    }

    squad.size += 1;
    squad.overseas += overseas === true ? 1 : 0;
    squad.spent += soldPrice;
  }

  const positions = [...seenPositions].sort(
    (a, b) => a - b,
  );

  const firstPosition = positions[0];

  if (
    firstPosition !== 1 ||
    positions.some(
      (position, index) =>
        position !== firstPosition + index,
    )
  ) {
    reject('non-contiguous finalized queue positions');
  }

  if (minimumPrice === null) {
    reject('missing minimum player price');
  }

  const historicalRoundCount = await tx.reauctionRound.count({
    where: {
      auctionId,
      status: 'COMPLETED',
    },
  });

  if (
    !Number.isSafeInteger(historicalRoundCount) ||
    historicalRoundCount < 0
  ) {
    reject('invalid historical round count');
  }

  let cancelledOnlyRoundCount = 0;

  if (finalReview && historicalRoundCount === 0) {
    cancelledOnlyRoundCount = await tx.reauctionRound.count({
      where: {
        auctionId,
        status: 'CANCELLED',
      },
    });

    if (
      !Number.isSafeInteger(cancelledOnlyRoundCount) ||
      cancelledOnlyRoundCount < 0
    ) {
      reject('invalid cancelled round count');
    }
  }

  if (finalReview) {
    const cutoff = auction.finalReviewStartedAt;

    if (cutoff === null) {
      reject('missing final review history cutoff');
    }

    const lateRoundCount = await tx.reauctionRound.count({
      where: {
        auctionId,
        OR: [
          { createdAt: { gt: cutoff } },
          { finalizedAt: { gt: cutoff } },
          { startedAt: { gt: cutoff } },
          { completedAt: { gt: cutoff } },
        ],
      },
    });

    const lateAttemptCount = await tx.reauctionAttempt.count({
      where: {
        auctionId,
        OR: [
          { createdAt: { gt: cutoff } },
          { biddingStartedAt: { gt: cutoff } },
          { biddingEndsAt: { gt: cutoff } },
          { completedAt: { gt: cutoff } },
        ],
      },
    });

    const lateBidCount = await tx.bid.count({
      where: {
        auctionId,
        createdAt: { gt: cutoff },
      },
    });

    const lateCompletionCount = await tx.auctionTeam.count({
      where: {
        auctionId,
        squadCompletedAt: { gt: cutoff },
      },
    });

    if (
      lateRoundCount !== 0 ||
      lateAttemptCount !== 0 ||
      lateBidCount !== 0 ||
      lateCompletionCount !== 0
    ) {
      reject('auction history extends beyond final review entry');
    }

    const openRoundCount = await tx.reauctionRound.count({
      where: {
        auctionId,
        status: { in: ['DRAFT', 'FINALIZED', 'ACTIVE'] },
      },
    });

    const outstandingAttemptCount =
      await tx.reauctionAttempt.count({
        where: {
          auctionId,
          status: { in: ['QUEUED', 'LIVE'] },
        },
      });

    if (
      (
        historicalRoundCount === 0 &&
        cancelledOnlyRoundCount === 0
      ) ||
      openRoundCount !== 0 ||
      outstandingAttemptCount !== 0
    ) {
      reject('unresolved or missing final review history');
    }
  }

  // Include references originating outside this auction so
  // corrupted cross-auction relationships cannot be ignored.
  const historicalBids = await tx.bid.findMany({
    where: {
      OR: [
        { auctionId },
        { auctionPlayerId: { in: [...seenRows] } },
        { teamId: { in: [...teamIds] } },
      ],
    },
    orderBy: [
      { amount: 'desc' },
      { createdAt: 'asc' },
      { id: 'asc' },
    ],
  });

  const playerById = new Map(
    players.map(row => [row.id, row]),
  );

  const teamById = new Map(
    teams.map(row => [row.id, row]),
  );

  const seenBidIds = new Set<string>();

  const winners = new Map<string, {
    id: string;
    teamId: string;
    amount: bigint;
    createdAt: Date;
  }>();

  for (const bid of historicalBids) {
    if (bid.reauctionAttemptId != null) {
      if (historicalRoundCount === 0 && expectedActiveRoundId === undefined) {
        reject('unexpected historical reauction bid');
      }

      // The authoritative history reader independently validates
      // every attempt-specific bid, including cross references.
      continue;
    }

    const player = playerById.get(bid.auctionPlayerId);
    const team = teamById.get(bid.teamId);

    if (
      bid.auctionId !== auctionId ||
      !UUID.test(bid.id) ||
      seenBidIds.has(bid.id) ||
      !player ||
      !team ||
      !validDate(bid.createdAt) ||
      !validDate(player.biddingStartedAt) ||
      !validDate(player.biddingEndsAt) ||
      !validDate(player.completedAt) ||
      bid.createdAt.getTime() <
        player.biddingStartedAt.getTime() ||
      bid.createdAt.getTime() >
        player.biddingEndsAt.getTime() ||
      bid.createdAt.getTime() >
        player.completedAt.getTime()
    ) {
      reject('invalid historical bid reference or timestamp');
    }

    seenBidIds.add(bid.id);

    if (bid.status === 'INVALID') {
      continue;
    }

    if (bid.status !== 'VALID') {
      reject('unsupported historical bid status');
    }

    if (
      team.squadCompletedAt !== null &&
      (
        !validDate(team.squadCompletedAt) ||
        bid.createdAt.getTime() >
          team.squadCompletedAt.getTime()
      )
    ) {
      reject('historical bid after squad completion');
    }

    const amount = exactAuctionMoney(money(bid.amount));

    if (
      amount <= 0n ||
      amount < exactAuctionMoney(money(player.basePrice))
    ) {
      reject('invalid historical bid amount');
    }

    const previous = winners.get(player.id);

    if (
      !previous ||
      amount > previous.amount ||
      (
        amount === previous.amount &&
        (
          bid.createdAt.getTime() <
            previous.createdAt.getTime() ||
          (
            bid.createdAt.getTime() ===
              previous.createdAt.getTime() &&
            bid.id < previous.id
          )
        )
      )
    ) {
      winners.set(player.id, {
        id: bid.id,
        teamId: bid.teamId,
        amount,
        createdAt: bid.createdAt,
      });
    }
  }

  for (const player of players) {
    const winner = winners.get(player.id);

    if (player.status === 'UNSOLD') {
      if (winner) {
        reject('unsold player has a valid historical bid');
      }

      continue;
    }

    if (
      !winner ||
      player.teamId !== winner.teamId ||
      player.soldPrice === null ||
      exactAuctionMoney(money(player.soldPrice)) !==
        winner.amount
    ) {
      reject('sold result does not match historical winner');
    }

    const team = teamById.get(winner.teamId);

    if (
      !team ||
      !validDate(player.completedAt) ||
      (
        team.squadCompletedAt !== null &&
        (
          !validDate(team.squadCompletedAt) ||
          player.completedAt.getTime() >
            team.squadCompletedAt.getTime()
        )
      )
    ) {
      reject('purchase completed after squad completion');
    }
  }

  let verifiedActiveState:
    Awaited<ReturnType<
      typeof readLockedCompletedReauctionHistory
    >>['activeState'] = null;

  let verifiedFinalizedQueue:
    Awaited<ReturnType<typeof readLockedCompletedReauctionHistory>>['finalizedQueue'] = Object.freeze([]);

  let effectiveCandidates: readonly ReauctionCandidate[] =
    candidates;

  if (
    historicalRoundCount > 0 ||
    cancelledOnlyRoundCount > 0 ||
    expectedFinalizedRoundId !== undefined ||
    expectedActiveRoundId !== undefined
  ) {
    const historyInput: Parameters<
      typeof readLockedCompletedReauctionHistory
    >[1] = {
        auctionId,
        allowCurrentDraft:
          !finalReview &&
          expectedFinalizedRoundId === undefined &&
          expectedActiveRoundId === undefined,
        expectedActiveRoundId,
        expectedFinalizedRoundId,
        originalResults: players.map(row => {
          const official = inventory.get(row.playerId);

          if (
            !official ||
            typeof official.isOverseas !== 'boolean' ||
            (row.status !== 'SOLD' && row.status !== 'UNSOLD')
          ) {
            reject('invalid historical original player');
          }

          return {
            auctionPlayerId: row.id,
            status: row.status,
            basePrice: money(row.basePrice),
            soldPrice: row.soldPrice === null
              ? null
              : money(row.soldPrice),
            teamId: row.teamId,
            isOverseas: official.isOverseas,
          };
        }),
        teams: teams.map(team => ({
          teamId: team.id,
          totalPurse: money(team.totalPurse),
          remainingPurse: money(team.remainingPurse),
          squadCompletedAt: team.squadCompletedAt,
        })),
    };

    const history = pausedAt === undefined
      ? await readLockedCompletedReauctionHistory(
          tx, historyInput,
        )
      : await readLockedPausedReauctionHistory(
          tx, historyInput, pausedAt,
        );

    if (
      history.auctionId !== auctionId ||
      history.completedRoundCount !== historicalRoundCount ||
      (
        cancelledOnlyRoundCount > 0 &&
        history.roundCount !== cancelledOnlyRoundCount
      ) ||
      (
        finalReview &&
        (
          history.currentDraftId !== null ||
          history.currentFinalizedId !== null ||
          history.currentActiveId !== null ||
          history.activeState !== null ||
          history.finalizedQueue.length !== 0
        )
      ) ||
      history.accounting.length !== teams.length
    ) {
      reject('historical accounting identity mismatch');
    }

    if (finalReview) {
      const cutoff = auction.finalReviewStartedAt;

      if (cutoff === null) {
        reject('missing final review request cutoff');
      }

      const requestRounds = await tx.reauctionRound.findMany({
        where: { auctionId },
        orderBy: { roundNumber: 'asc' },
      });

      if (
        requestRounds.length !== history.roundCount ||
        requestRounds.filter(
          round => round.status === 'COMPLETED',
        ).length !== history.completedRoundCount
      ) {
        reject('request history round count mismatch');
      }

      const requests = await tx.reauctionRequest.findMany({
        where: {
          OR: [
            { auctionId },
            {
              roundId: {
                in: requestRounds.map(round => round.id),
              },
            },
            { auctionPlayerId: { in: [...seenRows] } },
            { teamId: { in: [...teamIds] } },
          ],
        },
      });

      verifyFinalReviewReauctionRequestHistory({
        auctionId,
        finalReviewStartedAt: cutoff,
        rounds: requestRounds,
        originalUnsoldPlayerIds: players
          .filter(row => row.status === 'UNSOLD')
          .map(row => row.id),
        teamIds: [...teamIds],
        requests,
      });

      const requestTeams = new Map(
        teams.map(team => [team.id, team]),
      );

      const requestPlayers = new Map(
        players.map(player => [player.id, player]),
      );

      const requestPlayerIds = [
        ...new Set(requests.map(request => request.auctionPlayerId)),
      ];

      const historicalPurchases = requestPlayerIds.length === 0
        ? []
        : await tx.reauctionAttempt.findMany({
            where: {
              auctionId,
              auctionPlayerId: { in: requestPlayerIds },
              status: 'SOLD',
            },
            select: {
              auctionPlayerId: true,
              roundId: true,
              completedAt: true,
            },
          });

      const purchasesByPlayer = new Map<
        string,
        (typeof historicalPurchases)[number]
      >();

      for (const purchase of historicalPurchases) {
        if (
          !requestPlayerIds.includes(purchase.auctionPlayerId) ||
          purchasesByPlayer.has(purchase.auctionPlayerId) ||
          purchase.completedAt === null ||
          !Number.isSafeInteger(purchase.completedAt.getTime()) ||
          !requestRounds.some(round => round.id === purchase.roundId)
        ) {
          reject('invalid historical request purchase');
        }

        purchasesByPlayer.set(
          purchase.auctionPlayerId,
          purchase,
        );
      }

      for (const request of requests) {
        const player = requestPlayers.get(request.auctionPlayerId);

        if (
          !player ||
          player.completedAt === null ||
          !Number.isSafeInteger(player.completedAt.getTime())
        ) {
          reject('invalid historical request player');
        }

        if (
          request.createdAt.getTime() <
          player.completedAt.getTime()
        ) {
          reject('request predates original settlement');
        }

        const purchase = purchasesByPlayer.get(
          request.auctionPlayerId,
        );

        if (
          purchase &&
          purchase.roundId !== request.roundId &&
          purchase.completedAt !== null &&
          (
            request.createdAt.getTime() >
              purchase.completedAt.getTime() ||
            (
              request.withdrawnAt === null &&
              request.updatedAt.getTime() >
                purchase.completedAt.getTime()
            )
          )
        ) {
          reject('request follows historical purchase');
        }

        const team = requestTeams.get(request.teamId);

        if (!team || team.squadCompletedAt === null) {
          reject('invalid historical request team completion');
        }

        const completedAt = team.squadCompletedAt.getTime();

        if (!Number.isSafeInteger(completedAt)) {
          reject('invalid historical request team completion');
        }

        if (request.createdAt.getTime() > completedAt) {
          reject('request created after squad completion');
        }

        if (
          request.withdrawnAt === null &&
          request.updatedAt.getTime() > completedAt
        ) {
          reject('request restored after squad completion');
        }
      }
    }

    if (expectedActiveRoundId !== undefined) {
      if (
        history.currentActiveId !== expectedActiveRoundId ||
        !history.activeState
      ) {
        reject('active round identity mismatch');
      }

      verifiedActiveState = history.activeState;
    }

    const accountedTeams = new Set<string>();

    for (const account of history.accounting) {
      const squad = squads.get(account.teamId);

      if (!squad || accountedTeams.has(account.teamId)) {
        reject('invalid historical accounting team');
      }

      accountedTeams.add(account.teamId);

      if (
        account.squadSize < squad.size ||
        account.overseasPlayers < squad.overseas ||
        account.spentMinor < squad.spent
      ) {
        reject('historical accounting lost original purchases');
      }

      squad.size = account.squadSize;
      squad.overseas = account.overseasPlayers;
      squad.spent = account.spentMinor;
    }

    const remaining = new Set(
      history.remainingUnsoldPlayerIds,
    );

    const originalUnsold = new Set(
      candidates.map(candidate => candidate.auctionPlayerId),
    );

    if (
      remaining.size !== history.remainingUnsoldPlayerIds.length ||
      [...remaining].some(id => !originalUnsold.has(id))
    ) {
      reject('invalid historical unsold inventory');
    }

    const purchased = new Set(
      history.accounting.flatMap(
        account => account.purchasedPlayerIds,
      ),
    );

    if ([...remaining].some(id => purchased.has(id))) {
      reject('purchased player remains eligible');
    }

    if (expectedFinalizedRoundId !== undefined) {
      if (history.currentFinalizedId !== expectedFinalizedRoundId) {
        reject('finalized round identity mismatch');
      }

      verifiedFinalizedQueue = history.finalizedQueue;
    }

    effectiveCandidates = candidates.filter(candidate =>
      remaining.has(candidate.auctionPlayerId),
    );
  }

  const trustedTeams: ReauctionTeam[] = [];

  for (const team of teams) {
    const squad = squads.get(team.id);

    if (!squad) {
      reject('missing team squad');
    }

    const remainingPurse = money(team.remainingPurse);

    if (
      squad.spent + exactAuctionMoney(remainingPurse) !==
      rules.teamPurse
    ) {
      reject('team purse reconciliation failed');
    }

    const completed = isSquadCompleted(team);

    if (
      (
        rules.maximumSquadSize !== null &&
        squad.size > rules.maximumSquadSize
      ) ||
      (
        rules.maximumOverseasPlayers !== null &&
        squad.overseas > rules.maximumOverseasPlayers
      )
    ) {
      reject('invalid reconstructed squad composition');
    }

    if (
      completed &&
      squad.size < rules.minimumSquadSize
    ) {
      reject('completed squad below minimum size');
    }

    if (
      team.squadCompletionSource === 'AUTO_MAXIMUM' &&
      (
        rules.maximumSquadSize === null ||
        squad.size !== rules.maximumSquadSize
      )
    ) {
      reject('invalid automatic maximum completion');
    }

    if (
      !completed &&
      rules.maximumSquadSize !== null &&
      squad.size === rules.maximumSquadSize
    ) {
      reject('missing automatic maximum completion');
    }

    if (
      completed &&
      (
        !validDate(team.squadCompletedAt) ||
        team.squadCompletedAt.getTime() <
          auction.queueFinalizedAt.getTime() ||
        team.squadCompletedAt.getTime() > now
      )
    ) {
      reject('invalid squad completion timestamp');
    }

    trustedTeams.push({
      teamId: team.id,
      completed,
      remainingPurse,
      currentSquadSize: squad.size,
      currentOverseasPlayers: squad.overseas,
    });
  }

  const minimumPlayerPrice =
    `${minimumPrice / 100n}.${String(
      minimumPrice % 100n,
    ).padStart(2, '0')}`;

  const eligible =
    evaluateFreshSquadReauctionEligibility(
      rules,
      effectiveCandidates,
      trustedTeams,
      minimumPlayerPrice,
    );

  if (
    finalReview &&
    (
      verifiedActiveState !== null ||
      verifiedFinalizedQueue.length !== 0 ||
      trustedTeams.some(team => !team.completed)
    )
  ) {
    reject('incomplete final review accounting');
  }

  return Object.freeze({
    auctionId,
    totalTeamCount: trustedTeams.length,
    completedTeamCount: trustedTeams.filter(
      team => team.completed,
    ).length,
    unsoldPlayerCount: effectiveCandidates.length,
    finalizedQueue: verifiedFinalizedQueue,
    activeState: verifiedActiveState,
    rules,
    minimumPlayerPrice,
    trustedTeams: Object.freeze(
      trustedTeams.map(team => Object.freeze({ ...team })),
    ),
    verifiedCandidates: Object.freeze(
      effectiveCandidates.map(candidate =>
        Object.freeze({ ...candidate }),
      ),
    ),
    eligibleUnsoldPlayerCount: eligible.length,
    eligible,
  });
}


/**
 * Read-only final-review accounting.
 * Caller must hold the auction parent lock.
 * Does not authorize or perform permanent closure.
 */
export async function readLockedFinalReviewReauctionEligibility(
  tx: Prisma.TransactionClient,
  auctionId: string,
) {
  return readVerifiedFreshSquadReauctionEligibility(
    tx,
    auctionId,
    undefined,
    undefined,
    undefined,
    true,
  );
}
