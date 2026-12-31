import { describe, expect, it } from 'vitest';

import {
  assertSharedAuctionMutationAllowed,
} from './shared-auction-mutation.policy.js';

describe('Shared auction emergency mutation protection', () => {
  for (const phase of [
    'BIDDING',
    'SET_PREPARATION',
  ] as const) {
    describe(phase, () => {
      const active = {
        status: 'ACTIVE',
        phase,
        emergencyPausedAt: null,
        emergencyPauseRemainingMs: null,
        emergencyPausePhase: null,
        emergencyPausePlayerId: null,
      };

      it('allows active state without pause metadata', () => {
        expect(() =>
          assertSharedAuctionMutationAllowed(active, phase),
        ).not.toThrow();
      });

      it.each([
        'PAUSED',
        'DRAFT',
        'COMPLETED',
        'CANCELLED',
        undefined,
        null,
      ])('rejects non-active status %s', status => {
        expect(() =>
          assertSharedAuctionMutationAllowed(
            { ...active, status },
            phase,
          ),
        ).toThrow('requires an active matching phase');
      });

      it.each([
        'IDLE',
        'FINISHED',
        'UNSOLD_NOMINATION',
        'FINAL_REVIEW',
        undefined,
        null,
        phase === 'BIDDING'
          ? 'SET_PREPARATION'
          : 'BIDDING',
      ])('rejects mismatched phase %s', otherPhase => {
        expect(() =>
          assertSharedAuctionMutationAllowed(
            { ...active, phase: otherPhase },
            phase,
          ),
        ).toThrow('requires an active matching phase');
      });

      it.each([
        { emergencyPausedAt: new Date() },
        { emergencyPauseRemainingMs: 12345 },
        { emergencyPausePhase: phase },
        { emergencyPausePlayerId: 'player-1' },
        { emergencyPausedAt: undefined },
        { emergencyPauseRemainingMs: undefined },
        { emergencyPausePhase: undefined },
        { emergencyPausePlayerId: undefined },
        { emergencyPauseRemainingMs: 0 },
      ])('rejects inconsistent metadata %j', metadata => {
        expect(() =>
          assertSharedAuctionMutationAllowed(
            { ...active, ...metadata },
            phase,
          ),
        ).toThrow('blocked by emergency pause metadata');
      });

      it('rejects missing auction state', () => {
        expect(() =>
          assertSharedAuctionMutationAllowed(
            undefined,
            phase,
          ),
        ).toThrow('requires an active matching phase');
      });

      it('rejects null auction state', () => {
        expect(() =>
          assertSharedAuctionMutationAllowed(null, phase),
        ).toThrow('requires an active matching phase');
      });

      it('does not mutate persisted state', () => {
        const frozen = Object.freeze({ ...active });

        assertSharedAuctionMutationAllowed(frozen, phase);

        expect(frozen).toEqual(active);
      });
    });
  }
});
