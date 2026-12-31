import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  assertFinalReviewClosureWindow,
  type FinalReviewClosureState,
} from './shared-auction-closure.policy.js';

const START = Date.parse(
  '2026-12-30T12:00:00.000Z',
);

const END = START + 60_000;

function fixture(
  overrides: Partial<FinalReviewClosureState> = {},
): FinalReviewClosureState {
  return {
    id: 'auction-1',
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    status: 'ACTIVE',
    phase: 'FINAL_REVIEW',
    datasetId: 'dataset-1',
    rulebookId: 'rulebook-1',
    leagueRulesId: null,
    configurationLockedAt: new Date(START - 120_000),
    queueFinalizedAt: new Date(START - 60_000),
    currentSetNumber: null,
    preparationEndsAt: null,
    finalReviewStartedAt: new Date(START),
    finalReviewEndsAt: new Date(END),
    emergencyPausedAt: null,
    emergencyPauseRemainingMs: null,
    emergencyPausePhase: null,
    emergencyPausePlayerId: null,
    ...overrides,
  };
}

describe('Fresh Squad final review closure window', () => {
  it.each([
    START,
    START + 1,
    END - 1,
    END,
    END + 1,
    END + 600_000,
  ])(
    'permits the host closure window at %s',
    now => {
      expect(() =>
        assertFinalReviewClosureWindow(
          fixture(),
          'HOST_REQUEST',
          new Date(now),
        ),
      ).not.toThrow();
    },
  );

  it.each([
    START,
    START + 1,
    END - 1,
  ])(
    'rejects premature automatic closure at %s',
    now => {
      expect(() =>
        assertFinalReviewClosureWindow(
          fixture(),
          'AUTOMATIC',
          new Date(now),
        ),
      ).toThrow('deadline has not elapsed');
    },
  );

  it.each([
    END,
    END + 1,
    END + 60_000,
    END + 86_400_000,
  ])(
    'permits automatic closure at %s',
    now => {
      expect(() =>
        assertFinalReviewClosureWindow(
          fixture(),
          'AUTOMATIC',
          new Date(now),
        ),
      ).not.toThrow();
    },
  );

  it.each([
    'HOST_REQUEST',
    'AUTOMATIC',
  ])(
    'rejects closure before review starts: %s',
    trigger => {
      expect(() =>
        assertFinalReviewClosureWindow(
          fixture(),
          trigger,
          new Date(START - 1),
        ),
      ).toThrow();
    },
  );

  it.each([
    'OWNER',
    'CLIENT',
    'SYSTEM',
    '',
    null,
    undefined,
    1,
    true,
  ])(
    'rejects unsupported trigger %s',
    trigger => {
      expect(() =>
        assertFinalReviewClosureWindow(
          fixture(),
          trigger,
          new Date(END),
        ),
      ).toThrow('unsupported closure trigger');
    },
  );

  const invalidStates: ReadonlyArray<
    [string, Partial<FinalReviewClosureState>]
  > = [
    ['draft auction', { status: 'DRAFT' }],
    ['paused auction', { status: 'PAUSED' }],
    ['completed auction', { status: 'COMPLETED' }],
    ['cancelled auction', { status: 'CANCELLED' }],
    ['bidding phase', { phase: 'BIDDING' }],
    ['preparation phase', { phase: 'SET_PREPARATION' }],
    ['finished phase', { phase: 'FINISHED' }],
    ['idle phase', { phase: 'IDLE' }],
    ['legacy format', { format: null }],
    ['official retention', { format: 'OFFICIAL_RETENTION' }],
    ['custom retention', { format: 'CUSTOM_RETENTION' }],
    ['custom mode', { mode: 'CUSTOM' }],
    ['missing auction ID', { id: '' }],
    ['invalid auction ID', { id: ' auction-1' }],
    ['missing dataset', { datasetId: null }],
    ['missing rulebook', { rulebookId: null }],
    ['legacy rules', { leagueRulesId: 'legacy' }],
    ['missing configuration lock', {
      configurationLockedAt: null,
    }],
    ['missing finalized queue', {
      queueFinalizedAt: null,
    }],
    ['invalid configuration timestamp', {
      configurationLockedAt: new Date(NaN),
    }],
    ['invalid queue timestamp', {
      queueFinalizedAt: new Date(NaN),
    }],
    ['missing review start', {
      finalReviewStartedAt: null,
    }],
    ['missing review deadline', {
      finalReviewEndsAt: null,
    }],
    ['invalid review start', {
      finalReviewStartedAt: new Date(NaN),
    }],
    ['invalid review deadline', {
      finalReviewEndsAt: new Date(NaN),
    }],
    ['string review deadline', {
      finalReviewEndsAt: new Date(END).toISOString(),
    }],
    ['queue finalized before locking', {
      queueFinalizedAt: new Date(START - 120_001),
    }],
    ['review before queue finalization', {
      queueFinalizedAt: new Date(START + 1),
    }],
    ['shortened review', {
      finalReviewEndsAt: new Date(END - 1),
    }],
    ['extended review', {
      finalReviewEndsAt: new Date(END + 1),
    }],
    ['reversed review deadline', {
      finalReviewEndsAt: new Date(START - 1),
    }],
    ['remaining set number', {
      currentSetNumber: 1,
    }],
    ['remaining preparation deadline', {
      preparationEndsAt: new Date(END),
    }],
    ['persisted emergency pause', {
      emergencyPausedAt: new Date(START),
    }],
    ['remaining pause duration', {
      emergencyPauseRemainingMs: 1,
    }],
    ['zero pause duration metadata', {
      emergencyPauseRemainingMs: 0,
    }],
    ['remaining pause phase', {
      emergencyPausePhase: 'BIDDING',
    }],
    ['remaining paused player', {
      emergencyPausePlayerId: 'player-1',
    }],
    ['undefined pause metadata', {
      emergencyPausedAt: undefined,
    }],
  ];

  it.each(invalidStates)(
    'rejects %s for both closure triggers',
    (_name, overrides) => {
      for (const trigger of [
        'HOST_REQUEST',
        'AUTOMATIC',
      ]) {
        expect(() =>
          assertFinalReviewClosureWindow(
            fixture(overrides),
            trigger,
            new Date(END),
          ),
        ).toThrow();
      }
    },
  );

  it('rejects an invalid trusted clock', () => {
    expect(() =>
      assertFinalReviewClosureWindow(
        fixture(),
        'AUTOMATIC',
        new Date(NaN),
      ),
    ).toThrow('invalid closure input');
  });

  it('does not mutate persisted review metadata', () => {
    const state = Object.freeze(fixture());

    const before = JSON.stringify(state);

    assertFinalReviewClosureWindow(
      state,
      'HOST_REQUEST',
      new Date(START),
    );

    assertFinalReviewClosureWindow(
      state,
      'AUTOMATIC',
      new Date(END),
    );

    expect(JSON.stringify(state)).toBe(before);
  });
});
