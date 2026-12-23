import { describe, expect, it } from 'vitest';

import {
  isGoogleEnrollmentHandoffEligible,
  type GoogleEnrollmentHandoffSnapshot,
} from './google-enrollment-handoff.policy.js';

function fixture(): GoogleEnrollmentHandoffSnapshot {
  return {
    contextId: 'context-a',
    loginOperationId: 'operation-a',
    consumptionOperationId: 'operation-a',
    issuanceContextId: 'context-a',
    contextRevision: 3n,
    issuanceRevision: 3n,
    loginRevision: 3n,
    loginKind: 'GOOGLE_LOGIN',
    loginStatus: 'PROCESSING',
    issuanceStatus: 'ACKNOWLEDGED',
    consumedAt: new Date(1000),
    challengeExpiresAt: new Date(5000),
    verifiedSubject: 'GoogleSubject123',
    consumedSubject: 'GoogleSubject123',
    now: new Date(2000),
  };
}

describe('Google enrollment handoff eligibility', () => {
  it('accepts the exact consumed identity binding', () => {
    expect(isGoogleEnrollmentHandoffEligible(fixture()))
      .toBe(true);
  });

  const invalid: Array<
    [string, Partial<GoogleEnrollmentHandoffSnapshot>]
  > = [
    ['different context', { issuanceContextId: 'other' }],
    ['different operation', { consumptionOperationId: 'other' }],
    ['stale issuance revision', { issuanceRevision: 2n }],
    ['stale login revision', { loginRevision: 2n }],
    ['negative revision', {
      contextRevision: -1n,
      issuanceRevision: -1n,
      loginRevision: -1n,
    }],
    ['wrong operation kind', { loginKind: 'EMAIL_LOGIN' }],
    ['prepared login', { loginStatus: 'PREPARED' }],
    ['committed login', { loginStatus: 'COMMITTED' }],
    ['failed login', { loginStatus: 'FAILED' }],
    ['unacknowledged issuance', { issuanceStatus: 'COMMITTED' }],
    ['missing consumption', { consumedAt: null }],
    ['missing subject', { consumedSubject: null }],
    ['different subject', { consumedSubject: 'OtherSubject' }],
    ['case substitution', { consumedSubject: 'googlesubject123' }],
    ['invalid subject', { verifiedSubject: '' }],
    ['future consumption', { consumedAt: new Date(3000) }],
    ['consumption at expiry', {
      consumedAt: new Date(5000),
      now: new Date(6000),
    }],
    ['invalid clock', { now: new Date(NaN) }],
    ['invalid expiry', { challengeExpiresAt: new Date(NaN) }],
    ['empty context', {
      contextId: '',
      issuanceContextId: '',
    }],
  ];

  it.each(invalid)('rejects %s', (_name, change) => {
    expect(isGoogleEnrollmentHandoffEligible({
      ...fixture(),
      ...change,
    })).toBe(false);
  });
});
