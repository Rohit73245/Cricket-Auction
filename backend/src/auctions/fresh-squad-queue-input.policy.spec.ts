import { describe, expect, it } from 'vitest';

import {
  prepareFreshSquadQueueInput,
  type BoundQueueDatasetPlayer,
  type FreshSquadQueueInput,
} from './fresh-squad-queue-input.policy.js';

import {
  planFreshSquadQueue,
} from './fresh-squad-queue.policy.js';

import {
  planFreshSquadSetQueue,
} from './fresh-squad-set-queue.policy.js';

const datasetId =
  '10000000-0000-4000-8000-000000000001';

const officialId =
  '20000000-0000-4000-8000-000000000001';

const retainedId =
  '20000000-0000-4000-8000-000000000002';

const releasedId =
  '20000000-0000-4000-8000-000000000003';

const official: BoundQueueDatasetPlayer = {
  datasetId,
  playerId: officialId,
  playerName: 'Synthetic Official Player',
  role: 'BATTER',
  classification: 'CAPPED',
  isOverseas: false,
  isIndianUncapped: false,
  historicalTeamCode: null,
  officialRetainedTeamCode: null,
  isOfficialAuctionListed: true,
  isEligibleReleasedPlayer: false,
  basePrice: '20000000.00',
  priceSource: 'OFFICIAL',
  officialSerial: 1,
  officialSetNumber: 1,
  officialSetCode: 'BA1',
  sourceEvidence: {},
};

const retained: BoundQueueDatasetPlayer = {
  ...official,
  playerId: retainedId,
  playerName: 'Synthetic Retained Bowler',
  role: 'BOWLER',
  officialRetainedTeamCode: 'MI',
  isOfficialAuctionListed: false,
  priceSource: 'RETAINED_FALLBACK',
  officialSerial: null,
  officialSetNumber: null,
  officialSetCode: null,
  sourceEvidence: {
    bowlingClassification: {
      version: 1,
      playerId: retainedId,
      status: 'REVIEWED',
      category: 'PACE',
      bowlingStyle: 'Right arm fast',
      sourceReference: 'synthetic-source',
      sourceLocator: 'synthetic-row',
      sourceSha256: 'a'.repeat(64),
      reviewReference: 'synthetic-review',
    },
  },
};

const input: FreshSquadQueueInput = {
  datasetId,
  datasetPlayers: [official, retained],
  excludedPlayerIds: [],
  queueMode: 'SET_WISE',
};

describe('Fresh Squad bound queue input', () => {
  it('preserves eligible player identities', () => {
    expect(prepareFreshSquadQueueInput(input)
      .map(p => p.playerId))
      .toEqual([officialId, retainedId]);
  });

  it('preserves exact verified base prices', () => {
    expect(prepareFreshSquadQueueInput(input)
      .map(p => p.basePrice))
      .toEqual(['20000000.00', '20000000.00']);
  });

  it('preserves official set metadata', () => {
    expect(prepareFreshSquadQueueInput(input)[0])
      .toMatchObject({
        officialSerial: 1,
        officialSetNumber: 1,
        officialSetCode: 'BA1',
      });
  });

  it('extracts reviewed retained bowling evidence', () => {
    expect(prepareFreshSquadQueueInput(input)[1]
      .verifiedBowlingCategory).toBe('PACE');
  });

  it('rejects missing retained bowling evidence', () => {
    expect(() => prepareFreshSquadQueueInput({
      ...input,
      datasetPlayers: [
        official,
        { ...retained, sourceEvidence: {} },
      ],
    })).toThrow(/evidence/i);
  });

  it('does not require bowling subtype in All Players mode', () => {
    const result = prepareFreshSquadQueueInput({
      ...input,
      queueMode: 'ALL_PLAYERS',
      datasetPlayers: [
        official,
        { ...retained, sourceEvidence: {} },
      ],
    });

    expect(result[1].verifiedBowlingCategory)
      .toBeNull();

    expect(planFreshSquadQueue(result)
      .map(p => p.playerId))
      .toEqual([retainedId, officialId]);
  });

  it('does not require generated evidence for official bowlers', () => {
    const result = prepareFreshSquadQueueInput({
      ...input,
      datasetPlayers: [{
        ...official,
        role: 'BOWLER',
      }],
    });

    expect(result[0].verifiedBowlingCategory)
      .toBeNull();
  });

  it('honours valid host exclusions', () => {
    const result = prepareFreshSquadQueueInput({
      ...input,
      excludedPlayerIds: [retainedId],
    });

    expect(result.map(p => p.playerId))
      .toEqual([officialId]);
  });

  it('rejects cross-dataset rows', () => {
    expect(() => prepareFreshSquadQueueInput({
      ...input,
      datasetPlayers: [{
        ...official,
        datasetId:
          '10000000-0000-4000-8000-000000000002',
      }],
    })).toThrow(/dataset player/i);
  });

  it('rejects duplicate dataset identities', () => {
    expect(() => prepareFreshSquadQueueInput({
      ...input,
      datasetPlayers: [official, official],
    })).toThrow(/duplicate/i);
  });

  it('rejects invalid bound roles', () => {
    expect(() => prepareFreshSquadQueueInput({
      ...input,
      datasetPlayers: [{
        ...official,
        role: 'UNKNOWN' as never,
      }],
    })).toThrow(/role/i);
  });

  it('rejects invalid queue modes', () => {
    expect(() => prepareFreshSquadQueueInput({
      ...input,
      queueMode: 'UNKNOWN' as never,
    })).toThrow(/queue mode/i);
  });

  it('supports the Set-wise queue planner', () => {
    const prepared = prepareFreshSquadQueueInput(input);
    const queue = planFreshSquadSetQueue(prepared);

    expect(queue.map(p => p.playerId))
      .toEqual([retainedId, officialId]);

    expect(queue[0].setCode)
      .toBe('FS-CAPPED-FAST_BOWLER-1');
  });

  it('preserves eligible released players without inventing metadata', () => {
    const released: BoundQueueDatasetPlayer = {
      ...official,
      playerId: releasedId,
      isOfficialAuctionListed: false,
      isEligibleReleasedPlayer: true,
      officialSerial: null,
      officialSetNumber: null,
      officialSetCode: null,
    };

    const prepared = prepareFreshSquadQueueInput({
      ...input,
      datasetPlayers: [official, released],
    });

    expect(prepared[1]).toMatchObject({
      playerId: releasedId,
      officialSerial: null,
      officialSetNumber: null,
      officialSetCode: null,
    });

    // Existing queue policy must fail closed until the
    // released-player ordering contract is resolved.
    expect(() => planFreshSquadSetQueue(prepared))
      .toThrow(/official serial/i);
  });

  it('returns immutable prepared records', () => {
    const result = prepareFreshSquadQueueInput(input);

    expect(Object.isFrozen(result)).toBe(true);
    expect(result.every(Object.isFrozen)).toBe(true);
  });

  it('does not mutate bound snapshot input', () => {
    const original = structuredClone(input);

    prepareFreshSquadQueueInput(input);

    expect(input).toEqual(original);
  });
});
