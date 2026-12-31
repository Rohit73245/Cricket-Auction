import { describe, expect, it } from 'vitest';

import {
  assertSquadCompletionAllowed,
  type SquadCompletionState,
  type SquadCompletionAction,
} from './shared-auction-squad-completion.policy.js';

const eligible: SquadCompletionState = {
  squadSize: 18,
  minimumSquadSize: 18,
  maximumSquadSize: 25,
  mandatoryCompositionSatisfied: true,
  hasUnresolvedLeadingBid: false,
  hasUnresolvedRtmObligation: false,
  alreadyCompleted: false,
};

describe('Shared squad completion eligibility', () => {
  it.each([18, 19, 24, 25])(
    'allows declaration with squad size %i',
    squadSize => {
      expect(() => assertSquadCompletionAllowed(
        { ...eligible, squadSize },
        'DECLARE',
      )).not.toThrow();
    },
  );

  it('allows automatic completion at maximum size', () => {
    expect(() => assertSquadCompletionAllowed(
      { ...eligible, squadSize: 25 },
      'AUTO_MAXIMUM',
    )).not.toThrow();
  });

  it('rejects automatic completion below maximum', () => {
    expect(() => assertSquadCompletionAllowed(
      { ...eligible, squadSize: 24 },
      'AUTO_MAXIMUM',
    )).toThrow('Maximum squad size is not reached');
  });

  for (const action of [
    'DECLARE',
    'AUTO_MAXIMUM',
  ] as const) {
    describe(action, () => {
      const state = {
        ...eligible,
        squadSize: action === 'AUTO_MAXIMUM' ? 25 : 18,
      };

      it('rejects squads below minimum size', () => {
        expect(() => assertSquadCompletionAllowed(
          { ...state, squadSize: 17 },
          action,
        )).toThrow('Minimum squad size is not satisfied');
      });

      it('rejects unsatisfied mandatory composition', () => {
        expect(() => assertSquadCompletionAllowed(
          {
            ...state,
            mandatoryCompositionSatisfied: false,
          },
          action,
        )).toThrow('Mandatory squad composition');
      });

      it('rejects unresolved leading bids', () => {
        expect(() => assertSquadCompletionAllowed(
          {
            ...state,
            hasUnresolvedLeadingBid: true,
          },
          action,
        )).toThrow('unresolved leading bid');
      });

      it('rejects unresolved RTM obligations', () => {
        expect(() => assertSquadCompletionAllowed(
          {
            ...state,
            hasUnresolvedRtmObligation: true,
          },
          action,
        )).toThrow('unresolved RTM obligation');
      });

      it('rejects repeated completion', () => {
        expect(() => assertSquadCompletionAllowed(
          {
            ...state,
            alreadyCompleted: true,
          },
          action,
        )).toThrow('already completed');
      });

      it.each([
        { squadSize: -1 },
        { squadSize: 18.5 },
        { squadSize: NaN },
        { squadSize: Infinity },
        { squadSize: 26 },
        { minimumSquadSize: -1 },
        { minimumSquadSize: 18.5 },
        { minimumSquadSize: 26 },
        { maximumSquadSize: 17 },
        { maximumSquadSize: Infinity },
        { maximumSquadSize: 25.5 },
        { mandatoryCompositionSatisfied: undefined },
        { hasUnresolvedLeadingBid: undefined },
        { hasUnresolvedRtmObligation: undefined },
        { alreadyCompleted: undefined },
      ])('rejects invalid state %j', patch => {
        expect(() => assertSquadCompletionAllowed(
          {
            ...state,
            ...patch,
          } as SquadCompletionState,
          action,
        )).toThrow('Invalid squad completion state');
      });
    });
  }

  it('supports rulebook-specific squad limits', () => {
    expect(() => assertSquadCompletionAllowed(
      {
        ...eligible,
        squadSize: 15,
        minimumSquadSize: 12,
        maximumSquadSize: 15,
      },
      'AUTO_MAXIMUM',
    )).not.toThrow();
  });

  it('does not mutate the input state', () => {
    const state = Object.freeze({ ...eligible });
    const before = { ...state };

    assertSquadCompletionAllowed(state, 'DECLARE');

    expect(state).toEqual(before);
  });

  it('rejects unsupported completion actions', () => {
    expect(() => assertSquadCompletionAllowed(
      eligible,
      'REOPEN' as SquadCompletionAction,
    )).toThrow('Unsupported squad completion action');
  });
});


describe('Squad completion without a maximum squad size', () => {
  const unlimited: SquadCompletionState = {
    ...eligible,
    maximumSquadSize: null,
  };

  it.each([18, 25, 50])(
    'allows eligible declaration with %i players',
    squadSize => {
      expect(() => assertSquadCompletionAllowed(
        { ...unlimited, squadSize },
        'DECLARE',
      )).not.toThrow();
    },
  );

  it.each([18, 25, 50])(
    'rejects automatic completion with %i players',
    squadSize => {
      expect(() => assertSquadCompletionAllowed(
        { ...unlimited, squadSize },
        'AUTO_MAXIMUM',
      )).toThrow('Maximum squad size is not reached');
    },
  );

  it('still enforces minimum squad size', () => {
    expect(() => assertSquadCompletionAllowed(
      { ...unlimited, squadSize: 17 },
      'DECLARE',
    )).toThrow('Minimum squad size');
  });

  it('still enforces mandatory composition', () => {
    expect(() => assertSquadCompletionAllowed(
      {
        ...unlimited,
        mandatoryCompositionSatisfied: false,
      },
      'DECLARE',
    )).toThrow('Mandatory squad composition');
  });

  it('still blocks unresolved leading bids', () => {
    expect(() => assertSquadCompletionAllowed(
      {
        ...unlimited,
        hasUnresolvedLeadingBid: true,
      },
      'DECLARE',
    )).toThrow('unresolved leading bid');
  });

  it('still blocks unresolved RTM obligations', () => {
    expect(() => assertSquadCompletionAllowed(
      {
        ...unlimited,
        hasUnresolvedRtmObligation: true,
      },
      'DECLARE',
    )).toThrow('unresolved RTM obligation');
  });

  it('rejects missing maximum configuration', () => {
    expect(() => assertSquadCompletionAllowed(
      {
        ...unlimited,
        maximumSquadSize: undefined,
      } as unknown as SquadCompletionState,
      'DECLARE',
    )).toThrow('Invalid squad completion state');
  });

  it('rejects repeated unlimited squad completion', () => {
    expect(() => assertSquadCompletionAllowed(
      {
        ...unlimited,
        alreadyCompleted: true,
      },
      'DECLARE',
    )).toThrow('already completed');
  });
});


describe('Zero-minimum squad compatibility', () => {
  it('allows eligible declaration with zero minimum', () => {
    expect(() => assertSquadCompletionAllowed({
      ...eligible,
      minimumSquadSize: 0,
    }, 'DECLARE')).not.toThrow();
  });

  it('supports an empty squad when all rules permit it', () => {
    expect(() => assertSquadCompletionAllowed({
      ...eligible,
      squadSize: 0,
      minimumSquadSize: 0,
    }, 'DECLARE')).not.toThrow();
  });

  it('still enforces mandatory composition', () => {
    expect(() => assertSquadCompletionAllowed({
      ...eligible,
      squadSize: 0,
      minimumSquadSize: 0,
      mandatoryCompositionSatisfied: false,
    }, 'DECLARE')).toThrow('Mandatory squad composition');
  });

  it('still requires maximum size for automatic completion', () => {
    expect(() => assertSquadCompletionAllowed({
      ...eligible,
      squadSize: 0,
      minimumSquadSize: 0,
    }, 'AUTO_MAXIMUM')).toThrow('Maximum squad size');
  });
});
