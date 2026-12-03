import { describe, it, expect } from 'vitest';
import { orderAuctionQueue } from './auction-queue.js';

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

  it('places official players before retained players', () => {
    const result = orderAuctionQueue([
      player('retained', 1),
      player('official', 1, 5),
    ]);

    expect(result.map(p => p.playerId))
      .toEqual(['official', 'retained']);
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
