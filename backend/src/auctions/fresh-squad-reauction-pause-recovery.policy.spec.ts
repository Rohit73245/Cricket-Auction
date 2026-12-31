import { describe, expect, it } from 'vitest';

import {
  projectPausedFreshSquadReauction,
} from './fresh-squad-reauction-pause-recovery.policy.js';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const auctionId = id(1);
const roundId = id(2);
const attemptId = id(3);
const playerId = id(4);
const teamId = id(5);
const secondTeamId = id(6);
const bidId = id(7);

const pausedAt = new Date(20000);
const deadline = new Date(35000);

function fixture():
  Parameters<typeof projectPausedFreshSquadReauction>[0] {
  return {
    pause: {
      auctionId,
      roundId,
      roundStatus: 'ACTIVE',
      originalLivePlayerCount: 0,

      auction: {
        status: 'PAUSED',
        phase: 'BIDDING',
        emergencyPausedAt: pausedAt,
        emergencyPauseRemainingMs: 15000,
        emergencyPausePhase: 'BIDDING',
        emergencyPausePlayerId: playerId,
        preparationEndsAt: null,
      },

      attempts: [{
        id: attemptId,
        auctionId,
        roundId,
        auctionPlayerId: playerId,
        status: 'LIVE',
        biddingStartedAt: new Date(5000),
        biddingEndsAt: deadline,
        completedAt: null,
        teamId: null,
        soldPrice: null,
      }],

      now: new Date(100000),
    },

    basePrice: '100.00',

    teams: [
      { teamId, squadCompletedAt: null },
      {
        teamId: secondTeamId,
        squadCompletedAt: null,
      },
    ],

    bids: [{
      id: bidId,
      auctionId,
      auctionPlayerId: playerId,
      reauctionAttemptId: attemptId,
      teamId,
      amount: '150.00',
      status: 'VALID',
      createdAt: new Date(15000),
    }],
  };
}

describe('paused reauction reconnect projection', () => {
  it('recovers the exact frozen remaining duration', () => {
    expect(
      projectPausedFreshSquadReauction(fixture()),
    ).toMatchObject({
      status: 'PAUSED',
      remainingMs: 15000,
      biddingEndsAt: null,
      preparationEndsAt: null,
      canAdvance: false,
    });
  });

  it('preserves the original and attempt identities', () => {
    expect(
      projectPausedFreshSquadReauction(fixture()),
    ).toMatchObject({
      auctionId,
      roundId,
      attemptId,
      auctionPlayerId: playerId,
    });
  });

  it('preserves the accepted leading bid', () => {
    expect(
      projectPausedFreshSquadReauction(fixture()),
    ).toMatchObject({
      leadingBidId: bidId,
      leadingTeamId: teamId,
      highestBid: '150.00',
      validBidCount: 1,
    });
  });

  it('recovers identical state after a long restart', () => {
    const f = fixture();

    expect(projectPausedFreshSquadReauction({
      ...f,
      pause: {
        ...f.pause,
        now: new Date(864000000),
      },
    })).toEqual(
      projectPausedFreshSquadReauction(f),
    );
  });

  it('recovers a paused attempt without bids', () => {
    expect(projectPausedFreshSquadReauction({
      ...fixture(),
      bids: [],
    })).toMatchObject({
      leadingBidId: null,
      leadingTeamId: null,
      highestBid: null,
      validBidCount: 0,
    });
  });

  it('ignores invalid bids when determining the leader', () => {
    const f = fixture();

    expect(projectPausedFreshSquadReauction({
      ...f,
      bids: [
        ...f.bids,
        {
          ...f.bids[0],
          id: id(8),
          amount: '200.00',
          status: 'INVALID',
        },
      ],
    }).highestBid).toBe('150.00');
  });

  it('does not mutate persisted input', () => {
    const f = fixture();
    const before = structuredClone(f);

    projectPausedFreshSquadReauction(f);

    expect(f).toEqual(before);
  });

  it('returns an immutable projection', () => {
    expect(Object.isFrozen(
      projectPausedFreshSquadReauction(fixture()),
    )).toBe(true);
  });

  it('does not expose the historical deadline', () => {
    expect(
      projectPausedFreshSquadReauction(fixture()),
    ).not.toHaveProperty('historicalDeadline');
  });

  it('rejects bids created after the pause', () => {
    const f = fixture();

    expect(() => projectPausedFreshSquadReauction({
      ...f,
      bids: [{
        ...f.bids[0],
        createdAt: new Date(20001),
      }],
    })).toThrow();
  });

  it('rejects a bid from another attempt', () => {
    const f = fixture();

    expect(() => projectPausedFreshSquadReauction({
      ...f,
      bids: [{
        ...f.bids[0],
        reauctionAttemptId: id(99),
      }],
    })).toThrow();
  });

  it('rejects an original-auction bid', () => {
    const f = fixture();

    expect(() => projectPausedFreshSquadReauction({
      ...f,
      bids: [{
        ...f.bids[0],
        reauctionAttemptId: null,
      }],
    })).toThrow();
  });

  it('rejects duplicate bid identities', () => {
    const f = fixture();

    expect(() => projectPausedFreshSquadReauction({
      ...f,
      bids: [...f.bids, ...f.bids],
    })).toThrow();
  });

  it('rejects a bid belonging to another auction', () => {
    const f = fixture();

    expect(() => projectPausedFreshSquadReauction({
      ...f,
      bids: [{
        ...f.bids[0],
        auctionId: id(99),
      }],
    })).toThrow();
  });

  it('rejects an unknown bidding team', () => {
    const f = fixture();

    expect(() => projectPausedFreshSquadReauction({
      ...f,
      bids: [{
        ...f.bids[0],
        teamId: id(99),
      }],
    })).toThrow();
  });

  it('rejects an inconsistent frozen timer', () => {
    const f = fixture();

    expect(() => projectPausedFreshSquadReauction({
      ...f,
      pause: {
        ...f.pause,
        auction: {
          ...f.pause.auction,
          emergencyPauseRemainingMs: 14999,
        },
      },
    })).toThrow();
  });

  it('rejects an active rather than paused auction', () => {
    const f = fixture();

    expect(() => projectPausedFreshSquadReauction({
      ...f,
      pause: {
        ...f.pause,
        auction: {
          ...f.pause.auction,
          status: 'ACTIVE',
        },
      },
    })).toThrow();
  });

  it('rejects a concurrent original live player', () => {
    const f = fixture();

    expect(() => projectPausedFreshSquadReauction({
      ...f,
      pause: {
        ...f.pause,
        originalLivePlayerCount: 1,
      },
    })).toThrow();
  });

  it('rejects a missing live attempt', () => {
    const f = fixture();

    expect(() => projectPausedFreshSquadReauction({
      ...f,
      pause: {
        ...f.pause,
        attempts: [],
      },
    })).toThrow();
  });

  it('rejects multiple live attempts', () => {
    const f = fixture();

    expect(() => projectPausedFreshSquadReauction({
      ...f,
      pause: {
        ...f.pause,
        attempts: [
          ...f.pause.attempts,
          {
            ...f.pause.attempts[0],
            id: id(99),
          },
        ],
      },
    })).toThrow();
  });
});
