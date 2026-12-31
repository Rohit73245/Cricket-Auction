import { describe, expect, it } from 'vitest';

import type {
  SharedAuctionRules,
} from './shared-auction-rules.js';

import {
  evaluateFreshSquadReauctionEligibility,
  type ReauctionCandidate,
  type ReauctionTeam,
} from './fresh-squad-reauction-eligibility.policy.js';

const id = (n: number): string =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const rules: SharedAuctionRules = {
  currency: 'INR',
  teamPurse: 100000n,
  minimumSquadSize: 2,
  maximumSquadSize: 4,
  maximumOverseasPlayers: 1,
  bidMode: 'FIXED_EXACT',
  bidTiers: [{ below: 10000n, increment: 100n }],
  aboveLastTierIncrement: 200n,
};

const player = (
  overrides: Partial<ReauctionCandidate> = {},
): ReauctionCandidate => ({
  auctionPlayerId: id(1),
  status: 'UNSOLD',
  belongsToFinalizedPool: true,
  basePrice: '100.00',
  isOverseas: false,
  ...overrides,
});

const team = (
  n: number,
  overrides: Partial<ReauctionTeam> = {},
): ReauctionTeam => ({
  teamId: id(n),
  completed: false,
  remainingPurse: '500.00',
  currentSquadSize: 1,
  currentOverseasPlayers: 0,
  ...overrides,
});

const evaluate = (
  candidates: readonly ReauctionCandidate[] = [player()],
  teams: readonly ReauctionTeam[] = [team(10), team(11)],
  floor = '50.00',
) => evaluateFreshSquadReauctionEligibility(
  rules, candidates, teams, floor,
);

describe('Fresh Squad reauction eligibility policy', () => {
  it('identifies both eligible teams', () => {
    expect(evaluate()).toEqual([{
      auctionPlayerId: id(1),
      eligibleTeamIds: [id(10), id(11)],
    }]);
  });

  it('excludes declared complete teams', () => {
    expect(evaluate([player()], [
      team(10, {
        completed: true,
        currentSquadSize: 2,
      }),
      team(11),
    ])[0].eligibleTeamIds).toEqual([id(11)]);
  });

  it('excludes teams at maximum squad size', () => {
    expect(evaluate([player()], [
      team(10, { currentSquadSize: 4 }),
      team(11),
    ])[0].eligibleTeamIds).toEqual([id(11)]);
  });

  it('excludes teams with insufficient purse', () => {
    expect(evaluate([player()], [
      team(10, { remainingPurse: '99.99' }),
      team(11),
    ])[0].eligibleTeamIds).toEqual([id(11)]);
  });

  it('enforces overseas limits', () => {
    expect(evaluate([player({ isOverseas: true })], [
      team(10, { currentOverseasPlayers: 1 }),
      team(11),
    ])[0].eligibleTeamIds).toEqual([id(11)]);
  });

  it('does not apply overseas limits to domestic players', () => {
    expect(evaluate([player()], [
      team(10, { currentOverseasPlayers: 1 }),
      team(11),
    ])[0].eligibleTeamIds).toEqual([id(10), id(11)]);
  });

  it('preserves minimum squad financial reserve', () => {
    expect(evaluate([player()], [
      team(10, {
        currentSquadSize: 0,
        remainingPurse: '149.99',
      }),
      team(11),
    ])[0].eligibleTeamIds).toEqual([id(11)]);
  });

  it('accepts the exact financial reserve boundary', () => {
    expect(evaluate([player()], [
      team(10, {
        currentSquadSize: 0,
        remainingPurse: '150.00',
      }),
      team(11),
    ])[0].eligibleTeamIds).toEqual([id(10), id(11)]);
  });

  it('returns no candidates if every team is complete', () => {
    expect(evaluate([player()], [
      team(10, { completed: true, currentSquadSize: 2 }),
      team(11, { completed: true, currentSquadSize: 4 }),
    ])).toEqual([]);
  });

  it('returns no candidates when no team can afford one', () => {
    expect(evaluate([player()], [
      team(10, { remainingPurse: '0.00' }),
      team(11, { remainingPurse: '99.99' }),
    ])).toEqual([]);
  });

  it('fails closed for unknown overseas classification', () => {
    expect(evaluate([player({ isOverseas: null })]))
      .toEqual([]);
  });

  it('accepts an empty unsold pool', () => {
    expect(evaluate([])).toEqual([]);
  });

  it.each(['SOLD', 'QUEUED', 'LIVE', 'NOT_AUCTIONED'])(
    'rejects %s candidates',
    (status) => {
      expect(() => evaluate([player({ status })]))
        .toThrow();
    },
  );

  it('rejects players outside the finalized pool', () => {
    expect(() => evaluate([
      player({ belongsToFinalizedPool: false }),
    ])).toThrow();
  });

  it('rejects duplicate player identifiers', () => {
    expect(() => evaluate([player(), player()]))
      .toThrow();
  });

  it('rejects duplicate team identifiers', () => {
    expect(() => evaluate([player()], [
      team(10), team(10),
    ])).toThrow();
  });

  it('rejects invalid player identifiers', () => {
    expect(() => evaluate([
      player({ auctionPlayerId: 'invalid' }),
    ])).toThrow();
  });

  it('rejects invalid team identifiers', () => {
    expect(() => evaluate([player()], [
      team(10, { teamId: 'invalid' }), team(11),
    ])).toThrow();
  });

  it('rejects fewer than two participating teams', () => {
    expect(() => evaluate([player()], [team(10)]))
      .toThrow();
  });

  it.each(['0.00', '-1.00', '1.001', 'NaN', '49.99'])(
    'rejects invalid candidate price %s',
    (basePrice) => {
      expect(() => evaluate([player({ basePrice })]))
        .toThrow();
    },
  );

  it('rejects a zero reserve floor', () => {
    expect(() => evaluate(
      [player()], [team(10), team(11)], '0.00',
    )).toThrow();
  });

  it('rejects purse exceeding the initial purse', () => {
    expect(() => evaluate([player()], [
      team(10, { remainingPurse: '1000.01' }),
      team(11),
    ])).toThrow();
  });

  it('rejects impossible overseas counts', () => {
    expect(() => evaluate([player()], [
      team(10, { currentOverseasPlayers: 2 }),
      team(11),
    ])).toThrow();
  });

  it('rejects completed squads below the minimum', () => {
    expect(() => evaluate([player()], [
      team(10, { completed: true }), team(11),
    ])).toThrow();
  });

  it('rejects negative squad counts', () => {
    expect(() => evaluate([player()], [
      team(10, { currentSquadSize: -1 }), team(11),
    ])).toThrow();
  });

  it('returns immutable eligibility results', () => {
    const result = evaluate();

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result[0])).toBe(true);
    expect(Object.isFrozen(result[0].eligibleTeamIds))
      .toBe(true);
  });

  it('does not mutate the supplied records', () => {
    const candidates = Object.freeze([
      Object.freeze(player()),
    ]);

    const teams = Object.freeze([
      Object.freeze(team(10)),
      Object.freeze(team(11)),
    ]);

    expect(evaluate(candidates, teams)).toHaveLength(1);
    expect(candidates[0].status).toBe('UNSOLD');
    expect(teams[0].remainingPurse).toBe('500.00');
  });
});
