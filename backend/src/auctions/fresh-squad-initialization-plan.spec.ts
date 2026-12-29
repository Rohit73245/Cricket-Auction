import { describe, expect, it } from 'vitest';

import {
  buildFreshSquadInitializationPlan as build,
} from './fresh-squad-initialization-plan.js';

import type {
  BoundQueueDatasetPlayer,
  FreshSquadQueueInput,
} from './fresh-squad-queue-input.policy.js';

const datasetId =
  '10000000-0000-4000-8000-000000000001';

const A =
  '20000000-0000-4000-8000-000000000001';

const B =
  '20000000-0000-4000-8000-000000000002';

const C =
  '20000000-0000-4000-8000-000000000003';

const official: BoundQueueDatasetPlayer = {
  datasetId,
  playerId: A,
  playerName: 'Synthetic Official Player',
  role: 'BATTER',
  classification: 'CAPPED',
  isOverseas: false,
  isIndianUncapped: false,
  historicalTeamCode: null,
  officialRetainedTeamCode: null,
  isOfficialAuctionListed: true,
  isEligibleReleasedPlayer: false,
  basePrice: '3000000.00',
  priceSource: 'OFFICIAL',
  officialSerial: 1,
  officialSetNumber: 1,
  officialSetCode: 'BA1',
  sourceEvidence: {},
};

const retained: BoundQueueDatasetPlayer = {
  ...official,
  playerId: B,
  playerName: 'Synthetic Retained Player',
  officialRetainedTeamCode: 'MI',
  isOfficialAuctionListed: false,
  basePrice: '20000000.00',
  priceSource: 'RETAINED_FALLBACK',
  officialSerial: null,
  officialSetNumber: null,
  officialSetCode: null,
};

const input: FreshSquadQueueInput = {
  datasetId,
  datasetPlayers: [official, retained],
  excludedPlayerIds: [],
  queueMode: 'ALL_PLAYERS',
};

describe('Fresh Squad combined initialization plan', () => {
  it('builds All Players initialization', () => {
    const result = build(input);

    expect(result.queueMode).toBe('ALL_PLAYERS');
    expect(result.playerCount).toBe(2);
    expect(result.players.map(p => p.playerId))
      .toEqual([B, A]);
  });

  it('builds Set-wise initialization', () => {
    const result = build({
      ...input,
      queueMode: 'SET_WISE',
    });

    expect(result.queueMode).toBe('SET_WISE');
    expect(result.players.map(p => p.playerId))
      .toEqual([B, A]);

    expect(result.players[0].setAssignmentSource)
      .toBe('MOCK_RETAINED');

    expect(result.players[1].setAssignmentSource)
      .toBe('MOCK_ADJUSTMENT');
  });

  it('preserves permanent dataset identity', () => {
    expect(build(input).datasetId).toBe(datasetId);
  });

  it('preserves exact verified prices in both modes', () => {
    for (const queueMode of [
      'ALL_PLAYERS',
      'SET_WISE',
    ] as const) {
      expect(build({ ...input, queueMode })
        .players.map(p => p.basePrice))
        .toEqual(['20000000.00', '3000000.00']);
    }
  });

  it('assigns contiguous positions in both modes', () => {
    for (const queueMode of [
      'ALL_PLAYERS',
      'SET_WISE',
    ] as const) {
      expect(build({ ...input, queueMode })
        .players.map(p => p.queueOrder))
        .toEqual([1, 2]);
    }
  });

  it('initializes players without allocations', () => {
    for (const row of build(input).players) {
      expect(row.status).toBe('QUEUED');
      expect(row.teamId).toBeNull();
      expect(row.soldPrice).toBeNull();
    }
  });

  it('honours host exclusions', () => {
    const result = build({
      ...input,
      excludedPlayerIds: [B],
    });

    expect(result.playerCount).toBe(1);
    expect(result.players[0].playerId).toBe(A);
  });

  it('rejects empty eligible inventory', () => {
    expect(() => build({
      ...input,
      excludedPlayerIds: [A, B],
    })).toThrow();
  });

  it('rejects duplicate dataset players', () => {
    expect(() => build({
      ...input,
      datasetPlayers: [official, official],
    })).toThrow();
  });

  it('rejects cross-dataset players', () => {
    expect(() => build({
      ...input,
      datasetPlayers: [{
        ...official,
        datasetId:
          '10000000-0000-4000-8000-000000000002',
      }],
    })).toThrow();
  });

  it('rejects unsupported queue modes', () => {
    expect(() => build({
      ...input,
      queueMode: 'UNKNOWN' as never,
    })).toThrow();
  });

  it('requires reviewed bowling evidence in Set-wise mode', () => {
    expect(() => build({
      ...input,
      queueMode: 'SET_WISE',
      datasetPlayers: [
        official,
        { ...retained, role: 'BOWLER' },
      ],
    })).toThrow();
  });

  it('supports broad bowling roles in All Players mode', () => {
    expect(build({
      ...input,
      datasetPlayers: [
        official,
        { ...retained, role: 'BOWLER' },
      ],
    }).playerCount).toBe(2);
  });

  it('fails closed for unresolved released-only ordering', () => {
    const released: BoundQueueDatasetPlayer = {
      ...official,
      playerId: C,
      isOfficialAuctionListed: false,
      isEligibleReleasedPlayer: true,
      officialSerial: null,
      officialSetNumber: null,
      officialSetCode: null,
    };

    for (const queueMode of [
      'ALL_PLAYERS',
      'SET_WISE',
    ] as const) {
      expect(() => build({
        ...input,
        queueMode,
        datasetPlayers: [
          official,
          retained,
          released,
        ],
      })).toThrow();
    }
  });

  it('returns immutable plans and rows', () => {
    const result = build(input);

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.players)).toBe(true);
    expect(result.players.every(Object.isFrozen))
      .toBe(true);
  });

  it('produces deterministic draft plans in both modes', () => {
    for (const queueMode of [
      'ALL_PLAYERS',
      'SET_WISE',
    ] as const) {
      expect(build({ ...input, queueMode }))
        .toEqual(build({
          ...input,
          queueMode,
          datasetPlayers: [retained, official],
        }));
    }
  });

  it('does not mutate source records', () => {
    const before = structuredClone(input);

    build(input);
    build({ ...input, queueMode: 'SET_WISE' });

    expect(input).toEqual(before);
  });
});
