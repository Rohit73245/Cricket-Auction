import { describe, expect, it } from 'vitest';

import {
  parseReviewedOfficialSetCorrection,
} from './fresh-squad-official-set-correction.policy.js';

import {
  prepareFreshSquadQueueInput,
  type BoundQueueDatasetPlayer,
  type FreshSquadQueueInput,
} from './fresh-squad-queue-input.policy.js';

import {
  planFreshSquadSetQueue,
} from './fresh-squad-set-queue.policy.js';

import {
  buildFreshSquadQueuePersistencePlan,
} from './fresh-squad-queue-persistence.policy.js';

import {
  buildFreshSquadInitializationPlan,
} from './fresh-squad-initialization-plan.js';

import {
  buildFreshSquadFinalizationPlan,
} from './fresh-squad-finalization-plan.js';

import {
  FreshSquadBusinessValidation,
} from './fresh-squad-business-validation.js';

import {
  calculateDatasetDigest,
} from './auction-snapshot-digest.js';

const REVIEW = {
  "version": 1,
  "status": "REVIEWED_OPERATIONAL_ADJUSTMENT",
  "leagueId": "IPL",
  "season": "2026",
  "officialSerial": 360,
  "originalSetNumber": 31,
  "originalSetCode": "UBA4",
  "correctedSetNumber": 30,
  "correctedSetCode": "UBA4",
  "sourceSha256": "8ebbe68c4393ca06abb775eeaaa2aa423eec94f747a1c725e2d5b4338b15102d",
  "sourcePdfSha256": "bd1fbe5bbcff61dcfae5c7e30b12881f8b3bb90ac6603ca83046123910ece7c7",
  "sourceLocator": "official-serial:360",
  "reviewReference": "CP20-WP2-IPL2026-S360-APPROVAL"
} as const;

const D = '00000000-0000-4000-8000-000000009999';

type TestPlayer = BoundQueueDatasetPlayer & {
  nationality: string;
  officialSalary: null;
  officialRetentionDeduction: null;
};

const dataset = {
  id: D,
  leagueId: 'IPL',
  season: '2026',
  version: 1,
  sourceEvidence: { testOnly: true },
  freshSquadReady: true,
  officialRetentionReady: false,
  customRetentionReady: false,
  contentRevision: 0n,
};

const teams = [{
  datasetId: D,
  teamCode: 'MI',
  teamName: 'Mumbai Indians',
  officialTotalSpent: null,
  officialRemainingPurse: null,
  officialRetainedCount: null,
  officialOverseasCount: null,
  sourceEvidence: { testOnly: true },
}];

function player(
  serial: number,
  set: number,
  code: string,
): TestPlayer {
  return {
    datasetId: D,
    playerId: `00000000-0000-4000-8000-${String(serial).padStart(12, '0')}`,
    playerName: `Test player ${serial}`,
    nationality: 'India',
    role: 'BATTER',
    classification: 'UNCAPPED',
    isOverseas: false,
    isIndianUncapped: true,
    historicalTeamCode: null,
    officialRetainedTeamCode: null,
    isOfficialAuctionListed: true,
    isEligibleReleasedPlayer: false,
    basePrice: '3000000.00',
    priceSource: 'OFFICIAL',
    officialSerial: serial,
    officialSetNumber: set,
    officialSetCode: code,
    officialSalary: null,
    officialRetentionDeduction: null,
    sourceEvidence: { testOnly: true },
  };
}

function correction(playerId: string) {
  return {
    officialSetCorrection: {
      ...REVIEW,
      playerId,
    },
  };
}

function corrected(): TestPlayer {
  const row = player(360, 31, 'UBA4');

  return {
    ...row,
    playerName: 'Abhimanyu Easwaran',
    sourceEvidence: correction(row.playerId),
  };
}

function input(
  rows: readonly TestPlayer[],
  queueMode: FreshSquadQueueInput['queueMode'] = 'SET_WISE',
): FreshSquadQueueInput {
  return {
    datasetId: D,
    datasetPlayers: rows,
    excludedPlayerIds: [],
    queueMode,
  };
}

function plain(rows: readonly TestPlayer[]) {
  return rows.map(row => ({ ...row }));
}

function validator(rows: readonly TestPlayer[]) {
  return new FreshSquadBusinessValidation({
    dataset: {
      snapshotId: D,
      leagueId: dataset.leagueId,
      season: dataset.season,
      version: dataset.version,
      expectedRevision: dataset.contentRevision,
      reviewedDigest:
        calculateDatasetDigest(dataset, teams, plain(rows)),
      evidenceReference: 'test-review-only',
      expectedTeamCodes: ['MI'],
      expectedEligiblePlayerIds: rows.map(p => p.playerId),
    },
  });
}

function validate(rows: readonly TestPlayer[]) {
  validator(rows).validateDataset(
    dataset, teams, plain(rows),
  );
}

describe(
  'reviewed official set correction',
  () => {
    const rows = [
      player(10, 30, 'UBA4'),
      player(20, 31, 'UAL4'),
      corrected(),
    ];

    it('accepts the exact reviewed correction', () => {
      expect(
        parseReviewedOfficialSetCorrection(corrected()),
      ).toMatchObject({
        originalSetNumber: 31,
        correctedSetNumber: 30,
        correctedSetCode: 'UBA4',
      });
    });

    it('rejects missing correction evidence', () => {
      expect(() =>
        prepareFreshSquadQueueInput(input([{
          ...corrected(),
          sourceEvidence: { testOnly: true },
        }])),
      ).toThrow(/correction/i);
    });

    it('rejects correction in a different league or season', () => {
      expect(() =>
        parseReviewedOfficialSetCorrection(corrected(), {
          leagueId: 'IPL',
          season: '2027',
        }),
      ).toThrow(/correction/i);
    });

    it.each([
      ['correctedSetNumber', 29],
      ['originalSetNumber', 30],
      ['sourceSha256', 'a'.repeat(64)],
      ['sourcePdfSha256', 'a'.repeat(64)],
      ['playerId', 'wrong-player'],
      ['reviewReference', 'unapproved-review'],
      ['status', 'UNREVIEWED'],
    ])('rejects altered %s', (key, value) => {
      const row = corrected();

      expect(() =>
        parseReviewedOfficialSetCorrection({
          ...row,
          sourceEvidence: {
            officialSetCorrection: {
              ...correction(row.playerId).officialSetCorrection,
              [key]: value,
            },
          },
        }),
      ).toThrow(/correction/i);
    });

    it('rejects correction attached to an unrelated player', () => {
      const row = player(361, 31, 'UBA4');

      expect(() =>
        parseReviewedOfficialSetCorrection({
          ...row,
          sourceEvidence: correction(row.playerId),
        }),
      ).toThrow(/correction/i);
    });

    it('validates reviewed publication without writing a database', () => {
      expect(() => validate(rows)).not.toThrow();
    });

    it('rejects missing correction during publication', () => {
      expect(() => validate([
        rows[0],
        rows[1],
        { ...corrected(), sourceEvidence: { testOnly: true } },
      ])).toThrow(/correction/i);
    });

    it('maintains rejection of unreviewed official set conflicts', () => {
      expect(() => validate([
        player(1, 1, 'BA1'),
        player(2, 2, 'BA1'),
      ])).toThrow(/conflicting reviewed official set/i);
    });

    it('binds the correction evidence to the reviewed dataset digest', () => {
      const trusted = validator(rows);
      const modified = plain(rows);

      modified[2] = {
        ...modified[2],
        sourceEvidence: {
          ...correction(rows[2].playerId),
          unreviewedAddition: true,
        },
      };

      expect(() =>
        trusted.validateDataset(dataset, teams, modified),
      ).toThrow(/digest/i);
    });

    it('preserves original serial and original set metadata', () => {
      const prepared = prepareFreshSquadQueueInput(input(rows));
      const queue = planFreshSquadSetQueue(prepared);

      expect(queue.map(row => row.officialSerial))
        .toEqual([10, 360, 20]);

      expect(queue[1]).toMatchObject({
        officialSerial: 360,
        officialSetNumber: 31,
        officialSetCode: 'UBA4',
        setCode: 'UBA4',
        operationalSetNumber: 1,
      });

      const persisted =
        buildFreshSquadQueuePersistencePlan(prepared, queue);

      expect(persisted[1].setAssignmentSource)
        .toBe('MOCK_ADJUSTMENT');
    });

    it('keeps initialization and finalization consistent', () => {
      const configured = input(rows);
      const initial =
        buildFreshSquadInitializationPlan(configured);

      const final =
        buildFreshSquadFinalizationPlan(configured, () => 0);

      expect(final.players).toEqual(initial.players);
    });

    it('preserves All Players mode serial ordering', () => {
      const initial =
        buildFreshSquadInitializationPlan(input(rows, 'ALL_PLAYERS'));

      expect(initial.players.map(row => row.officialSerial))
        .toEqual([10, 20, 360]);
    });

    it('does not change original player records', () => {
      const before = structuredClone(rows);

      buildFreshSquadInitializationPlan(input(rows));

      expect(rows).toEqual(before);
    });
  },
);
