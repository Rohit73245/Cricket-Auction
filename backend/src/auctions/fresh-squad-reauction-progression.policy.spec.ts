import { describe, expect, it } from 'vitest';

import {
  planFreshSquadReauctionProgression as plan,
} from './fresh-squad-reauction-progression.policy.js';

type Input = Parameters<typeof plan>[0];
type Attempt = Input['attempts'][number];

function id(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function attempt(
  n: number,
  status: Attempt['status'] = 'QUEUED',
): Attempt {
  return { id: id(n), queueOrder: n, status };
}

function fixture(
  overrides: Partial<Input> = {},
): Input {
  return {
    roundStatus: 'FINALIZED',
    emergencyPaused: false,
    totalTeams: 2,
    completedTeams: 0,
    attempts: [attempt(1), attempt(2), attempt(3)],
    ...overrides,
  };
}

describe('Fresh Squad reauction progression', () => {
  it('selects the first finalized attempt', () => {
    expect(plan(fixture())).toEqual({
      action: 'ACTIVATE_NEXT',
      attemptId: id(1),
      queueOrder: 1,
      biddingDurationMs: 15000,
    });
  });

  it('respects persisted order instead of input order', () => {
    expect(plan(fixture({
      attempts: [attempt(3), attempt(1), attempt(2)],
    }))).toMatchObject({
      attemptId: id(1),
      queueOrder: 1,
    });
  });

  it('progresses after a sold attempt', () => {
    expect(plan(fixture({
      roundStatus: 'ACTIVE',
      attempts: [attempt(1, 'SOLD'), attempt(2)],
    }))).toMatchObject({
      attemptId: id(2),
    });
  });

  it('progresses after an unsold attempt', () => {
    expect(plan(fixture({
      roundStatus: 'ACTIVE',
      attempts: [attempt(1, 'UNSOLD'), attempt(2)],
    }))).toMatchObject({
      attemptId: id(2),
    });
  });

  it('waits for the current live attempt', () => {
    expect(plan(fixture({
      roundStatus: 'ACTIVE',
      attempts: [attempt(1, 'LIVE'), attempt(2)],
    }))).toEqual({
      action: 'WAIT_FOR_SETTLEMENT',
    });
  });

  it('blocks activation during emergency pause', () => {
    expect(plan(fixture({
      emergencyPaused: true,
    }))).toEqual({ action: 'PAUSED' });
  });

  it('blocks progression of a paused live attempt', () => {
    expect(plan(fixture({
      roundStatus: 'ACTIVE',
      emergencyPaused: true,
      attempts: [attempt(1, 'LIVE'), attempt(2)],
    }))).toEqual({ action: 'PAUSED' });
  });

  it('stops new activation when all squads are complete', () => {
    expect(plan(fixture({
      completedTeams: 2,
    }))).toEqual({
      action: 'FINAL_REVIEW_REQUIRED',
      notAuctionedAttemptIds: [id(1), id(2), id(3)],
    });
  });

  it('preserves unresolved live settlement before review', () => {
    expect(plan(fixture({
      roundStatus: 'ACTIVE',
      completedTeams: 2,
      attempts: [attempt(1, 'LIVE'), attempt(2)],
    }))).toEqual({
      action: 'WAIT_FOR_SETTLEMENT',
    });
  });

  it('returns only remaining queued attempts for review', () => {
    expect(plan(fixture({
      roundStatus: 'ACTIVE',
      completedTeams: 2,
      attempts: [attempt(1, 'SOLD'), attempt(2)],
    }))).toEqual({
      action: 'FINAL_REVIEW_REQUIRED',
      notAuctionedAttemptIds: [id(2)],
    });
  });

  it('completes an exhausted round', () => {
    expect(plan(fixture({
      roundStatus: 'ACTIVE',
      attempts: [
        attempt(1, 'SOLD'),
        attempt(2, 'UNSOLD'),
      ],
    }))).toEqual({ action: 'ROUND_COMPLETE' });
  });

  it('prioritizes final review after complete settlement', () => {
    expect(plan(fixture({
      roundStatus: 'ACTIVE',
      completedTeams: 2,
      attempts: [attempt(1, 'SOLD')],
    }))).toEqual({
      action: 'FINAL_REVIEW_REQUIRED',
      notAuctionedAttemptIds: [],
    });
  });

  it.each([
    'DRAFT',
    'COMPLETED',
    'CANCELLED',
  ] as const)('rejects %s round progression', roundStatus => {
    expect(() => plan(fixture({
      roundStatus,
    }))).toThrow();
  });

  it('rejects an empty finalized queue', () => {
    expect(() => plan(fixture({
      attempts: [],
    }))).toThrow();
  });

  it('rejects duplicate attempt identities', () => {
    expect(() => plan(fixture({
      attempts: [
        attempt(1),
        { ...attempt(2), id: id(1) },
      ],
    }))).toThrow();
  });

  it('rejects duplicate queue positions', () => {
    expect(() => plan(fixture({
      attempts: [
        attempt(1),
        { ...attempt(2), queueOrder: 1 },
      ],
    }))).toThrow();
  });

  it('rejects missing queue positions', () => {
    expect(() => plan(fixture({
      attempts: [attempt(1), attempt(3)],
    }))).toThrow();
  });

  it('rejects malformed attempt identities', () => {
    expect(() => plan(fixture({
      attempts: [{ ...attempt(1), id: 'invalid' }],
    }))).toThrow();
  });

  it('rejects multiple live attempts', () => {
    expect(() => plan(fixture({
      roundStatus: 'ACTIVE',
      attempts: [
        attempt(1, 'LIVE'),
        attempt(2, 'LIVE'),
      ],
    }))).toThrow();
  });

  it('rejects skipped queued attempts', () => {
    expect(() => plan(fixture({
      roundStatus: 'ACTIVE',
      attempts: [attempt(1), attempt(2, 'LIVE')],
    }))).toThrow();
  });

  it('rejects out-of-order settlements', () => {
    expect(() => plan(fixture({
      roundStatus: 'ACTIVE',
      attempts: [attempt(1), attempt(2, 'SOLD')],
    }))).toThrow();
  });

  it('rejects progressed attempts before round start', () => {
    expect(() => plan(fixture({
      attempts: [attempt(1, 'SOLD')],
    }))).toThrow();
  });

  it('rejects terminal omissions in an open round', () => {
    expect(() => plan(fixture({
      roundStatus: 'ACTIVE',
      attempts: [attempt(1, 'NOT_AUCTIONED')],
    }))).toThrow();
  });

  it.each([
    { totalTeams: 1 },
    { completedTeams: -1 },
    { completedTeams: 3 },
    { completedTeams: 0.5 },
    { totalTeams: Number.NaN },
  ])('rejects invalid completion counts %j', overrides => {
    expect(() => plan(fixture(overrides))).toThrow();
  });

  it('does not mutate persisted input order', () => {
    const attempts = Object.freeze([
      attempt(2),
      attempt(1),
    ]);

    plan(fixture({ attempts }));

    expect(attempts[0].id).toBe(id(2));
  });

  it('returns immutable progression results', () => {
    expect(Object.isFrozen(plan(fixture()))).toBe(true);
  });

  it('returns immutable final-review selections', () => {
    const result = plan(fixture({
      completedTeams: 2,
    }));

    expect(result.action).toBe('FINAL_REVIEW_REQUIRED');

    if (result.action === 'FINAL_REVIEW_REQUIRED') {
      expect(
        Object.isFrozen(result.notAuctionedAttemptIds),
      ).toBe(true);
    }
  });
});
