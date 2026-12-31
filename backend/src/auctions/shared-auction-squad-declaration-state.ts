import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  loadBoundLiveFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  exactSnapshotDecimal,
} from './auction-snapshot-publication-prisma.js';

import {
  exactAuctionMoney,
  normalizeSharedAuctionRules,
} from './shared-auction-rules.js';

import {
  assertSharedAuctionMutationAllowed,
} from './shared-auction-mutation.policy.js';

import {
  assertSquadCanAcquirePlayers,
} from './shared-auction-completed-team.policy.js';

function reject(reason: string): never {
  throw new ConflictException(
    `Squad declaration rejected: ${reason}`,
  );
}

function money(
  value: Parameters<typeof exactSnapshotDecimal>[0],
): bigint {
  const exact = exactSnapshotDecimal(value);

  if (typeof exact !== 'string') {
    reject('invalid persisted monetary value');
  }

  return exactAuctionMoney(exact);
}

/**
 * Internal trusted state reader.
 *
 * Caller must authorize the team owner and hold the
 * parent auction and team locks throughout the same
 * transaction.
 *
 * This reader does not authorize, declare completion,
 * modify bids, or persist any state.
 */
export async function readOfficialFreshSquadDeclarationState(
  tx: Prisma.TransactionClient,
  auctionId: string,
  teamId: string,
) {
  return readTrustedFreshSquadCompletionState(
    tx, auctionId, teamId, null,
  );
}

/**
 * Internal post-settlement reader.
 * Caller must hold the parent auction lock and execute
 * inside the same transaction that settled the purchase.
 * Never expose this entry point as an owner operation.
 */
export async function readOfficialFreshSquadPostSettlementState(
  tx: Prisma.TransactionClient,
  auctionId: string,
  teamId: string,
  settledPlayerId: string,
) {
  if (
    typeof settledPlayerId !== 'string' ||
    settledPlayerId.length === 0
  ) {
    reject('invalid settled player identifier');
  }

  return readTrustedFreshSquadCompletionState(
    tx, auctionId, teamId, settledPlayerId,
  );
}

async function readTrustedFreshSquadCompletionState(
  tx: Prisma.TransactionClient,
  auctionId: string,
  teamId: string,
  settledPlayerId: string | null,
) {
  const snapshot = await loadBoundLiveFreshSquadSnapshots(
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
    !auction.configurationLockedAt ||
    !auction.queueFinalizedAt ||
    (
      auction.phase !== 'BIDDING' &&
      auction.phase !== 'SET_PREPARATION'
    )
  ) {
    reject('invalid auction configuration');
  }

  assertSharedAuctionMutationAllowed(
    auction,
    auction.phase,
  );

  if (
    (snapshot.rulebook.minimumLocalPlayers ?? 0) > 0 ||
    (snapshot.rulebook.minimumUnder22Players ?? 0) > 0
  ) {
    reject('unsupported additional squad requirements');
  }

  const rules = normalizeSharedAuctionRules(
    snapshot.rulebook,
  );

  const team = await tx.auctionTeam.findFirst({
    where: {
      id: teamId,
      auctionId,
    },
  });

  if (
    !team ||
    team.id !== teamId ||
    team.auctionId !== auctionId ||
    !team.ownerUserId ||
    !snapshot.teams.some(
      row => row.teamCode === team.teamCode,
    )
  ) {
    reject('invalid participating team');
  }

  assertSquadCanAcquirePlayers(team);

  if (
    money(team.totalPurse) !== rules.teamPurse ||
    money(team.retentionDeduction) !== 0n
  ) {
    reject('invalid Fresh Squad purse');
  }

  const retained = await tx.auctionRetainedPlayer.findMany({
    where: { auctionId },
    select: { id: true },
    take: 1,
  });

  if (retained.length !== 0) {
    reject('unexpected retained players');
  }

  const players = await tx.auctionPlayer.findMany({
    where: { auctionId },
  });

  const allocations = await tx.auctionPlayerAllocation.findMany({
    where: { auctionId },
  });

  const officialPlayers = new Map(
    snapshot.players.map(row => [row.playerId, row]),
  );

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

  const seen = new Set<string>();

  let squadSize = 0;
  let overseasCount = 0;
  let spent = 0n;

  for (const row of players) {
    if (
      row.auctionId !== auctionId ||
      seen.has(row.playerId) ||
      !allocated.has(row.playerId)
    ) {
      reject('invalid player inventory');
    }

    seen.add(row.playerId);

    const official = officialPlayers.get(row.playerId);

    if (
      !official ||
      typeof official.basePrice !== 'string'
    ) {
      reject('missing verified player price');
    }

    const basePrice = money(row.basePrice);

    if (
      basePrice <= 0n ||
      basePrice !== exactAuctionMoney(official.basePrice)
    ) {
      reject('player price differs from verified dataset');
    }

    if (row.status === 'SOLD') {
      if (!row.teamId || row.soldPrice === null) {
        reject('invalid sold player state');
      }

      if (money(row.soldPrice) < basePrice) {
        reject('invalid sold player price');
      }
    } else if (
      row.teamId !== null ||
      row.soldPrice !== null
    ) {
      reject('invalid unsettled player ownership');
    }

    if (row.teamId !== team.id) continue;

    if (
      row.status !== 'SOLD' ||
      row.soldPrice === null
    ) {
      reject('invalid purchased squad state');
    }

    if (
      rules.maximumOverseasPlayers !== null &&
      typeof official.isOverseas !== 'boolean'
    ) {
      reject('unresolved purchased player eligibility');
    }

    squadSize++;

    if (official.isOverseas === true) {
      overseasCount++;
    }

    spent += money(row.soldPrice);
  }

  if (
    allocated.size === 0 ||
    seen.size !== allocated.size
  ) {
    reject('incomplete player inventory');
  }

  const remainingPurse = money(team.remainingPurse);

  if (
    remainingPurse > rules.teamPurse ||
    spent + remainingPurse !== rules.teamPurse
  ) {
    reject('team purse reconciliation failed');
  }

  const livePlayers = players.filter(
    row => row.status === 'LIVE',
  );

  let hasOutstandingLeadingBid = false;

  if (settledPlayerId !== null) {
    if (
      auction.phase !== 'BIDDING' ||
      livePlayers.length !== 0
    ) {
      reject('invalid post-settlement auction state');
    }

    const settled = players.find(
      row => row.id === settledPlayerId,
    );

    if (
      !settled ||
      settled.auctionId !== auctionId ||
      settled.status !== 'SOLD' ||
      settled.teamId !== teamId ||
      settled.soldPrice === null ||
      !(settled.completedAt instanceof Date) ||
      !Number.isFinite(settled.completedAt.getTime()) ||
      !(settled.biddingEndsAt instanceof Date) ||
      !Number.isFinite(settled.biddingEndsAt.getTime()) ||
      settled.completedAt.getTime() <
        settled.biddingEndsAt.getTime() ||
      settled.completedAt.getTime() > Date.now()
    ) {
      reject('invalid settled winning player');
    }

    const winningBid = await tx.bid.findFirst({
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

    if (
      !winningBid ||
      winningBid.auctionId !== auctionId ||
      winningBid.auctionPlayerId !== settled.id ||
      winningBid.teamId !== teamId ||
      winningBid.status !== 'VALID' ||
      money(winningBid.amount) !== money(settled.soldPrice)
    ) {
      reject('settled purchase differs from accepted winning bid');
    }
  } else if (auction.phase === 'BIDDING') {
    const live = livePlayers[0];

    if (
      livePlayers.length !== 1 ||
      !live ||
      live.teamId !== null ||
      live.soldPrice !== null ||
      live.completedAt !== null ||
      !live.biddingEndsAt ||
      !Number.isFinite(live.biddingEndsAt.getTime())
    ) {
      reject('invalid live player state');
    }

    const leadingBid = await tx.bid.findFirst({
      where: {
        auctionId,
        auctionPlayerId: live.id,
        status: 'VALID',
      },
      orderBy: [
        { amount: 'desc' },
        { createdAt: 'asc' },
        { id: 'asc' },
      ],
    });

    if (leadingBid) {
      if (
        leadingBid.auctionId !== auctionId ||
        leadingBid.auctionPlayerId !== live.id ||
        money(leadingBid.amount) < money(live.basePrice)
      ) {
        reject('invalid accepted leading bid');
      }

      const leadingTeam = await tx.auctionTeam.findFirst({
        where: {
          id: leadingBid.teamId,
          auctionId,
        },
      });

      if (
        !leadingTeam ||
        leadingTeam.id !== leadingBid.teamId ||
        leadingTeam.auctionId !== auctionId
      ) {
        reject('invalid leading team');
      }

      assertSquadCanAcquirePlayers(leadingTeam);

      hasOutstandingLeadingBid =
        leadingBid.teamId === team.id;
    }
  } else if (
    livePlayers.length !== 0 ||
    auction.queueMode !== 'SET_WISE' ||
    !auction.preparationEndsAt ||
    !Number.isFinite(auction.preparationEndsAt.getTime())
  ) {
    reject('invalid set preparation state');
  }

  return Object.freeze({
    auctionId,
    teamId,
    ownerUserId: team.ownerUserId,
    phase: auction.phase,
    squadSize,
    overseasCount,
    remainingPurse,
    minimumSquadSize: rules.minimumSquadSize,
    maximumSquadSize: rules.maximumSquadSize,
    mandatoryCompositionSatisfied:
      rules.maximumOverseasPlayers === null ||
      overseasCount <= rules.maximumOverseasPlayers,
    hasOutstandingLeadingBid,
    hasOutstandingRtmObligation: false,
  });
}
