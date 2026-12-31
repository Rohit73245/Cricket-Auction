import { describe, expect, it } from 'vitest';

import {
  isFreshSquadTimerExpired,
  planFreshSquadQueueProgression,
} from './fresh-squad-live-timer.policy.js';

const now = new Date('2026-12-30T12:00:00.000Z');

describe('Fresh Squad live timer policy', () => {
  it('does not expire before the deadline', () => {
    expect(isFreshSquadTimerExpired(
      new Date(now.getTime() + 1), now,
    )).toBe(false);
  });

  it('expires exactly at the deadline', () => {
    expect(isFreshSquadTimerExpired(now, now)).toBe(true);
  });

  it('expires after the deadline', () => {
    expect(isFreshSquadTimerExpired(
      new Date(now.getTime() - 1), now,
    )).toBe(true);
  });

  it('rejects an invalid deadline', () => {
    expect(() => isFreshSquadTimerExpired(
      new Date(NaN), now,
    )).toThrow();
  });

  it('rejects an invalid current time', () => {
    expect(() => isFreshSquadTimerExpired(
      now, new Date(NaN),
    )).toThrow();
  });

  it('starts the next All Players bidding window', () => {
    const result = planFreshSquadQueueProgression(
      'ALL_PLAYERS', null,
      { id: 'player-2', setNumber: null }, now,
    );

    expect(result).toMatchObject({
      status: 'ACTIVE',
      phase: 'BIDDING',
      livePlayerId: 'player-2',
      currentSetNumber: null,
      preparationEndsAt: null,
      biddingStartedAt: now,
      biddingEndsAt: new Date(now.getTime() + 30_000),
    });
  });

  it('continues bidding within the same set', () => {
    const result = planFreshSquadQueueProgression(
      'SET_WISE', 2,
      { id: 'player-2', setNumber: 2 }, now,
    );

    expect(result.phase).toBe('BIDDING');
    expect(result.currentSetNumber).toBe(2);
    expect(result.biddingEndsAt).toEqual(
      new Date(now.getTime() + 30_000),
    );
  });

  it('prepares the next set for sixty seconds', () => {
    const result = planFreshSquadQueueProgression(
      'SET_WISE', 2,
      { id: 'player-3', setNumber: 3 }, now,
    );

    expect(result).toMatchObject({
      status: 'ACTIVE',
      phase: 'SET_PREPARATION',
      currentSetNumber: 3,
      preparationEndsAt: new Date(now.getTime() + 60_000),
      livePlayerId: null,
      biddingEndsAt: null,
    });
  });

  it('supports nonconsecutive official set numbers', () => {
    const result = planFreshSquadQueueProgression(
      'SET_WISE', 2,
      { id: 'player-3', setNumber: 7 }, now,
    );

    expect(result.currentSetNumber).toBe(7);
    expect(result.phase).toBe('SET_PREPARATION');
  });

  it('completes an exhausted All Players queue', () => {
    expect(planFreshSquadQueueProgression(
      'ALL_PLAYERS', null, null, now,
    )).toMatchObject({
      status: 'COMPLETED',
      phase: 'FINISHED',
      livePlayerId: null,
      biddingEndsAt: null,
      preparationEndsAt: null,
    });
  });

  it('completes an exhausted Set Wise queue', () => {
    expect(planFreshSquadQueueProgression(
      'SET_WISE', 3, null, now,
    )).toMatchObject({
      status: 'COMPLETED',
      phase: 'FINISHED',
      currentSetNumber: null,
    });
  });

  it('rejects backward set progression', () => {
    expect(() => planFreshSquadQueueProgression(
      'SET_WISE', 3,
      { id: 'player-2', setNumber: 2 }, now,
    )).toThrow();
  });

  it.each([null, 0, -1, 1.5, NaN, Infinity])(
    'rejects invalid next set %s',
    setNumber => {
      expect(() => planFreshSquadQueueProgression(
        'SET_WISE', 1,
        { id: 'player-2', setNumber }, now,
      )).toThrow();
    },
  );

  it.each([null, 0, -1, 1.5, NaN, Infinity])(
    'rejects invalid current set %s',
    currentSet => {
      expect(() => planFreshSquadQueueProgression(
        'SET_WISE', currentSet, null, now,
      )).toThrow();
    },
  );

  it('rejects a set in All Players mode', () => {
    expect(() => planFreshSquadQueueProgression(
      'ALL_PLAYERS', null,
      { id: 'player-2', setNumber: 1 }, now,
    )).toThrow();
  });

  it('rejects an active set in All Players mode', () => {
    expect(() => planFreshSquadQueueProgression(
      'ALL_PLAYERS', 1, null, now,
    )).toThrow();
  });

  it('rejects an empty player identity', () => {
    expect(() => planFreshSquadQueueProgression(
      'ALL_PLAYERS', null,
      { id: '', setNumber: null }, now,
    )).toThrow();
  });

  it('rejects an invalid progression timestamp', () => {
    expect(() => planFreshSquadQueueProgression(
      'ALL_PLAYERS', null, null, new Date(NaN),
    )).toThrow();
  });

  it('does not mutate the supplied timestamp', () => {
    const original = now.getTime();

    planFreshSquadQueueProgression(
      'ALL_PLAYERS', null,
      { id: 'player-2', setNumber: null }, now,
    );

    expect(now.getTime()).toBe(original);
  });
});
