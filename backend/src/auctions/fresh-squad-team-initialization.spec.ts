import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  buildFreshSquadTeamPlan,
  type FreshSquadTeamPlanInput,
} from './fresh-squad-team-initialization.js';

const datasetId =
  '10000000-0000-4000-8000-000000000001';

const otherDataset =
  '10000000-0000-4000-8000-000000000002';

const input: FreshSquadTeamPlanInput = {
  datasetId,
  teamPurse: '1250000000.00',
  selectedTeamCodes: ['MI', 'RCB'],
  datasetTeams: [
    {
      datasetId,
      teamCode: 'MI',
      teamName: 'Mumbai Indians',
    },
    {
      datasetId,
      teamCode: 'RCB',
      teamName: 'Royal Challengers Bengaluru',
    },
    {
      datasetId,
      teamCode: 'CSK',
      teamName: 'Chennai Super Kings',
    },
  ],
};

describe('Fresh Squad team initialization policy', () => {
  it('creates only selected teams with full verified purses and zero retention deduction', () => {
    const plan = buildFreshSquadTeamPlan(input);

    expect(plan).toEqual([
      {
        teamCode: 'MI',
        teamName: 'Mumbai Indians',
        totalPurse: '1250000000.00',
        remainingPurse: '1250000000.00',
        retentionDeduction: '0.00',
      },
      {
        teamCode: 'RCB',
        teamName: 'Royal Challengers Bengaluru',
        totalPurse: '1250000000.00',
        remainingPurse: '1250000000.00',
        retentionDeduction: '0.00',
      },
    ]);

    expect(Object.isFrozen(plan)).toBe(true);
    expect(plan.every(Object.isFrozen)).toBe(true);
  });

  it.each([
    '0.00',
    '-1.00',
    '1',
    '1.000',
    '01.00',
    '10000000000.00',
    1250000000,
  ])('rejects invalid or noncanonical purse: %s', teamPurse => {
    expect(() =>
      buildFreshSquadTeamPlan({
        ...input,
        teamPurse,
      } as FreshSquadTeamPlanInput),
    ).toThrow(/verified team purse/i);
  });

  it('preserves exact maximum Decimal(12,2) value without floating-point arithmetic', () => {
    const plan = buildFreshSquadTeamPlan({
      ...input,
      teamPurse: '9999999999.99',
    });

    expect(plan[0].totalPurse).toBe('9999999999.99');
    expect(plan[0].remainingPurse).toBe('9999999999.99');
    expect(plan[0].retentionDeduction).toBe('0.00');
  });

  it('rejects fewer than two selected teams', () => {
    expect(() =>
      buildFreshSquadTeamPlan({
        ...input,
        selectedTeamCodes: ['MI'],
      }),
    ).toThrow(/at least two/i);
  });

  it('rejects duplicate selected teams', () => {
    expect(() =>
      buildFreshSquadTeamPlan({
        ...input,
        selectedTeamCodes: ['MI', 'MI'],
      }),
    ).toThrow(/duplicate selected team/i);
  });

  it('rejects teams absent from the permanently bound dataset', () => {
    expect(() =>
      buildFreshSquadTeamPlan({
        ...input,
        selectedTeamCodes: ['MI', 'UNKNOWN'],
      }),
    ).toThrow(/absent from bound dataset/i);
  });

  it('rejects team rows originating from a different dataset', () => {
    expect(() =>
      buildFreshSquadTeamPlan({
        ...input,
        datasetTeams: [
          ...input.datasetTeams,
          {
            datasetId: otherDataset,
            teamCode: 'OTHER',
            teamName: 'Other Team',
          },
        ],
      }),
    ).toThrow(/invalid bound dataset team/i);
  });

  it('rejects duplicate team identities in the verified inventory', () => {
    expect(() =>
      buildFreshSquadTeamPlan({
        ...input,
        datasetTeams: [
          ...input.datasetTeams,
          input.datasetTeams[0],
        ],
      }),
    ).toThrow(/duplicate verified dataset team code/i);
  });

  it('rejects malformed dataset team names', () => {
    expect(() =>
      buildFreshSquadTeamPlan({
        ...input,
        datasetTeams: [
          ...input.datasetTeams,
          {
            datasetId,
            teamCode: 'OTHER',
            teamName: ' ',
          },
        ],
      }),
    ).toThrow(/invalid bound dataset team/i);
  });

  it('rejects noncanonical selected team codes', () => {
    expect(() =>
      buildFreshSquadTeamPlan({
        ...input,
        selectedTeamCodes: [' MI ', 'RCB'],
      }),
    ).toThrow(/invalid selected team code/i);
  });

  it('rejects an invalid bound dataset identity', () => {
    expect(() =>
      buildFreshSquadTeamPlan({
        ...input,
        datasetId: 'invalid-dataset',
      }),
    ).toThrow(/dataset identity/i);
  });

  it('rejects a malformed selected-team inventory', () => {
    expect(() =>
      buildFreshSquadTeamPlan({
        ...input,
        selectedTeamCodes: null,
      } as unknown as FreshSquadTeamPlanInput),
    ).toThrow(/at least two/i);
  });

  it('preserves selected-team ordering without mutating input', () => {
    const selectedTeamCodes = Object.freeze([
      'RCB',
      'MI',
    ]);

    const plan = buildFreshSquadTeamPlan({
      ...input,
      selectedTeamCodes,
    });

    expect(plan.map(team => team.teamCode)).toEqual([
      'RCB',
      'MI',
    ]);

    expect(selectedTeamCodes).toEqual(['RCB', 'MI']);

    expect(input.datasetTeams).toHaveLength(3);
  });
});
