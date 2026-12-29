import { describe, expect, it, vi } from 'vitest';

import {
  planFreshSquadQueue,
  finalizeFreshSquadQueue,
  type FreshSquadQueueCandidate,
} from './fresh-squad-queue.policy.js';

function retained(
  playerId: string,
  role: FreshSquadQueueCandidate['role'] = 'BATTER',
  classification:
    FreshSquadQueueCandidate['classification'] = 'CAPPED',
): FreshSquadQueueCandidate {
  return {
    playerId,
    role,
    classification,
    officialRetainedTeamCode: 'MI',
    officialSerial: null,
  };
}

function official(
  playerId: string,
  officialSerial: number,
): FreshSquadQueueCandidate {
  return {
    playerId,
    role: 'BATTER',
    classification: 'CAPPED',
    officialRetainedTeamCode: null,
    officialSerial,
  };
}

const ids = (
  players: readonly FreshSquadQueueCandidate[],
) => players.map(p => p.playerId);

describe('Fresh Squad queue policy', () => {
  it('places retained players before official players', () => {
    expect(ids(planFreshSquadQueue([
      official('o', 1),
      retained('r'),
    ]))).toEqual(['r', 'o']);
  });

  it('places capped retained players before uncapped', () => {
    expect(ids(planFreshSquadQueue([
      retained('u', 'BATTER', 'UNCAPPED'),
      retained('c', 'BOWLER'),
    ]))).toEqual(['c', 'u']);
  });

  it('preserves broad retained role groups', () => {
    expect(ids(planFreshSquadQueue([
      retained('bow', 'BOWLER'),
      retained('wk', 'WICKET_KEEPER'),
      retained('ar', 'ALL_ROUNDER'),
      retained('bat', 'BATTER'),
    ]))).toEqual(['bat', 'ar', 'wk', 'bow']);
  });

  it('preserves official serial order', () => {
    expect(ids(planFreshSquadQueue([
      official('c', 30),
      official('a', 1),
      official('b', 12),
    ]))).toEqual(['a', 'b', 'c']);
  });

  it('rejects duplicate player IDs', () => {
    expect(() => planFreshSquadQueue([
      retained('a'),
      official('a', 1),
    ])).toThrow(/duplicate player/i);
  });

  it('rejects duplicate official serials', () => {
    expect(() => planFreshSquadQueue([
      official('a', 1),
      official('b', 1),
    ])).toThrow(/official serial/i);
  });

  it.each([0, -1, 1.5, NaN, Infinity])(
    'rejects invalid official serial %s',
    serial => {
      expect(() => planFreshSquadQueue([
        official('a', serial),
      ])).toThrow(/official serial/i);
    },
  );

  it.each([null, 'ASSOCIATE'] as const)(
    'rejects unsupported retained classification %s',
    classification => {
      expect(() => planFreshSquadQueue([
        retained('a', 'BATTER', classification),
      ])).toThrow(/classification/i);
    },
  );

  it('rejects unsupported retained roles', () => {
    expect(() => planFreshSquadQueue([{
      ...retained('a'),
      role: 'UNKNOWN' as never,
    }])).toThrow(/role/i);
  });

  it('does not mutate input', () => {
    const input = [
      official('o', 1),
      retained('r'),
    ];

    const original = structuredClone(input);

    planFreshSquadQueue(input);

    expect(input).toEqual(original);
  });

  it('produces deterministic draft ordering', () => {
    expect(ids(planFreshSquadQueue([
      retained('b'),
      retained('a'),
    ]))).toEqual(['a', 'b']);
  });

  it('randomizes retained players within their group', () => {
    expect(ids(finalizeFreshSquadQueue([
      retained('a'),
      retained('b'),
      retained('c'),
    ], () => 0))).toEqual(['b', 'c', 'a']);
  });

  it('does not shuffle official players', () => {
    const random = vi.fn(() => 0);

    expect(ids(finalizeFreshSquadQueue([
      official('b', 2),
      official('a', 1),
    ], random))).toEqual(['a', 'b']);

    expect(random).not.toHaveBeenCalled();
  });

  it('does not shuffle across retained groups', () => {
    expect(ids(finalizeFreshSquadQueue([
      retained('a', 'BATTER'),
      retained('b', 'BATTER'),
      retained('c', 'BOWLER'),
      retained('d', 'BOWLER'),
      retained('u', 'BATTER', 'UNCAPPED'),
      official('o', 1),
    ], () => 0))).toEqual([
      'b', 'a', 'd', 'c', 'u', 'o',
    ]);
  });

  it('rejects invalid random indexes', () => {
    expect(() => finalizeFreshSquadQueue([
      retained('a'),
      retained('b'),
    ], max => max)).toThrow(/random queue index/i);
  });

  it('preserves all records during finalization', () => {
    const input = [
      retained('a'),
      retained('b'),
      official('o', 1),
    ];

    const original = structuredClone(input);
    const result = finalizeFreshSquadQueue(input, () => 0);

    expect(result).toHaveLength(input.length);
    expect(result).toEqual(expect.arrayContaining(input));
    expect(input).toEqual(original);
  });

  it('supports an empty queue', () => {
    expect(planFreshSquadQueue([])).toEqual([]);
    expect(finalizeFreshSquadQueue([])).toEqual([]);
  });
});
