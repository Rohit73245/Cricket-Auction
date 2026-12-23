import { describe, expect, it } from 'vitest';

import {
  classifyLostResponseRecovery,
  type LostResponseRecoverySnapshot,
} from './auth-lost-response-recovery.policy.js';

const createdAt = new Date('2026-12-14T00:00:00.000Z');

const at = (offset: number) =>
  new Date(createdAt.getTime() + offset);

const userId =
  '10000000-0000-4000-8000-000000000001';

const sessionId =
  '10000000-0000-4000-8000-000000000002';

function fixture(
  overrides: Partial<LostResponseRecoverySnapshot> = {},
): LostResponseRecoverySnapshot {
  return {
    kind: 'EMAIL_LOGIN',
    status: 'COMMITTED',
    refreshOutcome: null,
    expectedContextRevision: 1n,
    currentContextRevision: 2n,
    createdAt,
    expiresAt: at(86400000),
    credentialConfirmedAt: at(1000),
    accountCommittedAt: null,
    committedAt: at(2000),
    acknowledgedAt: null,
    resolvedAt: null,
    now: at(5000),
    userId,
    sessionId,
    successorOperationId: null,
    ...overrides,
  };
}

describe('lost-response recovery eligibility', () => {
  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
  ])('permits lost-session recovery for %s', kind => {
    expect(classifyLostResponseRecovery(
      fixture({ kind }),
    )).toBe('REVOKE_SESSION');
  });

  it.each([
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('permits lost rotated credentials for %s', kind => {
    expect(classifyLostResponseRecovery(
      fixture({
        kind,
        refreshOutcome: 'REFRESH_ROTATED',
      }),
    )).toBe('REVOKE_SESSION');
  });

  it.each([
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('confirms existing replay revocation for %s', kind => {
    expect(classifyLostResponseRecovery(
      fixture({
        kind,
        refreshOutcome: 'REFRESH_REPLAY_REVOKED',
      }),
    )).toBe('CONFIRM_REVOCATION');
  });

  it('permits recovery of a committed enrollment session', () => {
    expect(classifyLostResponseRecovery(
      fixture({
        kind: 'GOOGLE_ENROLLMENT',
        accountCommittedAt: at(1500),
      }),
    )).toBe('REVOKE_SESSION');
  });

  it('preserves committed enrollment account continuation', () => {
    expect(classifyLostResponseRecovery(
      fixture({
        kind: 'GOOGLE_ENROLLMENT',
        status: 'ACCOUNT_COMMITTED',
        accountCommittedAt: at(1500),
        currentContextRevision: 1n,
        sessionId: null,
        committedAt: null,
      }),
    )).toBe('CONTINUE_ENROLLMENT');
  });

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('recognizes completed recovery for %s', kind => {
    expect(classifyLostResponseRecovery(
      fixture({
        kind,
        status: 'RECOVERED',
        currentContextRevision: 3n,
        resolvedAt: at(3000),
        accountCommittedAt:
          kind === 'GOOGLE_ENROLLMENT'
            ? at(1500)
            : null,
        refreshOutcome:
          kind === 'SESSION_REFRESH' ||
          kind === 'SESSION_RESTORE'
            ? 'REFRESH_ROTATED'
            : null,
      }),
    )).toBe('ALREADY_RECOVERED');
  });

  it.each([
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('recognizes resolved replay without revision increment for %s',
    kind => {
      expect(classifyLostResponseRecovery(
        fixture({
          kind,
          status: 'RECOVERED',
          refreshOutcome: 'REFRESH_REPLAY_REVOKED',
          resolvedAt: at(3000),
        }),
      )).toBe('ALREADY_RECOVERED');
    },
  );

  const invalidCases: Array<
    [string, Partial<LostResponseRecoverySnapshot>]
  > = [
    ['unsupported challenge', {
      kind: 'GOOGLE_CHALLENGE',
    }],
    ['unsupported logout', {
      kind: 'SESSION_LOGOUT',
    }],
    ['unsupported password reset', {
      kind: 'PASSWORD_RESET',
    }],
    ['unsupported recovery operation', {
      kind: 'SESSION_RECOVERY',
    }],
    ['prepared operation', {
      status: 'PREPARED',
    }],
    ['processing operation', {
      status: 'PROCESSING',
    }],
    ['acknowledged operation', {
      status: 'ACKNOWLEDGED',
      acknowledgedAt: at(3000),
    }],
    ['acknowledged timestamp', {
      acknowledgedAt: at(3000),
    }],
    ['unresolved recovery-required state', {
      status: 'RECOVERY_REQUIRED',
    }],
    ['handed-off operation', {
      status: 'HANDED_OFF',
    }],
    ['successor binding', {
      successorOperationId: sessionId,
    }],
    ['missing user', {
      userId: null,
    }],
    ['invalid user', {
      userId: 'invalid',
    }],
    ['missing session', {
      sessionId: null,
    }],
    ['invalid session', {
      sessionId: 'invalid',
    }],
    ['stale revision', {
      currentContextRevision: 1n,
    }],
    ['newer context revision', {
      currentContextRevision: 3n,
    }],
    ['negative revision', {
      expectedContextRevision: -1n,
    }],
    ['invalid revision type', {
      currentContextRevision: '2',
    }],
    ['expired operation', {
      now: at(86400000),
    }],
    ['invalid creation timestamp', {
      createdAt: new Date(NaN),
    }],
    ['invalid current timestamp', {
      now: new Date(NaN),
    }],
    ['missing confirmation', {
      credentialConfirmedAt: null,
    }],
    ['confirmation before creation', {
      credentialConfirmedAt: at(-1),
    }],
    ['future confirmation', {
      credentialConfirmedAt: at(6000),
    }],
    ['confirmation at expiry', {
      credentialConfirmedAt: at(86400000),
    }],
    ['missing commit', {
      committedAt: null,
    }],
    ['commit before confirmation', {
      committedAt: at(999),
    }],
    ['future commit', {
      committedAt: at(6000),
    }],
    ['commit at expiry', {
      committedAt: at(86400000),
    }],
    ['unexpected resolution', {
      resolvedAt: at(3000),
    }],
    ['unexpected account commit', {
      accountCommittedAt: at(1500),
    }],
    ['missing enrollment account commit', {
      kind: 'GOOGLE_ENROLLMENT',
    }],
    ['enrollment account before confirmation', {
      kind: 'GOOGLE_ENROLLMENT',
      accountCommittedAt: at(999),
    }],
    ['enrollment account after session commit', {
      kind: 'GOOGLE_ENROLLMENT',
      accountCommittedAt: at(2500),
    }],
    ['missing refresh outcome', {
      kind: 'SESSION_REFRESH',
    }],
    ['unknown refresh outcome', {
      kind: 'SESSION_RESTORE',
      refreshOutcome: 'UNKNOWN',
    }],
    ['refresh outcome on login', {
      refreshOutcome: 'REFRESH_ROTATED',
    }],
    ['replay outcome on login', {
      refreshOutcome: 'REFRESH_REPLAY_REVOKED',
    }],
    ['account-only password operation', {
      status: 'ACCOUNT_COMMITTED',
      sessionId: null,
      committedAt: null,
      currentContextRevision: 1n,
    }],
    ['account-only enrollment with session', {
      kind: 'GOOGLE_ENROLLMENT',
      status: 'ACCOUNT_COMMITTED',
      accountCommittedAt: at(1500),
      currentContextRevision: 1n,
      committedAt: null,
    }],
    ['account-only enrollment with stale revision', {
      kind: 'GOOGLE_ENROLLMENT',
      status: 'ACCOUNT_COMMITTED',
      accountCommittedAt: at(1500),
      sessionId: null,
      committedAt: null,
    }],
    ['recovered without resolution', {
      status: 'RECOVERED',
      currentContextRevision: 3n,
    }],
    ['recovered before commit', {
      status: 'RECOVERED',
      currentContextRevision: 3n,
      resolvedAt: at(1999),
    }],
    ['future recovery resolution', {
      status: 'RECOVERED',
      currentContextRevision: 3n,
      resolvedAt: at(6000),
    }],
    ['recovered without revision advancement', {
      status: 'RECOVERED',
      resolvedAt: at(3000),
    }],
    ['recovered with newer unrelated revision', {
      status: 'RECOVERED',
      currentContextRevision: 4n,
      resolvedAt: at(3000),
    }],
    ['replay recovery with extra revision', {
      kind: 'SESSION_REFRESH',
      status: 'RECOVERED',
      refreshOutcome: 'REFRESH_REPLAY_REVOKED',
      currentContextRevision: 3n,
      resolvedAt: at(3000),
    }],
  ];

  it.each(invalidCases)(
    'rejects %s',
    (_name, overrides) => {
      expect(classifyLostResponseRecovery(
        fixture(overrides),
      )).toBe('UNAVAILABLE');
    },
  );

  it('accepts the final millisecond before expiry', () => {
    expect(classifyLostResponseRecovery(
      fixture({ now: at(86399999) }),
    )).toBe('REVOKE_SESSION');
  });

  it('rejects recovery at the exact expiry boundary', () => {
    expect(classifyLostResponseRecovery(
      fixture({ now: at(86400000) }),
    )).toBe('UNAVAILABLE');
  });

  it('does not mutate recovery evidence', () => {
    const evidence = Object.freeze(fixture());

    const before = structuredClone(evidence);

    classifyLostResponseRecovery(evidence);

    expect(evidence).toEqual(before);
  });
});
