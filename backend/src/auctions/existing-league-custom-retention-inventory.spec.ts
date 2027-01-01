import { describe, expect, it } from 'vitest';

import type {
  FreshSquadPoolDatasetPlayer,
} from './fresh-squad-player-pool.policy.js';

import {
  buildExistingLeagueCustomRetentionInventory,
  resolveExistingLeagueCustomRetentionAuctionPrice,
} from './existing-league-custom-retention-inventory.js';

const DATASET = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const teams = [
  { datasetId: DATASET, teamCode: 'A', teamName: 'Team A' },
  { datasetId: DATASET, teamCode: 'B', teamName: 'Team B' },
  { datasetId: DATASET, teamCode: 'C', teamName: 'Team C' },
];

function player(
  index: number,
  overrides: Partial<FreshSquadPoolDatasetPlayer> = {},
): FreshSquadPoolDatasetPlayer {
  return {
    datasetId: DATASET,
    playerId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    playerName: `Synthetic Player ${index}`,
    classification: 'CAPPED',
    isOverseas: false,
    isIndianUncapped: false,
    historicalTeamCode: 'A',
    officialRetainedTeamCode: null,
    isOfficialAuctionListed: false,
    isEligibleReleasedPlayer: true,
    basePrice: null,
    priceSource: null,
    officialSerial: null,
    officialSetNumber: null,
    officialSetCode: null,
    ...overrides,
  };
}

function inventory(players: readonly FreshSquadPoolDatasetPlayer[]) {
  return buildExistingLeagueCustomRetentionInventory({
    datasetId: DATASET,
    datasetTeams: teams,
    datasetPlayers: players,
  });
}

describe('Existing League Custom Retention previous squads', () => {
  it('groups players by verified historical team', () => {
    const result = inventory([
      player(1),
      player(2, { historicalTeamCode: 'B' }),
    ]);

    expect(result.previousSquads[0].players).toHaveLength(1);
    expect(result.previousSquads[1].players).toHaveLength(1);
    expect(result.previousSquads[2].players).toHaveLength(0);
  });

  it('does not confuse official traded team with historical team', () => {
    const original = player(1, {
      historicalTeamCode: 'A',
      officialRetainedTeamCode: 'B',
    });

    const result = inventory([original]);

    expect(result.previousSquads[0].players[0].playerId)
      .toBe(original.playerId);

    expect(result.previousSquads[1].players).toHaveLength(0);
  });

  it('preserves eligible players without historical membership', () => {
    const result = inventory([
      player(1, {
        historicalTeamCode: null,
        isOfficialAuctionListed: true,
        basePrice: '1000000.00',
        priceSource: 'OFFICIAL',
      }),
    ]);

    expect(result.auctionCandidates).toHaveLength(1);

    expect(result.previousSquads.every(
      team => team.players.length === 0,
    )).toBe(true);
  });

  it('does not auction ineligible historical inventory automatically', () => {
    const result = inventory([
      player(1, { isEligibleReleasedPlayer: false }),
    ]);

    expect(result.allPlayers).toHaveLength(1);
    expect(result.previousSquads[0].players).toHaveLength(1);
    expect(result.auctionCandidates).toHaveLength(0);
  });

  it('preserves all verified teams before participation decisions', () => {
    expect(inventory([
      player(1, { historicalTeamCode: 'C' }),
    ]).previousSquads).toHaveLength(3);
  });

  it('rejects duplicate player identifiers', () => {
    expect(() => inventory([player(1), player(1)]))
      .toThrow(/Duplicate/);
  });

  it('rejects duplicate team codes', () => {
    expect(() => buildExistingLeagueCustomRetentionInventory({
      datasetId: DATASET,
      datasetTeams: [teams[0], teams[0]],
      datasetPlayers: [player(1)],
    })).toThrow(/Duplicate/);
  });

  it('rejects cross-dataset inventory', () => {
    expect(() => inventory([
      player(1, {
        datasetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      }),
    ])).toThrow();
  });

  it('rejects unknown historical teams', () => {
    expect(() => inventory([
      player(1, { historicalTeamCode: 'UNKNOWN' }),
    ])).toThrow(/Unknown/);
  });

  it('rejects unknown official retained teams', () => {
    expect(() => inventory([
      player(1, { officialRetainedTeamCode: 'UNKNOWN' }),
    ])).toThrow(/Unknown/);
  });

  it('does not modify original dataset rows', () => {
    const original = Object.freeze(player(1));

    const result = inventory([original]);

    expect(original.basePrice).toBeNull();
    expect(Object.isFrozen(result.allPlayers[0])).toBe(true);
    expect(Object.isFrozen(result.previousSquads)).toBe(true);
  });
});

describe('Existing League Custom Retention released-player prices', () => {
  it('preserves official prices for auction-listed players', () => {
    expect(resolveExistingLeagueCustomRetentionAuctionPrice(
      player(1, {
        isOfficialAuctionListed: true,
        priceSource: 'OFFICIAL',
        basePrice: '7500000.00',
      }),
    )).toEqual({
      basePrice: '7500000.00',
      priceSource: 'OFFICIAL',
    });
  });

  it('gives official price precedence over capped fallback', () => {
    expect(resolveExistingLeagueCustomRetentionAuctionPrice(
      player(1, {
        priceSource: 'OFFICIAL',
        basePrice: '3000000.00',
      }),
    ).basePrice).toBe('3000000.00');
  });

  it('uses the approved capped released-player fallback', () => {
    expect(resolveExistingLeagueCustomRetentionAuctionPrice(
      player(1),
    )).toEqual({
      basePrice: '20000000.00',
      priceSource: 'RETAINED_FALLBACK',
    });
  });

  it('uses the approved uncapped released-player fallback', () => {
    expect(resolveExistingLeagueCustomRetentionAuctionPrice(
      player(1, { classification: 'UNCAPPED' }),
    ).basePrice).toBe('5000000.00');
  });

  it('preserves a matching verified fallback price', () => {
    expect(resolveExistingLeagueCustomRetentionAuctionPrice(
      player(1, {
        priceSource: 'RETAINED_FALLBACK',
        basePrice: '20000000.00',
      }),
    ).basePrice).toBe('20000000.00');
  });

  it('rejects a conflicting verified fallback price', () => {
    expect(() => resolveExistingLeagueCustomRetentionAuctionPrice(
      player(1, {
        priceSource: 'RETAINED_FALLBACK',
        basePrice: '5000000.00',
      }),
    )).toThrow(/mismatch/);
  });

  it.each([null, 'ASSOCIATE'] as const)(
    'does not invent fallback for classification %s',
    classification => {
      expect(() => resolveExistingLeagueCustomRetentionAuctionPrice(
        player(1, { classification }),
      )).toThrow(/classification/);
    },
  );

  it('rejects missing official price for an auction-listed player', () => {
    expect(() => resolveExistingLeagueCustomRetentionAuctionPrice(
      player(1, { isOfficialAuctionListed: true }),
    )).toThrow(/requires official price/);
  });

  it('rejects invalid verified official price', () => {
    expect(() => resolveExistingLeagueCustomRetentionAuctionPrice(
      player(1, {
        priceSource: 'OFFICIAL',
        basePrice: '0.00',
      }),
    )).toThrow();
  });

  it('rejects ambiguous price provenance', () => {
    expect(() => resolveExistingLeagueCustomRetentionAuctionPrice(
      player(1, { basePrice: '1000000.00' }),
    )).toThrow(/provenance/);
  });

  it('rejects players without verified auction eligibility', () => {
    expect(() => resolveExistingLeagueCustomRetentionAuctionPrice(
      player(1, { isEligibleReleasedPlayer: false }),
    )).toThrow(/eligible auction candidate/);
  });

  it('does not mutate the original price or provenance', () => {
    const original = Object.freeze(player(1));

    resolveExistingLeagueCustomRetentionAuctionPrice(original);

    expect(original.basePrice).toBeNull();
    expect(original.priceSource).toBeNull();
  });
});
