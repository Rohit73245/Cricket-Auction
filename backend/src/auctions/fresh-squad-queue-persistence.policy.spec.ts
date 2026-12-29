import { describe, expect, it } from 'vitest';

import {
  buildFreshSquadQueuePersistencePlan as build,
  type FreshSquadPersistencePlayer,
} from './fresh-squad-queue-persistence.policy.js';

import type {
  FreshSquadSetQueueEntry,
} from './fresh-squad-set-queue.policy.js';

const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';

const retained: FreshSquadPersistencePlayer = {
  playerId: A,
  basePrice: '20000000.00',
  officialRetainedTeamCode: 'MI',
  officialSerial: null,
  officialSetNumber: null,
  officialSetCode: null,
};

const official: FreshSquadPersistencePlayer = {
  playerId: B,
  basePrice: '3000000.00',
  officialRetainedTeamCode: null,
  officialSerial: 1,
  officialSetNumber: 1,
  officialSetCode: 'BA1',
};

const generatedEntry: FreshSquadSetQueueEntry = {
  playerId: A,
  queueOrder: 1,
  operationalSetNumber: 1,
  setCode: 'FS-CAPPED-BATTER-1',
  assignmentSource: 'GENERATED',
  officialSerial: null,
  officialSetNumber: null,
  officialSetCode: null,
};

const officialEntry: FreshSquadSetQueueEntry = {
  playerId: B,
  queueOrder: 2,
  operationalSetNumber: 2,
  setCode: 'BA1',
  assignmentSource: 'OFFICIAL',
  officialSerial: 1,
  officialSetNumber: 1,
  officialSetCode: 'BA1',
};

const players = [retained, official];
const queue = [generatedEntry, officialEntry];

describe('Fresh Squad queue persistence', () => {
  it('maps generated retained assignments', () => {
    expect(build(players, queue)[0].setAssignmentSource)
      .toBe('MOCK_RETAINED');
  });

  it('maps shifted official numbering', () => {
    expect(build(players, queue)[1].setAssignmentSource)
      .toBe('MOCK_ADJUSTMENT');
  });

  it('preserves unchanged official assignment', () => {
    expect(build([official], [{
      ...officialEntry,
      queueOrder: 1,
      operationalSetNumber: 1,
    }])[0].setAssignmentSource).toBe('OFFICIAL');
  });

  it('preserves exact verified base prices', () => {
    expect(build(players, queue).map(row => row.basePrice))
      .toEqual(['20000000.00', '3000000.00']);
  });

  it('initializes unallocated queued players', () => {
    for (const row of build(players, queue)) {
      expect(row.status).toBe('QUEUED');
      expect(row.teamId).toBeNull();
      expect(row.soldPrice).toBeNull();
    }
  });

  it('preserves official serial', () => {
    expect(build(players, queue)[1].officialSerial).toBe(1);
  });

  it('rejects empty inventory', () => {
    expect(() => build([], [])).toThrow();
  });

  it('rejects incomplete queue', () => {
    expect(() => build(players, [generatedEntry])).toThrow();
  });

  it('rejects duplicate inventory players', () => {
    expect(() => build([retained, retained], queue)).toThrow();
  });

  it('rejects duplicate queue players', () => {
    expect(() => build(players, [
      generatedEntry,
      { ...generatedEntry, queueOrder: 2 },
    ])).toThrow();
  });

  it('rejects unknown players', () => {
    expect(() => build(players, [
      { ...generatedEntry, playerId: 'unknown' },
      officialEntry,
    ])).toThrow();
  });

  it('rejects invalid prices', () => {
    for (const basePrice of ['0.00', '-1.00', '1.001', 'NaN']) {
      expect(() => build([
        { ...retained, basePrice },
        official,
      ], queue)).toThrow();
    }
  });

  it('rejects noncontiguous queue positions', () => {
    expect(() => build(players, [
      generatedEntry,
      { ...officialEntry, queueOrder: 3 },
    ])).toThrow();
  });

  it('rejects noncontiguous operational sets', () => {
    expect(() => build(players, [
      generatedEntry,
      { ...officialEntry, operationalSetNumber: 3 },
    ])).toThrow();
  });

  it('rejects altered official metadata', () => {
    expect(() => build(players, [
      generatedEntry,
      { ...officialEntry, officialSerial: 2 },
    ])).toThrow();
  });

  it('rejects altered official set codes', () => {
    expect(() => build(players, [
      generatedEntry,
      { ...officialEntry, setCode: 'BA2' },
    ])).toThrow();
  });

  it('rejects retained players assigned as official', () => {
    expect(() => build(players, [
      { ...generatedEntry, assignmentSource: 'OFFICIAL' },
      officialEntry,
    ])).toThrow();
  });

  it('rejects generated assignments after official players', () => {
    expect(() => build(players, [
      {
        ...officialEntry,
        queueOrder: 1,
        operationalSetNumber: 1,
      },
      {
        ...generatedEntry,
        queueOrder: 2,
        operationalSetNumber: 2,
      },
    ])).toThrow();
  });

  it('returns immutable rows', () => {
    const result = build(players, queue);
    expect(Object.isFrozen(result)).toBe(true);
    expect(result.every(Object.isFrozen)).toBe(true);
  });

  it('does not mutate input', () => {
    const before = JSON.stringify({ players, queue });
    build(players, queue);
    expect(JSON.stringify({ players, queue })).toBe(before);
  });
});
