import type { Prisma } from '../../generated/prisma/client.js';

import {
  assertSharedAuctionMutationAllowed,
} from './shared-auction-mutation.policy.js';

import {
  assertSquadCanAcquirePlayers,
} from './shared-auction-completed-team.policy.js';

import {
  exactAuctionMoney,
  auctionBidAmountToMinorUnits,
  normalizeSharedAuctionRules,
  validateAcceptedAuctionPurchase,
  validateAuctionSquadPurchase,
} from './shared-auction-rules.js';

import {
  exactSnapshotDecimal,
} from './auction-snapshot-publication-prisma.js';

type Rules = ReturnType<typeof normalizeSharedAuctionRules>;

interface VerifiedPoolPlayer {
  readonly playerId: string;
  readonly basePrice: string;
  readonly isOverseas: boolean | null;
  readonly formerTeamId: string | null;
}

interface VerifiedRetainedPlayer {
  readonly playerId: string;
  readonly teamId: string;
  readonly salary: string;
  readonly purseDeduction: string;
  readonly isOverseas: boolean;
}

interface VerifiedTeam {
  readonly id: string;
  readonly teamCode: string;
  readonly ownerUserId: string;
  readonly totalPurse: string;
  readonly retentionDeduction: string;
  readonly retentionPurseAdjustment: string;
}

/**
 * Internal context supplied only by the verified retention provenance
 * and rulebook loaders. It must never be constructed from HTTP input.
 */
export interface VerifiedRtmPurchaseContext {
  readonly auctionId: string;
  readonly mode: 'CUSTOM' | 'EXISTING_LEAGUE';
  readonly rules: Rules;
  readonly teams: readonly VerifiedTeam[];
  readonly pool: readonly VerifiedPoolPlayer[];
  readonly retained: readonly VerifiedRetainedPlayer[];
}

export interface RtmPurchaseInput {
  readonly auctionId: string;
  readonly auctionPlayerId: string;
  readonly teamId: string;
  readonly amount: string;
  readonly acceptedBidId: string;
  readonly acceptedBidTeamId: string;
  readonly acceptedBidPrice: string;
  readonly purpose: 'ACCEPTED_PRICE' | 'FINAL_PRICE_INCREASE';
}

function reject(reason: string): never {
  throw new Error(`RTM purchase rejected: ${reason}`);
}

function money(
  value: Parameters<typeof exactSnapshotDecimal>[0],
): string {
  const result = exactSnapshotDecimal(value);

  if (typeof result !== 'string') {
    reject('missing persisted monetary value');
  }

  exactAuctionMoney(result);
  return result;
}

function positive(value: string): bigint {
  const result = exactAuctionMoney(value);

  if (result <= 0n) reject('non-positive player price');

  return result;
}

function keyed<T>(
  rows: readonly T[],
  identity: (row: T) => string,
): Map<string, T> {
  const result = new Map<string, T>();

  for (const row of rows) {
    const id = identity(row);

    if (!id || result.has(id)) {
      reject('duplicate or missing inventory identity');
    }

    result.set(id, row);
  }

  return result;
}

/**
 * Read-only transaction validator.
 *
 * Caller must authenticate the actor and bind this input to the current
 * persisted RTM revision. The parent lock is retained through settlement.
 * This adapter does not grant RTM entitlement, write bids, deduct money,
 * activate auctions or determine the winning team.
 */
export async function validateCustomRetentionRtmPurchaseTransaction(
  tx: Prisma.TransactionClient,
  trusted: VerifiedRtmPurchaseContext,
  input: RtmPurchaseInput,
): Promise<bigint> {
  if (input.auctionId !== trusted.auctionId) {
    reject('cross-auction purchase context');
  }

  if (
    input.purpose !== 'ACCEPTED_PRICE' &&
    input.purpose !== 'FINAL_PRICE_INCREASE'
  ) {
    reject('unsupported purchase purpose');
  }

  const locks = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM public."Auction"
    WHERE id = ${input.auctionId}::uuid
    FOR UPDATE
  `;

  if (locks.length !== 1 || locks[0]?.id !== input.auctionId) {
    reject('auction lock unavailable');
  }

  const auction = await tx.auction.findUnique({
    where: { id: input.auctionId },
  });

  if (
    !auction ||
    auction.id !== input.auctionId ||
    auction.mode !== trusted.mode ||
    auction.format !== 'CUSTOM_RETENTION' ||
    auction.status !== 'ACTIVE' ||
    auction.phase !== 'BIDDING' ||
    !auction.configurationLockedAt ||
    !auction.queueFinalizedAt ||
    auction.finalReviewStartedAt !== null ||
    auction.finalReviewEndsAt !== null
  ) {
    reject('auction is not in finalized live bidding');
  }

  assertSharedAuctionMutationAllowed(auction, 'BIDDING');

  const poolMap = keyed(trusted.pool, row => row.playerId);
  const retainedMap = keyed(trusted.retained, row => row.playerId);
  const teamMap = keyed(trusted.teams, row => row.id);

  for (const id of retainedMap.keys()) {
    if (poolMap.has(id)) {
      reject('retained and auction inventory overlap');
    }
  }

  const players = await tx.auctionPlayer.findMany({
    where: { auctionId: input.auctionId },
  });

  const retained = await tx.auctionRetainedPlayer.findMany({
    where: { auctionId: input.auctionId },
  });

  const allocations = await tx.auctionPlayerAllocation.findMany({
    where: { auctionId: input.auctionId },
  });

  const livePool = keyed(players, row => row.playerId);
  const liveRetained = keyed(retained, row => row.playerId);
  const allocationMap = keyed(allocations, row => row.playerId);

  if (
    livePool.size !== poolMap.size ||
    liveRetained.size !== retainedMap.size ||
    allocationMap.size !== poolMap.size + retainedMap.size
  ) {
    reject('incomplete authoritative inventory');
  }

  let minimumPrice: bigint | null = null;

  for (const row of players) {
    const expected = poolMap.get(row.playerId);
    const allocation = allocationMap.get(row.playerId);

    if (
      row.auctionId !== input.auctionId ||
      !expected ||
      !allocation ||
      allocation.auctionId !== input.auctionId ||
      allocation.allocationType !== 'AUCTION_POOL' ||
      money(row.basePrice) !== expected.basePrice
    ) {
      reject('invalid persisted auction inventory');
    }

    const price = positive(expected.basePrice);

    if (minimumPrice === null || price < minimumPrice) {
      minimumPrice = price;
    }

    if (row.status === 'SOLD') {
      if (
        !row.teamId ||
        !teamMap.has(row.teamId) ||
        row.soldPrice === null ||
        positive(money(row.soldPrice)) < price
      ) {
        reject('invalid purchased player state');
      }
    } else if (
      row.teamId !== null ||
      row.soldPrice !== null
    ) {
      reject('unsettled player has a purchase allocation');
    }
  }

  for (const row of retained) {
    const expected = retainedMap.get(row.playerId);
    const allocation = allocationMap.get(row.playerId);

    if (
      row.auctionId !== input.auctionId ||
      !expected ||
      !allocation ||
      allocation.auctionId !== input.auctionId ||
      allocation.allocationType !== 'RETAINED' ||
      row.teamId !== expected.teamId ||
      !teamMap.has(row.teamId) ||
      row.isOverseas !== expected.isOverseas ||
      row.salary === null ||
      row.purseDeduction === null ||
      money(row.salary) !== expected.salary ||
      money(row.purseDeduction) !== expected.purseDeduction
    ) {
      reject('invalid persisted retained inventory');
    }
  }

  const live = players.filter(row => row.status === 'LIVE');
  const candidate = live[0];

  if (
    minimumPrice === null ||
    live.length !== 1 ||
    !candidate ||
    candidate.id !== input.auctionPlayerId ||
    !candidate.biddingEndsAt ||
    !Number.isFinite(candidate.biddingEndsAt.getTime()) ||
    candidate.biddingEndsAt.getTime() > Date.now()
  ) {
    reject('invalid RTM candidate or bidding not expired');
  }

  if (
    auction.currentSetNumber != null &&
    candidate.setNumber !== auction.currentSetNumber
  ) {
    reject('invalid live player set');
  }

  const verifiedCandidate = poolMap.get(candidate.playerId);

  if (
    !verifiedCandidate ||
    !verifiedCandidate.formerTeamId ||
    verifiedCandidate.formerTeamId === input.acceptedBidTeamId ||
    !teamMap.has(verifiedCandidate.formerTeamId)
  ) {
    reject('candidate has no eligible former-team origin');
  }

  const highestBid = await tx.bid.findFirst({
    where: {
      auctionId: input.auctionId,
      auctionPlayerId: candidate.id,
      status: 'VALID',
    },
    orderBy: [
      { amount: 'desc' },
      { createdAt: 'asc' },
      { id: 'asc' },
    ],
  });

  if (
    !highestBid ||
    highestBid.id !== input.acceptedBidId ||
    highestBid.teamId !== input.acceptedBidTeamId ||
    money(highestBid.amount) !== input.acceptedBidPrice
  ) {
    reject('accepted highest bid changed');
  }

  if (
    input.teamId !== highestBid.teamId &&
    input.teamId !== verifiedCandidate.formerTeamId
  ) {
    reject('team is not part of RTM decision');
  }

  const expectedTeam = teamMap.get(input.teamId);

  const team = await tx.auctionTeam.findFirst({
    where: {
      id: input.teamId,
      auctionId: input.auctionId,
    },
  });

  if (
    !expectedTeam ||
    !team ||
    team.id !== input.teamId ||
    team.auctionId !== input.auctionId ||
    team.teamCode !== expectedTeam.teamCode ||
    !team.ownerUserId ||
    team.ownerUserId !== expectedTeam.ownerUserId ||
    !team.retentionInitializedAt ||
    money(team.totalPurse) !== expectedTeam.totalPurse ||
    money(team.retentionDeduction) !== expectedTeam.retentionDeduction ||
    money(team.retentionPurseAdjustment) !==
      expectedTeam.retentionPurseAdjustment
  ) {
    reject('invalid verified participating team');
  }

  assertSquadCanAcquirePlayers(team);

  const rules = trusted.rules;
  const totalPurse = exactAuctionMoney(money(team.totalPurse));

  if (totalPurse !== rules.teamPurse) {
    reject('team purse differs from verified rules');
  }

  const retainedSquad = retained.filter(
    row => row.teamId === team.id,
  );

  const purchasedSquad = players.filter(
    row => row.teamId === team.id,
  );

  let retainedDeduction = 0n;
  let purchasedSpend = 0n;
  let overseasCount = 0;

  for (const row of retainedSquad) {
    retainedDeduction += exactAuctionMoney(
      money(row.purseDeduction),
    );

    if (row.isOverseas) overseasCount++;
  }

  for (const row of purchasedSquad) {
    const expected = poolMap.get(row.playerId);

    if (
      row.status !== 'SOLD' ||
      row.soldPrice === null ||
      !expected ||
      (
        rules.maximumOverseasPlayers !== null &&
        typeof expected.isOverseas !== 'boolean'
      )
    ) {
      reject('invalid purchased squad');
    }

    if (expected.isOverseas === true) overseasCount++;

    purchasedSpend += positive(money(row.soldPrice));
  }

  const actualRetentionDeduction = exactAuctionMoney(
    money(team.retentionDeduction),
  );

  const teamAdjustment = exactAuctionMoney(
    money(team.retentionPurseAdjustment),
  );

  if (
    retainedDeduction + teamAdjustment !== actualRetentionDeduction
  ) {
    reject('retention deduction reconciliation failed');
  }

  const remainingPurse = money(team.remainingPurse);

  if (
    actualRetentionDeduction +
      purchasedSpend +
      exactAuctionMoney(remainingPurse) !== totalPurse
  ) {
    reject('team purse reconciliation failed');
  }

  const requested = positive(input.amount);
  const accepted = positive(input.acceptedBidPrice);

  if (requested < accepted) {
    reject('RTM price below accepted bid');
  }

  const amount = Number(input.amount);

  if (auctionBidAmountToMinorUnits(amount) !== requested) {
    reject('inexact requested purchase amount');
  }

  const minimumPlayerPrice =
    `${minimumPrice / 100n}.${String(minimumPrice % 100n).padStart(2, '0')}`;

  const purchase = {
    amount,
    basePrice: verifiedCandidate.basePrice,
    remainingPurse,
    currentSquadSize: retainedSquad.length + purchasedSquad.length,
    currentOverseasPlayers: overseasCount,
    candidateIsOverseas: verifiedCandidate.isOverseas,
    minimumPlayerPrice,
  };

  if (input.purpose === 'FINAL_PRICE_INCREASE') {
    if (
      input.teamId !== highestBid.teamId ||
      requested <= accepted
    ) {
      reject('invalid highest-bidder price increase');
    }

    return validateAuctionSquadPurchase(rules, {
      ...purchase,
      previousBid: input.acceptedBidPrice,
    });
  }

  return validateAcceptedAuctionPurchase(rules, purchase);
}
