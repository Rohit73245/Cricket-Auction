import { describe, it, expect } from 'vitest';
import { AuctionResult, mergeAuctionResults } from './auction-results';

describe('Auction results', () => {
  function result(
    id: string,
    status: AuctionResult['status'] = 'SOLD',
    completedAt: string | null = '2026-12-03T10:00:00Z',
    queueOrder = 1,
  ): AuctionResult {
    return {
      id,
      status,
      completedAt,
      queueOrder,
      basePrice: 20000000,
      soldPrice: status === 'SOLD' ? 22000000 : null,
      player: {
        id,
        name: `Player ${id}`,
        role: 'BATTER',
        nationality: 'India',
        basePrice: 20000000,
      },
      team: null,
    };
  }

  it('includes SOLD and UNSOLD players', () => {
    expect(mergeAuctionResults([], [
      result('1', 'SOLD'),
      result('2', 'UNSOLD'),
    ])).toHaveLength(2);
  });

  it('excludes QUEUED and LIVE players', () => {
    expect(mergeAuctionResults([], [
      result('1', 'QUEUED'),
      result('2', 'LIVE'),
    ])).toEqual([]);
  });

  it('sorts newest completion first', () => {
    const a = result('1', 'SOLD', '2026-12-03T10:00:00Z');
    const b = result('2', 'UNSOLD', '2026-12-03T10:01:00Z');

    expect(mergeAuctionResults([], [a, b])).toEqual([b, a]);
  });

  it('uses queue order when timestamps match', () => {
    const a = result('1', 'SOLD', undefined, 1);
    const b = result('2', 'UNSOLD', undefined, 2);

    expect(mergeAuctionResults([], [a, b])).toEqual([b, a]);
  });

  it('prevents duplicate results', () => {
    const a = result('1');

    expect(mergeAuctionResults([a], [a])).toEqual([a]);
  });

  it('preserves newer results against older snapshots', () => {
    const newer = result('1', 'SOLD', '2026-12-03T10:01:00Z');
    const older = result('1', 'SOLD', '2026-12-03T10:00:00Z');

    expect(mergeAuctionResults([newer], [older])).toEqual([newer]);
  });

  it('preserves completed results against stale LIVE records', () => {
    const completed = result('1');
    const stale = result('1', 'LIVE', null);

    expect(mergeAuctionResults([completed], [stale]))
      .toEqual([completed]);
  });

  it('preserves results missing from an older snapshot', () => {
    const a = result('1');
    const b = result('2');

    expect(mergeAuctionResults([a, b], [a])).toHaveLength(2);
  });

  it('places missing or invalid timestamps last', () => {
    const valid = result('1');
    const missing = result('2', 'UNSOLD', null);
    const invalid = result('3', 'UNSOLD', 'invalid');

    expect(mergeAuctionResults([], [missing, invalid, valid])[0])
      .toEqual(valid);
  });

  it('retains all results for View All', () => {
    const players = Array.from({ length: 8 }, (_, i) =>
      result(String(i), 'SOLD', undefined, i + 1),
    );

    expect(mergeAuctionResults([], players)).toHaveLength(8);
  });

  it('excludes individual bid history', () => {
    const player = { ...result('1'), bids: [{ id: 'bid-1' }] };

    expect(mergeAuctionResults([], [player])[0])
      .not.toHaveProperty('bids');
  });
});
