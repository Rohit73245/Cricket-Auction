import { describe, expect, it } from 'vitest';

import {
  assertEnrollmentContextCommitEligibility,
} from './auth-enrollment-context-commit.policy.js';

import type {
  LockedEnrollmentContinuationFence,
} from './auth-enrollment-continuation-fencing.policy.js';

describe('Enrollment context commitment', () => {
  const now = new Date('2026-12-14T06:00:00.000Z');

  const contextId = '11111111-1111-4111-8111-111111111111';
  const operationId = '22222222-2222-4222-8222-222222222222';
  const userId = '33333333-3333-4333-8333-333333333333';
  const sessionId = '44444444-4444-4444-8444-444444444444';

  function fixture() {
    const accountCommittedAt =
      new Date(now.getTime() - 2000);

    const fence: LockedEnrollmentContinuationFence = {
      contextId,
      operationId,
      userId,
      kind: 'GOOGLE_ENROLLMENT',
      revision: 0n,
      accountCommittedAt,
      processingDeadlineAt:
        new Date(now.getTime() + 5000),
    };

    const snapshot = {
      contextId,
      operationId,
      userId,
      sessionId,
      kind: 'GOOGLE_ENROLLMENT',
      contextStatus: 'ACTIVE',
      operationStatus: 'COMMITTED',
      revision: 0n,
      expectedContextRevision: 0n,
      accountCommittedAt,
      committedAt: new Date(now.getTime() - 1000),
      processingDeadlineAt: null,
      contextExpiresAt:
        new Date(now.getTime() + 60000),
      operationExpiresAt:
        new Date(now.getTime() + 86400000),
      sessionExpiresAt:
        new Date(now.getTime() + 2592000000),
      now,
    };

    return { fence, snapshot };
  }

  it('advances the committed enrollment revision once', () => {
    const { fence, snapshot } = fixture();

    expect(
      assertEnrollmentContextCommitEligibility(
        fence,
        snapshot,
      ),
    ).toBe(1n);
  });

  it.each([
    ['wrong context', { contextId: userId }],
    ['wrong operation', { operationId: userId }],
    ['substituted account', { userId: sessionId }],
    ['missing account', { userId: null }],
    ['missing session', { sessionId: null }],
    ['invalid session', { sessionId: 'invalid' }],
    ['wrong kind', { kind: 'GOOGLE_LOGIN' }],
    ['inactive context', { contextStatus: 'SUPERSEDED' }],
    ['uncommitted session', {
      operationStatus: 'ACCOUNT_COMMITTED',
    }],
    ['already acknowledged', {
      operationStatus: 'ACKNOWLEDGED',
    }],
    ['stale context revision', { revision: 1n }],
    ['stale operation revision', {
      expectedContextRevision: 1n,
    }],
    ['missing account commitment', {
      accountCommittedAt: null,
    }],
    ['changed account commitment', {
      accountCommittedAt: now,
    }],
    ['missing session commitment', {
      committedAt: null,
    }],
    ['session committed before account', {
      committedAt: new Date(now.getTime() - 3000),
    }],
    ['future commitment', {
      committedAt: new Date(now.getTime() + 1),
    }],
    ['persisted processing deadline', {
      processingDeadlineAt: now,
    }],
    ['expired context', { contextExpiresAt: now }],
    ['expired operation', { operationExpiresAt: now }],
    ['expired session', { sessionExpiresAt: now }],
    ['invalid clock', { now: new Date(NaN) }],
    ['elapsed continuation deadline', {
      now: new Date(now.getTime() + 5000),
    }],
  ] as const)(
    'rejects %s',
    (_label, override) => {
      const { fence, snapshot } = fixture();

      expect(() =>
        assertEnrollmentContextCommitEligibility(
          fence,
          { ...snapshot, ...override },
        ),
      ).toThrow();
    },
  );

  it.each([
    ['wrong kind', { kind: 'EMAIL_LOGIN' }],
    ['invalid account', { userId: 'invalid' }],
    ['invalid revision', { revision: -1n }],
    ['invalid account timestamp', {
      accountCommittedAt: new Date(NaN),
    }],
    ['invalid deadline', {
      processingDeadlineAt: new Date(NaN),
    }],
    ['expired deadline', {
      processingDeadlineAt: now,
    }],
    ['deadline beyond context expiry', {
      processingDeadlineAt:
        new Date(now.getTime() + 61000),
    }],
  ] as const)(
    'rejects invalid fence: %s',
    (_label, override) => {
      const { fence, snapshot } = fixture();

      expect(() =>
        assertEnrollmentContextCommitEligibility(
          { ...fence, ...override },
          snapshot,
        ),
      ).toThrow();
    },
  );
});
