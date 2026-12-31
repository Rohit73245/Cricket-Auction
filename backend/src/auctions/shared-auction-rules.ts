import {
  calculateFreshSquadFinancialReservation,
} from './fresh-squad-financial-reservation.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  loadBoundLiveFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

export interface SharedBidTier {
  readonly below: bigint;
  readonly increment: bigint;
}

export interface SharedAuctionRules {
  readonly currency: string;
  readonly teamPurse: bigint;
  readonly minimumSquadSize: number;
  readonly maximumSquadSize: number | null;
  readonly maximumOverseasPlayers: number | null;
  readonly bidMode: 'FIXED_EXACT';
  readonly bidTiers: readonly SharedBidTier[];
  readonly aboveLastTierIncrement: bigint;
}

type RuleInput = {
  currency: unknown;
  teamPurse: unknown;
  minimumSquadSize: unknown;
  maximumSquadSize: unknown;
  maximumOverseasPlayers: unknown;
  bidIncrements: unknown;
};

function fail(field: string): never {
  throw new Error(`Invalid shared auction rule: ${field}`);
}

function record(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    fail(field);
  }
  return value as Record<string, unknown>;
}

function integer(
  value: unknown,
  field: string,
  minimum = 0,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > 2147483647
  ) {
    fail(field);
  }
  return value;
}

function optionalInteger(
  value: unknown,
  field: string,
): number | null {
  return value === null ? null : integer(value, field);
}

export function exactAuctionMoney(value: unknown): bigint {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9][0-9]{0,9})[.][0-9]{2}$/.test(value)
  ) {
    fail('exact money');
  }
  return BigInt(value.replace('.', ''));
}

function wholeMoney(value: unknown, field: string): bigint {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > 9999999999
  ) {
    fail(field);
  }
  return BigInt(value) * 100n;
}

export function normalizeSharedAuctionRules(
  input: RuleInput,
): SharedAuctionRules {
  if (
    typeof input.currency !== 'string' ||
    !input.currency ||
    input.currency.trim() !== input.currency
  ) {
    fail('currency');
  }

  const teamPurse = exactAuctionMoney(input.teamPurse);
  if (teamPurse <= 0n) fail('team purse');

  const minimumSquadSize = integer(
    input.minimumSquadSize, 'minimum squad size',
  );

  const maximumSquadSize = optionalInteger(
    input.maximumSquadSize, 'maximum squad size',
  );

  const maximumOverseasPlayers = optionalInteger(
    input.maximumOverseasPlayers, 'maximum overseas players',
  );

  if (
    maximumSquadSize !== null &&
    maximumSquadSize < minimumSquadSize
  ) {
    fail('squad size range');
  }

  if (
    maximumSquadSize !== null &&
    maximumOverseasPlayers !== null &&
    maximumOverseasPlayers > maximumSquadSize
  ) {
    fail('overseas limit');
  }

  const schedule = record(input.bidIncrements, 'bid schedule');

  if (schedule.mode !== 'FIXED_EXACT') {
    fail('bid mode');
  }

  if (
    !Array.isArray(schedule.tiers) ||
    schedule.tiers.length === 0
  ) {
    fail('bid tiers');
  }

  let previous = 0n;

  const bidTiers = schedule.tiers.map((value: unknown) => {
    const tier = record(value, 'bid tier');
    const below = wholeMoney(tier.below, 'tier threshold');
    const increment = wholeMoney(tier.increment, 'tier increment');

    if (below <= previous) fail('tier ordering');

    previous = below;
    return Object.freeze({ below, increment });
  });

  const above = record(
    schedule.aboveLastTier, 'above last tier',
  );

  if (above.mode !== 'FIXED') fail('above last tier mode');

  return Object.freeze({
    currency: input.currency,
    teamPurse,
    minimumSquadSize,
    maximumSquadSize,
    maximumOverseasPlayers,
    bidMode: 'FIXED_EXACT',
    bidTiers: Object.freeze(bidTiers),
    aboveLastTierIncrement: wholeMoney(
      above.increment, 'above last tier increment',
    ),
  });
}

/**
 * Caller must hold the auction parent lock and enforce
 * authorization within the same transaction.
 */
export async function resolveOfficialFreshSquadLiveRules(
  tx: Prisma.TransactionClient,
  auctionId: string,
): Promise<SharedAuctionRules> {
  const snapshot = await loadBoundLiveFreshSquadSnapshots(
    tx, auctionId,
  );

  return normalizeSharedAuctionRules(snapshot.rulebook);
}


/**
 * Calculates the next permitted bid in exact minor units.
 * Opening bids must equal the player's base price.
 */
export function calculateExactNextBid(
  rules: Pick<
    SharedAuctionRules,
    'bidMode' | 'bidTiers' | 'aboveLastTierIncrement'
  >,
  basePrice: bigint,
  previousBid: bigint | null,
): bigint {
  const maximum = 999999999999n;

  if (rules.bidMode !== 'FIXED_EXACT') {
    fail('bid mode');
  }

  if (basePrice <= 0n || basePrice > maximum) {
    fail('base price');
  }

  if (previousBid === null) return basePrice;

  if (previousBid < basePrice || previousBid > maximum) {
    fail('previous bid');
  }

  const increment =
    rules.bidTiers.find(tier => previousBid < tier.below)
      ?.increment ?? rules.aboveLastTierIncrement;

  if (increment <= 0n) fail('bid increment');

  const nextBid = previousBid + increment;

  if (nextBid > maximum) fail('bid overflow');

  return nextBid;
}


/**
 * Converts a request amount to exact monetary minor units.
 * Rejects unsupported precision and monetary overflow.
 */
export function auctionBidAmountToMinorUnits(
  amount: unknown,
): bigint {
  if (
    typeof amount !== 'number' ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    amount > 9999999999.99
  ) {
    fail('bid amount');
  }

  const fixed = amount.toFixed(2);

  if (Number(fixed) !== amount) {
    fail('bid amount precision');
  }

  return exactAuctionMoney(fixed);
}

export interface ExactAuctionBidInput {
  readonly amount: unknown;
  readonly basePrice: string;
  readonly previousBid: string | null;
  readonly remainingPurse: string;
}

/**
 * Shared validation for exact-increment auction formats.
 * Does not replace transaction authorization or squad checks.
 */
export function validateExactAuctionBid(
  rules: SharedAuctionRules,
  input: ExactAuctionBidInput,
): bigint {
  const amount = auctionBidAmountToMinorUnits(input.amount);
  const basePrice = exactAuctionMoney(input.basePrice);
  const previousBid = input.previousBid === null
    ? null
    : exactAuctionMoney(input.previousBid);

  const remainingPurse = exactAuctionMoney(
    input.remainingPurse,
  );

  if (remainingPurse > rules.teamPurse) {
    fail('remaining purse exceeds initial purse');
  }

  const expected = calculateExactNextBid(
    rules, basePrice, previousBid,
  );

  if (amount !== expected) {
    fail('incorrect bid increment');
  }

  if (amount > remainingPurse) {
    fail('insufficient remaining purse');
  }

  return amount;
}


export interface AuctionSquadPurchaseInput
  extends ExactAuctionBidInput {
  readonly currentSquadSize: number;
  readonly currentOverseasPlayers: number;
  readonly candidateIsOverseas: boolean | null;
  readonly minimumPlayerPrice: string;
}

/**
 * Counts and player eligibility must come from trusted
 * database records inside the locked auction transaction.
 * The minimum player price must be a server-derived floor.
 */
export function validateAuctionSquadPurchase(
  rules: SharedAuctionRules,
  input: AuctionSquadPurchaseInput,
): bigint {
  const amount = validateExactAuctionBid(rules, input);

  return validateSharedPurchaseEligibility(
    rules, input, amount,
  );
}

/**
 * Validates the purchase eligibility of an already accepted bid.
 *
 * The caller must verify the persisted winning bid, auction
 * ownership, live player state and expired timer inside the
 * locked settlement transaction.
 *
 * This function deliberately does not calculate a new bid
 * increment or authorize settlement.
 */
export function validateAcceptedAuctionPurchase(
  rules: SharedAuctionRules,
  input: Omit<AuctionSquadPurchaseInput, 'previousBid'>,
): bigint {
  const amount = auctionBidAmountToMinorUnits(input.amount);
  const basePrice = exactAuctionMoney(input.basePrice);
  const remainingPurse = exactAuctionMoney(input.remainingPurse);

  if (remainingPurse > rules.teamPurse) {
    fail('remaining purse exceeds initial purse');
  }

  if (basePrice <= 0n || amount <= 0n || amount < basePrice) {
    fail('invalid accepted purchase price');
  }

  if (amount > remainingPurse) {
    fail('insufficient purse for accepted purchase');
  }

  return validateSharedPurchaseEligibility(
    rules, input, amount,
  );
}

function validateSharedPurchaseEligibility(
  rules: SharedAuctionRules,
  input: Omit<AuctionSquadPurchaseInput, 'previousBid'>,
  amount: bigint,
): bigint {
  const squadSize = integer(
    input.currentSquadSize, 'current squad size',
  );

  const overseas = integer(
    input.currentOverseasPlayers, 'current overseas players',
  );

  if (overseas > squadSize) {
    fail('invalid overseas count');
  }

  if (
    rules.maximumSquadSize !== null &&
    squadSize >= rules.maximumSquadSize
  ) {
    fail('maximum squad size reached');
  }

  if (rules.maximumOverseasPlayers !== null) {
    if (typeof input.candidateIsOverseas !== 'boolean') {
      fail('missing player eligibility');
    }

    const nextOverseas = overseas +
      (input.candidateIsOverseas ? 1 : 0);

    if (nextOverseas > rules.maximumOverseasPlayers) {
      fail('maximum overseas players exceeded');
    }
  }

  const floor = exactAuctionMoney(input.minimumPlayerPrice);

  if (floor <= 0n) {
    fail('minimum player price');
  }

  if (floor > exactAuctionMoney(input.basePrice)) {
    fail('invalid minimum player price floor');
  }

  if (rules.minimumSquadSize > 0) {
    const reservation = calculateFreshSquadFinancialReservation({
      remainingPurse: input.remainingPurse,
      minimumPlayerPrice: input.minimumPlayerPrice,
      minimumSquadSize: rules.minimumSquadSize,
      maximumSquadSize: rules.maximumSquadSize,
      currentSquadSize: squadSize,
    });

    if (
      !reservation.canPurchaseAtMinimumPrice ||
      amount > exactAuctionMoney(reservation.maximumAffordableBid)
    ) {
      fail('insufficient minimum squad reserve');
    }
  }

  return amount;
}
