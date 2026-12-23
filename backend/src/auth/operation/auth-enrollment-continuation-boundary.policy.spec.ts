import { describe, expect, it } from 'vitest';

import {
  assertEnrollmentContinuationBoundary,
} from './auth-enrollment-continuation-boundary.policy.js';

import type {
  LockedEnrollmentContinuationFence,
} from './auth-enrollment-continuation-fencing.policy.js';

describe('Enrollment continuation mutation boundary', () => {
  const now = new Date('2026-12-14T06:00:00.000Z');

  const contextId = '11111111-1111-4111-8111-111111111111';
  const operationId = '22222222-2222-4222-8222-222222222222';
  const userId = '33333333-3333-4333-8333-333333333333';

  function fixture() {
    const accountCommittedAt =
      new Date(now.getTime() - 1000);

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
      kind: 'GOOGLE_ENROLLMENT',
      contextStatus: 'ACTIVE',
      operationStatus: 'ACCOUNT_COMMITTED',
      contextRevision: 0n,
      expectedContextRevision: 0n,
      contextCreatedAt:
        new Date(now.getTime() - 120000),
      contextExpiresAt:
        new Date(now.getTime() + 60000),
      operationCreatedAt:
        new Date(now.getTime() - 60000),
      operationExpiresAt:
        new Date(now.getTime() + 86340000),
      credentialConfirmedAt:
        new Date(now.getTime() - 2000),
      accountCommittedAt,
      processingDeadlineAt: null,
      sessionId: null,
      committedAt: null,
      acknowledgedAt: null,
      resolvedAt: null,
      now,
    };

    return { fence, snapshot };
  }

  it('accepts an eligible committed enrollment', () => {
    const { fence, snapshot } = fixture();

    expect(() =>
      assertEnrollmentContinuationBoundary(fence, snapshot),
    ).not.toThrow();
  });

  const invalidSnapshots = [
    ['wrong context', { contextId: 'different' }],
    ['wrong operation', { operationId: 'different' }],
    ['wrong account', { userId: 'different' }],
    ['missing account', { userId: null }],
    ['wrong kind', { kind: 'GOOGLE_LOGIN' }],
    ['inactive context', { contextStatus: 'REVOKED' }],
    ['prepared operation', { operationStatus: 'PREPARED' }],
    ['processing operation', { operationStatus: 'PROCESSING' }],
    ['committed operation', { operationStatus: 'COMMITTED' }],
    ['recovery operation', { operationStatus: 'RECOVERY_REQUIRED' }],
    ['stale context revision', { contextRevision: 1n }],
    ['stale operation revision', { expectedContextRevision: 1n }],
    ['existing session', { sessionId: userId }],
    ['missing account commitment', { accountCommittedAt: null }],
    ['different account commitment', { accountCommittedAt: now }],
    ['existing commitment', { committedAt: now }],
    ['acknowledged operation', { acknowledgedAt: now }],
    ['resolved operation', { resolvedAt: now }],
    ['persisted processing deadline', { processingDeadlineAt: now }],
    ['expired context', { contextExpiresAt: now }],
    ['expired operation', { operationExpiresAt: now }],
    ['future context creation', {
      contextCreatedAt: new Date(now.getTime() + 1),
    }],
    ['missing confirmation', { credentialConfirmedAt: null }],
    ['confirmation after account commitment', {
      credentialConfirmedAt: now,
    }],
    ['invalid clock', { now: new Date(NaN) }],
    ['elapsed continuation deadline', {
      now: new Date(now.getTime() + 5000),
    }],
  ] as const;

  it.each(invalidSnapshots)(
    'rejects %s',
    (_label, override) => {
      const { fence, snapshot } = fixture();

      expect(() =>
        assertEnrollmentContinuationBoundary(
          fence,
          { ...snapshot, ...override },
        ),
      ).toThrow();
    },
  );

  it.each([
    ['wrong kind', { kind: 'GOOGLE_LOGIN' }],
    ['invalid revision', { revision: -1n }],
    ['empty account', { userId: '' }],
    ['invalid deadline', {
      processingDeadlineAt: new Date(NaN),
    }],
    ['elapsed deadline', {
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
        assertEnrollmentContinuationBoundary(
          { ...fence, ...override },
          snapshot,
        ),
      ).toThrow();
    },
  );
});
