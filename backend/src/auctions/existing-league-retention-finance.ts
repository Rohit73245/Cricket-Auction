import {
  buildExistingLeagueRetentionEligibility,
  type ExistingLeagueRetentionEligibilityInput,
} from './existing-league-retention-eligibility.js';

import { exactAuctionMoney } from './shared-auction-rules.js';

import type {
  RetentionClassification,
} from './custom-retention-slot-policy.js';

/**
 * Unpublished policy candidate for hypothetical IPL Custom Retention.
 *
 * The 2025 mega-auction slabs are distinct from the auction season's
 * verified starting purse.
 *
 * Mixed-category aggregate salary treatment is a product-approved
 * candidate interpretation, not a claim of official publication.
 *
 * No persistence, publication, authorization or activation occurs here.
 */
export const IPL_2025_CUSTOM_RETENTION_POLICY_CANDIDATE = Object.freeze({
  schemaVersion: 1,
  policyId: 'IPL_2025_MEGA_AGGREGATE_V1',
  status: 'DRAFT_UNPUBLISHED',
  leagueCode: 'IPL',
  currency: 'INR',
  sourceSeason: '2025',
  deductionMethod: 'AGGREGATE_MAX',
  maximumTotal: 6,
  maximumCapped: 5,
  maximumIndianUncapped: 2,
  cappedSlabs: Object.freeze([
    '180000000.00',
    '140000000.00',
    '110000000.00',
    '180000000.00',
    '140000000.00',
  ]),
  uncappedSlab: '40000000.00',
});

export type AggregateRetentionPolicy =
  typeof IPL_2025_CUSTOM_RETENTION_POLICY_CANDIDATE;

export interface ExistingLeagueRetentionFinanceInput {
  readonly policy: unknown;
  readonly rulebook: {
    readonly leagueCode: string;
    readonly season: string;
    readonly currency: string;
    readonly startingPurse: string;
  };
  readonly retentions: readonly {
    readonly playerId: string;
    readonly classification: RetentionClassification;
    readonly salary: string;
  }[];
}

function fail(reason: string): never {
  throw new Error(`Invalid retention finance: ${reason}`);
}

export function parseAggregateRetentionPolicy(
  input: unknown,
): AggregateRetentionPolicy {
  const expected = IPL_2025_CUSTOM_RETENTION_POLICY_CANDIDATE;

  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input)
  ) {
    fail('policy');
  }

  const supplied = input as Record<string, unknown>;
  const keys = Object.keys(expected) as Array<keyof AggregateRetentionPolicy>;

  if (Object.keys(supplied).length !== keys.length) {
    fail('policy fields');
  }

  for (const key of keys) {
    if (
      !Object.prototype.hasOwnProperty.call(supplied, key) ||
      JSON.stringify(supplied[key]) !== JSON.stringify(expected[key])
    ) {
      fail(`policy field ${key}`);
    }
  }

  return expected;
}

function money(value: unknown, label: string): bigint {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9]\d{0,13})\.\d{2}$/.test(value)
  ) {
    fail(label);
  }

  const amount = exactAuctionMoney(value);

  if (amount <= 0n) {
    fail(label);
  }

  return amount;
}

function formatMoney(value: bigint): string {
  return `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
}

/**
 * The caller must supply a verified bound rulebook and selections
 * already authorized and classified by the retention eligibility layer.
 */
export function calculateExistingLeagueRetentionFinance(
  input: ExistingLeagueRetentionFinanceInput,
) {
  if (
    !input ||
    !input.rulebook ||
    !Array.isArray(input.retentions)
  ) {
    fail('input');
  }

  if (
    exactAuctionMoney('1.00') !== 100n ||
    exactAuctionMoney('0.01') !== 1n
  ) {
    fail('exact money scale');
  }

  const policy = parseAggregateRetentionPolicy(input.policy);

  if (
    input.rulebook.leagueCode !== policy.leagueCode ||
    input.rulebook.currency !== policy.currency ||
    typeof input.rulebook.season !== 'string' ||
    !/^\d{4}$/.test(input.rulebook.season)
  ) {
    fail('rulebook league, currency or season');
  }

  const startingPurse = money(
    input.rulebook.startingPurse,
    'starting purse',
  );

  const seen = new Set<string>();
  let capped = 0;
  let uncapped = 0;
  let totalSalary = 0n;

  for (const player of input.retentions) {
    if (
      !player ||
      typeof player.playerId !== 'string' ||
      player.playerId.length === 0 ||
      player.playerId.trim() !== player.playerId ||
      seen.has(player.playerId)
    ) {
      fail('duplicate or invalid retained player');
    }

    seen.add(player.playerId);

    if (player.classification === 'CAPPED') {
      capped += 1;
    } else if (player.classification === 'INDIAN_UNCAPPED') {
      uncapped += 1;
    } else {
      fail('retention classification');
    }

    totalSalary += money(player.salary, 'retention salary');
  }

  const total = capped + uncapped;

  if (
    total > policy.maximumTotal ||
    capped > policy.maximumCapped ||
    uncapped > policy.maximumIndianUncapped
  ) {
    fail('retention limits');
  }

  let minimumDeduction = 0n;

  for (const slab of policy.cappedSlabs.slice(0, capped)) {
    minimumDeduction += money(slab, 'capped deduction');
  }

  minimumDeduction +=
    BigInt(uncapped) * money(policy.uncappedSlab, 'uncapped deduction');

  const actualDeduction =
    totalSalary > minimumDeduction ? totalSalary : minimumDeduction;

  if (actualDeduction > startingPurse) {
    fail('insufficient purse');
  }

  return Object.freeze({
    policyId: policy.policyId,
    season: input.rulebook.season,
    currency: policy.currency,
    startingPurse: formatMoney(startingPurse),
    cappedRetentions: capped,
    uncappedRetentions: uncapped,
    totalRetentions: total,
    totalRetentionSalary: formatMoney(totalSalary),
    minimumDeduction: formatMoney(minimumDeduction),
    actualDeduction: formatMoney(actualDeduction),
    teamLevelAdjustment: formatMoney(actualDeduction - totalSalary),
    remainingPurse: formatMoney(startingPurse - actualDeduction),
    remainingRtmEntitlement: policy.maximumTotal - total,
  });
}


export interface ExistingLeagueRetentionFinancePlanInput {
  readonly eligibility: ExistingLeagueRetentionEligibilityInput;
  readonly policy: unknown;
  readonly rulebook: ExistingLeagueRetentionFinanceInput['rulebook'];
  readonly salaries: readonly {
    readonly playerId: string;
    readonly teamCode: string;
    readonly salary: string;
  }[];
}

/**
 * Bind retention finance to the verified eligibility projection.
 *
 * Classification and former-team identity are derived from the bound
 * dataset, never from owner-supplied salary entries.
 *
 * The caller remains responsible for authorization, verified rulebook
 * binding, configuration locking and eventual transactional persistence.
 * This function does not publish the draft policy or activate auctions.
 */
export function prepareExistingLeagueRetentionFinancePlan(
  input: ExistingLeagueRetentionFinancePlanInput,
) {
  const eligibility =
    buildExistingLeagueRetentionEligibility(input.eligibility);

  if (eligibility.pendingNonParticipatingCandidates.length !== 0) {
    fail('unresolved candidate eligibility');
  }

  if (
    !Array.isArray(input.salaries) ||
    input.salaries.length !== eligibility.retainedPlayers.length
  ) {
    fail('retention salary coverage');
  }

  const selections = new Map(
    eligibility.retainedPlayers.map(player => [
      player.playerId,
      player,
    ]),
  );

  const salaries = new Map<string, string>();

  for (const entry of input.salaries) {
    if (!entry || salaries.has(entry.playerId)) {
      fail('duplicate retention salary');
    }

    const selection = selections.get(entry.playerId);

    if (!selection || entry.teamCode !== selection.teamCode) {
      fail('retention salary player or team mismatch');
    }

    money(entry.salary, 'retention salary');
    salaries.set(entry.playerId, entry.salary);
  }

  const teamPlans = input.eligibility.participatingTeamCodes.map(teamCode => {
    const retentions = eligibility.retainedPlayers
      .filter(player => player.teamCode === teamCode)
      .map(player => {
        const salary = salaries.get(player.playerId);

        if (salary === undefined) {
          fail('missing retention salary');
        }

        return Object.freeze({
          ...player,
          salary,
        });
      });

    const finance = calculateExistingLeagueRetentionFinance({
      policy: input.policy,
      rulebook: input.rulebook,
      retentions,
    });

    return Object.freeze({
      teamCode,
      retainedPlayers: Object.freeze(retentions),
      finance,
    });
  });

  return Object.freeze({
    datasetId: eligibility.datasetId,
    eligibility,
    teamPlans: Object.freeze(teamPlans),
  });
}
