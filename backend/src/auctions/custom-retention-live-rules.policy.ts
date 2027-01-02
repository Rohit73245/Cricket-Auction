import {
  exactAuctionMoney,
  type SharedAuctionRules,
  type SharedBidTier,
} from './shared-auction-rules.js';

export interface CustomRetentionFixedBidIncrements {
  readonly mode: 'FIXED';
  readonly increment: string;
}

export interface CustomRetentionBidTier {
  readonly below: string;
  readonly increment: string;
}

export interface CustomRetentionTieredBidIncrements {
  readonly mode: 'TIERED';
  readonly tiers: readonly CustomRetentionBidTier[];
  readonly aboveLastTier: Readonly<{
    readonly mode: 'FIXED';
    readonly increment: string;
  }>;
}

export type CustomRetentionBidIncrements =
  | CustomRetentionFixedBidIncrements
  | CustomRetentionTieredBidIncrements;

export interface CustomRetentionLiveRuleSettings {
  readonly minimumSquadSize: number;
  readonly maximumSquadSize: number;
  readonly maximumOverseasPlayers: null;
  readonly bidIncrements: CustomRetentionBidIncrements;
}

const MAX_PG_INT = 2_147_483_647;
const MAX_MONEY_MINOR = 999_999_999_999n;

function reject(reason: string): never {
  throw new Error(`Invalid custom retention live rule: ${reason}`);
}

function exactObject(
  value: unknown,
  expectedKeys: readonly string[],
  label: string,
): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) {
    reject(label);
  }

  const row = value as Record<string, unknown>;
  const actualKeys = Object.keys(row);

  if (
    actualKeys.length !== expectedKeys.length ||
    !expectedKeys.every(key => Object.hasOwn(row, key))
  ) {
    reject(`unexpected ${label} fields`);
  }

  return row;
}

function positiveDecimal(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    reject(field);
  }

  const minor = exactAuctionMoney(value);
  if (minor <= 0n || minor > MAX_MONEY_MINOR) {
    reject(field);
  }

  return value;
}

function integerInRange(
  value: unknown,
  field: string,
  min: number,
  max: number = MAX_PG_INT,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    reject(field);
  }

  return value;
}

/**
 * Validates and normalizes host-configured bid increments for Fully
 * Customised retention auctions. Supports BOTH fixed-step increments and
 * tier-based increments without restricting auctions to `FIXED_EXACT`.
 */
export function normalizeCustomRetentionBidIncrements(
  input: unknown,
): CustomRetentionBidIncrements {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    reject('bidIncrements');
  }

  const raw = input as Record<string, unknown>;

  if (raw.mode === 'FIXED') {
    const fixed = exactObject(input, ['mode', 'increment'], 'fixed bidIncrements');
    return Object.freeze({
      mode: 'FIXED' as const,
      increment: positiveDecimal(fixed.increment, 'fixed increment'),
    });
  }

  if (raw.mode === 'TIERED') {
    const tiered = exactObject(
      input,
      ['mode', 'tiers', 'aboveLastTier'],
      'tiered bidIncrements',
    );

    if (!Array.isArray(tiered.tiers) || tiered.tiers.length === 0) {
      reject('bid tiers');
    }

    if (tiered.tiers.length > 20) {
      reject('too many bid tiers');
    }

    let previousBelow = 0n;
    const normalizedTiers: CustomRetentionBidTier[] = [];

    for (const item of tiered.tiers) {
      const tier = exactObject(item, ['below', 'increment'], 'bid tier');
      const below = positiveDecimal(tier.below, 'tier below threshold');
      const increment = positiveDecimal(tier.increment, 'tier increment');
      const belowMinor = exactAuctionMoney(below);

      if (belowMinor <= previousBelow) {
        reject('tier thresholds must be strictly increasing');
      }

      previousBelow = belowMinor;
      normalizedTiers.push(Object.freeze({ below, increment }));
    }

    const above = exactObject(
      tiered.aboveLastTier,
      ['mode', 'increment'],
      'aboveLastTier',
    );

    if (above.mode !== 'FIXED') {
      reject('aboveLastTier mode');
    }

    return Object.freeze({
      mode: 'TIERED' as const,
      tiers: Object.freeze(normalizedTiers),
      aboveLastTier: Object.freeze({
        mode: 'FIXED' as const,
        increment: positiveDecimal(above.increment, 'aboveLastTier increment'),
      }),
    });
  }

  return reject('unsupported bidIncrements mode');
}

/**
 * Validates Fully Customised live squad and bid-increment settings.
 * Enforces the approved product rule: no overseas-player restriction.
 */
export function validateCustomRetentionLiveRuleSettings(input: {
  readonly minimumSquadSize: unknown;
  readonly maximumSquadSize: unknown;
  readonly maximumOverseasPlayers?: unknown;
  readonly bidIncrements: unknown;
}): CustomRetentionLiveRuleSettings {
  const maximumSquadSize = integerInRange(
    input.maximumSquadSize,
    'maximumSquadSize',
    1,
  );
  const minimumSquadSize = integerInRange(
    input.minimumSquadSize,
    'minimumSquadSize',
    0,
    maximumSquadSize,
  );

  if (
    input.maximumOverseasPlayers !== undefined &&
    input.maximumOverseasPlayers !== null
  ) {
    reject('Fully Customised auctions must not impose an overseas restriction');
  }

  return Object.freeze({
    minimumSquadSize,
    maximumSquadSize,
    maximumOverseasPlayers: null,
    bidIncrements: normalizeCustomRetentionBidIncrements(input.bidIncrements),
  });
}

/**
 * Exact minor-unit next-bid calculation for both `FIXED` and `TIERED`
 * Fully Customised bid-increment configurations.
 */
export function calculateCustomRetentionNextBid(
  bidIncrements: CustomRetentionBidIncrements,
  basePriceMinor: bigint,
  previousBidMinor: bigint | null,
): bigint {
  if (basePriceMinor <= 0n || basePriceMinor > MAX_MONEY_MINOR) {
    reject('base price');
  }

  if (previousBidMinor === null) {
    return basePriceMinor;
  }

  if (previousBidMinor < basePriceMinor || previousBidMinor > MAX_MONEY_MINOR) {
    reject('previous bid');
  }

  const increment =
    bidIncrements.mode === 'FIXED'
      ? exactAuctionMoney(bidIncrements.increment)
      : (() => {
          const match = bidIncrements.tiers.find(
            tier => previousBidMinor < exactAuctionMoney(tier.below),
          );
          return match
            ? exactAuctionMoney(match.increment)
            : exactAuctionMoney(bidIncrements.aboveLastTier.increment);
        })();

  if (increment <= 0n) {
    reject('bid increment');
  }

  const nextBid = previousBidMinor + increment;
  if (nextBid > MAX_MONEY_MINOR) {
    reject('bid overflow');
  }

  return nextBid;
}

/**
 * Converts verified persisted Fully Customised rules into the shared
 * exact minor-unit rule contract consumed by `validateExactAuctionBid`,
 * `validateAcceptedAuctionPurchase`, and RTM purchase verification.
 */
export function toSharedAuctionRulesForCustomRetention(input: {
  readonly currency: string;
  readonly teamPurse: bigint;
  readonly minimumSquadSize: number;
  readonly maximumSquadSize: number;
  readonly bidIncrements: CustomRetentionBidIncrements;
}): SharedAuctionRules {
  if (!input.currency || input.currency.trim() !== input.currency) {
    reject('currency');
  }

  if (input.teamPurse <= 0n) {
    reject('team purse');
  }

  const validated = validateCustomRetentionLiveRuleSettings({
    minimumSquadSize: input.minimumSquadSize,
    maximumSquadSize: input.maximumSquadSize,
    maximumOverseasPlayers: null,
    bidIncrements: input.bidIncrements,
  });

  const bidTiers: readonly SharedBidTier[] =
    validated.bidIncrements.mode === 'FIXED'
      ? Object.freeze([])
      : Object.freeze(
          validated.bidIncrements.tiers.map(tier =>
            Object.freeze({
              below: exactAuctionMoney(tier.below),
              increment: exactAuctionMoney(tier.increment),
            }),
          ),
        );

  const aboveLastTierIncrement =
    validated.bidIncrements.mode === 'FIXED'
      ? exactAuctionMoney(validated.bidIncrements.increment)
      : exactAuctionMoney(validated.bidIncrements.aboveLastTier.increment);

  return Object.freeze({
    currency: input.currency,
    teamPurse: input.teamPurse,
    minimumSquadSize: validated.minimumSquadSize,
    maximumSquadSize: validated.maximumSquadSize,
    maximumOverseasPlayers: null,
    bidMode: 'FIXED_EXACT',
    bidTiers,
    aboveLastTierIncrement,
  });
}
