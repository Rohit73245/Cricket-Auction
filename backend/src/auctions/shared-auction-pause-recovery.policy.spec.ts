import { describe, expect, it } from 'vitest';

import {
  recoverAuctionEmergencyPause,
  type PersistedAuctionPauseState,
} from './shared-auction-pause-recovery.policy.js';

const pausedAt = new Date('2026-12-30T09:00:00.000Z');

const later = new Date('2026-12-31T09:00:00.000Z');

const deadline = new Date(pausedAt.getTime() + 18432);

const player = {
  id: 'player-1',
  biddingEndsAt: deadline,
};

const bidding: PersistedAuctionPauseState = {
  status: 'PAUSED',
  phase: 'BIDDING',
  emergencyPausedAt: pausedAt,
  emergencyPauseRemainingMs: 18432,
  emergencyPausePhase: 'BIDDING',
  emergencyPausePlayerId: player.id,
  preparationEndsAt: null,
};

const preparation: PersistedAuctionPauseState = {
  ...bidding,
  phase: 'SET_PREPARATION',
  emergencyPausePhase: 'SET_PREPARATION',
  emergencyPauseRemainingMs: 45678,
  emergencyPausePlayerId: null,
  preparationEndsAt: new Date(pausedAt.getTime() + 45678),
};

const clear = {
  emergencyPausedAt: null,
  emergencyPauseRemainingMs: null,
  emergencyPausePhase: null,
  emergencyPausePlayerId: null,
};

describe('Persistent emergency pause recovery', () => {
  it('recovers exact frozen bidding milliseconds', () => {
    expect(
      recoverAuctionEmergencyPause(bidding, [player], later),
    ).toEqual({
      status: 'PAUSED',
      phase: 'BIDDING',
      livePlayerId: player.id,
      emergencyPausedAt: pausedAt.toISOString(),
      remainingMs: 18432,
      biddingEndsAt: null,
      preparationEndsAt: null,
    });
  });

  it('recovers exact frozen preparation milliseconds', () => {
    expect(
      recoverAuctionEmergencyPause(preparation, [], later),
    ).toEqual({
      status: 'PAUSED',
      phase: 'SET_PREPARATION',
      livePlayerId: null,
      emergencyPausedAt: pausedAt.toISOString(),
      remainingMs: 45678,
      biddingEndsAt: null,
      preparationEndsAt: null,
    });
  });

  it('returns identical recovery after elapsed wall-clock time', () => {
    const first = recoverAuctionEmergencyPause(
      bidding, [player], pausedAt,
    );

    const second = recoverAuctionEmergencyPause(
      bidding, [player], later,
    );

    expect(second).toEqual(first);
  });

  it('does not mutate persisted input', () => {
    const original = structuredClone(bidding);

    recoverAuctionEmergencyPause(bidding, [player], later);

    expect(bidding).toEqual(original);
  });

  it('returns an immutable recovery projection', () => {
    expect(Object.isFrozen(
      recoverAuctionEmergencyPause(bidding, [player], later),
    )).toBe(true);
  });

  it('returns null for an active auction without pause metadata', () => {
    expect(recoverAuctionEmergencyPause(
      { ...bidding, ...clear, status: 'ACTIVE' },
      [player],
      later,
    )).toBeNull();
  });

  it('preserves legacy pause compatibility', () => {
    expect(recoverAuctionEmergencyPause(
      { ...bidding, ...clear },
      [player],
      later,
    )).toBeNull();
  });

  it.each([
    { status: 'ACTIVE' },
    { status: 'COMPLETED' },
    { emergencyPausedAt: null },
    { emergencyPausedAt: new Date(NaN) },
    { emergencyPausedAt: new Date('2027-01-01') },
    { emergencyPauseRemainingMs: null },
    { emergencyPauseRemainingMs: 0 },
    { emergencyPauseRemainingMs: -1 },
    { emergencyPauseRemainingMs: 1.5 },
    { emergencyPauseRemainingMs: NaN },
    { emergencyPauseRemainingMs: 30001 },
    { emergencyPauseRemainingMs: 18431 },
    { emergencyPausePhase: null },
    { emergencyPausePhase: 'SET_PREPARATION' },
    { emergencyPausePlayerId: null },
    { emergencyPausePlayerId: '' },
    { emergencyPausePlayerId: 'different-player' },
    { preparationEndsAt: deadline },
    { phase: 'FINISHED', emergencyPausePhase: 'FINISHED' },
  ])('rejects inconsistent bidding state %j', state => {
    expect(() => recoverAuctionEmergencyPause(
      { ...bidding, ...state },
      [player],
      later,
    )).toThrow('Invalid persisted emergency pause recovery state');
  });

  it('rejects a missing live player', () => {
    expect(() => recoverAuctionEmergencyPause(
      bidding, [], later,
    )).toThrow();
  });

  it('rejects multiple live players', () => {
    expect(() => recoverAuctionEmergencyPause(
      bidding,
      [player, { ...player, id: 'player-2' }],
      later,
    )).toThrow();
  });

  it('rejects a missing bidding deadline', () => {
    expect(() => recoverAuctionEmergencyPause(
      bidding,
      [{ ...player, biddingEndsAt: null }],
      later,
    )).toThrow();
  });

  it('rejects an invalid bidding deadline', () => {
    expect(() => recoverAuctionEmergencyPause(
      bidding,
      [{ ...player, biddingEndsAt: new Date(NaN) }],
      later,
    )).toThrow();
  });

  it.each([
    { emergencyPauseRemainingMs: 60001 },
    { emergencyPausePlayerId: 'player-1' },
    { preparationEndsAt: null },
    { preparationEndsAt: new Date(NaN) },
    { preparationEndsAt: deadline },
  ])('rejects inconsistent preparation state %j', state => {
    expect(() => recoverAuctionEmergencyPause(
      { ...preparation, ...state },
      [],
      later,
    )).toThrow();
  });

  it('rejects a live player during preparation', () => {
    expect(() => recoverAuctionEmergencyPause(
      preparation, [player], later,
    )).toThrow();
  });

  it('rejects an invalid recovery clock', () => {
    expect(() => recoverAuctionEmergencyPause(
      bidding, [player], new Date(NaN),
    )).toThrow();
  });
});
