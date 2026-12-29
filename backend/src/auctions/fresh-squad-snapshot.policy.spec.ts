import { describe, expect, it } from 'vitest';

import {
  hasFreshSquadSnapshotMetadata,
  type FreshSquadDatasetMetadata,
  type FreshSquadRulebookMetadata,
  type FreshSquadScope,
} from './fresh-squad-snapshot.policy.js';

const scope: FreshSquadScope = {
  leagueId: 'IPL',
  season: '2026',
};

function rulebook(): FreshSquadRulebookMetadata {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    leagueId: 'IPL',
    season: '2026',
    format: 'FRESH_SQUAD',
    version: 2,
    verifiedAt: new Date('2026-12-23T00:00:00.000Z'),
    contentDigest: 'a'.repeat(64),
  };
}

function dataset(): FreshSquadDatasetMetadata {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    leagueId: 'IPL',
    season: '2026',
    version: 3,
    verifiedAt: new Date('2026-12-23T00:00:00.000Z'),
    contentDigest: 'b'.repeat(64),
    freshSquadReady: true,
  };
}

describe('Fresh Squad snapshot metadata policy', () => {
  it('accepts matching verified and ready snapshot metadata', () => {
    expect(
      hasFreshSquadSnapshotMetadata(
        scope,
        rulebook(),
        dataset(),
      ),
    ).toBe(true);
  });

  const invalidScopes: Array<
    [string, FreshSquadScope]
  > = [
    [
      'empty league',
      { ...scope, leagueId: '' },
    ],
    [
      'empty season',
      { ...scope, season: '' },
    ],
    [
      'noncanonical league',
      { ...scope, leagueId: ' IPL ' },
    ],
  ];

  it.each(invalidScopes)(
    'rejects invalid requested scope: %s',
    (_label, invalidScope) => {
      expect(
        hasFreshSquadSnapshotMetadata(
          invalidScope,
          rulebook(),
          dataset(),
        ),
      ).toBe(false);
    },
  );

  it('rejects an absent rulebook', () => {
    expect(
      hasFreshSquadSnapshotMetadata(
        scope,
        null,
        dataset(),
      ),
    ).toBe(false);
  });

  it('rejects an absent dataset', () => {
    expect(
      hasFreshSquadSnapshotMetadata(
        scope,
        rulebook(),
        undefined,
      ),
    ).toBe(false);
  });

  const invalidRulebooks: Array<
    [string, Partial<FreshSquadRulebookMetadata>]
  > = [
    ['wrong league', { leagueId: 'OTHER' }],
    ['wrong season', { season: '2025' }],
    ['official retention', { format: 'OFFICIAL_RETENTION' }],
    ['custom retention', { format: 'CUSTOM_RETENTION' }],
    ['missing identity', { id: '' }],
    ['zero version', { version: 0 }],
    ['fractional version', { version: 1.5 }],
    ['unverified', { verifiedAt: null }],
    ['invalid verification date', { verifiedAt: new Date(NaN) }],
    ['missing digest', { contentDigest: null }],
    ['invalid digest length', { contentDigest: 'a'.repeat(63) }],
    ['invalid digest characters', { contentDigest: 'z'.repeat(64) }],
  ];

  it.each(invalidRulebooks)(
    'rejects rulebook metadata: %s',
    (_label, patch) => {
      expect(
        hasFreshSquadSnapshotMetadata(
          scope,
          { ...rulebook(), ...patch },
          dataset(),
        ),
      ).toBe(false);
    },
  );

  const invalidDatasets: Array<
    [string, Partial<FreshSquadDatasetMetadata>]
  > = [
    ['wrong league', { leagueId: 'OTHER' }],
    ['wrong season', { season: '2025' }],
    ['missing identity', { id: '' }],
    ['zero version', { version: 0 }],
    ['fractional version', { version: 1.5 }],
    ['unverified', { verifiedAt: null }],
    ['invalid verification date', { verifiedAt: new Date(NaN) }],
    ['missing digest', { contentDigest: null }],
    ['invalid digest length', { contentDigest: 'b'.repeat(63) }],
    ['invalid digest characters', { contentDigest: 'z'.repeat(64) }],
    ['not ready', { freshSquadReady: false }],
  ];

  it.each(invalidDatasets)(
    'rejects dataset metadata: %s',
    (_label, patch) => {
      expect(
        hasFreshSquadSnapshotMetadata(
          scope,
          rulebook(),
          { ...dataset(), ...patch },
        ),
      ).toBe(false);
    },
  );
});
