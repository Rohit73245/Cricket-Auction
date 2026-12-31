import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  FINAL_REVIEW_DURATION_MS,
  planSquadCompletionTransition,
  type CompletionTransitionState,
} from './shared-auction-final-review.policy.js';

const now =
  new Date('2026-12-30T11:00:00.000Z');

function fixture() {
  return {
    totalTeamCount: 2,
    completedTeamCount: 2,
    incompleteTeamCount: 0,
    allTeamsCompleted: true,
    stopNewPlayerActivation: true,
    readyForFinalReview: true,
    hasOutstandingSettlement: false,
    hasOutstandingRtmObligation: false,
  };
}

describe('Shared final review transition policy', () => {
  it('uses the approved fixed 60-second duration', () => {
    expect(FINAL_REVIEW_DURATION_MS).toBe(60_000);
  });

  it('enters final review when all teams are complete', () => {
    expect(
      planSquadCompletionTransition(fixture(), now),
    ).toEqual({
      action: 'ENTER_FINAL_REVIEW',
      allowNewPlayerActivation: false,
      phase: 'FINAL_REVIEW',
      finalReviewStartedAt:
        '2026-12-30T11:00:00.000Z',
      finalReviewEndsAt:
        '2026-12-30T11:01:00.000Z',
      durationMs: 60_000,
    });
  });

  it.each([0, 1])(
    'continues with %s completed teams',
    completed => {
      const f = fixture();

      f.completedTeamCount = completed;
      f.incompleteTeamCount = 2 - completed;
      f.allTeamsCompleted = false;
      f.stopNewPlayerActivation = false;
      f.readyForFinalReview = false;

      expect(
        planSquadCompletionTransition(f, now),
      ).toEqual({
        action: 'CONTINUE',
        allowNewPlayerActivation: true,
      });
    },
  );

  it.each([
    [true, false],
    [false, true],
    [true, true],
  ])(
    'defers review with settlement=%s and RTM=%s',
    (settlement, rtm) => {
      const f = fixture();

      f.hasOutstandingSettlement = settlement;
      f.hasOutstandingRtmObligation = rtm;
      f.readyForFinalReview = false;

      expect(
        planSquadCompletionTransition(f, now),
      ).toEqual({
        action: 'RESOLVE_OUTSTANDING',
        allowNewPlayerActivation: false,
      });
    },
  );

  it('returns an immutable transition', () => {
    expect(
      Object.isFrozen(
        planSquadCompletionTransition(fixture(), now),
      ),
    ).toBe(true);
  });

  it('does not mutate the trusted input', () => {
    const f = fixture();
    const before = JSON.stringify(f);

    planSquadCompletionTransition(f, now);

    expect(JSON.stringify(f)).toBe(before);
  });

  it('preserves the exact deadline across midnight', () => {
    const result = planSquadCompletionTransition(
      fixture(),
      new Date('2026-12-31T23:59:30.125Z'),
    );

    expect(result).toMatchObject({
      finalReviewEndsAt:
        '2027-01-01T00:00:30.125Z',
    });
  });

  const invalid: Array<
    [string, Partial<CompletionTransitionState>]
  > = [
    ['zero teams', { totalTeamCount: 0 }],
    ['negative teams', { totalTeamCount: -1 }],
    ['fractional teams', { totalTeamCount: 2.5 }],
    ['unsafe team count', {
      totalTeamCount: Number.MAX_SAFE_INTEGER + 1,
    }],
    ['negative completed count', {
      completedTeamCount: -1,
    }],
    ['excess completed count', {
      completedTeamCount: 3,
    }],
    ['fractional completed count', {
      completedTeamCount: 1.5,
    }],
    ['incorrect incomplete count', {
      incompleteTeamCount: 1,
    }],
    ['incorrect completion flag', {
      allTeamsCompleted: false,
    }],
    ['incorrect activation flag', {
      stopNewPlayerActivation: false,
    }],
    ['incorrect review flag', {
      readyForFinalReview: false,
    }],
    ['review with pending settlement', {
      hasOutstandingSettlement: true,
    }],
    ['review with pending RTM', {
      hasOutstandingRtmObligation: true,
    }],
  ];

  it.each(invalid)(
    'rejects %s',
    (_name, patch) => {
      expect(() =>
        planSquadCompletionTransition(
          { ...fixture(), ...patch },
          now,
        ),
      ).toThrow();
    },
  );

  it.each([
    'allTeamsCompleted',
    'stopNewPlayerActivation',
    'readyForFinalReview',
    'hasOutstandingSettlement',
    'hasOutstandingRtmObligation',
  ] as const)(
    'rejects missing flag %s',
    key => {
      const f = {
        ...fixture(),
        [key]: undefined,
      } as unknown as CompletionTransitionState;

      expect(() =>
        planSquadCompletionTransition(f, now),
      ).toThrow();
    },
  );

  it('rejects invalid current time', () => {
    expect(() =>
      planSquadCompletionTransition(
        fixture(),
        new Date(NaN),
      ),
    ).toThrow();
  });

  it('rejects deadline overflow', () => {
    expect(() =>
      planSquadCompletionTransition(
        fixture(),
        new Date(8_640_000_000_000_000),
      ),
    ).toThrow();
  });

  it('rejects missing trusted state', () => {
    expect(() =>
      planSquadCompletionTransition(
        null as unknown as CompletionTransitionState,
        now,
      ),
    ).toThrow();
  });
});
