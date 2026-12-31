import { describe, expect, it } from 'vitest';

import {
  planFreshSquadReauctionPause,
  recoverFreshSquadReauctionPause,
  planFreshSquadReauctionResume,
} from './fresh-squad-reauction-pause.policy.js';

type Input =
  Parameters<typeof planFreshSquadReauctionPause>[0];

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function active(): Input {
  return {
    auctionId: id(1),
    roundId: id(2),
    roundStatus: 'ACTIVE',
    originalLivePlayerCount: 0,
    now: new Date(20000),
    auction: {
      status: 'ACTIVE',
      phase: 'BIDDING',
      emergencyPausedAt: null,
      emergencyPauseRemainingMs: null,
      emergencyPausePhase: null,
      emergencyPausePlayerId: null,
      preparationEndsAt: null,
    },
    attempts: [{
      id: id(3),
      auctionId: id(1),
      roundId: id(2),
      auctionPlayerId: id(4),
      status: 'LIVE',
      biddingStartedAt: new Date(5000),
      biddingEndsAt: new Date(35000),
      completedAt: null,
      teamId: null,
      soldPrice: null,
    }],
  };
}

function paused(): Input {
  const input = active();

  return {
    ...input,
    now: new Date(100000),
    auction: {
      ...input.auction,
      status: 'PAUSED',
      emergencyPausedAt: new Date(20000),
      emergencyPauseRemainingMs: 15000,
      emergencyPausePhase: 'BIDDING',
      emergencyPausePlayerId: id(4),
    },
  };
}

describe('Fresh Squad reauction emergency pause', () => {
  it('captures exact remaining milliseconds', () => {
    expect(planFreshSquadReauctionPause(active()))
      .toMatchObject({
        status: 'PAUSED',
        remainingMs: 15000,
        biddingEndsAt: null,
      });
  });

  it('preserves original player and separate attempt identity', () => {
    expect(planFreshSquadReauctionPause(active()))
      .toMatchObject({
        attemptId: id(3),
        auctionPlayerId: id(4),
        emergencyPausePlayerId: id(4),
      });
  });

  it('recovers the persisted remaining duration', () => {
    expect(recoverFreshSquadReauctionPause(paused()))
      .toMatchObject({
        remainingMs: 15000,
        biddingEndsAt: null,
        attemptId: id(3),
      });
  });

  it('restores the exact timer after a long pause', () => {
    expect(planFreshSquadReauctionResume(paused()))
      .toMatchObject({
        status: 'ACTIVE',
        biddingEndsAt: new Date(115000).toISOString(),
        emergencyPausedAt: null,
        emergencyPauseRemainingMs: null,
        emergencyPausePhase: null,
        emergencyPausePlayerId: null,
      });
  });

  it('does not charge elapsed paused time', () => {
    const input = paused();

    expect(recoverFreshSquadReauctionPause({
      ...input,
      now: new Date(10000000),
    })).toEqual(recoverFreshSquadReauctionPause(input));
  });

  it('preserves one remaining millisecond', () => {
    expect(planFreshSquadReauctionPause({
      ...active(),
      now: new Date(34999),
    }).remainingMs).toBe(1);
  });

  it('does not mutate persisted input', () => {
    const input = paused();
    const before = structuredClone(input);

    planFreshSquadReauctionResume(input);

    expect(input).toEqual(before);
  });

  it('returns immutable pause and resume plans', () => {
    expect(Object.isFrozen(
      planFreshSquadReauctionPause(active()),
    )).toBe(true);

    expect(Object.isFrozen(
      planFreshSquadReauctionResume(paused()),
    )).toBe(true);
  });

  const invalidActive: Array<[
    string,
    (input: Input) => Input,
  ]> = [
    ['expired timer', x => ({
      ...x, now: new Date(35000),
    })],
    ['foreign round', x => ({
      ...x, roundId: id(99),
    })],
    ['foreign auction', x => ({
      ...x, auctionId: id(99),
    })],
    ['inactive round', x => ({
      ...x, roundStatus: 'COMPLETED',
    })],
    ['original live player', x => ({
      ...x, originalLivePlayerCount: 1,
    })],
    ['missing attempt', x => ({
      ...x, attempts: [],
    })],
    ['multiple live attempts', x => ({
      ...x, attempts: [...x.attempts, ...x.attempts],
    })],
    ['queued attempt', x => ({
      ...x,
      attempts: [{ ...x.attempts[0], status: 'QUEUED' }],
    })],
    ['settled attempt', x => ({
      ...x,
      attempts: [{
        ...x.attempts[0], completedAt: new Date(10000),
      }],
    })],
    ['assigned team', x => ({
      ...x,
      attempts: [{ ...x.attempts[0], teamId: id(8) }],
    })],
    ['sale price', x => ({
      ...x,
      attempts: [{ ...x.attempts[0], soldPrice: '100.00' }],
    })],
    ['excessive timer', x => ({
      ...x,
      attempts: [{
        ...x.attempts[0], biddingEndsAt: new Date(50001),
      }],
    })],
    ['missing deadline', x => ({
      ...x,
      attempts: [{
        ...x.attempts[0], biddingEndsAt: null,
      }],
    })],
    ['unexpected pause metadata', x => ({
      ...x,
      auction: {
        ...x.auction, emergencyPauseRemainingMs: 100,
      },
    })],
    ['wrong phase', x => ({
      ...x,
      auction: { ...x.auction, phase: 'SET_PREPARATION' },
    })],
  ];

  it.each(invalidActive)('rejects %s', (_, mutate) => {
    expect(() =>
      planFreshSquadReauctionPause(mutate(active())),
    ).toThrow();
  });

  const invalidPaused: Array<[
    string,
    (input: Input) => Input,
  ]> = [
    ['wrong original player', x => ({
      ...x,
      auction: { ...x.auction, emergencyPausePlayerId: id(99) },
    })],
    ['attempt ID used as player ID', x => ({
      ...x,
      auction: { ...x.auction, emergencyPausePlayerId: id(3) },
    })],
    ['corrupted duration', x => ({
      ...x,
      auction: { ...x.auction, emergencyPauseRemainingMs: 14999 },
    })],
    ['missing pause timestamp', x => ({
      ...x,
      auction: { ...x.auction, emergencyPausedAt: null },
    })],
    ['future pause timestamp', x => ({
      ...x,
      auction: { ...x.auction, emergencyPausedAt: new Date(200000) },
    })],
    ['pause before attempt started', x => ({
      ...x,
      auction: { ...x.auction, emergencyPausedAt: new Date(4000) },
    })],
    ['legacy pause without metadata', x => ({
      ...x,
      auction: { ...active().auction, status: 'PAUSED' },
    })],
    ['already active auction', x => ({
      ...x,
      auction: { ...x.auction, status: 'ACTIVE' },
    })],
  ];

  it.each(invalidPaused)('rejects recovery: %s', (_, mutate) => {
    expect(() =>
      recoverFreshSquadReauctionPause(mutate(paused())),
    ).toThrow();

    expect(() =>
      planFreshSquadReauctionResume(mutate(paused())),
    ).toThrow();
  });
});
