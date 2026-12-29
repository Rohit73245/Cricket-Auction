import { describe, expect, it } from 'vitest';

import {
  planFreshSquadSets,
  type FreshSquadSetCandidate,
} from './fresh-squad-set.policy.js';

function retained(
  playerId: string,
  role: FreshSquadSetCandidate['role'] = 'BATTER',
  classification:
    FreshSquadSetCandidate['classification'] = 'CAPPED',
): FreshSquadSetCandidate {
  return {
    playerId,
    role,
    classification,
    officialRetainedTeamCode: 'MI',
    officialSerial: null,
    officialSetNumber: null,
    officialSetCode: null,
  };
}

function official(
  playerId: string,
  serial: number,
): FreshSquadSetCandidate {
  return {
    playerId,
    role: 'BATTER',
    classification: 'CAPPED',
    officialRetainedTeamCode: null,
    officialSerial: serial,
    officialSetNumber: 1,
    officialSetCode: 'BA1',
  };
}

describe('Fresh Squad generated set policy', () => {
  it('supports empty input', () => {
    expect(planFreshSquadSets([])).toEqual({
      generatedSets: [],
      officialPlayers: [],
    });
  });

  it('separates retained and official players', () => {
    const result = planFreshSquadSets([
      retained('r'),
      official('o', 1),
    ]);

    expect(result.generatedSets[0].playerIds)
      .toEqual(['r']);

    expect(result.officialPlayers.map(p => p.playerId))
      .toEqual(['o']);
  });

  it('limits generated sets to ten players', () => {
    const result = planFreshSquadSets(
      Array.from({ length: 25 }, (_, i) =>
        retained(`p-${i}`),
      ),
    );

    expect(result.generatedSets.map(s => s.playerIds.length))
      .toEqual([10, 10, 5]);
  });

  it('separates capped and uncapped sets', () => {
    const result = planFreshSquadSets([
      retained('u', 'BATTER', 'UNCAPPED'),
      retained('c'),
    ]);

    expect(result.generatedSets.map(s => s.classification))
      .toEqual(['CAPPED', 'UNCAPPED']);
  });

  it('supports all five generated categories', () => {
    const result = planFreshSquadSets([
      retained('bat'),
      retained('ar', 'ALL_ROUNDER'),
      retained('wk', 'WICKET_KEEPER'),
      {
        ...retained('pace', 'BOWLER'),
        verifiedBowlingCategory: 'PACE',
      },
      {
        ...retained('spin', 'BOWLER'),
        verifiedBowlingCategory: 'SPIN',
      },
    ]);

    expect(result.generatedSets.map(s => s.category))
      .toEqual([
        'BATTER',
        'ALL_ROUNDER',
        'WICKET_KEEPER',
        'FAST_BOWLER',
        'SPIN_BOWLER',
      ]);
  });

  it('rejects ambiguous bowling classifications', () => {
    expect(() => planFreshSquadSets([
      retained('b', 'BOWLER'),
    ])).toThrow(/verified bowling category/i);
  });

  it('rejects invalid bowling classifications', () => {
    expect(() => planFreshSquadSets([{
      ...retained('b', 'BOWLER'),
      verifiedBowlingCategory: 'UNKNOWN' as never,
    }])).toThrow(/verified bowling category/i);
  });

  it('preserves official metadata and serial order', () => {
    const first = official('a', 1);
    const second = {
      ...official('b', 20),
      officialSetNumber: 2,
      officialSetCode: 'AL1',
    };

    expect(planFreshSquadSets([
      second, first,
    ]).officialPlayers).toEqual([first, second]);
  });

  it('does not impose generated capacity on official sets', () => {
    const input = Array.from(
      { length: 15 },
      (_, i) => official(`o-${i}`, i + 1),
    );

    expect(planFreshSquadSets(input).officialPlayers)
      .toHaveLength(15);
  });

  it('rejects duplicate player IDs', () => {
    expect(() => planFreshSquadSets([
      retained('a'),
      official('a', 1),
    ])).toThrow(/duplicate player/i);
  });

  it('rejects duplicate official serials', () => {
    expect(() => planFreshSquadSets([
      official('a', 1),
      official('b', 1),
    ])).toThrow(/official serial/i);
  });

  it('rejects missing official set metadata', () => {
    expect(() => planFreshSquadSets([{
      ...official('a', 1),
      officialSetCode: null,
    }])).toThrow(/official set metadata/i);
  });

  it('rejects invalid retained classifications', () => {
    expect(() => planFreshSquadSets([
      retained('a', 'BATTER', 'ASSOCIATE'),
    ])).toThrow(/classification/i);
  });

  it('produces deterministic set assignments', () => {
    const input = [
      retained('c'),
      retained('a'),
      retained('b'),
    ];

    expect(planFreshSquadSets(input))
      .toEqual(planFreshSquadSets([...input].reverse()));
  });

  it('does not mutate original records', () => {
    const input = [
      retained('r'),
      official('o', 1),
    ];

    const original = structuredClone(input);

    planFreshSquadSets(input);

    expect(input).toEqual(original);
  });

  it('assigns each retained player exactly once', () => {
    const input = Array.from(
      { length: 31 },
      (_, i) => retained(`p-${i}`),
    );

    const ids = planFreshSquadSets(input)
      .generatedSets.flatMap(s => s.playerIds);

    expect(ids).toHaveLength(31);
    expect(new Set(ids).size).toBe(31);
  });

  it('creates unique generated set codes', () => {
    const input = Array.from(
      { length: 25 },
      (_, i) => retained(`p-${i}`),
    );

    const sets = planFreshSquadSets(input).generatedSets;

    expect(new Set(sets.map(s => s.code)).size)
      .toBe(sets.length);
  });
});
