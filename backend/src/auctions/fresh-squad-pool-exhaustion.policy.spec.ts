import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  planFreshSquadPoolExhaustion,
} from './fresh-squad-pool-exhaustion.policy.js';

const base = {
  format: 'FRESH_SQUAD',
  mode: 'EXISTING_LEAGUE',
  status: 'ACTIVE',
  phase: 'BIDDING',
  livePlayerCount: 0,
  queuedPlayerCount: 0,
  totalTeamCount: 10,
  completedTeamCount: 8,
  eligibleUnsoldPlayerCount: 0,
};

describe('Fresh Squad pool exhaustion decisions', () => {
  it('continues the existing queue', () => {
    expect(planFreshSquadPoolExhaustion({
      ...base,
      queuedPlayerCount: 1,
    })).toBe('CONTINUE_QUEUE');
  });

  it('prioritizes queued players over reauction', () => {
    expect(planFreshSquadPoolExhaustion({
      ...base,
      queuedPlayerCount: 5,
      eligibleUnsoldPlayerCount: 4,
    })).toBe('CONTINUE_QUEUE');
  });

  it('requires final review when all squads complete', () => {
    expect(planFreshSquadPoolExhaustion({
      ...base,
      completedTeamCount: 10,
    })).toBe('FINAL_REVIEW_REQUIRED');
  });

  it('prevents new activation when all squads complete', () => {
    expect(planFreshSquadPoolExhaustion({
      ...base,
      completedTeamCount: 10,
      queuedPlayerCount: 20,
      eligibleUnsoldPlayerCount: 10,
    })).toBe('FINAL_REVIEW_REQUIRED');
  });

  it('identifies eligible reauction availability', () => {
    expect(planFreshSquadPoolExhaustion({
      ...base,
      eligibleUnsoldPlayerCount: 1,
    })).toBe('REAUCTION_AVAILABLE');
  });

  it('flags incomplete squads without eligible players', () => {
    expect(
      planFreshSquadPoolExhaustion(base),
    ).toBe('INCOMPLETE_SQUADS');
  });

  it('does not mutate its input', () => {
    const state = Object.freeze({ ...base });

    expect(
      planFreshSquadPoolExhaustion(state),
    ).toBe('INCOMPLETE_SQUADS');

    expect(state).toEqual(base);
  });

  it.each([
    { format: 'OFFICIAL_RETENTION' },
    { format: 'CUSTOM_RETENTION' },
    { mode: 'CUSTOM' },
    { status: 'PAUSED' },
    { status: 'COMPLETED' },
    { phase: 'FINAL_REVIEW' },
    { phase: 'SET_PREPARATION' },
    { livePlayerCount: 1 },
    { livePlayerCount: 2 },
    { queuedPlayerCount: -1 },
    { queuedPlayerCount: 1.5 },
    { queuedPlayerCount: NaN },
    { eligibleUnsoldPlayerCount: Infinity },
    { eligibleUnsoldPlayerCount: -1 },
    { totalTeamCount: 1 },
    { totalTeamCount: 0 },
    { completedTeamCount: 11 },
    { completedTeamCount: -1 },
    { completedTeamCount: 0.5 },
    { totalTeamCount: Number.MAX_SAFE_INTEGER + 1 },
  ])('rejects invalid state %j', override => {
    expect(() => planFreshSquadPoolExhaustion({
      ...base,
      ...override,
    })).toThrow();
  });
});
