import { describe, expect, it } from 'vitest';

import {
  FRESH_SQUAD_BIDDING_MS,
  FRESH_SQUAD_PREPARATION_MS,
} from './fresh-squad-live-timer.policy.js';

import {
  recoverAuctionEmergencyPause,
} from './shared-auction-pause-recovery.policy.js';

const pausedAt = new Date('2026-12-30T09:00:00.000Z');

function biddingFixture(remainingMs: number) {
  const player = {
    id: 'player-1',
    biddingEndsAt: new Date(pausedAt.getTime() + remainingMs),
  };

  const auction = {
    status: 'PAUSED',
    phase: 'BIDDING',
    emergencyPausedAt: pausedAt,
    emergencyPauseRemainingMs: remainingMs,
    emergencyPausePhase: 'BIDDING',
    emergencyPausePlayerId: player.id,
    preparationEndsAt: null,
  };

  return { auction, player };
}

describe('Approved live bidding duration boundaries', () => {
  it('uses exactly fifteen seconds for live bidding', () => {
    expect(FRESH_SQUAD_BIDDING_MS).toBe(15000);
  });

  it('preserves sixty seconds for set preparation', () => {
    expect(FRESH_SQUAD_PREPARATION_MS).toBe(60000);
  });

  it.each([1, 15000])(
    'recovers a valid frozen bidding duration of %i ms',
    remainingMs => {
      const { auction, player } = biddingFixture(remainingMs);

      expect(
        recoverAuctionEmergencyPause(
          auction, [player], pausedAt,
        ),
      ).toMatchObject({
        remainingMs,
        biddingEndsAt: null,
      });
    },
  );

  it.each([15001, 30000])(
    'rejects excessive frozen bidding of %i ms',
    remainingMs => {
      const { auction, player } = biddingFixture(remainingMs);

      expect(() => recoverAuctionEmergencyPause(
        auction, [player], pausedAt,
      )).toThrow('Invalid persisted emergency pause recovery state');
    },
  );

  it('still recovers a full sixty-second preparation pause', () => {
    const auction = {
      status: 'PAUSED',
      phase: 'SET_PREPARATION',
      emergencyPausedAt: pausedAt,
      emergencyPauseRemainingMs: 60000,
      emergencyPausePhase: 'SET_PREPARATION',
      emergencyPausePlayerId: null,
      preparationEndsAt: new Date(pausedAt.getTime() + 60000),
    };

    expect(recoverAuctionEmergencyPause(
      auction, [], pausedAt,
    )).toMatchObject({
      remainingMs: 60000,
      preparationEndsAt: null,
    });
  });
});
