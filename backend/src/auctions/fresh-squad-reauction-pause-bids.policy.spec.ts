import { describe, expect, it } from 'vitest';

import {
  capturePausedReauctionBidHistory as capture,
  assertPausedReauctionBidHistoryUnchanged as unchanged,
} from './fresh-squad-reauction-pause-bids.policy.js';

type Input = Parameters<typeof capture>[0];
type Bid = Input['bids'][number];

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function fixture(): Input {
  return {
    auctionId: id(1),
    auctionPlayerId: id(2),
    attemptId: id(3),
    basePrice: '100.00',
    biddingStartedAt: new Date(5000),
    historicalDeadline: new Date(35000),
    pausedAt: new Date(20000),
    bids: [{
      id: id(4),
      auctionId: id(1),
      auctionPlayerId: id(2),
      reauctionAttemptId: id(3),
      teamId: id(5),
      amount: '150.00',
      status: 'VALID',
      createdAt: new Date(10000),
    }],
  };
}

describe('paused reauction bid integrity', () => {
  it('preserves the deterministic winning bid', () => {
    expect(capture(fixture())).toMatchObject({
      leadingBidId: id(4),
      leadingTeamId: id(5),
      highestBid: '150.00',
      validBidCount: 1,
      totalBidCount: 1,
    });
  });

  it('supports an empty bid history', () => {
    expect(capture({
      ...fixture(), bids: [],
    })).toMatchObject({
      leadingBidId: null,
      leadingTeamId: null,
      highestBid: null,
      validBidCount: 0,
    });
  });

  it('does not select an invalid bid as winner', () => {
    const x = fixture();

    expect(capture({
      ...x,
      bids: [{
        ...x.bids[0], status: 'INVALID',
      }],
    }).leadingBidId).toBeNull();
  });

  it('selects the highest valid amount', () => {
    const x = fixture();

    expect(capture({
      ...x,
      bids: [
        ...x.bids,
        { ...x.bids[0], id: id(6), amount: '200.00' },
      ],
    }).leadingBidId).toBe(id(6));
  });

  it('breaks equal bids by earliest timestamp', () => {
    const x = fixture();

    expect(capture({
      ...x,
      bids: [
        ...x.bids,
        {
          ...x.bids[0],
          id: id(6),
          createdAt: new Date(9000),
        },
      ],
    }).leadingBidId).toBe(id(6));
  });

  it('breaks equal timestamps by canonical ID', () => {
    const x = fixture();

    expect(capture({
      ...x,
      bids: [
        { ...x.bids[0], id: id(6) },
        ...x.bids,
      ],
    }).leadingBidId).toBe(id(4));
  });

  it('accepts unchanged history in a different order', () => {
    const x = fixture();

    const bids = [
      ...x.bids,
      { ...x.bids[0], id: id(6) },
    ];

    expect(() => unchanged(
      capture({ ...x, bids }),
      capture({ ...x, bids: [...bids].reverse() }),
    )).not.toThrow();
  });

  it('rejects deleted history', () => {
    expect(() => unchanged(
      capture(fixture()),
      capture({ ...fixture(), bids: [] }),
    )).toThrow('bid history changed');
  });

  it('rejects additional history', () => {
    const x = fixture();

    expect(() => unchanged(
      capture(x),
      capture({
        ...x,
        bids: [...x.bids, { ...x.bids[0], id: id(6) }],
      }),
    )).toThrow('bid history changed');
  });

  const invalid: Array<[string, Partial<Bid>]> = [
    ['foreign auction', { auctionId: id(99) }],
    ['foreign player', { auctionPlayerId: id(99) }],
    ['foreign attempt', { reauctionAttemptId: id(99) }],
    ['invalid team', { teamId: 'invalid' }],
    ['bid during pause', { createdAt: new Date(20001) }],
    ['bid before activation', { createdAt: new Date(4999) }],
    ['below base', { amount: '99.00' }],
    ['zero amount', { amount: '0.00' }],
    ['unknown status', { status: 'PENDING' }],
  ];

  it.each(invalid)('rejects %s', (_, patch) => {
    const x = fixture();

    expect(() => capture({
      ...x,
      bids: [{ ...x.bids[0], ...patch }],
    })).toThrow();
  });

  it('rejects duplicate bid identities', () => {
    const x = fixture();

    expect(() => capture({
      ...x, bids: [...x.bids, ...x.bids],
    })).toThrow();
  });

  const changes: Array<[string, Partial<Bid>]> = [
    ['amount', { amount: '200.00' }],
    ['team', { teamId: id(8) }],
    ['status', { status: 'INVALID' }],
    ['timestamp', { createdAt: new Date(11000) }],
    ['identity', { id: id(8) }],
  ];

  it.each(changes)('detects changed %s', (_, patch) => {
    const x = fixture();

    expect(() => unchanged(
      capture(x),
      capture({
        ...x,
        bids: [{ ...x.bids[0], ...patch }],
      }),
    )).toThrow('bid history changed');
  });

  it('does not mutate the source history', () => {
    const x = fixture();
    const before = structuredClone(x);

    capture(x);

    expect(x).toEqual(before);
  });

  it('returns immutable history', () => {
    const result = capture(fixture());

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.rows)).toBe(true);
    expect(Object.isFrozen(result.rows[0])).toBe(true);
  });
});
