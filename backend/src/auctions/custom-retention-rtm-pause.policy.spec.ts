import { describe, expect, it } from 'vitest';

import {
  startRtmDecision,
  advanceRtmDecision,
  type RtmDecisionState,
} from './custom-retention-rtm-decision.js';

import {
  captureRtmPause,
  restoreRtmPause,
} from './custom-retention-rtm-pause.policy.js';

function exerciseState(): RtmDecisionState {
  return startRtmDecision({
    auctionId: 'auction',
    auctionPlayerId: 'player',
    formerTeamId: 'former',
    highestBidderTeamId: 'highest',
    highestBidPrice: '5000000.00',
    nowMs: 100000,
  });
}

function finalPriceState(): RtmDecisionState {
  return advanceRtmDecision(exerciseState(), {
    kind: 'EXERCISE',
    actorTeamId: 'former',
    expectedRevision: 0,
    nowMs: 101000,
  });
}

function matchState(): RtmDecisionState {
  return advanceRtmDecision(finalPriceState(), {
    kind: 'RAISE_PRICE',
    actorTeamId: 'highest',
    expectedRevision: 1,
    nowMs: 102000,
    finalPrice: '6000000.00',
  }, () => undefined);
}

describe('RTM emergency pause clock', () => {
  for (const fixture of [
    exerciseState,
    finalPriceState,
    matchState,
  ]) {
    it('preserves exact remaining time: ' + fixture().phase, () => {
      const state = fixture();
      const pause = captureRtmPause(state, state.openedAtMs + 4321);
      const resumed = restoreRtmPause(state, pause, 200000);

      expect(pause.remainingMs).toBe(10679);
      expect(resumed.deadlineAtMs).toBe(210679);
      expect(resumed.revision).toBe(state.revision + 1);
      expect(resumed.phase).toBe(state.phase);
      expect(resumed.currentPrice).toBe(state.currentPrice);
      expect(resumed.initialPrice).toBe(state.initialPrice);
      expect(resumed.formerTeamId).toBe(state.formerTeamId);
      expect(resumed.highestBidderTeamId).toBe(state.highestBidderTeamId);
    });
  }

  it('rejects expired windows', () => {
    expect(() => captureRtmPause(exerciseState(), 115000)).toThrow();
  });

  it('rejects clocks before the window', () => {
    expect(() => captureRtmPause(exerciseState(), 99999)).toThrow();
  });

  it('rejects resolved decisions', () => {
    const resolved = advanceRtmDecision(exerciseState(), {
      kind: 'DECLINE',
      actorTeamId: 'former',
      expectedRevision: 0,
      nowMs: 101000,
    });

    expect(() => captureRtmPause(resolved, 102000)).toThrow();
  });

  it('rejects mismatched player bindings', () => {
    const state = exerciseState();
    const pause = captureRtmPause(state, 101000);

    expect(() => restoreRtmPause(state, {
      ...pause,
      auctionPlayerId: 'different',
    }, 200000)).toThrow();
  });

  it('rejects manipulated remaining time', () => {
    const state = exerciseState();
    const pause = captureRtmPause(state, 101000);

    expect(() => restoreRtmPause(state, {
      ...pause,
      remainingMs: 15000,
    }, 200000)).toThrow();
  });

  it('rejects backwards resume time', () => {
    const state = exerciseState();
    const pause = captureRtmPause(state, 101000);

    expect(() => restoreRtmPause(state, pause, 100999)).toThrow();
  });

  it('rejects stale pause revisions after restoration', () => {
    const state = exerciseState();
    const pause = captureRtmPause(state, 101000);
    const resumed = restoreRtmPause(state, pause, 200000);

    expect(() => restoreRtmPause(resumed, pause, 300000)).toThrow();
  });

  it('supports repeated legitimate pauses', () => {
    const state = matchState();
    const first = captureRtmPause(state, 105000);
    const resumed = restoreRtmPause(state, first, 200000);
    const second = captureRtmPause(resumed, 202000);
    const final = restoreRtmPause(resumed, second, 300000);

    expect(second.remainingMs).toBe(10000);
    expect(final.deadlineAtMs).toBe(310000);
    expect(final.currentPrice).toBe('6000000.00');
  });

  it('rejects stale commands after resume', () => {
    const state = exerciseState();
    const pause = captureRtmPause(state, 101000);
    const resumed = restoreRtmPause(state, pause, 200000);

    expect(() => advanceRtmDecision(resumed, {
      kind: 'EXERCISE',
      actorTeamId: 'former',
      expectedRevision: state.revision,
      nowMs: 201000,
    })).toThrow();
  });

  it('accepts valid commands after resume', () => {
    const state = matchState();
    const pause = captureRtmPause(state, 105000);
    const resumed = restoreRtmPause(state, pause, 200000);

    const result = advanceRtmDecision(resumed, {
      kind: 'MATCH',
      actorTeamId: 'former',
      expectedRevision: resumed.revision,
      nowMs: 201000,
    });

    expect(result.outcome).toBe('FORMER_TEAM_MATCHED');
    expect(result.currentPrice).toBe('6000000.00');
  });
});
