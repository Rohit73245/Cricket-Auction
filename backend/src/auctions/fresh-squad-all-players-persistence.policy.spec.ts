import { describe, expect, it } from 'vitest';

import {
  buildFreshSquadAllPlayersPersistencePlan as build,
  type FreshSquadAllPlayersCandidate,
} from './fresh-squad-all-players-persistence.policy.js';

const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const C = '00000000-0000-4000-8000-000000000003';

const retained: FreshSquadAllPlayersCandidate = {
  playerId: A,
  role: 'BOWLER',
  classification: 'CAPPED',
  officialRetainedTeamCode: 'MI',
  officialSerial: null,
  basePrice: '20000000.00',
};

const official: FreshSquadAllPlayersCandidate = {
  playerId: B,
  role: 'BATTER',
  classification: 'CAPPED',
  officialRetainedTeamCode: null,
  officialSerial: 1,
  basePrice: '3000000.00',
};

const uncapped: FreshSquadAllPlayersCandidate = {
  ...retained,
  playerId: C,
  classification: 'UNCAPPED',
  basePrice: '5000000.00',
};

describe('Fresh Squad All Players persistence', () => {
  it('places retained players before official players', () => {
    expect(build([official, retained])
      .map(p => p.playerId)).toEqual([A, B]);
  });

  it('places capped retained before uncapped retained', () => {
    expect(build([uncapped, official, retained])
      .map(p => p.playerId)).toEqual([A, C, B]);
  });

  it('assigns contiguous queue positions', () => {
    expect(build([official, retained, uncapped])
      .map(p => p.queueOrder)).toEqual([1, 2, 3]);
  });

  it('preserves verified prices exactly', () => {
    expect(build([official, retained])
      .map(p => p.basePrice))
      .toEqual(['20000000.00', '3000000.00']);
  });

  it('does not invent set assignments', () => {
    for (const row of build([official, retained])) {
      expect(row.setNumber).toBeNull();
      expect(row.setCode).toBeNull();
      expect(row.setAssignmentSource).toBeNull();
    }
  });

  it('initializes unallocated queued players', () => {
    for (const row of build([official, retained])) {
      expect(row.status).toBe('QUEUED');
      expect(row.teamId).toBeNull();
      expect(row.soldPrice).toBeNull();
    }
  });

  it('preserves official serial metadata', () => {
    expect(build([official, retained])
      .map(p => p.officialSerial)).toEqual([null, 1]);
  });

  it('preserves official serial order', () => {
    expect(build([
      { ...official, playerId: C, officialSerial: 2 },
      official,
    ]).map(p => p.playerId)).toEqual([B, C]);
  });

  it('rejects empty inventories', () => {
    expect(() => build([])).toThrow();
  });

  it('rejects invalid player identities', () => {
    expect(() => build([
      { ...official, playerId: 'invalid' },
    ])).toThrow();
  });

  it('rejects duplicate player identities', () => {
    expect(() => build([official, official])).toThrow();
  });

  it('rejects duplicate official serials', () => {
    expect(() => build([
      official,
      { ...official, playerId: C },
    ])).toThrow();
  });

  it('rejects serials outside database integer range', () => {
    expect(() => build([
      { ...official, officialSerial: 2147483648 },
    ])).toThrow();
  });

  it('rejects invalid base prices', () => {
    for (const basePrice of ['0.00', '-1.00', '1.001', 'NaN']) {
      expect(() => build([
        { ...official, basePrice },
      ])).toThrow();
    }
  });

  it('rejects invalid verified roles', () => {
    expect(() => build([
      { ...official, role: 'UNKNOWN' as never },
    ])).toThrow();
  });

  it('fails closed for unresolved official ordering', () => {
    expect(() => build([
      { ...official, officialSerial: null },
    ])).toThrow();
  });

  it('returns immutable records', () => {
    const rows = build([official, retained]);
    expect(Object.isFrozen(rows)).toBe(true);
    expect(rows.every(Object.isFrozen)).toBe(true);
  });

  it('produces deterministic draft ordering', () => {
    expect(build([official, retained, uncapped]))
      .toEqual(build([uncapped, retained, official]));
  });

  it('does not mutate input', () => {
    const input = [official, retained, uncapped];
    const before = structuredClone(input);
    build(input);
    expect(input).toEqual(before);
  });
});
