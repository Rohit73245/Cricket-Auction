import { readLockedFinalReviewReauctionEligibility } from './fresh-squad-reauction-eligibility-prisma.js';
import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  loadBoundFinalReviewFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  exactSnapshotDecimal,
} from './auction-snapshot-publication-prisma.js';

import {
  exactAuctionMoney,
  normalizeSharedAuctionRules,
} from './shared-auction-rules.js';

import {
  assertFinalReviewClosureWindow,
  type FinalReviewClosureTrigger,
} from './shared-auction-closure.policy.js';

import {
  assertSquadCompletionAllowed,
} from './shared-auction-squad-completion.policy.js';

import {
  evaluateAllTeamsCompletion,
} from './shared-auction-all-teams-complete.policy.js';

function reject(reason: string): never {
  throw new ConflictException(
    `Final review integrity rejected: ${reason}.`,
  );
}

function validIdentifier(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value
  );
}

function validDate(value: unknown): value is Date {
  return (
    value instanceof Date &&
    Number.isFinite(value.getTime())
  );
}

function money(
  value: Parameters<typeof exactSnapshotDecimal>[0],
): bigint {
  const exact = exactSnapshotDecimal(value);

  if (typeof exact !== 'string') {
    reject('invalid persisted money');
  }

  return exactAuctionMoney(exact);
}

interface SquadTotals {
  squadSize: number;
  overseasCount: number;
  spent: bigint;
}

/**
 * Internal read-only closure integrity reader.
 *
 * Requires the parent auction lock and the same consistent
 * transaction that will subsequently perform closure.
 *
 * Caller must independently authorize host requests.
 * Automatic closure is a trusted internal operation.
 *
 * This reader does not persist player classifications,
 * close an auction, publish events or activate a scheduler.
 *
 * The persisted finalized inventory is reconciled against
 * its allocations and verified snapshot. Independent
 * expected-pool reconstruction is a separate closure gate.
 */
export async function readOfficialFreshSquadClosureState(
  tx: Prisma.TransactionClient,
  auctionId: string,
  trigger: FinalReviewClosureTrigger,
  now: Date,
) {
  if (!validIdentifier(auctionId)) {
    reject('invalid auction identity');
  }

  const bound =
    await loadBoundFinalReviewFreshSquadSnapshots(
      tx,
      auctionId,
    );

  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  if (
    !auction ||
    auction.id !== auctionId ||
    auction.datasetId !== bound.dataset.id ||
    auction.rulebookId !== bound.rulebook.id
  ) {
    reject('inconsistent bound auction identity');
  }

  assertFinalReviewClosureWindow(
    auction,
    trigger,
    now,
  );

  const reviewStarted = auction.finalReviewStartedAt;
  const reviewEnds = auction.finalReviewEndsAt;
  const finalized = auction.queueFinalizedAt;

  if (
    !validDate(reviewStarted) ||
    !validDate(reviewEnds) ||
    !validDate(finalized)
  ) {
    reject('invalid persisted closure timestamps');
  }

  if (
    auction.queueMode !== 'ALL_PLAYERS' &&
    auction.queueMode !== 'SET_WISE'
  ) {
    reject('unsupported queue mode');
  }

  if (
    (bound.rulebook.minimumLocalPlayers ?? 0) > 0 ||
    (bound.rulebook.minimumUnder22Players ?? 0) > 0
  ) {
    reject('unsupported additional squad requirements');
  }

  const rules = normalizeSharedAuctionRules(
    bound.rulebook,
  );

  const selected = auction.selectedTeams;

  if (
    !Array.isArray(selected) ||
    selected.length < 2 ||
    !selected.every(validIdentifier) ||
    new Set(selected).size !== selected.length
  ) {
    reject('invalid locked team selection');
  }

  const officialTeams = new Set(
    bound.teams.map(row => row.teamCode),
  );

  if (
    officialTeams.size !== bound.teams.length ||
    selected.some(code => !officialTeams.has(code))
  ) {
    reject('team outside verified dataset');
  }

  const teams = await tx.auctionTeam.findMany({
    where: { auctionId },
  });

  const teamIds = new Set<string>();

  const totals = new Map<string, SquadTotals>();

  for (const team of teams) {
    if (
      team.auctionId !== auctionId ||
      !validIdentifier(team.id) ||
      teamIds.has(team.id) ||
      !validIdentifier(team.ownerUserId) ||
      money(team.totalPurse) !== rules.teamPurse ||
      money(team.retentionDeduction) !== 0n ||
      team.retentionInitializedAt !== null ||
      !validDate(team.squadCompletedAt) ||
      team.squadCompletedAt.getTime() <
        finalized.getTime() ||
      team.squadCompletedAt.getTime() >
        reviewStarted.getTime()
    ) {
      reject('invalid completed team state');
    }

    teamIds.add(team.id);

    totals.set(team.id, {
      squadSize: 0,
      overseasCount: 0,
      spent: 0n,
    });
  }

  const completion = evaluateAllTeamsCompletion({
    auctionId,
    expectedTeamIds: selected,
    teams: teams.map(team => ({
      id: team.teamCode,
      auctionId: team.auctionId,
      squadCompletedAt: team.squadCompletedAt,
      squadCompletionSource:
        team.squadCompletionSource,
    })),
    hasOutstandingSettlement: false,
    hasOutstandingRtmObligation: false,
  });

  if (
    !completion.allTeamsCompleted ||
    !completion.readyForFinalReview
  ) {
    reject('incomplete participating squads');
  }

  const retainedCount =
    await tx.auctionRetainedPlayer.count({
      where: { auctionId },
    });

  if (retainedCount !== 0) {
    reject('unexpected retained players');
  }

  const officialPlayers = new Map(
    bound.players.map(row => [
      row.playerId,
      row,
    ]),
  );

  if (
    officialPlayers.size !== bound.players.length
  ) {
    reject('duplicate verified player inventory');
  }

  const allocations =
    await tx.auctionPlayerAllocation.findMany({
      where: { auctionId },
    });

  const allocated = new Set<string>();

  for (const row of allocations) {
    if (
      row.auctionId !== auctionId ||
      row.allocationType !== 'AUCTION_POOL' ||
      allocated.has(row.playerId) ||
      !officialPlayers.has(row.playerId)
    ) {
      reject('invalid player allocation');
    }

    allocated.add(row.playerId);
  }

  const players = await tx.auctionPlayer.findMany({
    where: {
      OR: [
        { auctionId },
        {
          teamId: {
            in: [...teamIds],
          },
        },
      ],
    },
  });

  const playerIds = new Set<string>();
  const seenPlayers = new Set<string>();
  const queuePositions = new Set<number>();

  const soldPlayerIds: string[] = [];
  const unsoldPlayerIds: string[] = [];
  const unpresentedPlayerIds: string[] = [];

  if (
    allocated.size === 0 ||
    players.length !== allocated.size
  ) {
    reject('incomplete finalized player inventory');
  }

  for (const row of players) {
    if (
      row.auctionId !== auctionId ||
      !validIdentifier(row.id) ||
      playerIds.has(row.id) ||
      seenPlayers.has(row.playerId) ||
      !allocated.has(row.playerId) ||
      !Number.isSafeInteger(row.queueOrder) ||
      row.queueOrder < 1 ||
      row.queueOrder > players.length ||
      queuePositions.has(row.queueOrder)
    ) {
      reject('invalid finalized queue inventory');
    }

    playerIds.add(row.id);
    seenPlayers.add(row.playerId);
    queuePositions.add(row.queueOrder);

    const official = officialPlayers.get(
      row.playerId,
    );

    if (
      !official ||
      typeof official.basePrice !== 'string'
    ) {
      reject('missing verified player price');
    }

    const basePrice = money(row.basePrice);

    if (
      basePrice <= 0n ||
      basePrice !==
        exactAuctionMoney(official.basePrice)
    ) {
      reject('incorrect verified base price');
    }

    if (auction.queueMode === 'ALL_PLAYERS') {
      if (
        row.setNumber !== null ||
        row.setCode !== null ||
        row.setAssignmentSource !== null
      ) {
        reject('unexpected queue set metadata');
      }
    } else if (
      row.setNumber === null ||
      !Number.isSafeInteger(row.setNumber) ||
      row.setNumber < 1 ||
      !validIdentifier(row.setCode) ||
      row.setAssignmentSource === null
    ) {
      reject('invalid set-wise queue metadata');
    }

    if (row.status === 'QUEUED') {
      if (
        row.teamId !== null ||
        row.soldPrice !== null ||
        row.biddingStartedAt !== null ||
        row.biddingEndsAt !== null ||
        row.completedAt !== null
      ) {
        reject('corrupted unpresented player state');
      }

      unpresentedPlayerIds.push(row.id);
      continue;
    }

    if (
      row.status !== 'SOLD' &&
      row.status !== 'UNSOLD'
    ) {
      reject('unresolved or unsupported player state');
    }

    if (
      !validDate(row.biddingStartedAt) ||
      !validDate(row.biddingEndsAt) ||
      !validDate(row.completedAt) ||
      row.biddingStartedAt.getTime() <
        finalized.getTime() ||
      row.biddingEndsAt.getTime() <=
        row.biddingStartedAt.getTime() ||
      row.completedAt.getTime() <
        row.biddingEndsAt.getTime() ||
      row.completedAt.getTime() >
        reviewStarted.getTime()
    ) {
      reject('invalid player settlement timestamps');
    }

    if (row.status === 'UNSOLD') {
      if (
        row.teamId !== null ||
        row.soldPrice !== null
      ) {
        reject('invalid unsold player ownership');
      }

      unsoldPlayerIds.push(row.id);
      continue;
    }

    if (
      !validIdentifier(row.teamId) ||
      row.soldPrice === null
    ) {
      reject('invalid sold player ownership');
    }

    const team = teams.find(
      current => current.id === row.teamId,
    );

    const squad = totals.get(row.teamId);

    if (
      !team ||
      !squad ||
      !validDate(team.squadCompletedAt) ||
      row.completedAt.getTime() >
        team.squadCompletedAt.getTime()
    ) {
      reject('sale outside participating completed squad');
    }

    const soldPrice = money(row.soldPrice);

    if (soldPrice < basePrice) {
      reject('sale below verified base price');
    }

    if (
      rules.maximumOverseasPlayers !== null &&
      typeof official.isOverseas !== 'boolean'
    ) {
      reject('unresolved purchased player eligibility');
    }

    squad.squadSize++;

    if (official.isOverseas === true) {
      squad.overseasCount++;
    }

    squad.spent += soldPrice;

    soldPlayerIds.push(row.id);
  }

  const playersById = new Map(
    players.map(row => [row.id, row]),
  );

  // Preserve the original auction results. Reauction history
  // is independently verified before its accounting is consumed.
  // Final review freezes all previously accepted auction activity.
  const reviewCutoff = auction.finalReviewStartedAt;

  if (
    !(reviewCutoff instanceof Date) ||
    !Number.isFinite(reviewCutoff.getTime())
  ) {
    reject('invalid final review history cutoff');
  }

  for (const player of players) {
    for (const timestamp of [
      player.biddingStartedAt,
      player.biddingEndsAt,
      player.completedAt,
    ]) {
      if (
        timestamp !== null &&
        (
          !(timestamp instanceof Date) ||
          !Number.isFinite(timestamp.getTime()) ||
          timestamp.getTime() > reviewCutoff.getTime()
        )
      ) {
        reject('original player history extends beyond final review');
      }
    }
  }

  for (const team of teams) {
    if (
      team.squadCompletedAt !== null &&
      (
        !(team.squadCompletedAt instanceof Date) ||
        !Number.isFinite(team.squadCompletedAt.getTime()) ||
        team.squadCompletedAt.getTime() > reviewCutoff.getTime()
      )
    ) {
      reject('squad completion extends beyond final review');
    }
  }

  const reauctionRoundCount = await tx.reauctionRound.count({
    where: { auctionId },
  });

  if (
    !Number.isSafeInteger(reauctionRoundCount) ||
    reauctionRoundCount < 0
  ) {
    reject('invalid reauction round count');
  }

  if (reauctionRoundCount === 0) {
    const relatedRecords = {
      OR: [
        { auctionId },
        {
          auctionPlayerId: {
            in: players.map(player => player.id),
          },
        },
        {
          teamId: {
            in: teams.map(team => team.id),
          },
        },
      ],
    };

    const attemptCount = await tx.reauctionAttempt.count({
      where: relatedRecords,
    });

    const requestCount = await tx.reauctionRequest.count({
      where: relatedRecords,
    });

    if (attemptCount !== 0 || requestCount !== 0) {
      reject('unexpected reauction records without rounds');
    }
  }

  const reauctionAccounting = reauctionRoundCount > 0
    ? await readLockedFinalReviewReauctionEligibility(tx, auctionId)
    : null;

  if (
    reauctionAccounting !== null &&
    (
      reauctionAccounting.auctionId !== auctionId ||
      reauctionAccounting.totalTeamCount !== teams.length ||
      reauctionAccounting.completedTeamCount !== teams.length ||
      reauctionAccounting.trustedTeams.length !== teams.length ||
      reauctionAccounting.activeState !== null ||
      reauctionAccounting.finalizedQueue.length !== 0
    )
  ) {
    reject('inconsistent reauction closure accounting');
  }

  const bids = await tx.bid.findMany({
    where: {
      OR: [
        { auctionId },
        {
          auctionPlayerId: {
            in: [...playerIds],
          },
        },
        {
          teamId: {
            in: [...teamIds],
          },
        },
      ],
    },
    orderBy: [
      { amount: 'desc' },
      { createdAt: 'asc' },
      { id: 'asc' },
    ],
  });

  const seenBids = new Set<string>();

  const winningBids = new Map<
    string,
    {
      teamId: string;
      amount: bigint;
    }
  >();

  for (const bid of bids) {
    if (
      !(bid.createdAt instanceof Date) ||
      !Number.isFinite(bid.createdAt.getTime()) ||
      bid.createdAt.getTime() > reviewCutoff.getTime()
    ) {
      reject('bid history extends beyond final review');
    }


    if (bid.reauctionAttemptId != null) {
      if (reauctionAccounting === null) {
        reject('reauction bid without verified history');
      }

      // The authoritative history reader has verified these bids.
      // They must not alter the original auction's winning bid.
      continue;
    }

    const player = playersById.get(
      bid.auctionPlayerId,
    );

    if (
      bid.auctionId !== auctionId ||
      !validIdentifier(bid.id) ||
      seenBids.has(bid.id) ||
      !player ||
      !teamIds.has(bid.teamId) ||
      player.status === 'QUEUED' ||
      !validDate(bid.createdAt) ||
      !validDate(player.completedAt) ||
      bid.createdAt.getTime() <
        finalized.getTime() ||
      bid.createdAt.getTime() >
        player.completedAt.getTime()
    ) {
      reject('invalid persisted bid reference');
    }

    seenBids.add(bid.id);

    if (bid.status === 'INVALID') continue;

    if (bid.status !== 'VALID') {
      reject('unsupported bid status');
    }

    const amount = money(bid.amount);

    if (amount < money(player.basePrice)) {
      reject('accepted bid below base price');
    }

    const existing = winningBids.get(player.id);

    if (
      !existing ||
      amount > existing.amount
    ) {
      winningBids.set(player.id, {
        teamId: bid.teamId,
        amount,
      });
    }
  }

  for (const player of players) {
    const winner = winningBids.get(player.id);

    if (player.status === 'SOLD') {
      if (
        !winner ||
        player.soldPrice === null ||
        winner.teamId !== player.teamId ||
        winner.amount !== money(player.soldPrice)
      ) {
        reject('sale differs from accepted winning bid');
      }
    } else if (winner) {
      reject('unresolved accepted winning bid');
    }
  }

  if (reauctionAccounting !== null) {
    const accounted = new Set<string>();

    for (const team of reauctionAccounting.trustedTeams) {
      const original = totals.get(team.teamId);

      if (
        !original ||
        accounted.has(team.teamId) ||
        !team.completed ||
        team.currentSquadSize < original.squadSize ||
        team.currentOverseasPlayers < original.overseasCount
      ) {
        reject('invalid combined squad accounting');
      }

      const remaining = exactAuctionMoney(team.remainingPurse);
      const spent = rules.teamPurse - remaining;

      if (
        remaining > rules.teamPurse ||
        spent < original.spent
      ) {
        reject('invalid combined purse accounting');
      }

      accounted.add(team.teamId);

      original.squadSize = team.currentSquadSize;
      original.overseasCount = team.currentOverseasPlayers;
      original.spent = spent;
    }

    if (accounted.size !== teams.length) {
      reject('incomplete combined squad accounting');
    }
  }

  const squads = [];

  for (const team of teams) {
    const squad = totals.get(team.id);

    if (!squad) {
      reject('missing squad accounting state');
    }

    const remaining = money(team.remainingPurse);

    if (
      remaining > rules.teamPurse ||
      squad.spent + remaining !== rules.teamPurse
    ) {
      reject('team purse reconciliation failed');
    }

    const source = team.squadCompletionSource;

    if (
      source !== 'DECLARE' &&
      source !== 'AUTO_MAXIMUM'
    ) {
      reject('invalid squad completion source');
    }

    // Re-evaluate the original eligibility requirements.
    // This is not a second declaration or state mutation.
    assertSquadCompletionAllowed(
      {
        squadSize: squad.squadSize,
        minimumSquadSize:
          rules.minimumSquadSize,
        maximumSquadSize:
          rules.maximumSquadSize,
        mandatoryCompositionSatisfied:
          rules.maximumOverseasPlayers === null ||
          squad.overseasCount <=
            rules.maximumOverseasPlayers,
        hasUnresolvedLeadingBid: false,
        hasUnresolvedRtmObligation: false,
        alreadyCompleted: false,
      },
      source,
    );

    squads.push(Object.freeze({
      teamId: team.id,
      teamCode: team.teamCode,
      squadSize: squad.squadSize,
      overseasCount: squad.overseasCount,
      spent: squad.spent,
      remainingPurse: remaining,
    }));
  }

  return Object.freeze({
    auctionId,
    datasetId: bound.dataset.id,
    rulebookId: bound.rulebook.id,
    trigger,
    finalReviewStartedAt:
      reviewStarted.toISOString(),
    finalReviewEndsAt:
      reviewEnds.toISOString(),
    totalTeamCount: teams.length,
    totalPlayerCount: players.length,
    soldPlayerIds: Object.freeze(soldPlayerIds),
    unsoldPlayerIds: Object.freeze(unsoldPlayerIds),
    unpresentedPlayerIds:
      Object.freeze(unpresentedPlayerIds),
    squads: Object.freeze(squads),
  });
}
