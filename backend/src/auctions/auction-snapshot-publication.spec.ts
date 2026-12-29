import { describe, expect, it } from 'vitest';

import {
  calculateDatasetDigest,
  calculateRulebookDigest,
} from './auction-snapshot-digest.js';

import {
  FreshSquadSnapshotPublisher,
  type DatasetPublication,
  type SnapshotPublicationStore,
  type SnapshotPublicationTransaction,
} from './auction-snapshot-publication.js';

type Row = Readonly<Record<string, unknown>>;

function rulebook(): Row {
  return {
    id: 'r1',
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
    bidIncrements: [],
    retentionPolicy: null,
    rtmPolicy: null,
    eligibilityPolicy: {},
    sourceEvidence: { reference: 'synthetic-rulebook' },
    verifiedAt: null,
    contentDigest: null,
  };
}

function dataset(): Row {
  return {
    id: 'd1',
    leagueId: 'IPL',
    season: '2026',
    version: 1,
    sourceEvidence: { reference: 'synthetic-dataset' },
    freshSquadReady: false,
    officialRetentionReady: false,
    customRetentionReady: false,
    contentRevision: 4n,
    verifiedAt: null,
    contentDigest: null,
  };
}

function team(code: string): Row {
  return {
    datasetId: 'd1',
    teamCode: code,
    teamName: code,
    officialTotalSpent: null,
    officialRemainingPurse: null,
    officialRetainedCount: null,
    officialOverseasCount: null,
    sourceEvidence: { reference: 'synthetic-team' },
  };
}

function player(): Row {
  return {
    datasetId: 'd1',
    playerId: 'p1',
    playerName: 'Synthetic Player',
    nationality: 'Indian',
    role: 'BATSMAN',
    classification: null,
    isOverseas: false,
    isIndianUncapped: true,
    historicalTeamCode: 'MI',
    officialRetainedTeamCode: null,
    isOfficialAuctionListed: true,
    isEligibleReleasedPlayer: false,
    basePrice: '2000000.00',
    priceSource: null,
    officialSerial: 1,
    officialSetNumber: 1,
    officialSetCode: 'SET1',
    officialSalary: null,
    officialRetentionDeduction: null,
    sourceEvidence: { reference: 'synthetic-player' },
  };
}

function make(options: {
  rulebook?: Row | null;
  dataset?: Row | null;
  writeCount?: number;
  validateRulebook?: (row: Row) => void;
  validateDataset?: (row: Row) => void;
} = {}) {
  const events: string[] = [];

  const rule = options.rulebook === undefined
    ? rulebook()
    : options.rulebook;

  const data = options.dataset === undefined
    ? dataset()
    : options.dataset;

  const teams = [team('MI'), team('CSK')];
  const players = [player()];

  const datasetWrites: Array<{
    revision: bigint;
    publication: DatasetPublication;
  }> = [];

  const tx: SnapshotPublicationTransaction = {
    async lockRulebook() {
      events.push('lock-rulebook');
      return rule;
    },

    async lockDataset() {
      events.push('lock-dataset');
      return data;
    },

    async readDatasetTeams() {
      events.push('read-teams');
      return teams;
    },

    async readDatasetPlayers() {
      events.push('read-players');
      return players;
    },

    async publishRulebookIfDraft() {
      events.push('write-rulebook');
      return options.writeCount ?? 1;
    },

    async publishDatasetIfDraft(_id, revision, publication) {
      events.push('write-dataset');
      datasetWrites.push({ revision, publication });
      return options.writeCount ?? 1;
    },
  };

  const store: SnapshotPublicationStore = {
    async transaction(work) {
      events.push('begin');

      try {
        const result = await work(tx);
        events.push('commit');
        return result;
      } catch (error) {
        events.push('rollback');
        throw error;
      }
    },
  };

  const publisher = new FreshSquadSnapshotPublisher(
    store,
    {
      validateRulebook(row) {
        events.push('validate-rulebook');
        options.validateRulebook?.(row);
      },

      validateDataset(row) {
        events.push('validate-dataset');
        options.validateDataset?.(row);
      },
    },
  );

  const ruleReview = {
    id: 'r1',
    reviewedDigest: calculateRulebookDigest(
      rulebook(),
    ),
  };

  const datasetReview = {
    id: 'd1',
    expectedRevision: 4n,
    reviewedDigest: calculateDatasetDigest(
      { ...dataset(), freshSquadReady: true },
      teams,
      players,
    ),
  };

  return {
    publisher,
    events,
    ruleReview,
    datasetReview,
    datasetWrites,
  };
}

describe('Fresh Squad snapshot publication transaction core', () => {
  it('locks and validates a reviewed rulebook before publishing', async () => {
    const f = make();

    const result = await f.publisher.publishRulebook(f.ruleReview);

    expect(result.contentDigest).toBe(f.ruleReview.reviewedDigest);
    expect(result.verifiedAt).toBeInstanceOf(Date);

    expect(f.events).toEqual([
      'begin',
      'lock-rulebook',
      'validate-rulebook',
      'write-rulebook',
      'commit',
    ]);
  });

  it('rejects a rulebook that differs from reviewed content', async () => {
    const f = make();

    await expect(f.publisher.publishRulebook({
      ...f.ruleReview,
      reviewedDigest: '0'.repeat(64),
    })).rejects.toThrow('digest mismatch');

    expect(f.events).not.toContain('write-rulebook');
    expect(f.events.at(-1)).toBe('rollback');
  });

  it('rejects an already published rulebook', async () => {
    const f = make({
      rulebook: {
        ...rulebook(),
        verifiedAt: new Date(),
        contentDigest: 'a'.repeat(64),
      },
    });

    await expect(
      f.publisher.publishRulebook(f.ruleReview),
    ).rejects.toThrow('already published');

    expect(f.events).not.toContain('write-rulebook');
  });

  it('rejects unsupported rulebook formats', async () => {
    const f = make({
      rulebook: { ...rulebook(), format: 'CUSTOM_RETENTION' },
    });

    await expect(
      f.publisher.publishRulebook(f.ruleReview),
    ).rejects.toThrow('format is not supported');

    expect(f.events).not.toContain('write-rulebook');
  });

  it('requires successful rulebook business validation', async () => {
    const f = make({
      validateRulebook() {
        throw new Error('Rejected source evidence.');
      },
    });

    await expect(
      f.publisher.publishRulebook(f.ruleReview),
    ).rejects.toThrow('Rejected source evidence');

    expect(f.events).not.toContain('write-rulebook');
    expect(f.events.at(-1)).toBe('rollback');
  });

  it('rejects content mutation during rulebook validation', async () => {
    const f = make({
      validateRulebook(row) {
        (row as Record<string, unknown>).currency = 'USD';
      },
    });

    await expect(
      f.publisher.publishRulebook(f.ruleReview),
    ).rejects.toThrow('digest mismatch');

    expect(f.events).not.toContain('write-rulebook');
  });

  it('publishes only Fresh Squad readiness under the locked revision', async () => {
    const f = make();

    const result = await f.publisher.publishDataset(f.datasetReview);

    expect(result.freshSquadReady).toBe(true);
    expect(result.officialRetentionReady).toBe(false);
    expect(result.customRetentionReady).toBe(false);
    expect(result.contentDigest).toBe(f.datasetReview.reviewedDigest);

    expect(f.datasetWrites[0]?.revision).toBe(4n);

    expect(f.events).toEqual([
      'begin',
      'lock-dataset',
      'read-teams',
      'read-players',
      'validate-dataset',
      'write-dataset',
      'commit',
    ]);
  });

  it('rejects stale dataset revisions before reading children', async () => {
    const f = make();

    await expect(f.publisher.publishDataset({
      ...f.datasetReview,
      expectedRevision: 3n,
    })).rejects.toThrow('Stale dataset');

    expect(f.events).not.toContain('read-teams');
    expect(f.events).not.toContain('write-dataset');
  });

  it('rejects already-ready or already-published datasets', async () => {
    for (const patch of [
      { freshSquadReady: true },
      { verifiedAt: new Date(), contentDigest: 'a'.repeat(64) },
    ]) {
      const f = make({
        dataset: { ...dataset(), ...patch },
      });

      await expect(
        f.publisher.publishDataset(f.datasetReview),
      ).rejects.toThrow();

      expect(f.events).not.toContain('write-dataset');
    }
  });

  it('rejects a dataset that differs from reviewed content', async () => {
    const f = make();

    await expect(f.publisher.publishDataset({
      ...f.datasetReview,
      reviewedDigest: '0'.repeat(64),
    })).rejects.toThrow('digest mismatch');

    expect(f.events).not.toContain('write-dataset');
  });

  it('requires exactly one conditional publication update', async () => {
    for (const count of [0, 2]) {
      const f = make({ writeCount: count });

      await expect(
        f.publisher.publishRulebook(f.ruleReview),
      ).rejects.toThrow('Conditional snapshot publication failed');

      await expect(
        f.publisher.publishDataset(f.datasetReview),
      ).rejects.toThrow('Conditional snapshot publication failed');

      expect(f.events).not.toContain('commit');
      expect(f.events.at(-1)).toBe('rollback');
    }
  });

  it('rejects missing locked snapshot rows', async () => {
    const f = make({ rulebook: null, dataset: null });

    await expect(
      f.publisher.publishRulebook(f.ruleReview),
    ).rejects.toThrow('snapshot is unavailable');

    await expect(
      f.publisher.publishDataset(f.datasetReview),
    ).rejects.toThrow('snapshot is unavailable');

    expect(f.events).not.toContain('write-rulebook');
    expect(f.events).not.toContain('write-dataset');
  });

  it('rejects invalid review metadata before opening a transaction', async () => {
    const f = make();

    await expect(f.publisher.publishRulebook({
      ...f.ruleReview,
      reviewedDigest: 'not-a-digest',
    })).rejects.toThrow('Invalid snapshot review');

    await expect(f.publisher.publishDataset({
      ...f.datasetReview,
      expectedRevision: -1n,
    })).rejects.toThrow('Invalid expected content revision');

    expect(f.events).toEqual([]);
  });

  it('requires successful dataset business validation', async () => {
    const f = make({
      validateDataset() {
        throw new Error('Rejected dataset source evidence.');
      },
    });

    await expect(
      f.publisher.publishDataset(f.datasetReview),
    ).rejects.toThrow('Rejected dataset source evidence');

    expect(f.events).not.toContain('write-dataset');
    expect(f.events.at(-1)).toBe('rollback');
  });
});
