import {
  parseReviewedOfficialSetCorrection,
} from './fresh-squad-official-set-correction.policy.js';

import {
  calculateDatasetDigest,
  calculateRulebookDigest,
  matchesSnapshotDigest,
} from './auction-snapshot-digest.js';

import type {
  SnapshotPublicationValidation,
} from './auction-snapshot-publication.js';

type Row = Readonly<Record<string, unknown>>;

export interface TrustedRulebookReview {
  snapshotId: string;
  leagueId: string;
  season: string;
  version: number;
  reviewedDigest: string;
  evidenceReference: string;
}

export interface TrustedDatasetReview {
  snapshotId: string;
  leagueId: string;
  season: string;
  version: number;
  expectedRevision: bigint;
  reviewedDigest: string;
  evidenceReference: string;
  expectedTeamCodes: readonly string[];
  expectedEligiblePlayerIds: readonly string[];
}

export interface TrustedPublicationReviews {
  rulebook?: TrustedRulebookReview;
  dataset?: TrustedDatasetReview;
}

function fail(message: string): never {
  throw new Error(
    `Fresh Squad validation failed: ${message}`,
  );
}

function text(
  value: unknown,
  field: string,
): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim() !== value
  ) {
    fail(`Invalid ${field}.`);
  }
  return value;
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
    fail(`Invalid ${field}.`);
  }
  return value;
}

function optionalInteger(
  value: unknown,
  field: string,
): number | null {
  return value === null
    ? null
    : integer(value, field);
}

function money(
  value: unknown,
  field: string,
  positive = false,
): bigint {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9][0-9]{0,9})\.[0-9]{2}$/.test(value)
  ) {
    fail(`Invalid exact amount for ${field}.`);
  }

  const result = BigInt(value.replace('.', ''));

  if (positive && result === 0n) {
    fail(`${field} must be positive.`);
  }

  return result;
}

function object(
  value: unknown,
  field: string,
): Row {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    fail(`Invalid ${field}.`);
  }

  return value as Row;
}

function evidence(
  value: unknown,
  field: string,
): void {
  if (typeof value === 'string') {
    text(value, field);
    return;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      fail(`Missing ${field}.`);
    }
    return;
  }

  const record = object(value, field);

  if (Object.keys(record).length === 0) {
    fail(`Missing ${field}.`);
  }
}

function boolean(
  value: unknown,
  field: string,
): boolean {
  if (typeof value !== 'boolean') {
    fail(`Invalid ${field}.`);
  }
  return value;
}

function uniqueInventory(
  entries: readonly string[],
  field: string,
): Set<string> {
  if (!Array.isArray(entries) || entries.length === 0) {
    fail(`Missing ${field}.`);
  }

  const result = new Set<string>();

  for (const entry of entries) {
    const value = text(entry, field);

    if (result.has(value)) {
      fail(`Duplicate ${field}.`);
    }

    result.add(value);
  }

  return result;
}

function assertInventory(
  actual: ReadonlySet<string>,
  expected: ReadonlySet<string>,
  field: string,
): void {
  if (
    actual.size !== expected.size ||
    [...expected].some(
      value => !actual.has(value),
    )
  ) {
    fail(`${field} differs from trusted review.`);
  }
}

function validateIdentity(
  row: Row,
  review: TrustedRulebookReview | TrustedDatasetReview,
): void {
  text(review.snapshotId, 'review snapshot ID');
  text(review.leagueId, 'review league');
  text(review.season, 'review season');
  integer(review.version, 'review version', 1);
  text(review.evidenceReference, 'review evidence reference');

  if (
    row.id !== review.snapshotId ||
    row.leagueId !== review.leagueId ||
    row.season !== review.season ||
    row.version !== review.version
  ) {
    fail('Snapshot review identity mismatch.');
  }

  evidence(row.sourceEvidence, 'snapshot source evidence');

  if (
    typeof review.reviewedDigest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(review.reviewedDigest)
  ) {
    fail('Invalid trusted review digest.');
  }
}

function assertDigest(
  expected: string,
  calculated: string,
): void {
  if (!matchesSnapshotDigest(expected, calculated)) {
    fail('Trusted review digest mismatch.');
  }
}

function validateBidIncrements(value: unknown): void {
  const schedule = object(value, 'bid increments');

  if (schedule.mode !== 'FIXED_EXACT') {
    fail('Unsupported bid increment mode.');
  }

  text(schedule.source, 'bid increment source');

  if (
    !Array.isArray(schedule.tiers) ||
    schedule.tiers.length === 0
  ) {
    fail('Missing bid increment tiers.');
  }

  let previous = 0;

  for (let index = 0; index < schedule.tiers.length; index++) {
    const tier = object(
      schedule.tiers[index],
      'bid increment tier',
    );

    if (
      typeof tier.increment !== 'number' ||
      !Number.isSafeInteger(tier.increment) ||
      tier.increment <= 0
    ) {
      fail('Invalid bid increment.');
    }

    if (
      typeof tier.below !== 'number' ||
      !Number.isSafeInteger(tier.below) ||
      tier.below <= previous
    ) {
      fail('Bid tier thresholds must increase.');
    }

    previous = tier.below;
  }

  const above = object(
    schedule.aboveLastTier,
    'above last bid tier',
  );

  if (
    above.mode !== 'FIXED' ||
    typeof above.increment !== 'number' ||
    !Number.isSafeInteger(above.increment) ||
    above.increment <= 0
  ) {
    fail('Invalid above last bid tier.');
  }
}

/**
 * Exactly matches the published database Fresh Squad
 * eligibility predicate. No statistics are required.
 */
export function isFreshSquadEligiblePlayer(
  player: Row,
): boolean {
  const listed = boolean(
    player.isOfficialAuctionListed,
    'official auction eligibility',
  );

  const released = boolean(
    player.isEligibleReleasedPlayer,
    'released player eligibility',
  );

  const retained =
    player.officialRetainedTeamCode === null
      ? false
      : Boolean(
          text(
            player.officialRetainedTeamCode,
            'official retained team',
          ),
        );

  return listed || released || retained;
}

/**
 * Trusted internal business and review validation.
 *
 * Review records must originate from a separately
 * authorized maintainer workflow, never public input.
 *
 * This class does not authenticate maintainers or
 * independently establish the historical accuracy of
 * source documents.
 */
export class FreshSquadBusinessValidation
  implements SnapshotPublicationValidation {

  private readonly reviews: TrustedPublicationReviews;

  constructor(reviews: TrustedPublicationReviews) {
    this.reviews = {
      rulebook: reviews.rulebook
        ? { ...reviews.rulebook }
        : undefined,

      dataset: reviews.dataset
        ? {
            ...reviews.dataset,
            expectedTeamCodes: [
              ...reviews.dataset.expectedTeamCodes,
            ],
            expectedEligiblePlayerIds: [
              ...reviews.dataset.expectedEligiblePlayerIds,
            ],
          }
        : undefined,
    };
  }

  validateRulebook(row: Row): void {
    const review = this.reviews.rulebook;
    if (!review) {
      fail('Trusted rulebook review required.');
    }

    validateIdentity(row, review);

    if (row.format !== 'FRESH_SQUAD') {
      fail('Unsupported auction format.');
    }

    const currency = text(row.currency, 'currency');

    if (!/^[A-Z]{3}$/.test(currency)) {
      fail('Invalid currency code.');
    }

    money(row.teamPurse, 'team purse', true);

    const minimum = integer(
      row.minimumSquadSize,
      'minimum squad',
      1,
    );

    const maximum = optionalInteger(
      row.maximumSquadSize,
      'maximum squad',
    );

    const overseas = optionalInteger(
      row.maximumOverseasPlayers,
      'maximum overseas players',
    );

    const overseasXI = optionalInteger(
      row.maximumOverseasInXI,
      'maximum overseas in XI',
    );

    const local = optionalInteger(
      row.minimumLocalPlayers,
      'minimum local players',
    );

    const under22 = optionalInteger(
      row.minimumUnder22Players,
      'minimum under-22 players',
    );

    if (maximum !== null && maximum < minimum) {
      fail('Maximum squad is below minimum squad.');
    }

    for (const value of [overseas, local, under22]) {
      if (
        maximum !== null &&
        value !== null &&
        value > maximum
      ) {
        fail('Squad restriction exceeds maximum squad.');
      }
    }

    if (
      overseasXI !== null &&
      (
        overseasXI > 11 ||
        (overseas !== null && overseasXI > overseas)
      )
    ) {
      fail('Invalid overseas XI restriction.');
    }

    validateBidIncrements(row.bidIncrements);
    evidence(row.eligibilityPolicy, 'eligibility policy');

    assertDigest(
      review.reviewedDigest,
      calculateRulebookDigest(row),
    );
  }

  validateDataset(
    dataset: Row,
    teams: readonly Row[],
    players: readonly Row[],
  ): void {
    const review = this.reviews.dataset;

    if (!review) {
      fail('Trusted dataset review required.');
    }

    validateIdentity(dataset, review);

    if (
      typeof review.expectedRevision !== 'bigint' ||
      review.expectedRevision < 0n ||
      review.expectedRevision > 9223372036854775807n ||
      dataset.contentRevision !== review.expectedRevision
    ) {
      fail('Dataset revision mismatch.');
    }

    if (
      dataset.freshSquadReady !== true ||
      dataset.officialRetentionReady !== false ||
      dataset.customRetentionReady !== false
    ) {
      fail('Invalid Fresh Squad readiness.');
    }

    const expectedTeams = uniqueInventory(
      review.expectedTeamCodes,
      'review team inventory',
    );

    const expectedPlayers = uniqueInventory(
      review.expectedEligiblePlayerIds,
      'review eligible player inventory',
    );

    const teamCodes = new Set<string>();
    const playerIds = new Set<string>();
    const eligibleIds = new Set<string>();
    const officialSerials = new Set<number>();
    const reviewedSetNumbers = new Map<number, string>();
    const reviewedSetCodes = new Map<string, number>();

    for (const team of teams) {
      if (team.datasetId !== dataset.id) {
        fail('Team dataset identity mismatch.');
      }

      const code = text(team.teamCode, 'team code');

      text(team.teamName, 'team name');
      evidence(team.sourceEvidence, 'team source evidence');

      if (teamCodes.has(code)) {
        fail('Duplicate team code.');
      }

      teamCodes.add(code);

      for (const field of [
        'officialTotalSpent',
        'officialRemainingPurse',
      ]) {
        if (team[field] !== null) {
          money(team[field], field);
        }
      }

      for (const field of [
        'officialRetainedCount',
        'officialOverseasCount',
      ]) {
        optionalInteger(team[field], field);
      }
    }

    assertInventory(
      teamCodes,
      expectedTeams,
      'Team inventory',
    );

    for (const player of players) {
      if (player.datasetId !== dataset.id) {
        fail('Player dataset identity mismatch.');
      }

      const id = text(player.playerId, 'player ID');

      if (playerIds.has(id)) {
        fail('Duplicate player ID.');
      }

      playerIds.add(id);

      text(player.playerName, 'player name');
      text(player.nationality, 'nationality');
      const role = text(player.role, 'player role');

      if (![
        'BATTER',
        'BOWLER',
        'ALL_ROUNDER',
        'WICKET_KEEPER',
      ].includes(role)) {
        fail('Unsupported player role.');
      }

      if (
        player.classification !== null &&
        ![
          'CAPPED',
          'UNCAPPED',
          'ASSOCIATE',
        ].includes(
          text(player.classification, 'classification'),
        )
      ) {
        fail('Unsupported player classification.');
      }

      evidence(
        player.sourceEvidence,
        'player source evidence',
      );

      const reviewedCorrection =
        parseReviewedOfficialSetCorrection(player, {
          leagueId: dataset.leagueId,
          season: dataset.season,
        });

      for (const field of [
        'historicalTeamCode',
        'officialRetainedTeamCode',
      ]) {
        if (player[field] !== null) {
          const code = text(player[field], field);

          if (!teamCodes.has(code)) {
            fail('Player references unknown team.');
          }
        }
      }

      for (const field of [
        'isOverseas',
        'isIndianUncapped',
      ]) {
        if (player[field] !== null) {
          boolean(player[field], field);
        }
      }

      if (player.officialSerial !== null) {
        const serial = integer(
          player.officialSerial,
          'official serial',
          1,
        );

        if (officialSerials.has(serial)) {
          fail('Duplicate official player serial.');
        }

        officialSerials.add(serial);
      }

      if (player.officialSetNumber !== null) {
        integer(
          player.officialSetNumber,
          'official set number',
          1,
        );
      }

      if (player.officialSetCode !== null) {
        text(
          player.officialSetCode,
          'official set code',
        );
      }

      // Validate effective official set membership before publication.
      // Original source fields and reviewed evidence remain digest-bound.
      const reviewedSetNumber =
        reviewedCorrection?.correctedSetNumber ??
        player.officialSetNumber;

      if (
        player.isOfficialAuctionListed === true &&
        player.officialRetainedTeamCode === null &&
        typeof reviewedSetNumber === 'number' &&
        typeof player.officialSetCode === 'string'
      ) {
        const code = player.officialSetCode;

        if (
          (
            reviewedSetNumbers.has(reviewedSetNumber) &&
            reviewedSetNumbers.get(reviewedSetNumber) !== code
          ) ||
          (
            reviewedSetCodes.has(code) &&
            reviewedSetCodes.get(code) !== reviewedSetNumber
          )
        ) {
          fail('Conflicting reviewed official set assignment.');
        }

        reviewedSetNumbers.set(reviewedSetNumber, code);
        reviewedSetCodes.set(code, reviewedSetNumber);
      }

      if (isFreshSquadEligiblePlayer(player)) {
        const price = money(
          player.basePrice,
          'eligible base price',
          true,
        );

        const provenance = text(
          player.priceSource,
          'base price provenance',
        );

        if (provenance === 'RETAINED_FALLBACK') {
          if (
            dataset.leagueId !== 'IPL' ||
            player.officialRetainedTeamCode === null ||
            player.isOfficialAuctionListed !== false
          ) {
            fail('Retained fallback is not applicable.');
          }

          if (
            player.classification !== 'CAPPED' &&
            player.classification !== 'UNCAPPED'
          ) {
            fail('Retained fallback classification is unresolved.');
          }

          const required = player.classification === 'CAPPED'
            ? 2000000000n
            : 500000000n;

          if (price !== required) {
            fail('Retained fallback base price mismatch.');
          }
        } else if (provenance !== 'OFFICIAL') {
          fail('Unsupported base price provenance.');
        }

        eligibleIds.add(id);
      }
    }

    assertInventory(
      eligibleIds,
      expectedPlayers,
      'Eligible player inventory',
    );

    assertDigest(
      review.reviewedDigest,
      calculateDatasetDigest(dataset, teams, players),
    );
  }
}
