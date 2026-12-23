import { describe, expect, it } from 'vitest';

import {
  classifyOperationStatus,
  hasAuthoritativeStatusRevisionTransition,
  type OperationStatusEvidence,
} from './auth-operation-status.policy.js';

const createdAt = new Date('2026-12-14T00:00:00.000Z');
const expiresAt = new Date('2026-12-15T00:00:00.000Z');
const confirmedAt = new Date('2026-12-14T00:01:00.000Z');
const committedAt = new Date('2026-12-14T00:02:00.000Z');
const resolvedAt = new Date('2026-12-14T00:03:00.000Z');
const now = new Date('2026-12-14T00:04:00.000Z');

function evidence(
  changes: Partial<OperationStatusEvidence> = {},
): OperationStatusEvidence {
  return {
    kind: 'EMAIL_LOGIN',
    status: 'COMMITTED',
    refreshOutcome: null,
    expectedContextRevision: 1n,
    currentContextRevision: 2n,
    requestedContextRevision: 1n,
    createdAt,
    expiresAt,
    credentialConfirmedAt: confirmedAt,
    accountCommittedAt: null,
    committedAt,
    acknowledgedAt: null,
    resolvedAt: null,
    successorOperationId: null,
    userId: 'user',
    sessionId: 'session',
    now,
    ...changes,
  };
}

describe('read-only operation status', () => {
  it.each([
    ['EMAIL_LOGIN', 'PENDING', 1n, 1n],
    ['EMAIL_LOGIN', 'FAILED', 1n, 1n],
    ['GOOGLE_ENROLLMENT', 'ACCOUNT_COMMITTED', 1n, 1n],
    ['GOOGLE_LOGIN', 'HANDED_OFF', 1n, 1n],
    ['EMAIL_LOGIN', 'SESSION_COMMITTED', 1n, 2n],
    ['GOOGLE_ENROLLMENT', 'ACKNOWLEDGED', 1n, 2n],
    ['SESSION_REFRESH', 'REPLAY_REVOKED', 1n, 2n],
    ['SESSION_REFRESH', 'RECOVERED', 1n, 2n],
    ['SESSION_RESTORE', 'RECOVERED', 1n, 3n],
    ['EMAIL_LOGIN', 'SUPERSEDED', 1n, 4n],
  ] as const)(
    'accepts authoritative revision transition %s %s',
    (kind, outcome, originalRevision, contextRevision) => {
      expect(hasAuthoritativeStatusRevisionTransition(
        kind, outcome, originalRevision, contextRevision,
      )).toBe(true);
    },
  );

  it.each([
    ['EMAIL_LOGIN', 'SESSION_COMMITTED', 1n, 1n],
    ['EMAIL_LOGIN', 'SESSION_COMMITTED', 1n, 3n],
    ['EMAIL_LOGIN', 'REPLAY_REVOKED', 1n, 2n],
    ['GOOGLE_CHALLENGE', 'SESSION_COMMITTED', 1n, 2n],
    ['EMAIL_LOGIN', 'ACCOUNT_COMMITTED', 1n, 1n],
    ['GOOGLE_ENROLLMENT', 'HANDED_OFF', 1n, 1n],
    ['GOOGLE_LOGIN', 'FAILED', 1n, 1n],
    ['EMAIL_LOGIN', 'SUPERSEDED', 1n, 1n],
  ] as const)(
    'rejects impossible authoritative revision transition %s %s',
    (kind, outcome, originalRevision, contextRevision) => {
      expect(hasAuthoritativeStatusRevisionTransition(
        kind, outcome, originalRevision, contextRevision,
      )).toBe(false);
    },
  );

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
  ])('classifies committed %s', kind => {
    expect(classifyOperationStatus(evidence({ kind })))
      .toBe('SESSION_COMMITTED');
  });

  it.each([1n, 2n])(
    'accepts authenticated revision %s',
    requestedContextRevision => {
      expect(classifyOperationStatus(evidence({
        requestedContextRevision,
      }))).toBe('SESSION_COMMITTED');
    },
  );

  it.each([0n, 3n, -1n, '1', null])(
    'rejects invalid requested revision %s',
    requestedContextRevision => {
      expect(classifyOperationStatus(evidence({
        requestedContextRevision,
      }))).toBe('UNAVAILABLE');
    },
  );

  it.each([
    'PASSWORD_RESET',
    'SESSION_RECOVERY',
    'SESSION_LOGOUT',
    'UNKNOWN',
    null,
  ])('rejects unsupported kind %s', kind => {
    expect(classifyOperationStatus(evidence({ kind })))
      .toBe('UNAVAILABLE');
  });

  it.each([
    { now: expiresAt },
    { now: new Date(createdAt.getTime() - 1) },
    { now: new Date(NaN) },
    { credentialConfirmedAt: null },
    { committedAt: null },
    { committedAt: createdAt },
    { committedAt: expiresAt },
    { userId: null },
    { sessionId: null },
    { successorOperationId: 'unexpected' },
    { accountCommittedAt: committedAt },
    { acknowledgedAt: resolvedAt },
    { resolvedAt },
    { refreshOutcome: 'REFRESH_ROTATED' },
    { currentContextRevision: 1n },
  ])('rejects inconsistent evidence case %#', changes => {
    expect(classifyOperationStatus(evidence(changes)))
      .toBe('UNAVAILABLE');
  });

  it('preserves a newer context revision', () => {
    expect(classifyOperationStatus(evidence({
      currentContextRevision: 3n,
    }))).toBe('SUPERSEDED');
  });

  it.each(['PREPARED', 'PROCESSING'])(
    'classifies pending %s',
    status => {
      expect(classifyOperationStatus(evidence({
        status,
        currentContextRevision: 1n,
        userId: null,
        sessionId: null,
        committedAt: null,
      }))).toBe('PENDING');
    },
  );

  it('classifies account-committed enrollment', () => {
    expect(classifyOperationStatus(evidence({
      kind: 'GOOGLE_ENROLLMENT',
      status: 'ACCOUNT_COMMITTED',
      currentContextRevision: 1n,
      sessionId: null,
      committedAt: null,
      accountCommittedAt: committedAt,
    }))).toBe('ACCOUNT_COMMITTED');
  });

  it('classifies completed enrollment session', () => {
    expect(classifyOperationStatus(evidence({
      kind: 'GOOGLE_ENROLLMENT',
      accountCommittedAt: confirmedAt,
    }))).toBe('SESSION_COMMITTED');
  });

  it('classifies Google handoff without credentials', () => {
    expect(classifyOperationStatus(evidence({
      kind: 'GOOGLE_LOGIN',
      status: 'HANDED_OFF',
      currentContextRevision: 1n,
      userId: null,
      sessionId: null,
      committedAt: null,
      successorOperationId: 'successor',
      resolvedAt,
    }))).toBe('HANDED_OFF');
  });

  it.each(['SESSION_REFRESH', 'SESSION_RESTORE'])(
    'classifies rotation and replay for %s',
    kind => {
      expect(classifyOperationStatus(evidence({
        kind,
        refreshOutcome: 'REFRESH_ROTATED',
      }))).toBe('SESSION_COMMITTED');

      expect(classifyOperationStatus(evidence({
        kind,
        refreshOutcome: 'REFRESH_REPLAY_REVOKED',
      }))).toBe('REPLAY_REVOKED');

      expect(classifyOperationStatus(evidence({ kind })))
        .toBe('UNAVAILABLE');
    },
  );

  it('classifies acknowledged outcome', () => {
    expect(classifyOperationStatus(evidence({
      status: 'ACKNOWLEDGED',
      acknowledgedAt: resolvedAt,
    }))).toBe('ACKNOWLEDGED');
  });

  it('classifies recovered session at exact revision', () => {
    expect(classifyOperationStatus(evidence({
      status: 'RECOVERED',
      resolvedAt,
      currentContextRevision: 3n,
    }))).toBe('RECOVERED');
  });

  it('classifies recovered replay without extra revision', () => {
    expect(classifyOperationStatus(evidence({
      kind: 'SESSION_REFRESH',
      status: 'RECOVERED',
      refreshOutcome: 'REFRESH_REPLAY_REVOKED',
      resolvedAt,
    }))).toBe('RECOVERED');
  });

  it('rejects challenge as a committed session', () => {
    expect(classifyOperationStatus(evidence({
      kind: 'GOOGLE_CHALLENGE',
    }))).toBe('UNAVAILABLE');
  });
});
