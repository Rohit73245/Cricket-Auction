import { describe, expect, it, vi } from 'vitest';

import {
  buildCustomAuctionQueuePlan,
  finalizeAuctionQueue,
} from './auction-queue.js';

const inventory = [
  { playerId: 'p1', queueOrder: 1 },
  { playerId: 'p2', queueOrder: 2 },
  { playerId: 'p3', queueOrder: 3 },
  { playerId: 'p4', queueOrder: 4 },
];

const groups = [
  { setName: 'Batters', playerIds: ['p1', 'p3'] },
  { setName: 'Bowlers', playerIds: ['p2', 'p4'] },
];

describe('Shared custom auction queue', () => {
  it('preserves provisional All Players ordering', () => {
    const random = vi.fn(() => 0);

    const result = buildCustomAuctionQueuePlan(
      'ALL_PLAYERS',
      [...inventory].reverse(),
      undefined,
      random,
    );

    expect(result.map(p => p.playerId)).toEqual([
      'p1', 'p2', 'p3', 'p4',
    ]);

    expect(result.every(p =>
      p.setNumber === null &&
      p.setCode === null &&
      p.setAssignmentSource === null
    )).toBe(true);

    expect(random).not.toHaveBeenCalled();
  });

  it('accepts an empty group list for All Players', () => {
    expect(buildCustomAuctionQueuePlan(
      'ALL_PLAYERS', inventory, [],
    )).toHaveLength(4);
  });

  it('rejects sets in All Players mode', () => {
    expect(() => buildCustomAuctionQueuePlan(
      'ALL_PLAYERS', inventory, groups,
    )).toThrow();
  });

  it('preserves host-defined set order', () => {
    const result = buildCustomAuctionQueuePlan(
      'SET_WISE', inventory, groups, n => n - 1,
    );

    expect(result.map(p => p.setNumber)).toEqual([
      1, 1, 2, 2,
    ]);

    expect(result.map(p => p.setCode)).toEqual([
      'Batters', 'Batters', 'Bowlers', 'Bowlers',
    ]);

    expect(result.map(p => p.queueOrder)).toEqual([
      1, 2, 3, 4,
    ]);
  });

  it('securely randomizes players only within their own sets', () => {
    const random = vi.fn(() => 0);

    const result = buildCustomAuctionQueuePlan(
      'SET_WISE', inventory, groups, random,
    );

    expect(result.map(p => p.playerId)).toEqual([
      'p3', 'p1', 'p4', 'p2',
    ]);

    expect(random.mock.calls).toHaveLength(2);

    expect(result.every(p =>
      p.setAssignmentSource === 'CUSTOM_HOST'
    )).toBe(true);
  });

  it('uses the production randomizer by default', () => {
    const result = buildCustomAuctionQueuePlan(
      'SET_WISE', inventory, groups,
    );

    expect(result.slice(0, 2).map(p => p.playerId).sort())
      .toEqual(['p1', 'p3']);

    expect(result.slice(2).map(p => p.playerId).sort())
      .toEqual(['p2', 'p4']);
  });

  it('supports a single host-defined set', () => {
    const result = buildCustomAuctionQueuePlan(
      'SET_WISE',
      inventory,
      [{
        setName: 'Main Set',
        playerIds: inventory.map(p => p.playerId),
      }],
    );

    expect(result).toHaveLength(4);

    expect(result.every(p => p.setNumber === 1))
      .toBe(true);
  });

  it('supports single-player sets without randomization', () => {
    const random = vi.fn(() => 0);

    const result = buildCustomAuctionQueuePlan(
      'SET_WISE',
      inventory,
      inventory.map((p, index) => ({
        setName: `Set ${index + 1}`,
        playerIds: [p.playerId],
      })),
      random,
    );

    expect(result).toHaveLength(4);
    expect(random).not.toHaveBeenCalled();
  });

  it('rejects duplicate players across sets', () => {
    expect(() => buildCustomAuctionQueuePlan(
      'SET_WISE',
      inventory,
      [
        groups[0],
        { setName: 'Bowlers', playerIds: ['p1', 'p2', 'p4'] },
      ],
    )).toThrow();
  });

  it('rejects unknown or ineligible players', () => {
    expect(() => buildCustomAuctionQueuePlan(
      'SET_WISE',
      inventory,
      [
        groups[0],
        {
          setName: 'Bowlers',
          playerIds: ['p2', 'p4', 'unknown-player'],
        },
      ],
    )).toThrow();
  });

  it('rejects unassigned players', () => {
    expect(() => buildCustomAuctionQueuePlan(
      'SET_WISE', inventory, [groups[0]],
    )).toThrow();
  });

  it('rejects empty sets', () => {
    expect(() => buildCustomAuctionQueuePlan(
      'SET_WISE',
      inventory,
      [...groups, { setName: 'Empty', playerIds: [] }],
    )).toThrow();
  });

  it('rejects an empty set list', () => {
    expect(() => buildCustomAuctionQueuePlan(
      'SET_WISE', inventory, [],
    )).toThrow();
  });

  it('rejects duplicate names ignoring case and whitespace', () => {
    expect(() => buildCustomAuctionQueuePlan(
      'SET_WISE',
      inventory,
      [
        groups[0],
        { setName: ' batters ', playerIds: ['p2', 'p4'] },
      ],
    )).toThrow();
  });

  it('rejects an empty player inventory', () => {
    expect(() => buildCustomAuctionQueuePlan(
      'ALL_PLAYERS', [],
    )).toThrow();
  });

  it('rejects invalid provisional positions', () => {
    expect(() => buildCustomAuctionQueuePlan(
      'ALL_PLAYERS',
      [{ playerId: 'p1', queueOrder: 2 }],
    )).toThrow();
  });

  it('rejects duplicate inventory identities', () => {
    expect(() => buildCustomAuctionQueuePlan(
      'ALL_PLAYERS',
      [
        { playerId: 'p1', queueOrder: 1 },
        { playerId: 'p1', queueOrder: 2 },
      ],
    )).toThrow();
  });

  it('does not consume randomness for an invalid grouping', () => {
    const random = vi.fn(() => 0);

    expect(() => buildCustomAuctionQueuePlan(
      'SET_WISE', inventory, [groups[0]], random,
    )).toThrow();

    expect(random).not.toHaveBeenCalled();
  });

  it('does not modify official serial ordering', () => {
    const random = vi.fn(() => 0);

    const result = finalizeAuctionQueue([
      {
        playerId: 'official-2',
        setNumber: 1,
        officialSerial: 2,
        setAssignmentSource: 'OFFICIAL',
      },
      {
        playerId: 'official-1',
        setNumber: 1,
        officialSerial: 1,
        setAssignmentSource: 'OFFICIAL',
      },
    ], random);

    expect(result.map(p => p.playerId)).toEqual([
      'official-1', 'official-2',
    ]);

    expect(random).not.toHaveBeenCalled();
  });

  it('preserves existing mock-retained randomization', () => {
    const result = finalizeAuctionQueue([
      {
        playerId: 'retained-1',
        setNumber: 1,
        setAssignmentSource: 'MOCK_RETAINED',
      },
      {
        playerId: 'retained-2',
        setNumber: 1,
        setAssignmentSource: 'MOCK_RETAINED',
      },
      {
        playerId: 'official',
        setNumber: 1,
        officialSerial: 1,
        setAssignmentSource: 'OFFICIAL',
      },
    ], () => 0);

    expect(result.map(p => p.playerId)).toEqual([
      'retained-2', 'retained-1', 'official',
    ]);
  });
});
