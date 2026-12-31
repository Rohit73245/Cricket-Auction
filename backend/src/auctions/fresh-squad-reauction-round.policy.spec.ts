import { describe, expect, it } from 'vitest';

import {
  aggregateReauctionRequests,
  assertReauctionRoundCanComplete,
  planNextReauctionRoundNumber,
  planReauctionQueueFinalization,
  planReauctionRequest,
  planReauctionRequestWithdrawal,
  planReauctionRoundTransition,
  type ReauctionRoundState,
  type ReauctionRoundAction,
} from './fresh-squad-reauction-round.policy.js';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const p1 = id(1);
const p2 = id(2);
const t1 = id(10);
const t2 = id(11);

const eligibility = [
  { auctionPlayerId: p1, eligibleTeamIds: [t1, t2] },
  { auctionPlayerId: p2, eligibleTeamIds: [t1] },
];

const request = {
  auctionPlayerId: p1,
  teamId: t1,
  withdrawn: false,
};

const requestInput = {
  state: 'DRAFT' as const,
  teamId: t1,
  auctionPlayerId: p1,
  teamCompleted: false,
  existingRequest: null,
  eligibility,
};

const queueInput = {
  state: 'DRAFT' as const,
  selectedPlayerIds: [p2, p1],
  eligibility,
};

describe('combined reauction round policies', () => {
  const states: ReauctionRoundState[] = [
    'DRAFT', 'FINALIZED', 'ACTIVE', 'COMPLETED', 'CANCELLED',
  ];

  const actions: ReauctionRoundAction[] = [
    'FINALIZE', 'START', 'COMPLETE', 'CANCEL',
  ];

  const allowed: Record<string, ReauctionRoundState> = {
    'DRAFT:FINALIZE': 'FINALIZED',
    'DRAFT:CANCEL': 'CANCELLED',
    'FINALIZED:START': 'ACTIVE',
    'ACTIVE:COMPLETE': 'COMPLETED',
  };

  for (const state of states) {
    for (const action of actions) {
      it(`transition ${state} ${action}`, () => {
        const expected = allowed[`${state}:${action}`];

        if (expected) {
          expect(planReauctionRoundTransition(state, action))
            .toBe(expected);
        } else {
          expect(() => planReauctionRoundTransition(state, action))
            .toThrow('Invalid reauction round transition');
        }
      });
    }
  }

  it('creates first round', () => {
    expect(planNextReauctionRoundNumber([])).toBe(1);
  });

  it('creates subsequent round', () => {
    expect(planNextReauctionRoundNumber([2, 1, 3])).toBe(4);
  });

  for (const history of [
    [0], [-1], [2], [1, 1], [1, 3], [1.5], [NaN],
  ]) {
    it(`rejects invalid round history ${history}`, () => {
      expect(() => planNextReauctionRoundNumber(history))
        .toThrow('Invalid reauction round history');
    });
  }

  it('creates eligible request', () => {
    expect(planReauctionRequest(requestInput)).toBe('CREATE');
  });

  it('restores withdrawn request', () => {
    expect(planReauctionRequest({
      ...requestInput,
      existingRequest: { ...request, withdrawn: true },
    })).toBe('RESTORE');
  });

  it('rejects duplicate active request', () => {
    expect(() => planReauctionRequest({
      ...requestInput,
      existingRequest: request,
    })).toThrow('Duplicate active request');
  });

  it('rejects completed team', () => {
    expect(() => planReauctionRequest({
      ...requestInput,
      teamCompleted: true,
    })).toThrow('Completed team');
  });

  it('rejects ineligible team', () => {
    expect(() => planReauctionRequest({
      ...requestInput,
      teamId: t2,
      auctionPlayerId: p2,
    })).toThrow('not eligible');
  });

  it('rejects unknown player', () => {
    expect(() => planReauctionRequest({
      ...requestInput,
      auctionPlayerId: id(99),
    })).toThrow('not eligible');
  });

  it('rejects request after finalization', () => {
    expect(() => planReauctionRequest({
      ...requestInput,
      state: 'FINALIZED',
    })).toThrow('not editable');
  });

  it('rejects cross-team request reference', () => {
    expect(() => planReauctionRequest({
      ...requestInput,
      existingRequest: {
        ...request,
        teamId: t2,
        withdrawn: true,
      },
    })).toThrow('identity mismatch');
  });

  it('rejects cross-player request reference', () => {
    expect(() => planReauctionRequest({
      ...requestInput,
      existingRequest: {
        ...request,
        auctionPlayerId: p2,
        withdrawn: true,
      },
    })).toThrow('identity mismatch');
  });

  it('rejects invalid request identity', () => {
    expect(() => planReauctionRequest({
      ...requestInput,
      teamId: 'invalid',
    })).toThrow('Invalid reauction identity');
  });

  it('allows withdrawal', () => {
    expect(planReauctionRequestWithdrawal({
      state: 'DRAFT',
      teamId: t1,
      request,
    })).toBe('WITHDRAW');
  });

  it('rejects cross-team withdrawal', () => {
    expect(() => planReauctionRequestWithdrawal({
      state: 'DRAFT',
      teamId: t2,
      request,
    })).toThrow('another team');
  });

  it('rejects repeated withdrawal', () => {
    expect(() => planReauctionRequestWithdrawal({
      state: 'DRAFT',
      teamId: t1,
      request: { ...request, withdrawn: true },
    })).toThrow('already withdrawn');
  });

  it('rejects withdrawal after finalization', () => {
    expect(() => planReauctionRequestWithdrawal({
      state: 'FINALIZED',
      teamId: t1,
      request,
    })).toThrow('not editable');
  });

  it('preserves host-selected order', () => {
    expect(planReauctionQueueFinalization(queueInput)).toEqual([
      { auctionPlayerId: p2, queueOrder: 1 },
      { auctionPlayerId: p1, queueOrder: 2 },
    ]);
  });

  it('allows unrequested eligible players', () => {
    expect(planReauctionQueueFinalization({
      ...queueInput,
      selectedPlayerIds: [p2],
    })).toHaveLength(1);
  });

  it('freezes finalized queue', () => {
    const result = planReauctionQueueFinalization(queueInput);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result[0])).toBe(true);
  });

  it('rejects empty selection', () => {
    expect(() => planReauctionQueueFinalization({
      ...queueInput,
      selectedPlayerIds: [],
    })).toThrow('cannot be empty');
  });

  it('rejects duplicate selection', () => {
    expect(() => planReauctionQueueFinalization({
      ...queueInput,
      selectedPlayerIds: [p1, p1],
    })).toThrow('Duplicate selected player');
  });

  it('rejects ineligible selection', () => {
    expect(() => planReauctionQueueFinalization({
      ...queueInput,
      selectedPlayerIds: [id(99)],
    })).toThrow('not eligible');
  });

  it('rejects finalized queue changes', () => {
    expect(() => planReauctionQueueFinalization({
      ...queueInput,
      state: 'FINALIZED',
    })).toThrow('not editable');
  });

  it('rejects duplicate eligible player', () => {
    expect(() => planReauctionQueueFinalization({
      ...queueInput,
      eligibility: [eligibility[0], eligibility[0]],
    })).toThrow('Duplicate eligible player');
  });

  it('rejects duplicate eligible team', () => {
    expect(() => planReauctionQueueFinalization({
      ...queueInput,
      eligibility: [{
        auctionPlayerId: p1,
        eligibleTeamIds: [t1, t1],
      }],
    })).toThrow('Duplicate eligible team');
  });

  it('rejects player without eligible teams', () => {
    expect(() => planReauctionQueueFinalization({
      ...queueInput,
      eligibility: [{
        auctionPlayerId: p1,
        eligibleTeamIds: [],
      }],
    })).toThrow('no eligible team');
  });

  it('rejects invalid selected identity', () => {
    expect(() => planReauctionQueueFinalization({
      ...queueInput,
      selectedPlayerIds: ['invalid'],
    })).toThrow('Invalid reauction identity');
  });

  it('aggregates requests from multiple teams', () => {
    expect(aggregateReauctionRequests([
      request,
      { ...request, teamId: t2 },
    ], eligibility)).toEqual([{
      auctionPlayerId: p1,
      requestingTeamIds: [t1, t2],
    }]);
  });

  it('excludes withdrawn requests', () => {
    expect(aggregateReauctionRequests([
      { ...request, withdrawn: true },
    ], eligibility)).toEqual([]);
  });

  it('excludes no-longer-eligible requests', () => {
    expect(aggregateReauctionRequests([
      { ...request, auctionPlayerId: p2, teamId: t2 },
    ], eligibility)).toEqual([]);
  });

  it('rejects duplicate persisted requests', () => {
    expect(() => aggregateReauctionRequests(
      [request, request], eligibility,
    )).toThrow('Duplicate persisted request');
  });

  it('freezes aggregated requests', () => {
    const result = aggregateReauctionRequests([request], eligibility);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result[0])).toBe(true);
    expect(Object.isFrozen(result[0].requestingTeamIds)).toBe(true);
  });

  it('handles empty request inventory', () => {
    expect(aggregateReauctionRequests([], eligibility)).toEqual([]);
  });

  it('allows completion with resolved attempts', () => {
    expect(() => assertReauctionRoundCanComplete({
      state: 'ACTIVE',
      attemptStatuses: ['SOLD', 'UNSOLD', 'NOT_AUCTIONED'],
    })).not.toThrow();
  });

  it('rejects completion of inactive round', () => {
    expect(() => assertReauctionRoundCanComplete({
      state: 'FINALIZED',
      attemptStatuses: ['SOLD'],
    })).toThrow('not active');
  });

  it('rejects empty attempt inventory', () => {
    expect(() => assertReauctionRoundCanComplete({
      state: 'ACTIVE',
      attemptStatuses: [],
    })).toThrow('no attempts');
  });

  for (const status of ['LIVE', 'QUEUED', 'UNKNOWN']) {
    it(`rejects completion with ${status} attempt`, () => {
      expect(() => assertReauctionRoundCanComplete({
        state: 'ACTIVE',
        attemptStatuses: ['SOLD', status],
      })).toThrow('unresolved attempts');
    });
  }
});
