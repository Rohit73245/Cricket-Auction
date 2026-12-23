import { describe, expect, it } from 'vitest';

import {
  classifyOperationStatus,
  type OperationStatusEvidence,
} from './auth-operation-status.policy.js';

function evidence(
  overrides: Partial<OperationStatusEvidence> = {},
): OperationStatusEvidence {
  return {
    kind: 'EMAIL_LOGIN',
    status: 'FAILED',
    refreshOutcome: null,
    expectedContextRevision: 1n,
    currentContextRevision: 1n,
    requestedContextRevision: 1n,
    createdAt: new Date('2026-12-17T00:00:00.000Z'),
    expiresAt: new Date('2026-12-18T00:00:00.000Z'),
    credentialConfirmedAt:
      new Date('2026-12-17T00:01:00.000Z'),
    accountCommittedAt: null,
    committedAt: null,
    acknowledgedAt: null,
    resolvedAt: new Date('2026-12-17T00:02:00.000Z'),
    successorOperationId: null,
    userId: null,
    sessionId: null,
    now: new Date('2026-12-17T00:03:00.000Z'),
    ...overrides,
  };
}

describe('Confirmed email login failure status', () => {
  it('recognizes a finalized uncommitted email login', () => {
    expect(classifyOperationStatus(evidence())).toBe('FAILED');
  });

  it('returns the same outcome on repeated inspection', () => {
    const value = evidence();
    expect(classifyOperationStatus(value)).toBe('FAILED');
    expect(classifyOperationStatus(value)).toBe('FAILED');
  });

  it('recognizes a superseded context', () => {
    expect(classifyOperationStatus(evidence({
      currentContextRevision: 2n,
    }))).toBe('SUPERSEDED');
  });

  const invalid: Array<
    [string, Partial<OperationStatusEvidence>]
  > = [
    ['Google login', { kind: 'GOOGLE_LOGIN' }],
    ['Google enrollment', { kind: 'GOOGLE_ENROLLMENT' }],
    ['Google challenge', { kind: 'GOOGLE_CHALLENGE' }],
    ['session refresh', { kind: 'SESSION_REFRESH' }],
    ['session restore', { kind: 'SESSION_RESTORE' }],
    ['password reset', { kind: 'PASSWORD_RESET' }],
    ['missing confirmation', { credentialConfirmedAt: null }],
    ['missing resolution', { resolvedAt: null }],
    ['invalid resolution', { resolvedAt: new Date(NaN) }],
    ['resolution before confirmation', {
      resolvedAt: new Date('2026-12-17T00:00:30.000Z'),
    }],
    ['future resolution', {
      resolvedAt: new Date('2026-12-17T00:04:00.000Z'),
    }],
    ['expired operation', {
      now: new Date('2026-12-18T00:00:00.000Z'),
    }],
    ['user binding', { userId: 'unexpected-user' }],
    ['session binding', { sessionId: 'unexpected-session' }],
    ['committed account', {
      accountCommittedAt: new Date('2026-12-17T00:02:00.000Z'),
    }],
    ['committed session', {
      committedAt: new Date('2026-12-17T00:02:00.000Z'),
    }],
    ['acknowledgement', {
      acknowledgedAt: new Date('2026-12-17T00:02:00.000Z'),
    }],
    ['successor operation', {
      successorOperationId: 'unexpected-successor',
    }],
    ['refresh mutation', {
      refreshOutcome: 'REFRESH_ROTATED',
    }],
    ['future requested revision', {
      requestedContextRevision: 2n,
    }],
    ['older requested revision', {
      requestedContextRevision: 0n,
    }],
    ['older current revision', {
      currentContextRevision: 0n,
    }],
  ];

  for (const [name, overrides] of invalid) {
    it(`rejects ${name}`, () => {
      expect(
        classifyOperationStatus(evidence(overrides)),
      ).toBe('UNAVAILABLE');
    });
  }
});
