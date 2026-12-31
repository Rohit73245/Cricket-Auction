import { describe, expect, it } from 'vitest';

import {
  planFreshSquadSetQueue,
  finalizeFreshSquadSetQueue,
} from './fresh-squad-set-queue.policy.js';

import {
  buildFreshSquadQueuePersistencePlan,
} from './fresh-squad-queue-persistence.policy.js';

function player(serial: number, set: number, code: string) {
  return {
    playerId: `00000000-0000-4000-8000-${String(serial).padStart(12, '0')}`,
    basePrice: '3000000.00',
    role: 'BATTER' as const,
    classification: 'UNCAPPED' as const,
    officialRetainedTeamCode: null,
    officialSerial: serial,
    officialSetNumber: set,
    officialSetCode: code,
  };
}

describe('official source set ordering regression', () => {
  const players = [
    player(1, 1, 'BA1'),
    player(2, 2, 'BA2'),
    player(3, 3, 'BA3'),
    player(4, 1, 'BA1'),
    player(5, 2, 'BA2'),
  ];

  it('groups appended players without losing serials', () => {
    const queue = planFreshSquadSetQueue(players);

    expect(queue.map(row => row.officialSerial))
      .toEqual([1, 4, 2, 5, 3]);

    expect(queue.map(row => row.operationalSetNumber))
      .toEqual([1, 1, 2, 2, 3]);

    expect(new Set(queue.map(row => row.playerId)).size)
      .toBe(players.length);
  });

  it('persists grouped queues', () => {
    const queue = planFreshSquadSetQueue(players);

    const rows = buildFreshSquadQueuePersistencePlan(
      players, queue,
    );

    expect(rows.map(row => row.officialSerial))
      .toEqual([1, 4, 2, 5, 3]);

    expect(rows.every(row => row.basePrice === '3000000.00'))
      .toBe(true);
  });

  it('rejects backward serials inside a set', () => {
    const queue = [...planFreshSquadSetQueue(players)];

    [queue[0], queue[1]] = [queue[1], queue[0]];

    const invalid = queue.map((row, index) => ({
      ...row,
      queueOrder: index + 1,
    }));

    expect(() =>
      buildFreshSquadQueuePersistencePlan(players, invalid),
    ).toThrow();
  });

  it('rejects duplicate official serials across sets', () => {
    const duplicate = {
      ...player(6, 3, 'BA3'),
      officialSerial: 1,
    };

    expect(() =>
      planFreshSquadSetQueue([...players, duplicate]),
    ).toThrow(/duplicate official serial/i);
  });

  it('rejects unresolved official set conflicts', () => {
    expect(() =>
      planFreshSquadSetQueue([
        ...players,
        player(6, 2, 'BA1'),
      ]),
    ).toThrow(/conflicting official set/i);
  });

  it('preserves official order during finalization', () => {
    expect(
      finalizeFreshSquadSetQueue(players, () => 0),
    ).toEqual(planFreshSquadSetQueue(players));
  });
});
