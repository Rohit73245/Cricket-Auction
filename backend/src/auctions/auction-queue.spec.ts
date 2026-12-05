import { describe, it, expect } from 'vitest';
import { orderAuctionQueue, finalizeAuctionQueue } from './auction-queue.js';

describe('Auction queue ordering', () => {
  const player = (
    playerId: string,
    setNumber: number | null = null,
    officialSerial: number | null = null,
    name = playerId,
  ) => ({
    playerId,
    setNumber,
    officialSerial,
    player: { name },
  });

  it('orders players by operational set number', () => {
    const result = orderAuctionQueue([
      player('c', 3),
      player('a', 1),
      player('b', 2),
    ]);

    expect(result.map(p => p.playerId)).toEqual(['a', 'b', 'c']);
  });

  it('preserves official serial order within a set', () => {
    const result = orderAuctionQueue([
      player('b', 1, 2),
      player('a', 1, 1),
    ]);

    expect(result.map(p => p.playerId)).toEqual(['a', 'b']);
  });

  it('places retained players before official players', () => {
    const result = orderAuctionQueue([
      { ...player('retained', 1), setAssignmentSource: 'MOCK_RETAINED' },
      player('official', 1, 5),
    ]);

    expect(result.map(p => p.playerId))
      .toEqual(['retained', 'official']);
  });

  it('orders retained players alphabetically', () => {
    const result = orderAuctionQueue([
      player('b', 1, null, 'Virat Kohli'),
      player('a', 1, null, 'Rohit Sharma'),
    ]);

    expect(result.map(p => p.playerId)).toEqual(['a', 'b']);
  });

  it('uses operational set order for adjusted players', () => {
    const result = orderAuctionQueue([
      player('next', 31, 250),
      player('easwaran', 30, 360),
    ]);

    expect(result.map(p => p.playerId))
      .toEqual(['easwaran', 'next']);
  });

  it('supports non-consecutive selected sets', () => {
    const result = orderAuctionQueue([
      player('b', 42),
      player('a', 5),
    ]);

    expect(result.map(p => p.playerId)).toEqual(['a', 'b']);
  });

  it('preserves selection order without set metadata', () => {
    const input = [player('c'), player('a'), player('b')];

    expect(orderAuctionQueue(input)).toEqual(input);
  });

  it('places unassigned players last in original order', () => {
    const result = orderAuctionQueue([
      player('c'),
      player('b', 2),
      player('d'),
      player('a', 1),
    ]);

    expect(result.map(p => p.playerId))
      .toEqual(['a', 'b', 'c', 'd']);
  });

  it('uses player ID to resolve equal names', () => {
    const result = orderAuctionQueue([
      player('b', 1, null, 'Same Name'),
      player('a', 1, null, 'Same Name'),
    ]);

    expect(result.map(p => p.playerId)).toEqual(['a', 'b']);
  });

  it('does not modify the original input array', () => {
    const input = [player('b', 2), player('a', 1)];

    orderAuctionQueue(input);

    expect(input.map(p => p.playerId)).toEqual(['b', 'a']);
  });
});

describe('Finalized auction queue', () => {
  const retained = (playerId: string, setNumber: number) => ({
    playerId,
    setNumber,
    officialSerial: null,
    setAssignmentSource: 'MOCK_RETAINED',
  });

  const official = (
    playerId: string,
    setNumber: number,
    officialSerial: number,
  ) => ({
    playerId,
    setNumber,
    officialSerial,
    setAssignmentSource: 'OFFICIAL',
  });

  it('randomizes retained players within their set', () => {
    const result = finalizeAuctionQueue([
      retained('a', 1),
      retained('b', 1),
      retained('c', 1),
    ], () => 0);

    expect(result.map(p => p.playerId))
      .toEqual(['b', 'c', 'a']);
  });

  it('keeps retained players before official players', () => {
    const result = finalizeAuctionQueue([
      official('o1', 1, 1),
      retained('r1', 1),
      retained('r2', 1),
    ], () => 0);

    expect(result.map(p => p.playerId))
      .toEqual(['r2', 'r1', 'o1']);
  });

  it('preserves official serial order', () => {
    const result = finalizeAuctionQueue([
      official('o3', 1, 3),
      official('o1', 1, 1),
      official('o2', 1, 2),
    ], () => {
      throw new Error('Official players must not be shuffled');
    });

    expect(result.map(p => p.playerId))
      .toEqual(['o1', 'o2', 'o3']);
  });

  it('randomizes each set independently', () => {
    const result = finalizeAuctionQueue([
      retained('b1', 2),
      retained('a1', 1),
      retained('b2', 2),
      retained('a2', 1),
      official('o2', 2, 5),
      official('o1', 1, 1),
    ], () => 0);

    expect(result.map(p => p.playerId))
      .toEqual(['a2', 'a1', 'o1', 'b2', 'b1', 'o2']);
  });

  it('preserves queues without set metadata', () => {
    const input = [
      { playerId: 'c' },
      { playerId: 'a' },
      { playerId: 'b' },
    ];

    expect(finalizeAuctionQueue(input)).toEqual(input);
  });

  it('does not mutate or lose player records', () => {
    const input = [
      retained('a', 1),
      retained('b', 1),
      retained('c', 1),
    ];

    const original = structuredClone(input);
    const result = finalizeAuctionQueue(input, () => 0);

    expect(input).toEqual(original);
    expect(result).toHaveLength(input.length);
    expect(result).toEqual(expect.arrayContaining(input));
  });

  it('does not shuffle a single retained player', () => {
    const input = [retained('a', 1)];

    expect(finalizeAuctionQueue(input, () => {
      throw new Error('Unnecessary shuffle');
    })).toEqual(input);
  });
});
