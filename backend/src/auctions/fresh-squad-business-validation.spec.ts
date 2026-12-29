import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  FreshSquadBusinessValidation,
  isFreshSquadEligiblePlayer,
} from './fresh-squad-business-validation.js';

import {
  calculateDatasetDigest,
  calculateRulebookDigest,
} from './auction-snapshot-digest.js';

function rulebook() {
  return {
    id: 'rulebook-1',
    leagueId: 'IPL',
    season: '2026',
    format: 'FRESH_SQUAD',
    version: 1,
    currency: 'INR',
    teamPurse: '1250000000.00',
    minimumSquadSize: 18,
    maximumSquadSize: 25,
    maximumOverseasPlayers: 8,
    maximumOverseasInXI: 4,
    minimumLocalPlayers: null,
    minimumUnder22Players: null,
    bidIncrements: {
      mode: 'FIXED_EXACT',
      source: 'TEST_REVIEW',
      tiers: [
        { below: 10000000, increment: 500000 },
        { below: 20000000, increment: 1000000 },
        { below: 100000000, increment: 2000000 },
      ],
      aboveLastTier: {
        mode: 'FIXED',
        increment: 2500000,
      },
    },
    retentionPolicy: null,
    rtmPolicy: null,
    eligibilityPolicy: { mode: 'FRESH_SQUAD' },
    sourceEvidence: { reference: 'synthetic-rulebook' },
    verifiedAt: null,
    contentDigest: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
  };
}

function rulebookValidator(row = rulebook()) {
  return new FreshSquadBusinessValidation({
    rulebook: {
      snapshotId: row.id,
      leagueId: row.leagueId,
      season: row.season,
      version: row.version,
      reviewedDigest: calculateRulebookDigest(row),
      evidenceReference: 'synthetic-review',
    },
  });
}

function fixture() {
  const dataset = {
    id: 'dataset-1',
    leagueId: 'IPL',
    season: '2026',
    version: 1,
    contentRevision: 2n,
    freshSquadReady: true,
    officialRetentionReady: false,
    customRetentionReady: false,
    verifiedAt: null,
    contentDigest: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    sourceEvidence: { reference: 'synthetic-dataset' },
  };

  const teams = [{
    datasetId: dataset.id,
    teamCode: 'MI',
    teamName: 'Mumbai Indians',
    officialTotalSpent: null,
    officialRemainingPurse: null,
    officialRetainedCount: null,
    officialOverseasCount: null,
    sourceEvidence: { reference: 'synthetic-team' },
  }];

  const players = [{
    datasetId: dataset.id,
    playerId: 'player-1',
    playerName: 'Synthetic Player',
    nationality: 'India',
    role: 'BATTER',
    classification: null,
    isOverseas: false,
    isIndianUncapped: null,
    historicalTeamCode: 'MI',
    officialRetainedTeamCode: null,
    isOfficialAuctionListed: true,
    isEligibleReleasedPlayer: false,
    basePrice: '5000000.00',
    priceSource: 'OFFICIAL',
    officialSerial: 1,
    officialSetNumber: 1,
    officialSetCode: 'TEST',
    officialSalary: null,
    officialRetentionDeduction: null,
    sourceEvidence: { reference: 'synthetic-player' },
  }];

  const review = {
    snapshotId: dataset.id,
    leagueId: dataset.leagueId,
    season: dataset.season,
    version: dataset.version,
    expectedRevision: dataset.contentRevision,
    reviewedDigest: calculateDatasetDigest(
      dataset, teams, players,
    ),
    evidenceReference: 'synthetic-review',
    expectedTeamCodes: ['MI'],
    expectedEligiblePlayerIds: ['player-1'],
  };

  const validator = new FreshSquadBusinessValidation({
    dataset: review,
  });

  return { dataset, teams, players, review, validator };
}

describe('Fresh Squad business validation', () => {
  it('accepts reviewed rulebook', () => {
    expect(() =>
      rulebookValidator().validateRulebook(rulebook()),
    ).not.toThrow();
  });

  it('requires a trusted rulebook review', () => {
    expect(() =>
      new FreshSquadBusinessValidation({})
        .validateRulebook(rulebook()),
    ).toThrow(/review required/i);
  });

  it.each([
    ['season', '2025'],
    ['leagueId', 'PSL'],
    ['version', 2],
    ['id', 'other-rulebook'],
  ])('rejects mismatched identity: %s', (field, value) => {
    expect(() =>
      rulebookValidator().validateRulebook({
        ...rulebook(), [field]: value,
      }),
    ).toThrow(/identity mismatch/i);
  });

  it.each([
    ['teamPurse', '0.00'],
    ['teamPurse', '1.001'],
    ['currency', 'inr'],
    ['minimumSquadSize', 0],
    ['maximumSquadSize', 17],
    ['maximumOverseasPlayers', 26],
    ['maximumOverseasInXI', 12],
    ['format', 'OFFICIAL_RETENTION'],
  ])('rejects invalid rulebook: %s', (field, value) => {
    expect(() =>
      rulebookValidator().validateRulebook({
        ...rulebook(), [field]: value,
      }),
    ).toThrow();
  });

  it('rejects descending bid tiers', () => {
    expect(() =>
      rulebookValidator().validateRulebook({
        ...rulebook(),
        bidIncrements: {
          mode: 'FIXED_EXACT',
          source: 'TEST',
          tiers: [
            { below: 100, increment: 2 },
            { below: 50, increment: 3 },
          ],
        },
      }),
    ).toThrow(/thresholds/i);
  });

  it('rejects an unreviewed rulebook change', () => {
    expect(() =>
      rulebookValidator().validateRulebook({
        ...rulebook(), teamPurse: '1200000000.00',
      }),
    ).toThrow(/digest mismatch/i);
  });

  it('accepts complete reviewed dataset without stats', () => {
    const f = fixture();

    expect(() => f.validator.validateDataset(
      f.dataset, f.teams, f.players,
    )).not.toThrow();
  });

  it('requires a trusted dataset review', () => {
    const f = fixture();

    expect(() =>
      new FreshSquadBusinessValidation({})
        .validateDataset(f.dataset, f.teams, f.players),
    ).toThrow(/review required/i);
  });

  it('rejects missing reviewed team', () => {
    const f = fixture();

    expect(() => f.validator.validateDataset(
      f.dataset, [], f.players,
    )).toThrow(/team inventory/i);
  });

  it('rejects missing eligible player', () => {
    const f = fixture();

    expect(() => f.validator.validateDataset(
      f.dataset, f.teams, [],
    )).toThrow(/eligible player inventory/i);
  });

  it('rejects duplicate player', () => {
    const f = fixture();

    expect(() => f.validator.validateDataset(
      f.dataset, f.teams, [...f.players, ...f.players],
    )).toThrow(/duplicate player/i);
  });

  it('rejects duplicate team', () => {
    const f = fixture();

    expect(() => f.validator.validateDataset(
      f.dataset, [...f.teams, ...f.teams], f.players,
    )).toThrow(/duplicate team/i);
  });

  it('rejects stale revision', () => {
    const f = fixture();

    expect(() => f.validator.validateDataset(
      { ...f.dataset, contentRevision: 3n },
      f.teams,
      f.players,
    )).toThrow(/revision mismatch/i);
  });

  it('rejects alternative format readiness', () => {
    const f = fixture();

    expect(() => f.validator.validateDataset(
      { ...f.dataset, customRetentionReady: true },
      f.teams,
      f.players,
    )).toThrow(/readiness/i);
  });

  it('rejects player referencing unknown team', () => {
    const f = fixture();

    expect(() => f.validator.validateDataset(
      f.dataset,
      f.teams,
      [{ ...f.players[0], historicalTeamCode: 'XX' }],
    )).toThrow(/unknown team/i);
  });

  it('rejects cross-dataset player', () => {
    const f = fixture();

    expect(() => f.validator.validateDataset(
      f.dataset,
      f.teams,
      [{ ...f.players[0], datasetId: 'another' }],
    )).toThrow(/dataset identity/i);
  });

  it('rejects absent eligible player base price', () => {
    const f = fixture();

    expect(() => f.validator.validateDataset(
      f.dataset,
      f.teams,
      [{ ...f.players[0], basePrice: null }],
    )).toThrow(/base price/i);
  });

  it('rejects zero eligible player base price', () => {
    const f = fixture();

    expect(() => f.validator.validateDataset(
      f.dataset,
      f.teams,
      [{ ...f.players[0], basePrice: '0.00' }],
    )).toThrow(/positive/i);
  });

  it('rejects absent price provenance', () => {
    const f = fixture();

    expect(() => f.validator.validateDataset(
      f.dataset,
      f.teams,
      [{ ...f.players[0], priceSource: null }],
    )).toThrow(/provenance/i);
  });

  it('rejects changed reviewed player price', () => {
    const f = fixture();

    expect(() => f.validator.validateDataset(
      f.dataset,
      f.teams,
      [{ ...f.players[0], basePrice: '6000000.00' }],
    )).toThrow(/digest mismatch/i);
  });

  it('rejects duplicate official serial', () => {
    const f = fixture();

    expect(() => f.validator.validateDataset(
      f.dataset,
      f.teams,
      [
        ...f.players,
        { ...f.players[0], playerId: 'player-2' },
      ],
    )).toThrow(/duplicate official player serial/i);
  });

  it('protects inventory from caller mutation', () => {
    const f = fixture();

    f.review.expectedEligiblePlayerIds.length = 0;
    f.review.expectedTeamCodes.length = 0;

    expect(() => f.validator.validateDataset(
      f.dataset, f.teams, f.players,
    )).not.toThrow();
  });

  it('rejects missing player evidence', () => {
    const f = fixture();

    expect(() => f.validator.validateDataset(
      f.dataset,
      f.teams,
      [{ ...f.players[0], sourceEvidence: {} }],
    )).toThrow(/evidence/i);
  });

  it.each([
    [true, false, null, true],
    [false, true, null, true],
    [false, false, 'MI', true],
    [true, true, 'MI', true],
    [false, false, null, false],
  ])(
    'matches database eligibility predicate',
    (listed, released, retained, expected) => {
      expect(isFreshSquadEligiblePlayer({
        isOfficialAuctionListed: listed,
        isEligibleReleasedPlayer: released,
        officialRetainedTeamCode: retained,
      })).toBe(expected);
    },
  );
});

describe('Fresh Squad season-specific compatibility', () => {
  it.each([
    undefined,
    { mode: 'OTHER', increment: 2500000 },
    { mode: 'FIXED', increment: 0 },
    { mode: 'FIXED', increment: 0.5 },
  ])('rejects invalid above-last-tier configuration', above => {
    expect(() =>
      rulebookValidator().validateRulebook({
        ...rulebook(),
        bidIncrements: {
          ...rulebook().bidIncrements,
          aboveLastTier: above,
        },
      }),
    ).toThrow(/above last bid tier/i);
  });

  it('rejects a null tier threshold', () => {
    expect(() =>
      rulebookValidator().validateRulebook({
        ...rulebook(),
        bidIncrements: {
          ...rulebook().bidIncrements,
          tiers: [{ below: null, increment: 1000000 }],
        },
      }),
    ).toThrow(/threshold/i);
  });

  it.each([
    ['CAPPED', '20000000.00'],
    ['UNCAPPED', '5000000.00'],
  ])('accepts correct IPL retained fallback %s', (classification, basePrice) => {
    const f = fixture();

    const players = [{
      ...f.players[0],
      isOfficialAuctionListed: false,
      officialRetainedTeamCode: 'MI',
      classification,
      basePrice,
      priceSource: 'RETAINED_FALLBACK',
    }];

    const validator = new FreshSquadBusinessValidation({
      dataset: {
        ...f.review,
        reviewedDigest: calculateDatasetDigest(
          f.dataset, f.teams, players,
        ),
      },
    });

    expect(() => validator.validateDataset(
      f.dataset, f.teams, players,
    )).not.toThrow();
  });

  it.each([
    { basePrice: '5000000.00' },
    { officialRetainedTeamCode: null, isEligibleReleasedPlayer: true },
    { isOfficialAuctionListed: true },
    { classification: 'ASSOCIATE' },
  ])('rejects incompatible retained fallback', changes => {
    const f = fixture();

    const players = [{
      ...f.players[0],
      isOfficialAuctionListed: false,
      officialRetainedTeamCode: 'MI',
      classification: 'CAPPED',
      basePrice: '20000000.00',
      priceSource: 'RETAINED_FALLBACK',
      ...changes,
    }];

    expect(() => f.validator.validateDataset(
      f.dataset, f.teams, players,
    )).toThrow(/fallback/i);
  });

  it('rejects unsupported role', () => {
    const f = fixture();

    expect(() => f.validator.validateDataset(
      f.dataset,
      f.teams,
      [{ ...f.players[0], role: 'BATSMAN' }],
    )).toThrow(/role/i);
  });

  it('rejects unsupported price provenance', () => {
    const f = fixture();

    expect(() => f.validator.validateDataset(
      f.dataset,
      f.teams,
      [{ ...f.players[0], priceSource: 'UNKNOWN' }],
    )).toThrow(/provenance/i);
  });
});
