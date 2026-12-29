import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  buildFreshSquadPlayerPool,
  type FreshSquadPoolDatasetPlayer,
  type FreshSquadPoolPolicyInput,
} from './fresh-squad-player-pool.policy.js';

const datasetId =
  '10000000-0000-4000-8000-000000000001';

const otherDataset =
  '10000000-0000-4000-8000-000000000002';

const officialId =
  '20000000-0000-4000-8000-000000000001';

const releasedId =
  '20000000-0000-4000-8000-000000000002';

const retainedId =
  '20000000-0000-4000-8000-000000000003';

const ineligibleId =
  '20000000-0000-4000-8000-000000000004';

const unknownId =
  '20000000-0000-4000-8000-000000000005';

const official: FreshSquadPoolDatasetPlayer = {
  datasetId,
  playerId: officialId,
  playerName: 'Official Synthetic Player',
  classification: 'CAPPED',
  isOverseas: false,
  isIndianUncapped: false,
  historicalTeamCode: 'MI',
  officialRetainedTeamCode: null,
  isOfficialAuctionListed: true,
  isEligibleReleasedPlayer: false,
  basePrice: '20000000.00',
  priceSource: 'OFFICIAL',
  officialSerial: 17,
  officialSetNumber: 4,
  officialSetCode: 'BAT1',
};

const released: FreshSquadPoolDatasetPlayer = {
  ...official,
  playerId: releasedId,
  playerName: 'Released Synthetic Player',
  historicalTeamCode: 'OTHER',
  isOfficialAuctionListed: false,
  isEligibleReleasedPlayer: true,
  basePrice: '3000000.00',
  officialSerial: null,
  officialSetNumber: null,
  officialSetCode: null,
};

const retained: FreshSquadPoolDatasetPlayer = {
  ...official,
  playerId: retainedId,
  playerName: 'Retained Synthetic Player',
  historicalTeamCode: 'OTHER',
  officialRetainedTeamCode: 'OTHER',
  isOfficialAuctionListed: false,
  priceSource: 'RETAINED_FALLBACK',
  officialSerial: null,
  officialSetNumber: null,
  officialSetCode: null,
};

const ineligible: FreshSquadPoolDatasetPlayer = {
  ...released,
  playerId: ineligibleId,
  playerName: 'Ineligible Synthetic Player',
  isEligibleReleasedPlayer: false,
  basePrice: null,
  priceSource: null,
};

const input: FreshSquadPoolPolicyInput = {
  datasetId,
  datasetPlayers: [
    official,
    released,
    retained,
    ineligible,
  ],
  excludedPlayerIds: [],
};

describe('Fresh Squad verified player pool policy', () => {
  it('includes official, released and retained eligible players irrespective of team selection', () => {
    const pool = buildFreshSquadPlayerPool(input);

    expect(pool.map(p => p.playerId)).toEqual([
      officialId,
      releasedId,
      retainedId,
    ]);

    expect(pool[0].basePrice).toBe('20000000.00');
    expect(pool[0].officialSerial).toBe(17);
    expect(pool[0].officialSetNumber).toBe(4);
    expect(pool[0].officialSetCode).toBe('BAT1');

    expect(pool[2].priceSource).toBe(
      'RETAINED_FALLBACK',
    );

    expect(pool[2].officialSetNumber).toBeNull();
    expect(Object.isFrozen(pool)).toBe(true);
    expect(pool.every(Object.isFrozen)).toBe(true);
  });

  it('applies host exclusions without mutating the verified inventory', () => {
    const pool = buildFreshSquadPlayerPool({
      ...input,
      excludedPlayerIds: [retainedId],
    });

    expect(pool.map(p => p.playerId)).toEqual([
      officialId,
      releasedId,
    ]);

    expect(input.datasetPlayers).toHaveLength(4);
    expect(input.excludedPlayerIds).toHaveLength(0);
  });

  it('rejects an unknown excluded player', () => {
    expect(() =>
      buildFreshSquadPlayerPool({
        ...input,
        excludedPlayerIds: [unknownId],
      }),
    ).toThrow(/not eligible in bound dataset/i);
  });

  it('rejects an excluded player already ineligible in the dataset', () => {
    expect(() =>
      buildFreshSquadPlayerPool({
        ...input,
        excludedPlayerIds: [ineligibleId],
      }),
    ).toThrow(/not eligible in bound dataset/i);
  });

  it('rejects duplicate host exclusions', () => {
    expect(() =>
      buildFreshSquadPlayerPool({
        ...input,
        excludedPlayerIds: [officialId, officialId],
      }),
    ).toThrow(/duplicate excluded player/i);
  });

  it('rejects cross-dataset player rows', () => {
    expect(() =>
      buildFreshSquadPlayerPool({
        ...input,
        datasetPlayers: [{
          ...official,
          datasetId: otherDataset,
        }],
      }),
    ).toThrow(/invalid bound dataset player/i);
  });

  it('rejects duplicate verified player identities', () => {
    expect(() =>
      buildFreshSquadPlayerPool({
        ...input,
        datasetPlayers: [
          official,
          official,
        ],
      }),
    ).toThrow(/duplicate dataset player/i);
  });

  it.each([
    null,
    '0.00',
    '-1.00',
    '1.001',
  ])('rejects invalid eligible-player base price: %s', basePrice => {
    expect(() =>
      buildFreshSquadPlayerPool({
        ...input,
        datasetPlayers: [{
          ...official,
          basePrice,
        }],
      }),
    ).toThrow(/invalid verified player base price/i);
  });

  it('rejects exclusion of every eligible player', () => {
    expect(() =>
      buildFreshSquadPlayerPool({
        ...input,
        excludedPlayerIds: [
          officialId,
          releasedId,
          retainedId,
        ],
      }),
    ).toThrow(/player pool cannot be empty/i);
  });

  it('does not filter official eligibility based on unrelated missing player information', () => {
    const pool = buildFreshSquadPlayerPool({
      ...input,
      datasetPlayers: [{
        ...official,
        classification: null,
        isOverseas: null,
        isIndianUncapped: null,
      }],
    });

    expect(pool).toHaveLength(1);
    expect(pool[0].playerId).toBe(officialId);
    expect(pool[0].basePrice).toBe('20000000.00');
  });

  it('rejects retained fallback pricing for a non-retained player', () => {
    expect(() =>
      buildFreshSquadPlayerPool({
        ...input,
        datasetPlayers: [{
          ...released,
          priceSource: 'RETAINED_FALLBACK',
        }],
      }),
    ).toThrow(/invalid retained fallback/i);
  });

  it('rejects malformed exclusion identities', () => {
    expect(() =>
      buildFreshSquadPlayerPool({
        ...input,
        excludedPlayerIds: ['not-a-player-id'],
      }),
    ).toThrow(/invalid excluded player identity/i);
  });

  it('rejects missing verified base price provenance', () => {
    expect(() =>
      buildFreshSquadPlayerPool({
        ...input,
        datasetPlayers: [{
          ...official,
          priceSource: null,
        }],
      }),
    ).toThrow(/invalid verified price provenance/i);
  });
});
