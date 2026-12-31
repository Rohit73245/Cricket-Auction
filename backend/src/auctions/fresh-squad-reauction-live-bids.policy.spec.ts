import { describe, expect, it } from 'vitest';

import {
  verifyFreshSquadLiveReauctionBids as verify,
} from './fresh-squad-reauction-live-bids.policy.js';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const date = (n: number) =>
  new Date(1700000000000 + n);

function fixture() {
  return {
    auctionId: id(100),
    attemptId: id(200),
    auctionPlayerId: id(1),
    basePrice: '100.00',
    biddingStartedAtMs: date(1000).getTime(),
    biddingEndsAtMs: date(16000).getTime(),
    now: date(10000),
    teams: [10, 11].map(n => ({
      teamId: id(n),
      squadCompletedAt: null as Date | null,
    })),
    bids: [1, 2].map(n => ({
      id: id(300 + n),
      auctionId: id(100),
      auctionPlayerId: id(1),
      reauctionAttemptId: id(200) as string | null,
      teamId: id(9 + n),
      amount: n === 1 ? '100.00' : '150.00',
      status: 'VALID' as 'VALID' | 'INVALID',
      createdAt: date(1000 + n * 1000),
    })),
  };
}

type Fixture = ReturnType<typeof fixture>;

describe('Live reauction bid integrity', () => {
  it('returns the highest valid bid', () => {
    const result = verify(fixture());

    expect(result).toMatchObject({
      leadingBidId: id(302),
      leadingTeamId: id(11),
      highestBid: '150.00',
      highestBidMinor: 15000n,
      validBidCount: 2,
      expired: false,
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('accepts an empty bid history', () => {
    const f = fixture();
    f.bids = [];

    expect(verify(f).leadingBidId).toBeNull();
    expect(verify(f).highestBid).toBeNull();
  });

  it('ignores invalid bids when selecting the leader', () => {
    const f = fixture();
    f.bids[1].status = 'INVALID';

    expect(verify(f).leadingBidId).toBe(id(301));
  });

  it('returns no leader when every bid is invalid', () => {
    const f = fixture();

    f.bids.forEach(bid => {
      bid.status = 'INVALID';
    });

    expect(verify(f).leadingTeamId).toBeNull();
  });

  it('uses the earliest timestamp for equal amounts', () => {
    const f = fixture();
    f.bids[0].amount = '150.00';
    f.bids.reverse();

    expect(verify(f).leadingBidId).toBe(id(301));
  });

  it('uses the lowest identity for exact timestamp ties', () => {
    const f = fixture();
    f.bids[0].amount = '150.00';
    f.bids[0].createdAt = f.bids[1].createdAt;
    f.bids.reverse();

    expect(verify(f).leadingBidId).toBe(id(301));
  });

  it('accepts expired history for settlement verification', () => {
    const f = fixture();
    f.now = date(17000);

    expect(verify(f).expired).toBe(true);
  });

  it('accepts a previously outbid completed team', () => {
    const f = fixture();
    f.teams[0].squadCompletedAt = date(5000);

    expect(verify(f).leadingTeamId).toBe(id(11));
  });

  const invalid: [
    string,
    (f: Fixture) => void,
  ][] = [
    ['foreign auction', f => {
      f.bids[0].auctionId = id(999);
    }],
    ['foreign player', f => {
      f.bids[0].auctionPlayerId = id(999);
    }],
    ['foreign attempt', f => {
      f.bids[0].reauctionAttemptId = id(999);
    }],
    ['original auction bid', f => {
      f.bids[0].reauctionAttemptId = null;
    }],
    ['foreign team', f => {
      f.bids[0].teamId = id(999);
    }],
    ['duplicate bid', f => {
      f.bids.push(f.bids[0]);
    }],
    ['invalid bid identity', f => {
      f.bids[0].id = 'invalid';
    }],
    ['bid before start', f => {
      f.bids[0].createdAt = date(999);
    }],
    ['bid at deadline', f => {
      f.now = date(17000);
      f.bids[0].createdAt = date(16000);
    }],
    ['future bid', f => {
      f.bids[0].createdAt = date(11000);
    }],
    ['invalid timestamp', f => {
      f.bids[0].createdAt = new Date(NaN);
    }],
    ['zero bid', f => {
      f.bids[0].amount = '0.00';
    }],
    ['negative bid', f => {
      f.bids[0].amount = '-100.00';
    }],
    ['malformed bid', f => {
      f.bids[0].amount = '100.001';
    }],
    ['valid bid below base', f => {
      f.bids[0].amount = '99.00';
    }],
    ['bid after completion', f => {
      f.teams[0].squadCompletedAt = date(1500);
    }],
    ['bid at completion', f => {
      f.teams[0].squadCompletedAt = date(2000);
    }],
    ['completed leading team', f => {
      f.teams[1].squadCompletedAt = date(5000);
    }],
    ['future completion', f => {
      f.teams[0].squadCompletedAt = date(12000);
    }],
    ['duplicate team', f => {
      f.teams[1].teamId = f.teams[0].teamId;
    }],
    ['insufficient teams', f => {
      f.teams.pop();
    }],
    ['future attempt start', f => {
      f.biddingStartedAtMs = date(11000).getTime();
    }],
    ['invalid deadline', f => {
      f.biddingEndsAtMs = date(500).getTime();
    }],
    ['excessive remaining timer', f => {
      f.biddingEndsAtMs = date(25001).getTime();
    }],
    ['invalid base price', f => {
      f.basePrice = '0.00';
    }],
  ];

  it.each(invalid)('rejects %s', (_, mutate) => {
    const f = fixture();
    mutate(f);

    expect(() => verify(f)).toThrow();
  });
});
