import { describe, expect, it } from 'vitest';

import {
  assertLegacyAutomaticCompletionAllowed,
  isSharedAuctionSchedulerEligible,
} from './shared-auction-scheduler.policy.js';

import type {
  SharedSchedulerPhase,
} from './shared-auction-scheduler.policy.js';

const phases = [
  'BIDDING',
  'SET_PREPARATION',
] as const;

describe('Shared auction scheduler eligibility', () => {
  for (const phase of phases) {
    const legacy = {
      format: null,
      status: 'ACTIVE',
      phase,
    };

    describe(phase, () => {
      it('allows active legacy auctions', () => {
        expect(
          isSharedAuctionSchedulerEligible(legacy, phase),
        ).toBe(true);
      });

      it.each([
        'PAUSED',
        'DRAFT',
        'COMPLETED',
        'CANCELLED',
        undefined,
        null,
      ])('rejects status %s', status => {
        expect(
          isSharedAuctionSchedulerEligible(
            { ...legacy, status },
            phase,
          ),
        ).toBe(false);
      });

      it.each([
        'FRESH_SQUAD',
        'OFFICIAL_RETENTION',
        'CUSTOM_RETENTION',
        'UNKNOWN',
        undefined,
      ])('rejects format %s', format => {
        expect(
          isSharedAuctionSchedulerEligible(
            { ...legacy, format },
            phase,
          ),
        ).toBe(false);
      });

      it('blocks official Fresh Squad activation', () => {
        expect(
          isSharedAuctionSchedulerEligible(
            {
              ...legacy,
              format: 'FRESH_SQUAD',
              mode: 'EXISTING_LEAGUE',
            },
            phase,
          ),
        ).toBe(false);
      });

      it('blocks custom Fresh Squad activation', () => {
        expect(
          isSharedAuctionSchedulerEligible(
            {
              ...legacy,
              format: 'FRESH_SQUAD',
              mode: 'CUSTOM',
            },
            phase,
          ),
        ).toBe(false);
      });

      it.each([
        'IDLE',
        'FINISHED',
        'UNSOLD_NOMINATION',
        'FINAL_REVIEW',
        undefined,
        null,
      ])('rejects phase %s', invalidPhase => {
        expect(
          isSharedAuctionSchedulerEligible(
            { ...legacy, phase: invalidPhase },
            phase,
          ),
        ).toBe(false);
      });

      it('rejects the other timer phase', () => {
        expect(
          isSharedAuctionSchedulerEligible(
            {
              ...legacy,
              phase: phase === 'BIDDING'
                ? 'SET_PREPARATION'
                : 'BIDDING',
            },
            phase,
          ),
        ).toBe(false);
      });

      it('rejects missing auction state', () => {
        expect(
          isSharedAuctionSchedulerEligible(null, phase),
        ).toBe(false);

        expect(
          isSharedAuctionSchedulerEligible(undefined, phase),
        ).toBe(false);
      });

      it('rejects an unsupported scheduler phase', () => {
        expect(
          isSharedAuctionSchedulerEligible(
            { ...legacy, phase: 'FINISHED' },
            'FINISHED' as SharedSchedulerPhase,
          ),
        ).toBe(false);
      });

      it('does not mutate the auction state', () => {
        const state = Object.freeze({ ...legacy });

        expect(
          isSharedAuctionSchedulerEligible(state, phase),
        ).toBe(true);

        expect(state).toEqual(legacy);
      });
    });
  }
});


describe('Legacy automatic completion boundary', () => {
  const activeLegacy = {
    format: null,
    status: 'ACTIVE',
    phase: 'BIDDING',
  };

  it('allows completion of an active legacy bidding auction', () => {
    expect(() =>
      assertLegacyAutomaticCompletionAllowed(activeLegacy),
    ).not.toThrow();
  });

  it.each([
    'FRESH_SQUAD',
    'OFFICIAL_RETENTION',
    'CUSTOM_RETENTION',
    'UNKNOWN',
    undefined,
  ])('blocks completion for format %s', format => {
    expect(() =>
      assertLegacyAutomaticCompletionAllowed({
        ...activeLegacy,
        format,
      }),
    ).toThrow('Automatic legacy completion is not allowed');
  });

  it.each([
    'PAUSED',
    'COMPLETED',
    'CANCELLED',
    'DRAFT',
  ])('blocks completion for status %s', status => {
    expect(() =>
      assertLegacyAutomaticCompletionAllowed({
        ...activeLegacy,
        status,
      }),
    ).toThrow('Automatic legacy completion is not allowed');
  });

  it('blocks completion during set preparation', () => {
    expect(() =>
      assertLegacyAutomaticCompletionAllowed({
        ...activeLegacy,
        phase: 'SET_PREPARATION',
      }),
    ).toThrow('Automatic legacy completion is not allowed');
  });

  it('blocks completion without a locked auction state', () => {
    expect(() =>
      assertLegacyAutomaticCompletionAllowed(null),
    ).toThrow('Automatic legacy completion is not allowed');
  });
});


describe('Independent legacy closure authorization', () => {
  const activeLegacy = {
    format: null,
    status: 'ACTIVE',
    phase: 'BIDDING',
  };

  it.each([
    {
      format: 'FRESH_SQUAD',
      mode: 'EXISTING_LEAGUE',
    },
    {
      format: 'FRESH_SQUAD',
      mode: 'CUSTOM',
    },
    {
      format: 'OFFICIAL_RETENTION',
      mode: 'EXISTING_LEAGUE',
    },
    {
      format: 'CUSTOM_RETENTION',
      mode: 'EXISTING_LEAGUE',
    },
    {
      format: 'CUSTOM_RETENTION',
      mode: 'CUSTOM',
    },
  ])('blocks direct closure for $format / $mode', state => {
    expect(() =>
      assertLegacyAutomaticCompletionAllowed({
        ...activeLegacy,
        ...state,
      }),
    ).toThrow(
      'Automatic legacy completion is not allowed',
    );
  });

  it('fails closed for missing auction state', () => {
    expect(() =>
      assertLegacyAutomaticCompletionAllowed(undefined),
    ).toThrow(
      'Automatic legacy completion is not allowed',
    );
  });
});
