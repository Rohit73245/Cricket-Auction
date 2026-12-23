import { describe, expect, it } from 'vitest';

import {
  canAbandonUnconfirmedOperation,
  type OperationAbandonmentSnapshot,
} from './auth-operation-abandonment.policy.js';

describe('unconfirmed operation abandonment', () => {
  const createdAt = new Date('2026-12-14T00:00:00Z');
  const expiresAt = new Date('2026-12-15T00:00:00Z');
  const now = new Date('2026-12-14T12:00:00Z');

  const eligible: OperationAbandonmentSnapshot = {
    kind: 'EMAIL_LOGIN',
    status: 'PREPARED',
    expectedContextRevision: 1n,
    createdAt,
    expiresAt,
    credentialConfirmedAt: null,
    processingDeadlineAt: null,
    accountCommittedAt: null,
    committedAt: null,
    acknowledgedAt: null,
    resolvedAt: null,
    userId: null,
    sessionId: null,
    successorOperationId: null,
    refreshOutcome: null,
    hasLinkedMutation: false,
  };

  function check(
    override: Partial<OperationAbandonmentSnapshot> = {},
    revision = 1n,
    clock = now,
  ) {
    return canAbandonUnconfirmedOperation(
      { ...eligible, ...override },
      revision,
      clock,
    );
  }

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_CHALLENGE',
    'GOOGLE_LOGIN',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
    'SESSION_LOGOUT',
  ])('allows pristine preparation for %s', (kind) => {
    expect(check({ kind })).toBe(true);
  });

  it.each([
    'GOOGLE_ENROLLMENT',
    'PASSWORD_RESET',
    'SESSION_RECOVERY',
    'UNKNOWN',
  ])('protects operation kind %s', (kind) => {
    expect(check({ kind })).toBe(false);
  });

  it.each([
    'PROCESSING',
    'ACCOUNT_COMMITTED',
    'COMMITTED',
    'ACKNOWLEDGED',
    'FAILED',
    'CANCELLED',
    'RECOVERY_REQUIRED',
    'RECOVERED',
    'HANDED_OFF',
  ])('rejects status %s', (status) => {
    expect(check({ status })).toBe(false);
  });

  it.each([
    'credentialConfirmedAt',
    'processingDeadlineAt',
    'accountCommittedAt',
    'committedAt',
    'acknowledgedAt',
    'resolvedAt',
  ] as const)('protects populated %s', (field) => {
    expect(check({ [field]: now })).toBe(false);
  });

  it.each([
    'userId',
    'sessionId',
    'successorOperationId',
    'refreshOutcome',
  ] as const)('protects populated %s', (field) => {
    expect(check({ [field]: 'existing' })).toBe(false);
  });

  it('protects linked mutations', () => {
    expect(check({ hasLinkedMutation: true })).toBe(false);
  });

  it.each([-1n, 0n, 2n, 9223372036854775808n])(
    'rejects invalid or mismatched revision %s',
    (revision) => {
      expect(check({}, revision)).toBe(false);
    },
  );

  it('rejects missing operation revision', () => {
    expect(check({ expectedContextRevision: null })).toBe(false);
  });

  it('rejects expiry boundary', () => {
    expect(check({}, 1n, expiresAt)).toBe(false);
  });

  it('rejects time before preparation', () => {
    expect(check({}, 1n, new Date(createdAt.getTime() - 1))).toBe(false);
  });

  it('rejects extended recovery lifetime', () => {
    expect(
      check({
        expiresAt: new Date(expiresAt.getTime() + 1),
      }),
    ).toBe(false);
  });

  describe('logout abandonment security', () => {
    it.each([
      'PROCESSING',
      'ACCOUNT_COMMITTED',
      'COMMITTED',
      'ACKNOWLEDGED',
      'FAILED',
      'CANCELLED',
      'RECOVERY_REQUIRED',
      'RECOVERED',
      'HANDED_OFF',
    ])('protects logout status %s', (status) => {
      expect(
        check({
          kind: 'SESSION_LOGOUT',
          status,
        }),
      ).toBe(false);
    });

    it.each([
      'credentialConfirmedAt',
      'processingDeadlineAt',
      'accountCommittedAt',
      'committedAt',
      'acknowledgedAt',
      'resolvedAt',
    ] as const)('protects logout evidence %s', (field) => {
      expect(
        check({
          kind: 'SESSION_LOGOUT',
          [field]: now,
        }),
      ).toBe(false);
    });

    it.each([
      'userId',
      'sessionId',
      'successorOperationId',
      'refreshOutcome',
    ] as const)('protects logout binding %s', (field) => {
      expect(
        check({
          kind: 'SESSION_LOGOUT',
          [field]: 'existing',
        }),
      ).toBe(false);
    });

    it('protects logout with linked mutations', () => {
      expect(
        check({
          kind: 'SESSION_LOGOUT',
          hasLinkedMutation: true,
        }),
      ).toBe(false);
    });

    it('rejects stale logout revision', () => {
      expect(
        check(
          {
            kind: 'SESSION_LOGOUT',
          },
          2n,
        ),
      ).toBe(false);
    });

    it('rejects expired logout preparation', () => {
      expect(
        check(
          {
            kind: 'SESSION_LOGOUT',
          },
          1n,
          expiresAt,
        ),
      ).toBe(false);
    });

    it('rejects an extended logout recovery lifetime', () => {
      expect(
        check({
          kind: 'SESSION_LOGOUT',
          expiresAt: new Date(expiresAt.getTime() + 1),
        }),
      ).toBe(false);
    });

    it('rejects an invalid database clock', () => {
      expect(
        check(
          {
            kind: 'SESSION_LOGOUT',
          },
          1n,
          new Date(NaN),
        ),
      ).toBe(false);
    });
  });

  it('rejects invalid clock', () => {
    expect(check({}, 1n, new Date(NaN))).toBe(false);
  });
});
