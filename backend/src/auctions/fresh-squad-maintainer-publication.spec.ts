import {
  chmodSync,
  linkSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';

import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  canonicalSnapshotJson,
  calculateRulebookDigest,
} from './auction-snapshot-digest.js';

import {
  FreshSquadMaintainerPublication,
  PrivateMaintainerReviewDirectory,
  parseMaintainerPublicationReview,
} from './fresh-squad-maintainer-publication.js';

import type {
  SnapshotPublicationStore,
  SnapshotPublicationTransaction,
} from './auction-snapshot-publication.js';

const RULEBOOK_ID =
  '00000000-0000-4000-8000-000000000001';

const PLAYER_ID =
  '00000000-0000-4000-8000-000000000002';

const REVIEW_ID = 'review-001';

function manifest() {
  return {
    schema: 'cricket-auction:fresh-squad-review:v1',
    reviewId: REVIEW_ID,
    kind: 'RULEBOOK',
    review: {
      snapshotId: RULEBOOK_ID,
      leagueId: 'IPL',
      season: '2026',
      version: 1,
      reviewedDigest: 'a'.repeat(64),
      evidenceReference: 'synthetic-reviewed-evidence',
    },
  };
}

function datasetManifest() {
  const base = manifest();

  return {
    ...base,
    kind: 'DATASET',
    review: {
      ...base.review,
      expectedRevision: '3',
      expectedTeamCodes: ['MI'],
      expectedEligiblePlayerIds: [PLAYER_ID],
    },
  };
}

function encode(value: unknown): string {
  return canonicalSnapshotJson(value);
}

describe('restricted maintainer review parser', () => {
  it('accepts canonical rulebook review', () => {
    const result = parseMaintainerPublicationReview(
      encode(manifest()),
      REVIEW_ID,
    );

    expect(result.kind).toBe('RULEBOOK');
    expect(result.review.snapshotId).toBe(RULEBOOK_ID);
    expect(Object.isFrozen(result.review)).toBe(true);
  });

  it('accepts canonical dataset review and exact revision', () => {
    const result = parseMaintainerPublicationReview(
      `${encode(datasetManifest())}\n`,
      REVIEW_ID,
    );

    expect(result.kind).toBe('DATASET');

    if (result.kind !== 'DATASET') {
      throw new Error('Expected dataset review.');
    }

    expect(result.review.expectedRevision).toBe(3n);
    expect(
      Object.isFrozen(result.review.expectedTeamCodes),
    ).toBe(true);
  });

  it('rejects unexpected manifest fields', () => {
    expect(() => parseMaintainerPublicationReview(
      encode({ ...manifest(), isAdmin: true }),
      REVIEW_ID,
    )).toThrow(/fields/i);
  });

  it('rejects conflicting review ID', () => {
    expect(() => parseMaintainerPublicationReview(
      encode(manifest()),
      'other-review',
    )).toThrow(/identity/i);
  });

  it.each([
    '../review',
    '/tmp/review',
    'review.json',
  ])('rejects unsafe review ID %s', id => {
    expect(() => parseMaintainerPublicationReview(
      encode(manifest()),
      id,
    )).toThrow(/unsafe/i);
  });

  it('rejects noncanonical JSON', () => {
    expect(() => parseMaintainerPublicationReview(
      JSON.stringify(manifest(), null, 2),
      REVIEW_ID,
    )).toThrow(/canonical/i);
  });

  it('rejects duplicate JSON keys', () => {
    const raw = encode(manifest());

    expect(() => parseMaintainerPublicationReview(
      raw.replace('{', '{"kind":"RULEBOOK",'),
      REVIEW_ID,
    )).toThrow(/canonical/i);
  });

  it('rejects uppercase digest representation', () => {
    const value = manifest();
    value.review.reviewedDigest = 'A'.repeat(64);

    expect(() => parseMaintainerPublicationReview(
      encode(value),
      REVIEW_ID,
    )).toThrow(/digest/i);
  });

  it.each([
    '-1',
    '01',
    '9223372036854775808',
  ])('rejects invalid revision %s', expectedRevision => {
    const value = datasetManifest();
    value.review.expectedRevision = expectedRevision;

    expect(() => parseMaintainerPublicationReview(
      encode(value),
      REVIEW_ID,
    )).toThrow(/revision/i);
  });

  it('rejects duplicate reviewed teams', () => {
    const value = datasetManifest();
    value.review.expectedTeamCodes = ['MI', 'MI'];

    expect(() => parseMaintainerPublicationReview(
      encode(value),
      REVIEW_ID,
    )).toThrow(/duplicate/i);
  });

  it('rejects empty eligible player inventory', () => {
    const value = datasetManifest();
    value.review.expectedEligiblePlayerIds = [];

    expect(() => parseMaintainerPublicationReview(
      encode(value),
      REVIEW_ID,
    )).toThrow(/inventory/i);
  });
});

describe('private maintainer review directory', () => {
  let directory: string;

  beforeEach(() => {
    directory = realpathSync(mkdtempSync(
      join(tmpdir(), 'cricket-review-test-'),
    ));

    chmodSync(directory, 0o700);
  });

  afterEach(() => {
    // Only this test's synthetic review directory.
    // No PostgreSQL cluster or project data is removed.
    rmSync(directory, {
      recursive: true,
      force: true,
    });
  });

  function writeReview(
    value: unknown = manifest(),
    mode = 0o600,
  ): string {
    const filename = join(
      directory,
      `${REVIEW_ID}.json`,
    );

    writeFileSync(filename, encode(value), {
      mode,
      flag: 'wx',
    });

    chmodSync(filename, mode);

    return filename;
  }

  it('reads owner-private manifest', () => {
    writeReview();

    expect(
      new PrivateMaintainerReviewDirectory(directory)
        .read(REVIEW_ID).kind,
    ).toBe('RULEBOOK');
  });

  it('rejects nonprivate review directory', () => {
    chmodSync(directory, 0o755);

    expect(() =>
      new PrivateMaintainerReviewDirectory(directory),
    ).toThrow(/private/i);
  });

  it('rejects nonprivate review file', () => {
    writeReview(manifest(), 0o644);

    expect(() =>
      new PrivateMaintainerReviewDirectory(directory)
        .read(REVIEW_ID),
    ).toThrow(/private/i);
  });

  it('rejects symbolic-link manifest', () => {
    const target = join(directory, 'target.json');

    writeFileSync(target, encode(manifest()), {
      mode: 0o600,
    });

    symlinkSync(
      target,
      join(directory, `${REVIEW_ID}.json`),
    );

    expect(() =>
      new PrivateMaintainerReviewDirectory(directory)
        .read(REVIEW_ID),
    ).toThrow();
  });

  it('rejects hard-linked manifest', () => {
    const target = writeReview();

    linkSync(target, join(directory, 'second-link'));

    expect(() =>
      new PrivateMaintainerReviewDirectory(directory)
        .read(REVIEW_ID),
    ).toThrow(/private/i);
  });

  it('rejects traversal before reading file', () => {
    const reader =
      new PrivateMaintainerReviewDirectory(directory);

    expect(() => reader.read('../secret'))
      .toThrow(/unsafe/i);
  });

  it('rejects directory permission change after construction', () => {
    writeReview();

    const reader =
      new PrivateMaintainerReviewDirectory(directory);

    chmodSync(directory, 0o755);

    expect(() => reader.read(REVIEW_ID))
      .toThrow(/private/i);
  });

  it('prevents transaction when review is invalid', async () => {
    writeReview(manifest(), 0o644);

    const transaction = vi.fn();

    const store: SnapshotPublicationStore = {
      transaction,
    };

    const service = new FreshSquadMaintainerPublication(
      store,
      new PrivateMaintainerReviewDirectory(directory),
    );

    await expect(service.execute(REVIEW_ID))
      .rejects.toThrow(/private/i);

    expect(transaction).not.toHaveBeenCalled();
  });

  it('dispatches reviewed dataset into dataset publication', async () => {
    writeReview(datasetManifest());

    const lockDataset = vi.fn(async () => null);
    const lockRulebook = vi.fn(async () => null);

    const tx: SnapshotPublicationTransaction = {
      lockDataset,
      lockRulebook,
      readDatasetTeams: async () => [],
      readDatasetPlayers: async () => [],
      publishRulebookIfDraft: async () => 0,
      publishDatasetIfDraft: async () => 0,
    };

    const store: SnapshotPublicationStore = {
      async transaction(work) {
        return work(tx);
      },
    };

    const service = new FreshSquadMaintainerPublication(
      store,
      new PrivateMaintainerReviewDirectory(directory),
    );

    await expect(service.execute(REVIEW_ID))
      .rejects.toThrow(/unavailable/i);

    expect(lockDataset).toHaveBeenCalledWith(RULEBOOK_ID);
    expect(lockRulebook).not.toHaveBeenCalled();
  });

  it('publishes only exact reviewed rulebook content', async () => {
    const row = {
      id: RULEBOOK_ID,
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
        source: 'SYNTHETIC',
        tiers: [
          { below: 10000000, increment: 500000 },
        ],
        aboveLastTier: {
          mode: 'FIXED',
          increment: 1000000,
        },
      },
      retentionPolicy: null,
      rtmPolicy: null,
      eligibilityPolicy: { mode: 'FRESH_SQUAD' },
      sourceEvidence: { reference: 'synthetic-source' },
      verifiedAt: null,
      contentDigest: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    };

    const value = manifest();

    value.review.reviewedDigest =
      calculateRulebookDigest(row);

    writeReview(value);

    const update = vi.fn(async () => 1);

    const tx: SnapshotPublicationTransaction = {
      lockDataset: async () => null,
      lockRulebook: async () => row,
      readDatasetTeams: async () => [],
      readDatasetPlayers: async () => [],
      publishRulebookIfDraft: update,
      publishDatasetIfDraft: async () => 0,
    };

    const store: SnapshotPublicationStore = {
      async transaction(work) {
        return work(tx);
      },
    };

    const service = new FreshSquadMaintainerPublication(
      store,
      new PrivateMaintainerReviewDirectory(directory),
    );

    const result = await service.execute(REVIEW_ID);

    expect(result.contentDigest).toBe(
      value.review.reviewedDigest,
    );

    expect(result.verifiedAt).toBeInstanceOf(Date);

    expect(update).toHaveBeenCalledTimes(1);

    expect(update).toHaveBeenCalledWith(
      RULEBOOK_ID,
      expect.objectContaining({
        contentDigest: value.review.reviewedDigest,
      }),
    );
  });
});
