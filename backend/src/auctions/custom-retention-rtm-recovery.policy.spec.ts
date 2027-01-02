import { describe, expect, it } from 'vitest';

import {
  startRtmDecision,
  advanceRtmDecision,
} from './custom-retention-rtm-decision.js';

import {
  recoverRtmDecision,
  type RtmRecoveryAuction,
} from './custom-retention-rtm-recovery.policy.js';

const active: RtmRecoveryAuction = {
  id: 'auction',
  status: 'ACTIVE',
  phase: 'BIDDING',
  emergencyPausedAt: null,
  emergencyPauseRemainingMs: null,
  emergencyPausePhase: null,
  emergencyPausePlayerId: null,
};

const paused: RtmRecoveryAuction = {
  ...active,
  status: 'PAUSED',
  emergencyPausedAt: new Date(104000),
  emergencyPauseRemainingMs: 11000,
  emergencyPausePhase: 'BIDDING',
  emergencyPausePlayerId: 'player',
};

function fixture() {
  return startRtmDecision({
    auctionId: 'auction',
    auctionPlayerId: 'player',
    formerTeamId: 'former',
    highestBidderTeamId: 'highest',
    highestBidPrice: '5000000.00',
    nowMs: 100000,
  });
}

describe('RTM recovery projection', () => {
  it('recovers active remaining time', () => {
    const result = recoverRtmDecision(
      active, 'player', fixture(), 104000,
    );
    expect(result.remainingMs).toBe(11000);
    expect(result.paused).toBe(false);
    expect(result.deadlineAtMs).toBe(115000);
  });

  it('recovers expired decisions without mutating them', () => {
    const state = fixture();
    const result = recoverRtmDecision(
      active, 'player', state, 200000,
    );
    expect(result.expired).toBe(true);
    expect(result.remainingMs).toBe(0);
    expect(state.revision).toBe(0);
  });

  it('recovers a frozen clock after a long disconnect', () => {
    const result = recoverRtmDecision(
      paused, 'player', fixture(), 900000,
    );
    expect(result.remainingMs).toBe(11000);
    expect(result.deadlineAtMs).toBeNull();
    expect(result.expired).toBe(false);
    expect(result.paused).toBe(true);
  });

  it('rejects a mismatched auction', () => {
    expect(() => recoverRtmDecision(
      {...active, id: 'other'},
      'player', fixture(), 104000,
    )).toThrow();
  });

  it('rejects a mismatched live player', () => {
    expect(() => recoverRtmDecision(
      active, 'other', fixture(), 104000,
    )).toThrow();
  });

  it('rejects a manipulated frozen duration', () => {
    expect(() => recoverRtmDecision(
      {...paused, emergencyPauseRemainingMs: 15000},
      'player', fixture(), 200000,
    )).toThrow();
  });

  it('rejects incomplete pause metadata', () => {
    expect(() => recoverRtmDecision(
      {...paused, emergencyPausedAt: null},
      'player', fixture(), 200000,
    )).toThrow();
  });

  it('rejects stale pause metadata on an active auction', () => {
    expect(() => recoverRtmDecision(
      {...paused, status: 'ACTIVE'},
      'player', fixture(), 200000,
    )).toThrow();
  });

  it('rejects future pause timestamps', () => {
    expect(() => recoverRtmDecision(
      paused, 'player', fixture(), 103000,
    )).toThrow();
  });

  it('rejects a non-bidding auction phase', () => {
    expect(() => recoverRtmDecision(
      {...active, phase: 'IDLE'},
      'player', fixture(), 104000,
    )).toThrow();
  });

  it('rejects resolved decisions', () => {
    const state = advanceRtmDecision(fixture(), {
      kind: 'DECLINE',
      actorTeamId: 'former',
      expectedRevision: 0,
      nowMs: 101000,
    });
    expect(() => recoverRtmDecision(
      active, 'player', state, 104000,
    )).toThrow();
  });

  it('preserves the increased price in the match window', () => {
    const exercised = advanceRtmDecision(fixture(), {
      kind: 'EXERCISE',
      actorTeamId: 'former',
      expectedRevision: 0,
      nowMs: 101000,
    });

    const matching = advanceRtmDecision(exercised, {
      kind: 'RAISE_PRICE',
      actorTeamId: 'highest',
      expectedRevision: 1,
      nowMs: 102000,
      finalPrice: '6000000.00',
    }, () => undefined);

    const result = recoverRtmDecision(
      active, 'player', matching, 104000,
    );

    expect(result.phase).toBe('FORMER_TEAM_MATCH');
    expect(result.currentPrice).toBe('6000000.00');
    expect(result.remainingMs).toBe(13000);
    expect(result.revision).toBe(2);
  });
});
