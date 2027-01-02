import { describe, expect, it, vi } from 'vitest';

import {
  advanceRtmDecision,
  RTM_WINDOW_MS,
  startRtmDecision,
} from './custom-retention-rtm-decision.js';

const initial = () => startRtmDecision({
  auctionId: 'auction-1',
  auctionPlayerId: 'player-1',
  formerTeamId: 'former-team',
  highestBidderTeamId: 'highest-bidder',
  highestBidPrice: '100.00',
  nowMs: 1_000,
});

const exercise = () => advanceRtmDecision(initial(), {
  kind: 'EXERCISE',
  actorTeamId: 'former-team',
  expectedRevision: 0,
  nowMs: 2_000,
});

const keepPrice = () => advanceRtmDecision(exercise(), {
  kind: 'KEEP_PRICE',
  actorTeamId: 'highest-bidder',
  expectedRevision: 1,
  nowMs: 3_000,
});

const raised = () => advanceRtmDecision(exercise(), {
  kind: 'RAISE_PRICE',
  actorTeamId: 'highest-bidder',
  expectedRevision: 1,
  nowMs: 3_000,
  finalPrice: '125.00',
}, () => undefined);

describe('Custom Retention RTM decision transitions', () => {
  it('opens exactly fifteen seconds for the former team', () => {
    const state = initial();

    expect(RTM_WINDOW_MS).toBe(15_000);
    expect(state.phase).toBe('FORMER_TEAM_EXERCISE');
    expect(state.deadlineAtMs).toBe(16_000);
    expect(state.revision).toBe(0);
    expect(Object.isFrozen(state)).toBe(true);
  });

  it('preserves auction, player and team identity', () => {
    const state = raised();

    expect(state.auctionId).toBe('auction-1');
    expect(state.auctionPlayerId).toBe('player-1');
    expect(state.formerTeamId).toBe('former-team');
    expect(state.highestBidderTeamId).toBe('highest-bidder');
    expect(state.initialPrice).toBe('100.00');
  });

  it('opens the second decision window on exercise', () => {
    const state = exercise();

    expect(state.phase).toBe('HIGHEST_BIDDER_FINAL_PRICE');
    expect(state.deadlineAtMs).toBe(17_000);
    expect(state.revision).toBe(1);
  });

  it('allows immediate first-window decline', () => {
    const state = advanceRtmDecision(initial(), {
      kind: 'DECLINE',
      actorTeamId: 'former-team',
      expectedRevision: 0,
      nowMs: 2_000,
    });

    expect(state.outcome).toBe('FORMER_TEAM_DECLINED');
    expect(state.winningTeamId).toBe('highest-bidder');
    expect(state.currentPrice).toBe('100.00');
    expect(state.deadlineAtMs).toBeNull();
  });

  it('rejects exercise by another team', () => {
    expect(() => advanceRtmDecision(initial(), {
      kind: 'EXERCISE',
      actorTeamId: 'highest-bidder',
      expectedRevision: 0,
      nowMs: 2_000,
    })).toThrow('only former team');
  });

  it('rejects an out-of-order match', () => {
    expect(() => advanceRtmDecision(initial(), {
      kind: 'MATCH',
      actorTeamId: 'former-team',
      expectedRevision: 0,
      nowMs: 2_000,
    })).toThrow('invalid exercise-window action');
  });

  it('opens the match window at unchanged price', () => {
    const state = keepPrice();

    expect(state.phase).toBe('FORMER_TEAM_MATCH');
    expect(state.currentPrice).toBe('100.00');
    expect(state.deadlineAtMs).toBe(18_000);
    expect(state.revision).toBe(2);
  });

  it('rejects price decisions by the former team', () => {
    expect(() => advanceRtmDecision(exercise(), {
      kind: 'KEEP_PRICE',
      actorTeamId: 'former-team',
      expectedRevision: 1,
      nowMs: 3_000,
    })).toThrow('only highest bidder');
  });

  it('uses the authoritative callback for a raised price', () => {
    const validate = vi.fn();

    const state = advanceRtmDecision(exercise(), {
      kind: 'RAISE_PRICE',
      actorTeamId: 'highest-bidder',
      expectedRevision: 1,
      nowMs: 3_000,
      finalPrice: '125.00',
    }, validate);

    expect(validate).toHaveBeenCalledOnce();

    expect(validate).toHaveBeenCalledWith({
      auctionId: 'auction-1',
      auctionPlayerId: 'player-1',
      formerTeamId: 'former-team',
      highestBidderTeamId: 'highest-bidder',
      previousPrice: '100.00',
      finalPrice: '125.00',
    });

    expect(state.currentPrice).toBe('125.00');
  });

  it('rejects an unvalidated final price', () => {
    expect(() => advanceRtmDecision(exercise(), {
      kind: 'RAISE_PRICE',
      actorTeamId: 'highest-bidder',
      expectedRevision: 1,
      nowMs: 3_000,
      finalPrice: '125.00',
    })).toThrow('authoritative price validator required');
  });

  it('rejects an equal final price submitted as an increase', () => {
    expect(() => advanceRtmDecision(exercise(), {
      kind: 'RAISE_PRICE',
      actorTeamId: 'highest-bidder',
      expectedRevision: 1,
      nowMs: 3_000,
      finalPrice: '100.00',
    }, () => undefined)).toThrow('final price must increase');
  });

  it('rejects a reduced final price', () => {
    expect(() => advanceRtmDecision(exercise(), {
      kind: 'RAISE_PRICE',
      actorTeamId: 'highest-bidder',
      expectedRevision: 1,
      nowMs: 3_000,
      finalPrice: '99.00',
    }, () => undefined)).toThrow('final price must increase');
  });

  it('rejects invalid monetary precision', () => {
    expect(() => advanceRtmDecision(exercise(), {
      kind: 'RAISE_PRICE',
      actorTeamId: 'highest-bidder',
      expectedRevision: 1,
      nowMs: 3_000,
      finalPrice: '125.001',
    }, () => undefined)).toThrow();
  });

  it('propagates an authoritative affordability rejection', () => {
    const original = exercise();

    expect(() => advanceRtmDecision(original, {
      kind: 'RAISE_PRICE',
      actorTeamId: 'highest-bidder',
      expectedRevision: 1,
      nowMs: 3_000,
      finalPrice: '125.00',
    }, () => {
      throw new Error('insufficient available purse');
    })).toThrow('insufficient available purse');

    expect(original.currentPrice).toBe('100.00');
    expect(original.revision).toBe(1);
  });

  it('resolves a former-team match at the raised price', () => {
    const state = advanceRtmDecision(raised(), {
      kind: 'MATCH',
      actorTeamId: 'former-team',
      expectedRevision: 2,
      nowMs: 4_000,
    });

    expect(state.phase).toBe('RESOLVED');
    expect(state.outcome).toBe('FORMER_TEAM_MATCHED');
    expect(state.winningTeamId).toBe('former-team');
    expect(state.currentPrice).toBe('125.00');
    expect(state.deadlineAtMs).toBeNull();
  });

  it('keeps the raised price on final decline', () => {
    const state = advanceRtmDecision(raised(), {
      kind: 'DECLINE',
      actorTeamId: 'former-team',
      expectedRevision: 2,
      nowMs: 4_000,
    });

    expect(state.winningTeamId).toBe('highest-bidder');
    expect(state.currentPrice).toBe('125.00');
    expect(state.outcome).toBe('FORMER_TEAM_DECLINED');
  });

  it('rejects final match by the highest bidder', () => {
    expect(() => advanceRtmDecision(keepPrice(), {
      kind: 'MATCH',
      actorTeamId: 'highest-bidder',
      expectedRevision: 2,
      nowMs: 4_000,
    })).toThrow('only former team');
  });

  it('expires the first window exactly at the deadline', () => {
    const state = advanceRtmDecision(initial(), {
      kind: 'EXPIRE',
      expectedRevision: 0,
      nowMs: 16_000,
    });

    expect(state.outcome).toBe('FORMER_TEAM_EXPIRED');
    expect(state.winningTeamId).toBe('highest-bidder');
  });

  it('defaults an expired price window to the existing bid', () => {
    const state = advanceRtmDecision(exercise(), {
      kind: 'EXPIRE',
      expectedRevision: 1,
      nowMs: 17_000,
    });

    expect(state.phase).toBe('FORMER_TEAM_MATCH');
    expect(state.currentPrice).toBe('100.00');
    expect(state.deadlineAtMs).toBe(32_000);
  });

  it('preserves the raised price on final expiry', () => {
    const state = advanceRtmDecision(raised(), {
      kind: 'EXPIRE',
      expectedRevision: 2,
      nowMs: 18_000,
    });

    expect(state.outcome).toBe('FORMER_TEAM_EXPIRED');
    expect(state.winningTeamId).toBe('highest-bidder');
    expect(state.currentPrice).toBe('125.00');
  });

  it('rejects premature expiry', () => {
    expect(() => advanceRtmDecision(initial(), {
      kind: 'EXPIRE',
      expectedRevision: 0,
      nowMs: 15_999,
    })).toThrow('deadline has not arrived');
  });

  it('rejects an action at the exact deadline', () => {
    expect(() => advanceRtmDecision(initial(), {
      kind: 'EXERCISE',
      actorTeamId: 'former-team',
      expectedRevision: 0,
      nowMs: 16_000,
    })).toThrow('window expired');
  });

  it('rejects a stale decision revision', () => {
    expect(() => advanceRtmDecision(exercise(), {
      kind: 'KEEP_PRICE',
      actorTeamId: 'highest-bidder',
      expectedRevision: 0,
      nowMs: 3_000,
    })).toThrow('stale or duplicate');
  });

  it('rejects further commands after resolution', () => {
    const resolved = advanceRtmDecision(keepPrice(), {
      kind: 'MATCH',
      actorTeamId: 'former-team',
      expectedRevision: 2,
      nowMs: 4_000,
    });

    expect(() => advanceRtmDecision(resolved, {
      kind: 'EXPIRE',
      expectedRevision: 3,
      nowMs: 19_000,
    })).toThrow('decision is not pending');
  });

  it('rejects backwards server time', () => {
    expect(() => advanceRtmDecision(initial(), {
      kind: 'EXERCISE',
      actorTeamId: 'former-team',
      expectedRevision: 0,
      nowMs: 999,
    })).toThrow('server time moved backwards');
  });

  it('rejects corrupted pending deadline state', () => {
    expect(() => advanceRtmDecision({
      ...initial(),
      deadlineAtMs: 16_001,
    }, {
      kind: 'EXPIRE',
      expectedRevision: 0,
      nowMs: 16_001,
    })).toThrow('invalid pending state');
  });

  it('rejects corrupted monetary history', () => {
    expect(() => advanceRtmDecision({
      ...exercise(),
      currentPrice: '125.00',
    }, {
      kind: 'KEEP_PRICE',
      actorTeamId: 'highest-bidder',
      expectedRevision: 1,
      nowMs: 3_000,
    })).toThrow('invalid price history');
  });

  it('rejects a conflict between former team and highest bidder', () => {
    expect(() => startRtmDecision({
      auctionId: 'auction-1',
      auctionPlayerId: 'player-1',
      formerTeamId: 'same-team',
      highestBidderTeamId: 'same-team',
      highestBidPrice: '100.00',
      nowMs: 1_000,
    })).toThrow('former team already holds highest bid');
  });
});
