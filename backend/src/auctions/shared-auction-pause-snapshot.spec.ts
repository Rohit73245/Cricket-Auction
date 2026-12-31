import { describe, expect, it } from 'vitest';

import {
  projectAuctionPauseSnapshot,
} from './shared-auction-pause-snapshot.js';

import type {
  PersistedAuctionPauseState,
} from './shared-auction-pause-recovery.policy.js';

const pausedAt = new Date('2026-12-30T09:00:00.000Z');
const later = new Date('2026-12-31T09:00:00.000Z');
const deadline = new Date(pausedAt.getTime() + 18432);

const bidding: PersistedAuctionPauseState = {
  status: 'PAUSED',
  phase: 'BIDDING',
  emergencyPausedAt: pausedAt,
  emergencyPauseRemainingMs: 18432,
  emergencyPausePhase: 'BIDDING',
  emergencyPausePlayerId: 'player-1',
  preparationEndsAt: null,
};

const clear = {
  emergencyPausedAt: null,
  emergencyPauseRemainingMs: null,
  emergencyPausePhase: null,
  emergencyPausePlayerId: null,
};

const live = {
  id: 'player-1',
  status: 'LIVE',
  biddingEndsAt: deadline,
  queueOrder: 1,
  bids: [{
    amount: '20000000.00',
    team: {
      id: 'team-1',
      remainingPurse: '100000000.00',
    },
  }],
};

const queued = {
  ...live,
  id: 'player-2',
  status: 'QUEUED',
  biddingEndsAt: null,
  queueOrder: 2,
  bids: [],
};

const sold = {
  ...live,
  id: 'player-3',
  status: 'SOLD',
  queueOrder: 3,
};

describe('Shared emergency pause snapshot projection', () => {
  it('returns the exact persisted frozen duration', () => {
    const result = projectAuctionPauseSnapshot(
      bidding, [live], later,
    );

    expect(result.emergencyPause?.remainingMs).toBe(18432);
  });

  it('suppresses the top-level bidding deadline', () => {
    expect(projectAuctionPauseSnapshot(
      bidding, [live], later,
    ).biddingEndsAt).toBeNull();
  });

  it('suppresses the current player historical deadline', () => {
    expect(projectAuctionPauseSnapshot(
      bidding, [live], later,
    ).currentPlayer?.biddingEndsAt).toBeNull();
  });

  it('suppresses the historical deadline in the player list', () => {
    expect(projectAuctionPauseSnapshot(
      bidding, [live], later,
    ).players[0].biddingEndsAt).toBeNull();
  });

  it('preserves accepted bids and leading team data', () => {
    const result = projectAuctionPauseSnapshot(
      bidding, [live], later,
    );

    expect(result.currentPlayer?.bids).toEqual(live.bids);
  });

  it('preserves player identity and queue position', () => {
    const result = projectAuctionPauseSnapshot(
      bidding, [live], later,
    );

    expect(result.currentPlayer?.id).toBe(live.id);
    expect(result.currentPlayer?.queueOrder).toBe(1);
  });

  it('preserves queued players and queue order', () => {
    const result = projectAuctionPauseSnapshot(
      bidding, [live, queued], later,
    );

    expect(result.players[1]).toEqual(queued);
    expect(result.players.map(p => p.id)).toEqual([
      live.id, queued.id,
    ]);
  });

  it('preserves historical sold player data', () => {
    const result = projectAuctionPauseSnapshot(
      bidding, [sold, live], later,
    );

    expect(result.players[0]).toEqual(sold);
  });

  it('does not mutate persisted auction or player inputs', () => {
    const auctionBefore = structuredClone(bidding);
    const playerBefore = structuredClone(live);

    projectAuctionPauseSnapshot(bidding, [live], later);

    expect(bidding).toEqual(auctionBefore);
    expect(live).toEqual(playerBefore);
  });

  it('recovers identical state after elapsed wall-clock time', () => {
    expect(projectAuctionPauseSnapshot(
      bidding, [live], later,
    )).toEqual(projectAuctionPauseSnapshot(
      bidding, [live], pausedAt,
    ));
  });

  it('suppresses the preparation deadline while paused', () => {
    const preparation: PersistedAuctionPauseState = {
      ...bidding,
      phase: 'SET_PREPARATION',
      emergencyPausePhase: 'SET_PREPARATION',
      emergencyPausePlayerId: null,
      emergencyPauseRemainingMs: 45678,
      preparationEndsAt: new Date(
        pausedAt.getTime() + 45678,
      ),
    };

    const result = projectAuctionPauseSnapshot(
      preparation, [queued], later,
    );

    expect(result.preparationEndsAt).toBeNull();
    expect(result.biddingEndsAt).toBeNull();
    expect(result.currentPlayer).toBeNull();
    expect(result.emergencyPause?.remainingMs).toBe(45678);
  });

  it('preserves an active bidding deadline', () => {
    const result = projectAuctionPauseSnapshot(
      { ...bidding, ...clear, status: 'ACTIVE' },
      [live],
      pausedAt,
    );

    expect(result.emergencyPause).toBeNull();
    expect(result.biddingEndsAt).toEqual(deadline);
    expect(result.currentPlayer).toEqual(live);
  });

  it('preserves an active preparation deadline', () => {
    const result = projectAuctionPauseSnapshot(
      {
        ...bidding,
        ...clear,
        status: 'ACTIVE',
        phase: 'SET_PREPARATION',
        preparationEndsAt: deadline,
      },
      [queued],
      pausedAt,
    );

    expect(result.emergencyPause).toBeNull();
    expect(result.preparationEndsAt).toEqual(deadline);
    expect(result.currentPlayer).toBeNull();
  });

  it('preserves legacy pause behavior', () => {
    const result = projectAuctionPauseSnapshot(
      { ...bidding, ...clear },
      [live],
      later,
    );

    expect(result.emergencyPause).toBeNull();
    expect(result.biddingEndsAt).toEqual(deadline);
  });

  it('rejects inconsistent persisted pause metadata', () => {
    expect(() => projectAuctionPauseSnapshot(
      {
        ...bidding,
        emergencyPauseRemainingMs: 18431,
      },
      [live],
      later,
    )).toThrow();
  });

  it('rejects multiple live players during emergency pause', () => {
    expect(() => projectAuctionPauseSnapshot(
      bidding,
      [live, { ...live, id: 'another-player' }],
      later,
    )).toThrow();
  });

  it('rejects a missing paused live player', () => {
    expect(() => projectAuctionPauseSnapshot(
      bidding, [queued], later,
    )).toThrow();
  });

  it('rejects a mismatched paused live player identity', () => {
    expect(() => projectAuctionPauseSnapshot(
      bidding,
      [{ ...live, id: 'different-player' }],
      later,
    )).toThrow();
  });
});
