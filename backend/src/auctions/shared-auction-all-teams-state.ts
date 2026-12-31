import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  loadBoundLiveFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  assertSharedAuctionMutationAllowed,
} from './shared-auction-mutation.policy.js';

import {
  evaluateAllTeamsCompletion,
} from './shared-auction-all-teams-complete.policy.js';

import {
  exactSnapshotDecimal,
} from './auction-snapshot-publication-prisma.js';

function reject(reason: string): never {
  throw new ConflictException(
    `Invalid Fresh Squad completion state: ${reason}.`,
  );
}

function validDate(value: unknown): value is Date {
  return (
    value instanceof Date &&
    Number.isFinite(value.getTime())
  );
}

function validIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value
  );
}

type CompletionReadContext =
  | {
      readonly kind: 'LIVE';
    }
  | {
      readonly kind: 'POST_SETTLEMENT';
      readonly settledPlayerId: string;
    };

/**
 * Internal read-only lifecycle adapter.
 *
 * The caller must hold the parent auction lock and
 * use the same transaction as declaration or settlement.
 *
 * Expected team codes originate independently from
 * locked configuration, not from current team rows.
 *
 * Only Official League Fresh Squad is supported.
 * Retention and RTM state require separate adapters.
 */
export async function readOfficialFreshSquadAllTeamsState(
  tx: Prisma.TransactionClient,
  auctionId: string,
  context: CompletionReadContext = { kind: 'LIVE' },
) {
  if (
    !validIdentifier(auctionId) ||
    !context ||
    (
      context.kind !== 'LIVE' &&
      context.kind !== 'POST_SETTLEMENT'
    ) ||
    (
      context.kind === 'POST_SETTLEMENT' &&
      !validIdentifier(context.settledPlayerId)
    )
  ) {
    reject('invalid reader context');
  }

  const bound =
    await loadBoundLiveFreshSquadSnapshots(
      tx,
      auctionId,
    );

  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  if (
    !auction ||
    auction.id !== auctionId ||
    auction.format !== 'FRESH_SQUAD' ||
    auction.mode !== 'EXISTING_LEAGUE' ||
    auction.datasetId !== bound.dataset.id ||
    auction.rulebookId !== bound.rulebook.id ||
    !validDate(auction.configurationLockedAt) ||
    !validDate(auction.queueFinalizedAt) ||
    auction.queueFinalizedAt.getTime() <
      auction.configurationLockedAt.getTime() ||
    (
      auction.phase !== 'BIDDING' &&
      auction.phase !== 'SET_PREPARATION'
    )
  ) {
    reject('invalid locked auction');
  }

  assertSharedAuctionMutationAllowed(
    auction,
    auction.phase,
  );

  if (
    auction.queueMode !== 'ALL_PLAYERS' &&
    auction.queueMode !== 'SET_WISE'
  ) {
    reject('invalid queue mode');
  }

  const selected = auction.selectedTeams;

  if (
    !Array.isArray(selected) ||
    selected.length < 2 ||
    !selected.every(validIdentifier) ||
    new Set(selected).size !== selected.length
  ) {
    reject('invalid locked team selection');
  }

  const officialTeams = new Map(
    bound.teams.map(team => [
      team.teamCode,
      team,
    ]),
  );

  if (
    officialTeams.size !== bound.teams.length ||
    selected.some(code => !officialTeams.has(code))
  ) {
    reject('team selection outside verified dataset');
  }

  const teams = await tx.auctionTeam.findMany({
    where: { auctionId },
  });

  if (teams.length !== selected.length) {
    reject('participating team count mismatch');
  }

  const selectedCodes = new Set(selected);
  const seenCodes = new Set<string>();
  const seenIds = new Set<string>();

  const expectedPurse = bound.rulebook.teamPurse;

  for (const team of teams) {
    const official = officialTeams.get(team.teamCode);

    if (
      team.auctionId !== auctionId ||
      !validIdentifier(team.id) ||
      !selectedCodes.has(team.teamCode) ||
      !official ||
      seenCodes.has(team.teamCode) ||
      seenIds.has(team.id) ||
      exactSnapshotDecimal(team.totalPurse) !==
        expectedPurse ||
      exactSnapshotDecimal(team.retentionDeduction) !==
        '0.00' ||
      team.retentionInitializedAt !== null
    ) {
      reject('invalid participating team inventory');
    }

    if (
      team.squadCompletedAt !== null &&
      !validIdentifier(team.ownerUserId)
    ) {
      reject('completed team without owner');
    }

    seenCodes.add(team.teamCode);
    seenIds.add(team.id);
  }

  const retainedCount =
    await tx.auctionRetainedPlayer.count({
      where: { auctionId },
    });

  if (retainedCount !== 0) {
    reject('unexpected retained players');
  }

  const livePlayers =
    await tx.auctionPlayer.findMany({
      where: {
        auctionId,
        status: 'LIVE',
      },
      take: 2,
    });

  let hasOutstandingSettlement = false;

  if (auction.phase === 'SET_PREPARATION') {
    if (
      context.kind !== 'LIVE' ||
      auction.queueMode !== 'SET_WISE' ||
      !Number.isSafeInteger(auction.currentSetNumber) ||
      auction.currentSetNumber === null ||
      auction.currentSetNumber < 1 ||
      !validDate(auction.preparationEndsAt) ||
      livePlayers.length !== 0
    ) {
      reject('invalid set preparation state');
    }
  } else {
    if (auction.preparationEndsAt !== null) {
      reject('unexpected preparation deadline');
    }

    if (context.kind === 'LIVE') {
      if (livePlayers.length !== 1) {
        reject('invalid live player inventory');
      }

      const live = livePlayers[0];

      if (
        live.auctionId !== auctionId ||
        live.status !== 'LIVE' ||
        live.teamId !== null ||
        live.soldPrice !== null ||
        live.completedAt !== null ||
        !validDate(live.biddingStartedAt) ||
        !validDate(live.biddingEndsAt) ||
        live.biddingEndsAt.getTime() <=
          live.biddingStartedAt.getTime()
      ) {
        reject('invalid live settlement state');
      }

      // Even a LIVE player without bids must be
      // settled before final review can begin.
      hasOutstandingSettlement = true;
    } else {
      if (livePlayers.length !== 0) {
        reject('unresolved live player');
      }

      const settled =
        await tx.auctionPlayer.findFirst({
          where: {
            id: context.settledPlayerId,
            auctionId,
          },
        });

      if (
        !settled ||
        settled.id !== context.settledPlayerId ||
        settled.auctionId !== auctionId ||
        !validDate(settled.completedAt) ||
        !validDate(settled.biddingStartedAt) ||
        !validDate(settled.biddingEndsAt) ||
        settled.completedAt.getTime() <
          settled.biddingEndsAt.getTime() ||
        (
          settled.status !== 'SOLD' &&
          settled.status !== 'UNSOLD'
        )
      ) {
        reject('invalid settled player');
      }

      const winner = await tx.bid.findFirst({
        where: {
          auctionId,
          auctionPlayerId: settled.id,
          status: 'VALID',
        },
        orderBy: [
          { amount: 'desc' },
          { createdAt: 'asc' },
          { id: 'asc' },
        ],
      });

      if (settled.status === 'SOLD') {
        if (
          !settled.teamId ||
          !seenIds.has(settled.teamId) ||
          settled.soldPrice === null ||
          !winner ||
          winner.auctionId !== auctionId ||
          winner.auctionPlayerId !== settled.id ||
          winner.teamId !== settled.teamId ||
          exactSnapshotDecimal(winner.amount) !==
            exactSnapshotDecimal(settled.soldPrice)
        ) {
          reject('unverified winning settlement');
        }
      } else if (
        settled.teamId !== null ||
        settled.soldPrice !== null ||
        winner !== null
      ) {
        reject('invalid unsold settlement');
      }
    }
  }

  // Use official team codes as policy identifiers.
  // This preserves an independent expected inventory.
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
    hasOutstandingSettlement,
    hasOutstandingRtmObligation: false,
  });

  return Object.freeze({
    auctionId,
    phase: auction.phase,
    hasOutstandingSettlement,
    hasOutstandingRtmObligation: false as const,
    ...completion,
  });
}
