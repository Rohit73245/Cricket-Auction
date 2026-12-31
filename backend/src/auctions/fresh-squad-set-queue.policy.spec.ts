import { describe, expect, it, vi } from 'vitest';

import {
  planFreshSquadSetQueue,
  finalizeFreshSquadSetQueue,
} from './fresh-squad-set-queue.policy.js';

import {
  type FreshSquadSetCandidate,
} from './fresh-squad-set.policy.js';

function retained(
  playerId: string,
): FreshSquadSetCandidate {
  return {
    playerId,
    role: 'BATTER',
    classification: 'CAPPED',
    officialRetainedTeamCode: 'MI',
    officialSerial: null,
    officialSetNumber: null,
    officialSetCode: null,
  };
}

function official(
  playerId: string,
  serial: number,
  setNumber = 1,
  setCode = 'BA1',
): FreshSquadSetCandidate {
  return {
    playerId,
    role: 'BATTER',
    classification: 'CAPPED',
    officialRetainedTeamCode: null,
    officialSerial: serial,
    officialSetNumber: setNumber,
    officialSetCode: setCode,
  };
}

describe('Fresh Squad Set-wise queue', () => {
  it('supports empty input', () => {
    expect(planFreshSquadSetQueue([])).toEqual([]);
  });

  it('assigns every player exactly once', () => {
    const input = [
      retained('r1'),
      retained('r2'),
      official('o1', 1),
    ];

    const result = planFreshSquadSetQueue(input);

    expect(result).toHaveLength(3);
    expect(new Set(result.map(p => p.playerId)).size)
      .toBe(3);
  });

  it('creates contiguous queue positions', () => {
    const result = planFreshSquadSetQueue([
      retained('r1'),
      retained('r2'),
      official('o1', 1),
    ]);

    expect(result.map(p => p.queueOrder))
      .toEqual([1, 2, 3]);
  });

  it('places generated sets before official sets', () => {
    const result = planFreshSquadSetQueue([
      official('o1', 1),
      retained('r1'),
    ]);

    expect(result.map(p => p.assignmentSource))
      .toEqual(['GENERATED', 'OFFICIAL']);
  });

  it('preserves official metadata', () => {
    const result = planFreshSquadSetQueue([
      retained('r1'),
      official('o1', 12, 7, 'BA7'),
    ]);

    expect(result[1]).toMatchObject({
      officialSerial: 12,
      officialSetNumber: 7,
      officialSetCode: 'BA7',
      operationalSetNumber: 2,
    });
  });

  it('preserves official serial order', () => {
    const result = planFreshSquadSetQueue([
      official('o3', 30, 2, 'BA2'),
      official('o1', 1),
      official('o2', 10),
    ]);

    expect(result.map(p => p.playerId))
      .toEqual(['o1', 'o2', 'o3']);
  });

  it('accepts appended official players in earlier sets', () => {
    const players = [
      {
        playerId: 'ordering-1',
        role: 'BATTER' as const,
        classification: 'UNCAPPED' as const,
        officialRetainedTeamCode: null,
        officialSerial: 1,
        officialSetNumber: 2,
        officialSetCode: 'BA2',
      },
      {
        playerId: 'ordering-2',
        role: 'BATTER' as const,
        classification: 'UNCAPPED' as const,
        officialRetainedTeamCode: null,
        officialSerial: 2,
        officialSetNumber: 1,
        officialSetCode: 'BA1',
      },
    ];

    const queue = planFreshSquadSetQueue(players);

    expect(queue.map(row => row.officialSerial))
      .toEqual([2, 1]);

    expect(queue.map(row => row.officialSetNumber))
      .toEqual([1, 2]);
  });

  it('rejects conflicting official set codes', () => {
    expect(() => planFreshSquadSetQueue([
      official('o1', 1, 1, 'BA1'),
      official('o2', 2, 2, 'BA1'),
    ])).toThrow(/conflicting official set code/i);
  });

  it('rejects conflicting official set numbers', () => {
    expect(() => planFreshSquadSetQueue([
      official('o1', 1, 1, 'BA1'),
      official('o2', 2, 1, 'BA2'),
    ])).toThrow(/conflicting official set number/i);
  });

  it('rejects generated and official code collisions', () => {
    expect(() => planFreshSquadSetQueue([
      retained('r1'),
      official('o1', 1, 1, 'FS-CAPPED-BATTER-1'),
    ])).toThrow(/code collision/i);
  });

  it('keeps generated set membership during shuffling', () => {
    const input = Array.from(
      { length: 25 },
      (_, i) => retained(`r-${i}`),
    );

    const draft = planFreshSquadSetQueue(input);
    const final = finalizeFreshSquadSetQueue(
      input, () => 0,
    );

    for (const player of draft) {
      expect(final.find(
        p => p.playerId === player.playerId,
      )?.operationalSetNumber)
        .toBe(player.operationalSetNumber);
    }

    expect(final.map(p => p.playerId))
      .not.toEqual(draft.map(p => p.playerId));
  });

  it('keeps operational set numbers nondecreasing', () => {
    const input = [
      ...Array.from(
        { length: 25 },
        (_, i) => retained(`r-${i}`),
      ),
      official('o1', 1),
      official('o2', 2, 2, 'BA2'),
    ];

    const result = finalizeFreshSquadSetQueue(
      input, () => 0,
    );

    const numbers = result.map(
      p => p.operationalSetNumber,
    );

    expect(numbers).toEqual(
      [...numbers].sort((a, b) => a - b),
    );
  });

  it('does not randomize official players', () => {
    const random = vi.fn(() => 0);

    finalizeFreshSquadSetQueue([
      official('o1', 1),
      official('o2', 2),
    ], random);

    expect(random).not.toHaveBeenCalled();
  });

  it('rejects invalid random indexes', () => {
    expect(() => finalizeFreshSquadSetQueue([
      retained('r1'),
      retained('r2'),
    ], max => max)).toThrow(/random queue index/i);
  });

  it('does not mutate input', () => {
    const input = [
      retained('r1'),
      retained('r2'),
      official('o1', 1),
    ];

    const original = structuredClone(input);

    finalizeFreshSquadSetQueue(input, () => 0);

    expect(input).toEqual(original);
  });

  it('rejects duplicate players', () => {
    expect(() => planFreshSquadSetQueue([
      retained('r1'),
      official('r1', 1),
    ])).toThrow(/duplicate player/i);
  });

  it('rejects unresolved bowling evidence', () => {
    expect(() => planFreshSquadSetQueue([{
      ...retained('r1'),
      role: 'BOWLER',
    }])).toThrow(/verified bowling category/i);
  });

  it('produces deterministic draft assignments', () => {
    const input = [
      retained('r2'),
      official('o1', 1),
      retained('r1'),
    ];

    expect(planFreshSquadSetQueue(input))
      .toEqual(planFreshSquadSetQueue(
        [...input].reverse(),
      ));
  });

  it('returns immutable queue entries', () => {
    const result = planFreshSquadSetQueue([
      retained('r1'),
    ]);

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result[0])).toBe(true);
  });
});
