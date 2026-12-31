import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  evaluateAllTeamsCompletion,
  type AllTeamsCompletionState,
  type ParticipatingSquad,
} from './shared-auction-all-teams-complete.policy.js';

const auctionId = 'auction-1';

const completedAt =
  new Date('2026-12-30T09:00:00.000Z');

function fixture() {
  return {
    auctionId,
    expectedTeamIds: ['team-1', 'team-2'],
    teams: [
      {
        id: 'team-1',
        auctionId,
        squadCompletedAt: completedAt,
        squadCompletionSource: 'DECLARE',
      },
      {
        id: 'team-2',
        auctionId,
        squadCompletedAt: completedAt,
        squadCompletionSource: 'AUTO_MAXIMUM',
      },
    ] as ParticipatingSquad[],
    hasOutstandingSettlement: false,
    hasOutstandingRtmObligation: false,
  };
}

type Fixture = ReturnType<typeof fixture>;

function incomplete(team: ParticipatingSquad) {
  return {
    ...team,
    squadCompletedAt: null,
    squadCompletionSource: null,
  };
}

describe('Shared all-team completion policy', () => {
  it('recognizes mixed manual and automatic completion', () => {
    expect(evaluateAllTeamsCompletion(fixture()))
      .toEqual({
        totalTeamCount: 2,
        completedTeamCount: 2,
        incompleteTeamCount: 0,
        allTeamsCompleted: true,
        stopNewPlayerActivation: true,
        readyForFinalReview: true,
      });
  });

  it('returns an immutable result', () => {
    expect(
      Object.isFrozen(
        evaluateAllTeamsCompletion(fixture()),
      ),
    ).toBe(true);
  });

  it('continues when one team is incomplete', () => {
    const f = fixture();

    f.teams[1] = incomplete(f.teams[1]);

    expect(evaluateAllTeamsCompletion(f))
      .toMatchObject({
        completedTeamCount: 1,
        incompleteTeamCount: 1,
        allTeamsCompleted: false,
        stopNewPlayerActivation: false,
        readyForFinalReview: false,
      });
  });

  it('continues when every team is incomplete', () => {
    const f = fixture();

    f.teams = f.teams.map(incomplete);

    expect(evaluateAllTeamsCompletion(f))
      .toMatchObject({
        completedTeamCount: 0,
        incompleteTeamCount: 2,
        readyForFinalReview: false,
      });
  });

  it('does not depend on team ordering', () => {
    const f = fixture();

    f.teams.reverse();

    expect(evaluateAllTeamsCompletion(f))
      .toEqual(evaluateAllTeamsCompletion(fixture()));
  });

  it.each([
    [true, false],
    [false, true],
    [true, true],
  ])(
    'blocks review with settlement=%s and RTM=%s',
    (settlement, rtm) => {
      const f = fixture();

      f.hasOutstandingSettlement = settlement;
      f.hasOutstandingRtmObligation = rtm;

      expect(evaluateAllTeamsCompletion(f))
        .toMatchObject({
          allTeamsCompleted: true,
          stopNewPlayerActivation: true,
          readyForFinalReview: false,
        });
    },
  );

  it('supports arbitrary trusted participating team counts', () => {
    const f = fixture();

    f.expectedTeamIds.push('team-3');

    f.teams.push({
      ...f.teams[0],
      id: 'team-3',
    });

    expect(evaluateAllTeamsCompletion(f))
      .toMatchObject({
        totalTeamCount: 3,
        completedTeamCount: 3,
        readyForFinalReview: true,
      });
  });

  it('does not mutate participating teams', () => {
    const f = fixture();
    const before = JSON.stringify(f);

    evaluateAllTeamsCompletion(f);

    expect(JSON.stringify(f)).toBe(before);
  });

  const invalidCases: Array<{
    name: string;
    change: (f: Fixture) => void;
  }> = [
    {
      name: 'empty expected inventory',
      change: f => {
        f.expectedTeamIds = [];
        f.teams = [];
      },
    },
    {
      name: 'duplicate expected team',
      change: f => {
        f.expectedTeamIds = ['team-1', 'team-1'];
      },
    },
    {
      name: 'empty expected identifier',
      change: f => {
        f.expectedTeamIds[1] = '';
      },
    },
    {
      name: 'whitespace expected identifier',
      change: f => {
        f.expectedTeamIds[1] = ' team-2';
      },
    },
    {
      name: 'missing participating team',
      change: f => {
        f.teams.pop();
      },
    },
    {
      name: 'extra participating team',
      change: f => {
        f.teams.push({
          ...f.teams[0],
          id: 'team-3',
        });
      },
    },
    {
      name: 'duplicate participating team',
      change: f => {
        f.teams[1] = f.teams[0];
      },
    },
    {
      name: 'unexpected participating team',
      change: f => {
        f.teams[1] = {
          ...f.teams[1],
          id: 'unknown-team',
        };
      },
    },
    {
      name: 'cross-auction participating team',
      change: f => {
        f.teams[1] = {
          ...f.teams[1],
          auctionId: 'another-auction',
        };
      },
    },
    {
      name: 'missing completion timestamp',
      change: f => {
        f.teams[1] = {
          ...f.teams[1],
          squadCompletedAt: null,
        };
      },
    },
    {
      name: 'missing completion source',
      change: f => {
        f.teams[1] = {
          ...f.teams[1],
          squadCompletionSource: null,
        };
      },
    },
    {
      name: 'unknown completion source',
      change: f => {
        f.teams[1] = {
          ...f.teams[1],
          squadCompletionSource: 'UNKNOWN',
        };
      },
    },
    {
      name: 'invalid completion timestamp',
      change: f => {
        f.teams[1] = {
          ...f.teams[1],
          squadCompletedAt: new Date(NaN),
        };
      },
    },
    {
      name: 'missing persisted metadata',
      change: f => {
        f.teams[1] = {
          id: 'team-2',
          auctionId,
        };
      },
    },
    {
      name: 'empty auction identifier',
      change: f => {
        f.auctionId = '';
      },
    },
  ];

  it.each(invalidCases)(
    'rejects $name',
    ({ change }) => {
      const f = fixture();

      change(f);

      expect(() => evaluateAllTeamsCompletion(f))
        .toThrow();
    },
  );

  it.each([
    'hasOutstandingSettlement',
    'hasOutstandingRtmObligation',
  ] as const)(
    'rejects missing transaction flag %s',
    key => {
      const f = {
        ...fixture(),
        [key]: undefined,
      } as unknown as AllTeamsCompletionState;

      expect(() => evaluateAllTeamsCompletion(f))
        .toThrow();
    },
  );
});
