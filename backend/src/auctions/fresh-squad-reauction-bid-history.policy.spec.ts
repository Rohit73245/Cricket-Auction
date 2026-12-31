import { describe, expect, it } from 'vitest';

import {
  verifyFreshSquadReauctionBidHistory as verify,
} from './fresh-squad-reauction-bid-history.policy.js';

type Input = Parameters<typeof verify>[0];
type Attempt = Input['attempts'][number];
type Bid = Input['bids'][number];

function id(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function date(n: number): Date {
  return new Date(1700000000000 + n);
}

function attempt(
  overrides: Partial<Attempt> = {},
): Attempt {
  return {
    attemptId: id(20),
    auctionId: id(100),
    auctionPlayerId: id(1),
    status: 'SOLD',
    basePrice: '100.00',
    soldPrice: '150.00',
    teamId: id(10),
    biddingStartedAt: date(1000),
    biddingEndsAt: date(32000),
    completedAt: date(33000),
    ...overrides,
  };
}

function bid(
  overrides: Partial<Bid> = {},
): Bid {
  return {
    id: id(30),
    auctionId: id(100),
    auctionPlayerId: id(1),
    reauctionAttemptId: id(20),
    teamId: id(10),
    amount: '150.00',
    status: 'VALID',
    createdAt: date(2000),
    ...overrides,
  };
}

function fixture(
  overrides: Partial<Input> = {},
): Input {
  return {
    auctionId: id(100),
    attempts: [attempt()],
    bids: [bid()],
    teams: [
      { teamId: id(10), squadCompletedAt: null },
      { teamId: id(11), squadCompletedAt: null },
    ],
    now: date(100000),
    ...overrides,
  };
}

function unsold(
  overrides: Partial<Attempt> = {},
): Attempt {
  return attempt({
    status: 'UNSOLD',
    soldPrice: null,
    teamId: null,
    ...overrides,
  });
}

function omitted(): Attempt {
  return unsold({
    status: 'NOT_AUCTIONED',
    biddingStartedAt: null,
    biddingEndsAt: null,
    completedAt: null,
  });
}

describe('Fresh Squad reauction historical bids', () => {
  it('verifies the exact winning bid', () => {
    expect(verify(fixture())).toEqual([{
      attemptId: id(20),
      winningBidId: id(30),
      winningTeamId: id(10),
      winningAmount: '150.00',
    }]);
  });

  it('selects the highest valid amount', () => {
    expect(verify(fixture({
      bids: [
        bid({
          id: id(31),
          teamId: id(11),
          amount: '100.00',
        }),
        bid(),
      ],
    }))[0].winningBidId).toBe(id(30));
  });

  it('uses the earliest timestamp for equal amounts', () => {
    expect(verify(fixture({
      bids: [
        bid({
          id: id(31),
          teamId: id(11),
          createdAt: date(3000),
        }),
        bid(),
      ],
    }))[0].winningBidId).toBe(id(30));
  });

  it('uses deterministic ID ordering for equal timestamps', () => {
    expect(verify(fixture({
      bids: [
        bid({ id: id(31), teamId: id(11) }),
        bid(),
      ],
    }))[0].winningBidId).toBe(id(30));
  });

  it('ignores invalid bids when determining the winner', () => {
    expect(verify(fixture({
      bids: [
        bid({
          id: id(31),
          status: 'INVALID',
          amount: '500.00',
        }),
        bid(),
      ],
    }))[0].winningBidId).toBe(id(30));
  });

  it('accepts unsold attempts without valid bids', () => {
    expect(verify(fixture({
      attempts: [unsold()],
      bids: [],
    }))[0].winningBidId).toBeNull();
  });

  it('accepts unsold attempts containing only invalid bids', () => {
    expect(verify(fixture({
      attempts: [unsold()],
      bids: [bid({ status: 'INVALID' })],
    }))[0].winningBidId).toBeNull();
  });

  it('accepts unpresented attempts without bids', () => {
    expect(verify(fixture({
      attempts: [omitted()],
      bids: [],
    }))[0].winningBidId).toBeNull();
  });

  it('isolates repeated attempts for the same player', () => {
    const result = verify(fixture({
      attempts: [
        unsold({ attemptId: id(21) }),
        attempt(),
      ],
    }));

    expect(result[0].winningBidId).toBe(id(30));
    expect(result[1].winningBidId).toBeNull();
  });

  it('rejects a sale without a valid winning bid', () => {
    expect(() => verify(fixture({
      bids: [],
    }))).toThrow();
  });

  it('rejects a sale containing only invalid bids', () => {
    expect(() => verify(fixture({
      bids: [bid({ status: 'INVALID' })],
    }))).toThrow();
  });

  it('rejects incorrect winning team', () => {
    expect(() => verify(fixture({
      bids: [bid({ teamId: id(11) })],
    }))).toThrow();
  });

  it('rejects incorrect winning amount', () => {
    expect(() => verify(fixture({
      bids: [bid({ amount: '160.00' })],
    }))).toThrow();
  });

  it('rejects an unsold result with a valid bid', () => {
    expect(() => verify(fixture({
      attempts: [unsold()],
    }))).toThrow();
  });

  it('rejects any bid on an unpresented attempt', () => {
    expect(() => verify(fixture({
      attempts: [omitted()],
      bids: [bid({ status: 'INVALID' })],
    }))).toThrow();
  });

  it.each([
    { reauctionAttemptId: null },
    { reauctionAttemptId: id(99) },
    { auctionPlayerId: id(99) },
    { auctionId: id(99) },
    { teamId: id(99) },
    { id: 'invalid' },
    { amount: '99.00' },
    { amount: '150.001' },
    { createdAt: date(999) },
    { createdAt: date(32000) },
    { createdAt: date(33000) },
    { createdAt: new Date(NaN) },
  ])('rejects invalid bid %j', overrides => {
    expect(() => verify(fixture({
      bids: [bid(overrides)],
    }))).toThrow();
  });

  it.each([
    { auctionId: id(99) },
    { attemptId: 'invalid' },
    { auctionPlayerId: 'invalid' },
    { basePrice: '0.00' },
    { soldPrice: '99.00' },
    { soldPrice: null },
    { teamId: null },
    { biddingStartedAt: null },
    { biddingEndsAt: date(999) },
    { completedAt: date(31000) },
    { completedAt: date(100001) },
  ])('rejects invalid attempt %j', overrides => {
    expect(() => verify(fixture({
      attempts: [attempt(overrides)],
    }))).toThrow();
  });

  it('rejects duplicate attempt IDs', () => {
    expect(() => verify(fixture({
      attempts: [attempt(), attempt()],
    }))).toThrow();
  });

  it('rejects duplicate bid IDs', () => {
    expect(() => verify(fixture({
      bids: [bid(), bid()],
    }))).toThrow();
  });

  it('rejects duplicate team IDs', () => {
    const team = fixture().teams[0];

    expect(() => verify(fixture({
      teams: [team, team],
    }))).toThrow();
  });

  it('rejects a bid placed after squad completion', () => {
    expect(() => verify(fixture({
      attempts: [unsold()],
      teams: [
        {
          teamId: id(10),
          squadCompletedAt: date(1500),
        },
        {
          teamId: id(11),
          squadCompletedAt: null,
        },
      ],
    }))).toThrow('Bid placed by completed squad');
  });

  it('rejects a sale settled after squad completion', () => {
    expect(() => verify(fixture({
      teams: [
        {
          teamId: id(10),
          squadCompletedAt: date(32000),
        },
        {
          teamId: id(11),
          squadCompletedAt: null,
        },
      ],
    }))).toThrow('Sale occurred after squad completion');
  });

  it('accepts automatic completion at settlement time', () => {
    expect(verify(fixture({
      teams: [
        {
          teamId: id(10),
          squadCompletedAt: date(33000),
        },
        {
          teamId: id(11),
          squadCompletedAt: null,
        },
      ],
    }))[0].winningTeamId).toBe(id(10));
  });

  it('rejects future team completion', () => {
    expect(() => verify(fixture({
      teams: [
        {
          teamId: id(10),
          squadCompletedAt: date(100001),
        },
        {
          teamId: id(11),
          squadCompletedAt: null,
        },
      ],
    }))).toThrow();
  });

  it('rejects unsold attempts containing sale data', () => {
    expect(() => verify(fixture({
      attempts: [unsold({ soldPrice: '150.00' })],
      bids: [],
    }))).toThrow();
  });

  it('rejects unpresented attempts containing timestamps', () => {
    expect(() => verify(fixture({
      attempts: [{
        ...omitted(),
        biddingStartedAt: date(1000),
      }],
      bids: [],
    }))).toThrow();
  });

  it('accepts an empty reauction history', () => {
    expect(verify(fixture({
      attempts: [],
      bids: [],
    }))).toEqual([]);
  });

  it('returns immutable verification results', () => {
    const result = verify(fixture());

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result[0])).toBe(true);
  });

  it('does not mutate historical bid ordering', () => {
    const bids = Object.freeze([
      bid({
        id: id(31),
        amount: '100.00',
      }),
      bid(),
    ]);

    verify(fixture({ bids }));

    expect(bids[0].id).toBe(id(31));
  });
});
