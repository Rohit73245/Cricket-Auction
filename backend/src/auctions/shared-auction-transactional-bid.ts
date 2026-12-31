import {
  assertSharedAuctionMutationAllowed,
} from './shared-auction-mutation.policy.js';

import type { Prisma } from '../../generated/prisma/client.js';

import {
  assertSquadCanAcquirePlayers,
} from './shared-auction-completed-team.policy.js';

import {
  loadBoundLiveFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  exactAuctionMoney,
  auctionBidAmountToMinorUnits,
  normalizeSharedAuctionRules,
  validateAuctionSquadPurchase,
  validateAcceptedAuctionPurchase,
} from './shared-auction-rules.js';

import {
  exactSnapshotDecimal,
} from './auction-snapshot-publication-prisma.js';

export interface TransactionalBidInput {
  readonly auctionId: string;
  readonly auctionPlayerId: string;
  readonly teamId: string;
  readonly amount: number;
}

function reject(reason: string): never {
  throw new Error(`Fresh Squad bid rejected: ${reason}`);
}

function money(value: Parameters<typeof exactSnapshotDecimal>[0]): string {
  const result = exactSnapshotDecimal(value);

  if (typeof result !== 'string') {
    reject('invalid persisted monetary value');
  }

  exactAuctionMoney(result);
  return result;
}

/**
 * Internal validation adapter.
 *
 * Caller must hold the parent auction lock, authorize
 * the team owner and retain the same transaction through
 * bid persistence.
 *
 * This function does not authorize or persist bids.
 */
export async function validateOfficialFreshSquadBidTransaction(
  tx: Prisma.TransactionClient,
  input: TransactionalBidInput,
): Promise<bigint> {
  return validateOfficialFreshSquadPurchaseTransaction(
    tx, input, 'BID',
  );
}

/**
 * Internal settlement validation.
 *
 * Caller must hold the parent auction lock and retain
 * the same transaction through player settlement,
 * purse deduction and queue progression.
 *
 * Does not authorize, persist or activate settlement.
 */
export async function validateOfficialFreshSquadSettlementTransaction(
  tx: Prisma.TransactionClient,
  input: TransactionalBidInput,
): Promise<bigint> {
  return validateOfficialFreshSquadPurchaseTransaction(
    tx, input, 'SETTLEMENT',
  );
}

interface TransactionalInventoryInput {
  readonly auctionId: string;
  readonly auctionPlayerId: string;
}

/**
 * Shared inventory validation.
 * Caller must retain the parent-locked transaction.
 */
async function validateOfficialFreshSquadInventory(
  tx: Prisma.TransactionClient,
  input: TransactionalInventoryInput,
  mode: 'BID' | 'SETTLEMENT' | 'UNSOLD',
) {
  const snapshot = await loadBoundLiveFreshSquadSnapshots(
    tx, input.auctionId,
  );

  if (snapshot.auction.phase !== 'BIDDING') {
    reject('auction is not bidding');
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

  const auction = await tx.auction.findUnique({
    where: { id: input.auctionId },
    select: {
      id: true,
      configurationLockedAt: true,
      queueFinalizedAt: true,
      status: true,
      phase: true,
      emergencyPausedAt: true,
      emergencyPauseRemainingMs: true,
      emergencyPausePhase: true,
      emergencyPausePlayerId: true,
    },
  });

  if (
    !auction ||
    auction.id !== input.auctionId ||
    !auction.configurationLockedAt ||
    !auction.queueFinalizedAt
  ) {
    reject('auction configuration is not finalized');
  }

  assertSharedAuctionMutationAllowed(
    auction,
    'BIDDING',
  );

  const players = await tx.auctionPlayer.findMany({
    where: { auctionId: input.auctionId },
  });

  const allocations = await tx.auctionPlayerAllocation.findMany({
    where: { auctionId: input.auctionId },
  });

  const retained = await tx.auctionRetainedPlayer.findMany({
    where: { auctionId: input.auctionId },
  });

  if (retained.length !== 0) {
    reject('unexpected retained players');
  }

  const allocated = new Set<string>();

  for (const row of allocations) {
    if (
      row.auctionId !== input.auctionId ||
      row.allocationType !== 'AUCTION_POOL' ||
      allocated.has(row.playerId) ||
      !inventory.has(row.playerId)
    ) {
      reject('invalid player allocation');
    }

    allocated.add(row.playerId);
  }

  const seen = new Set<string>();
  let minimumPrice: bigint | null = null;

  for (const row of players) {
    if (
      row.auctionId !== input.auctionId ||
      seen.has(row.playerId) ||
      !allocated.has(row.playerId)
    ) {
      reject('invalid auction player inventory');
    }

    seen.add(row.playerId);

    const official = inventory.get(row.playerId);

    if (!official || typeof official.basePrice !== 'string') {
      reject('missing verified player price');
    }

    const price = exactAuctionMoney(money(row.basePrice));

    if (
      price <= 0n ||
      price !== exactAuctionMoney(official.basePrice)
    ) {
      reject('player price differs from verified dataset');
    }

    if (minimumPrice === null || price < minimumPrice) {
      minimumPrice = price;
    }
  }

  if (
    minimumPrice === null ||
    seen.size !== allocated.size
  ) {
    reject('incomplete player inventory');
  }

  const livePlayers = players.filter(
    row => row.status === 'LIVE',
  );

  const candidate = livePlayers[0];

  if (
    livePlayers.length !== 1 ||
    !candidate ||
    candidate.id !== input.auctionPlayerId ||
    candidate.teamId !== null ||
    candidate.soldPrice !== null ||
    !candidate.biddingEndsAt ||
    !Number.isFinite(candidate.biddingEndsAt.getTime()) ||
    (
      mode === 'BID'
        ? candidate.biddingEndsAt.getTime() <= Date.now()
        : candidate.biddingEndsAt.getTime() > Date.now()
    )
  ) {
    reject('invalid live player state');
  }

  const officialCandidate = inventory.get(candidate.playerId);

  if (!officialCandidate) {
    reject('candidate is absent from verified dataset');
  }

  return {
    snapshot,
    rules,
    inventory,
    players,
    candidate,
    officialCandidate,
    minimumPrice,
  };
}

/**
 * Internal UNSOLD validation.
 * Caller must hold the parent auction lock and retain
 * the same transaction through settlement and progression.
 */
export async function validateOfficialFreshSquadUnsoldTransaction(
  tx: Prisma.TransactionClient,
  input: TransactionalInventoryInput,
): Promise<void> {
  const { candidate } =
    await validateOfficialFreshSquadInventory(
      tx, input, 'UNSOLD',
    );

  const acceptedBid = await tx.bid.findFirst({
    where: {
      auctionId: input.auctionId,
      auctionPlayerId: candidate.id,
      status: 'VALID',
    },
    select: { id: true },
  });

  if (acceptedBid) {
    reject('accepted bid prevents UNSOLD settlement');
  }
}

async function validateOfficialFreshSquadPurchaseTransaction(
  tx: Prisma.TransactionClient,
  input: TransactionalBidInput,
  mode: 'BID' | 'SETTLEMENT',
): Promise<bigint> {
  const {
    snapshot,
    rules,
    inventory,
    players,
    candidate,
    officialCandidate,
    minimumPrice,
  } = await validateOfficialFreshSquadInventory(
    tx, input, mode,
  );

  const team = await tx.auctionTeam.findFirst({
    where: {
      id: input.teamId,
      auctionId: input.auctionId,
    },
  });

  if (
    !team ||
    team.id !== input.teamId ||
    team.auctionId !== input.auctionId ||
    !team.ownerUserId ||
    !snapshot.teams.some(row => row.teamCode === team.teamCode)
  ) {
    reject('invalid participating team');
  }

  assertSquadCanAcquirePlayers(team);

  if (
    exactAuctionMoney(money(team.totalPurse)) !== rules.teamPurse ||
    exactAuctionMoney(money(team.retentionDeduction)) !== 0n
  ) {
    reject('invalid Fresh Squad team purse');
  }

  const squad = players.filter(
    row => row.teamId === team.id,
  );

  let overseasCount = 0;
  let spent = 0n;

  for (const row of squad) {
    if (row.status !== 'SOLD' || row.soldPrice === null) {
      reject('invalid purchased squad state');
    }

    const official = inventory.get(row.playerId);

    if (!official) {
      reject('missing purchased player eligibility');
    }

    if (
      rules.maximumOverseasPlayers !== null &&
      typeof official.isOverseas !== 'boolean'
    ) {
      reject('unresolved purchased player eligibility');
    }

    if (official.isOverseas === true) overseasCount++;

    const price = exactAuctionMoney(money(row.soldPrice));

    if (price < exactAuctionMoney(money(row.basePrice))) {
      reject('invalid purchased player price');
    }

    spent += price;
  }

  const remainingPurse = money(team.remainingPurse);

  if (
    spent + exactAuctionMoney(remainingPurse) !== rules.teamPurse
  ) {
    reject('team purse reconciliation failed');
  }

  const previousBid = await tx.bid.findFirst({
    where: {
      auctionId: input.auctionId,
      auctionPlayerId: candidate.id,
      status: 'VALID',
    },
    orderBy: mode === 'SETTLEMENT'
      ? [
          { amount: 'desc' },
          { createdAt: 'asc' },
          { id: 'asc' },
        ]
      : [
          { createdAt: 'desc' },
          { id: 'desc' },
        ],
  });

  if (mode === 'SETTLEMENT') {
    if (!previousBid || previousBid.teamId !== team.id) {
      reject('invalid accepted winning team');
    }

    if (
      exactAuctionMoney(money(previousBid.amount)) !==
      auctionBidAmountToMinorUnits(input.amount)
    ) {
      reject('accepted winning bid amount mismatch');
    }
  } else if (previousBid?.teamId === team.id) {
    reject('consecutive bids from the same team');
  }

  const minimumPlayerPrice =
    `${minimumPrice / 100n}.${String(minimumPrice % 100n).padStart(2, '0')}`;

  const purchase = {
    amount: input.amount,
    basePrice: money(candidate.basePrice),
    remainingPurse,
    currentSquadSize: squad.length,
    currentOverseasPlayers: overseasCount,
    candidateIsOverseas: officialCandidate.isOverseas,
    minimumPlayerPrice,
  };

  const amount = mode === 'SETTLEMENT'
    ? validateAcceptedAuctionPurchase(rules, purchase)
    : validateAuctionSquadPurchase(rules, {
        ...purchase,
        previousBid: previousBid
          ? money(previousBid.amount)
          : null,
      });

  if (
    mode === 'BID' &&
    (
      !candidate.biddingEndsAt ||
      !Number.isFinite(candidate.biddingEndsAt.getTime()) ||
      candidate.biddingEndsAt.getTime() <= Date.now()
    )
  ) {
    reject('bidding timer expired during validation');
  }

  return amount;
}
