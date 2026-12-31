import { describe, expect, it } from 'vitest';

import {
  verifyFreshSquadReauctionLiveState as verify,
} from './fresh-squad-reauction-live-state.policy.js';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const date = (n: number) =>
  new Date(1700000000000 + n);

function fixture() {
  return {
    queue: {
      auctionId: id(100),
      expectedRoundId: id(200),
      round: {
        id: id(200),
        auctionId: id(100),
        status: 'ACTIVE',
        createdAt: date(1000),
        finalizedAt: date(2000),
        startedAt: date(3000),
        completedAt: null,
      },
      attempts: [{
        id: id(300),
        auctionId: id(100),
        roundId: id(200),
        auctionPlayerId: id(1),
        queueOrder: 1,
        status: 'LIVE' as const,
        basePrice: '100.00',
        soldPrice: null,
        teamId: null,
        biddingStartedAt: date(3000),
        biddingEndsAt: date(33000),
        completedAt: null,
      }],
      originalResults: [{
        auctionPlayerId: id(1),
        status: 'UNSOLD' as const,
        basePrice: '100.00',
      }],
      previouslyPurchasedPlayerIds: [] as string[],
      teamIds: [id(10), id(11)],
      now: date(10000),
    },
    teams: [10, 11].map(n => ({
      teamId: id(n),
      squadCompletedAt: null as Date | null,
    })),
    liveBids: [{
      id: id(400),
      auctionId: id(100),
      auctionPlayerId: id(1),
      reauctionAttemptId: id(300) as string | null,
      teamId: id(10),
      amount: '100.00',
      status: 'VALID' as 'VALID' | 'INVALID',
      createdAt: date(5000),
    }],
  };
}

describe('Combined reauction live state', () => {
  it('verifies queue and leading bid together', () => {
    const result = verify(fixture());

    expect(result).toMatchObject({
      auctionId: id(100),
      roundId: id(200),
      liveAttemptId: id(300),
      auctionPlayerId: id(1),
      leadingTeamId: id(10),
      highestBid: '100.00',
      expired: false,
    });
  });

  it('returns immutable verified state', () => {
    const result = verify(fixture());

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.queue)).toBe(true);
    expect(Object.isFrozen(result.bids)).toBe(true);
  });

  it('accepts a live player without bids', () => {
    const f = fixture();
    f.liveBids = [];

    expect(verify(f).leadingTeamId).toBeNull();
    expect(verify(f).highestBid).toBeNull();
  });

  it('uses one deadline for queue and bid verification', () => {
    const f = fixture();
    f.queue.now = date(33000);

    const result = verify(f);

    expect(result.expired).toBe(true);
    expect(result.queue.expired).toBe(true);
    expect(result.bids.expired).toBe(true);
  });

  it('accepts different team ordering', () => {
    const f = fixture();
    f.teams.reverse();

    expect(verify(f).leadingTeamId).toBe(id(10));
  });

  it('rejects a foreign bid team context', () => {
    const f = fixture();
    f.teams[1].teamId = id(999);

    expect(() => verify(f)).toThrow(
      'inconsistent queue and bid team identities',
    );
  });

  it('rejects duplicate bid team identities', () => {
    const f = fixture();
    f.teams[1].teamId = id(10);

    expect(() => verify(f)).toThrow();
  });

  it('rejects a missing bid team', () => {
    const f = fixture();
    f.teams.pop();

    expect(() => verify(f)).toThrow();
  });

  it('rejects an additional bid team', () => {
    const f = fixture();

    f.teams.push({
      teamId: id(12),
      squadCompletedAt: null,
    });

    expect(() => verify(f)).toThrow();
  });

  it('rejects bids for another live attempt', () => {
    const f = fixture();
    f.liveBids[0].reauctionAttemptId = id(999);

    expect(() => verify(f)).toThrow();
  });

  it('rejects bids for another player', () => {
    const f = fixture();
    f.liveBids[0].auctionPlayerId = id(999);

    expect(() => verify(f)).toThrow();
  });

  it('rejects bids for another auction', () => {
    const f = fixture();
    f.liveBids[0].auctionId = id(999);

    expect(() => verify(f)).toThrow();
  });

  it('rejects original auction bids', () => {
    const f = fixture();
    f.liveBids[0].reauctionAttemptId = null;

    expect(() => verify(f)).toThrow();
  });

  it('rejects an unresolved completed leading team', () => {
    const f = fixture();
    f.teams[0].squadCompletedAt = date(6000);

    expect(() => verify(f)).toThrow();
  });

  it('rejects a historically purchased live player', () => {
    const f = fixture();

    f.queue.previouslyPurchasedPlayerIds = [id(1)];

    expect(() => verify(f)).toThrow();
  });

  it('rejects a changed live player base price', () => {
    const f = fixture();
    f.queue.attempts[0].basePrice = '200.00';

    expect(() => verify(f)).toThrow();
  });

  it('rejects a bid below the verified base price', () => {
    const f = fixture();
    f.liveBids[0].amount = '99.00';

    expect(() => verify(f)).toThrow();
  });

  it('rejects a bid outside the verified timer', () => {
    const f = fixture();
    f.liveBids[0].createdAt = date(2000);

    expect(() => verify(f)).toThrow();
  });

  it('ignores invalid bids for leading bid selection', () => {
    const f = fixture();
    f.liveBids[0].status = 'INVALID';

    expect(verify(f).highestBid).toBeNull();
  });

  it('rejects a queue from another round', () => {
    const f = fixture();
    f.queue.attempts[0].roundId = id(999);

    expect(() => verify(f)).toThrow();
  });
});
