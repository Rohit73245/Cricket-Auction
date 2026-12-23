import { describe, expect, it } from 'vitest';

import {
  canFinalizeEmailLoginFailure,
  type FailureFinalizationEvidence,
} from './auth-operation-failure-finalization.policy.js';

function evidence(
  overrides: Partial<FailureFinalizationEvidence> = {},
): FailureFinalizationEvidence {
  return {
    kind: 'EMAIL_LOGIN',
    status: 'PREPARED',
    refreshOutcome: null,
    expectedContextRevision: 1n,
    currentContextRevision: 1n,
    requestedContextRevision: 1n,
    createdAt: new Date('2026-12-17T00:00:00Z'),
    expiresAt: new Date('2026-12-18T00:00:00Z'),
    credentialConfirmedAt:
      new Date('2026-12-17T00:01:00Z'),
    processingDeadlineAt: null,
    accountCommittedAt: null,
    committedAt: null,
    acknowledgedAt: null,
    resolvedAt: null,
    successorOperationId: null,
    userId: null,
    sessionId: null,
    hasLinkedMutation: false,
    now: new Date('2026-12-17T00:05:00Z'),
    ...overrides,
  };
}

describe('Email login failure finalization eligibility', () => {
  it('permits a confirmed prepared operation', () => {
    expect(
      canFinalizeEmailLoginFailure(evidence()),
    ).toBe(true);
  });

  it('permits expired processing without linked mutation', () => {
    expect(canFinalizeEmailLoginFailure(evidence({
      status: 'PROCESSING',
      processingDeadlineAt:
        new Date('2026-12-17T00:04:00Z'),
    }))).toBe(true);
  });

  it('permits the exact processing deadline boundary', () => {
    const value = evidence();

    expect(canFinalizeEmailLoginFailure({
      ...value,
      status: 'PROCESSING',
      processingDeadlineAt: value.now,
    })).toBe(true);
  });

  const invalid: Array<
    [string, Partial<FailureFinalizationEvidence>]
  > = [
    ['active processing', {
      status: 'PROCESSING',
      processingDeadlineAt:
        new Date('2026-12-17T00:06:00Z'),
    }],
    ['missing processing deadline', {
      status: 'PROCESSING',
    }],
    ['invalid processing deadline', {
      status: 'PROCESSING',
      processingDeadlineAt: new Date(NaN),
    }],
    ['deadline before confirmation', {
      status: 'PROCESSING',
      processingDeadlineAt:
        new Date('2026-12-17T00:00:30Z'),
    }],
    ['deadline beyond operation expiry', {
      status: 'PROCESSING',
      processingDeadlineAt:
        new Date('2026-12-18T00:01:00Z'),
    }],
    ['unexpected prepared deadline', {
      processingDeadlineAt:
        new Date('2026-12-17T00:04:00Z'),
    }],
    ['unconfirmed credentials', {
      credentialConfirmedAt: null,
    }],
    ['linked mutation', {
      hasLinkedMutation: true,
    }],
    ['unknown linked mutation evidence', {
      hasLinkedMutation:
        undefined as unknown as boolean,
    }],
    ['committed account', {
      accountCommittedAt:
        new Date('2026-12-17T00:03:00Z'),
    }],
    ['committed session', {
      committedAt:
        new Date('2026-12-17T00:03:00Z'),
    }],
    ['account binding', {
      userId: 'unexpected-user',
    }],
    ['session binding', {
      sessionId: 'unexpected-session',
    }],
    ['successor binding', {
      successorOperationId: 'unexpected-successor',
    }],
    ['refresh mutation', {
      refreshOutcome: 'REFRESH_ROTATED',
    }],
    ['acknowledged operation', {
      acknowledgedAt:
        new Date('2026-12-17T00:03:00Z'),
    }],
    ['resolved operation', {
      resolvedAt:
        new Date('2026-12-17T00:03:00Z'),
    }],
    ['expired operation', {
      now: new Date('2026-12-18T00:00:00Z'),
    }],
    ['superseded context', {
      currentContextRevision: 2n,
    }],
    ['stale requested revision', {
      requestedContextRevision: 0n,
    }],
    ['future requested revision', {
      requestedContextRevision: 2n,
    }],
    ['unconfirmed context revision', {
      expectedContextRevision: 0n,
      currentContextRevision: 0n,
      requestedContextRevision: 0n,
    }],
    ['Google login', {
      kind: 'GOOGLE_LOGIN',
    }],
    ['Google enrollment', {
      kind: 'GOOGLE_ENROLLMENT',
    }],
    ['Google challenge', {
      kind: 'GOOGLE_CHALLENGE',
    }],
    ['session refresh', {
      kind: 'SESSION_REFRESH',
    }],
    ['session restoration', {
      kind: 'SESSION_RESTORE',
    }],
    ['password reset', {
      kind: 'PASSWORD_RESET',
    }],
    ['already failed', {
      status: 'FAILED',
    }],
    ['cancelled', {
      status: 'CANCELLED',
    }],
    ['committed', {
      status: 'COMMITTED',
    }],
    ['recovery required', {
      status: 'RECOVERY_REQUIRED',
    }],
    ['account committed', {
      status: 'ACCOUNT_COMMITTED',
    }],
  ];

  for (const [name, overrides] of invalid) {
    it(`rejects ${name}`, () => {
      expect(
        canFinalizeEmailLoginFailure(evidence(overrides)),
      ).toBe(false);
    });
  }
});
