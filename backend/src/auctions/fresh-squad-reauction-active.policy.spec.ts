import { describe, expect, it } from 'vitest';

import {
  verifyFreshSquadActiveReauction as verify,
} from './fresh-squad-reauction-active.policy.js';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const date = (n: number) =>
  new Date(1700000000000 + n);

function fixture() {
  const round = {
    id: id(20),
    auctionId: id(100),
    status: 'ACTIVE',
    createdAt: date(1000),
    finalizedAt: date(2000),
    startedAt: date(3000) as Date | null,
    completedAt: null as Date | null,
  };

  const attempts = [
    {
      id: id(30),
      auctionId: id(100),
      roundId: id(20),
      auctionPlayerId: id(1),
      queueOrder: 1,
      status: 'SOLD' as const,
      basePrice: '100.00',
      soldPrice: '150.00' as string | null,
      teamId: id(10) as string | null,
      biddingStartedAt: date(3000) as Date | null,
      biddingEndsAt: date(33000) as Date | null,
      completedAt: date(34000) as Date | null,
    },
    {
      id: id(31),
      auctionId: id(100),
      roundId: id(20),
      auctionPlayerId: id(2),
      queueOrder: 2,
      status: 'LIVE' as const,
      basePrice: '100.00',
      soldPrice: null,
      teamId: null,
      biddingStartedAt: date(34000),
      biddingEndsAt: date(64000),
      completedAt: null,
    },
    {
      id: id(32),
      auctionId: id(100),
      roundId: id(20),
      auctionPlayerId: id(3),
      queueOrder: 3,
      status: 'QUEUED' as const,
      basePrice: '100.00',
      soldPrice: null,
      teamId: null,
      biddingStartedAt: null,
      biddingEndsAt: null,
      completedAt: null,
    },
  ].map(row => ({
    ...row,
    status: row.status as
      'SOLD' | 'UNSOLD' | 'LIVE' |
      'QUEUED' | 'NOT_AUCTIONED',
  }));

  return {
    auctionId: id(100),
    expectedRoundId: id(20),
    round,
    attempts,
    originalResults: [1, 2, 3].map(n => ({
      auctionPlayerId: id(n),
      status: 'UNSOLD' as 'UNSOLD' | 'SOLD',
      basePrice: '100.00',
    })),
    previouslyPurchasedPlayerIds: [] as string[],
    teamIds: [id(10), id(11)],
    now: date(40000),
  };
}

type Fixture = ReturnType<typeof fixture>;

describe('Active reauction queue integrity', () => {
  it('verifies settled prefix, live player and queued suffix', () => {
    const result = verify(fixture());

    expect(result).toMatchObject({
      liveAttemptId: id(31),
      auctionPlayerId: id(2),
      settledCount: 1,
      queuedCount: 1,
      attemptCount: 3,
      expired: false,
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('accepts an expired live timer for settlement', () => {
    const f = fixture();
    f.now = date(65000);

    expect(verify(f).expired).toBe(true);
  });

  it('treats the exact deadline as expired', () => {
    const f = fixture();
    f.now = date(64000);

    expect(verify(f).expired).toBe(true);
  });

  it('accepts a single first live attempt', () => {
    const f = fixture();

    f.attempts = [{
      ...f.attempts[1],
      queueOrder: 1,
      biddingStartedAt: date(3000),
      biddingEndsAt: date(33000),
    }];

    expect(verify(f).settledCount).toBe(0);
  });

  it('accepts an unsold settled prefix', () => {
    const f = fixture();

    Object.assign(f.attempts[0], {
      status: 'UNSOLD',
      soldPrice: null,
      teamId: null,
    });

    expect(verify(f).settledCount).toBe(1);
  });

  it('sorts without mutating the input queue', () => {
    const f = fixture();
    f.attempts.reverse();

    expect(verify(f).liveAttemptId).toBe(id(31));
    expect(f.attempts[0].id).toBe(id(32));
  });

  const invalid: [
    string,
    (f: Fixture) => void,
  ][] = [
    ['wrong round identity', f => {
      f.expectedRoundId = id(999);
    }],
    ['foreign round', f => {
      f.round.auctionId = id(999);
    }],
    ['finalized round', f => {
      f.round.status = 'FINALIZED';
    }],
    ['completed active round', f => {
      f.round.completedAt = date(39000);
    }],
    ['missing start', f => {
      f.round.startedAt = null;
    }],
    ['future start', f => {
      f.round.startedAt = date(90000);
    }],
    ['empty queue', f => {
      f.attempts = [];
    }],
    ['duplicate attempt', f => {
      f.attempts[2].id = f.attempts[1].id;
    }],
    ['duplicate player', f => {
      f.attempts[2].auctionPlayerId = id(2);
    }],
    ['foreign attempt', f => {
      f.attempts[1].auctionId = id(999);
    }],
    ['wrong attempt round', f => {
      f.attempts[1].roundId = id(999);
    }],
    ['queue gap', f => {
      f.attempts[2].queueOrder = 4;
    }],
    ['duplicate position', f => {
      f.attempts[2].queueOrder = 2;
    }],
    ['unknown original', f => {
      f.attempts[1].auctionPlayerId = id(999);
    }],
    ['original sold player', f => {
      f.originalResults[1].status = 'SOLD';
    }],
    ['previously purchased player', f => {
      f.previouslyPurchasedPlayerIds = [id(2)];
    }],
    ['changed base price', f => {
      f.attempts[1].basePrice = '200.00';
    }],
    ['two live attempts', f => {
      f.attempts[2].status = 'LIVE';
    }],
    ['queued before live', f => {
      f.attempts[0].status = 'QUEUED';
    }],
    ['missing live attempt', f => {
      f.attempts = [f.attempts[0]];
    }],
    ['live sale data', f => {
      f.attempts[1].soldPrice = '200.00';
    }],
    ['live team assignment', f => {
      f.attempts[1].teamId = id(10);
    }],
    ['live completion timestamp', f => {
      f.attempts[1].completedAt = date(39000);
    }],
    ['queued timestamp', f => {
      f.attempts[2].biddingStartedAt = date(39000);
    }],
    ['queued sale data', f => {
      f.attempts[2].soldPrice = '150.00';
    }],
    ['overlapping attempts', f => {
      f.attempts[1].biddingStartedAt = date(32000);
    }],
    ['excessive remaining timer', f => {
      f.attempts[1].biddingEndsAt = date(80000);
    }],
    ['invalid timer ordering', f => {
      f.attempts[1].biddingEndsAt = date(30000);
    }],
    ['settlement before deadline', f => {
      f.attempts[0].completedAt = date(32000);
    }],
    ['future settlement', f => {
      f.attempts[0].completedAt = date(90000);
    }],
    ['sale below base price', f => {
      f.attempts[0].soldPrice = '50.00';
    }],
    ['sale to foreign team', f => {
      f.attempts[0].teamId = id(999);
    }],
    ['unsold with sale data', f => {
      f.attempts[0].status = 'UNSOLD';
    }],
    ['premature queue omission', f => {
      f.attempts[2].status = 'NOT_AUCTIONED';
    }],
    ['duplicate teams', f => {
      f.teamIds = [id(10), id(10)];
    }],
    ['duplicate original player', f => {
      f.originalResults.push(f.originalResults[0]);
    }],
  ];

  it.each(invalid)('rejects %s', (_, mutate) => {
    const f = fixture();
    mutate(f);

    expect(() => verify(f)).toThrow();
  });
});
