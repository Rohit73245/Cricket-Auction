import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  decideSessionReconciliation,
  type SessionReconciliationInput,
  type SessionValidationOutcome,
} from './session-reconciliation.policy';

const ACCOUNT =
  '11111111-1111-4111-8111-111111111111';

const OTHER_ACCOUNT =
  '22222222-2222-4222-8222-222222222222';

const BASE: SessionReconciliationInput = {
  expectedLifecycleId: 5,
  currentLifecycleId: 5,
  expectedGeneration: 7,
  currentGeneration: 7,
  expectedAccountId: ACCOUNT,
  currentAccountId: ACCOUNT,
  validatedAccountId: ACCOUNT,
  outcome: 'VALID',
};

function decide(
  overrides: Partial<SessionReconciliationInput> = {},
) {
  return decideSessionReconciliation({
    ...BASE,
    ...overrides,
  });
}

describe('Session reconciliation decision policy', () => {
  it('preserves a validated matching session', () => {
    expect(decide()).toBe('PRESERVE');
  });

  it('clears only an authoritatively rejected session', () => {
    expect(decide({
      outcome: 'REJECTED',
      validatedAccountId: null,
    })).toBe('CLEAR_MATCHING_SESSION');
  });

  it('leaves an anonymous application anonymous', () => {
    expect(decide({
      expectedLifecycleId: null,
      currentLifecycleId: null,
      expectedAccountId: null,
      currentAccountId: null,
      validatedAccountId: null,
    })).toBe('NO_SESSION');
  });

  const outcomes: SessionValidationOutcome[] = [
    'VALID',
    'REJECTED',
    'EXPIRED',
    'UNCONFIRMED',
  ];

  it.each(outcomes)(
    'preserves newer lifecycle after %s',
    outcome => {
      expect(decide({
        currentLifecycleId: 6,
        outcome,
      })).toBe('SUPERSEDED');
    },
  );

  it.each(outcomes)(
    'ignores obsolete generation after %s',
    outcome => {
      expect(decide({
        currentGeneration: 8,
        outcome,
      })).toBe('SUPERSEDED');
    },
  );

  it.each(outcomes)(
    'does not affect a session established later: %s',
    outcome => {
      expect(decide({
        expectedLifecycleId: null,
        expectedAccountId: null,
        outcome,
      })).toBe('SUPERSEDED');
    },
  );

  it.each(outcomes)(
    'does not restore a session cleared earlier: %s',
    outcome => {
      expect(decide({
        currentLifecycleId: null,
        currentAccountId: null,
        outcome,
      })).toBe('SUPERSEDED');
    },
  );

  it.each([
    'EXPIRED',
    'UNCONFIRMED',
  ] as const)(
    'restricts access for %s validation',
    outcome => {
      expect(decide({
        outcome,
        validatedAccountId: null,
      })).toBe('RESTRICT');
    },
  );

  it.each([
    null,
    '',
    OTHER_ACCOUNT,
    'invalid',
  ])(
    'rejects inconsistent validated account %s',
    validatedAccountId => {
      expect(decide({
        validatedAccountId,
      })).toBe('RESTRICT');
    },
  );

  it.each([
    null,
    '',
    OTHER_ACCOUNT,
    'invalid',
  ])(
    'restricts inconsistent current account %s',
    currentAccountId => {
      expect(decide({
        currentAccountId,
      })).toBe('RESTRICT');
    },
  );

  it.each([
    null,
    '',
    OTHER_ACCOUNT,
    'invalid',
  ])(
    'restricts inconsistent expected account %s',
    expectedAccountId => {
      expect(decide({
        expectedAccountId,
      })).toBe('RESTRICT');
    },
  );

  it.each([
    NaN,
    Infinity,
    -Infinity,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
  ])(
    'fails closed for invalid identifier %s',
    value => {
      expect(decide({
        expectedGeneration: value,
      })).toBe('RESTRICT');

      expect(decide({
        currentGeneration: value,
      })).toBe('RESTRICT');

      expect(decide({
        expectedLifecycleId: value,
      })).toBe('RESTRICT');

      expect(decide({
        currentLifecycleId: value,
      })).toBe('RESTRICT');
    },
  );

  it('restricts contradictory rejection metadata', () => {
    expect(decide({
      outcome: 'REJECTED',
      validatedAccountId: ACCOUNT,
    })).toBe('RESTRICT');
  });

  it('restricts unknown outcomes', () => {
    expect(decide({
      outcome: 'UNKNOWN' as SessionValidationOutcome,
    })).toBe('RESTRICT');
  });

  it('restricts inconsistent anonymous state', () => {
    expect(decide({
      expectedLifecycleId: null,
      currentLifecycleId: null,
    })).toBe('RESTRICT');
  });

  it('does not mutate its input', () => {
    const input = Object.freeze({ ...BASE });

    expect(
      decideSessionReconciliation(input),
    ).toBe('PRESERVE');

    expect(input).toEqual(BASE);
  });

  it('does not return account or credential metadata', () => {
    expect(typeof decide()).toBe('string');
    expect(decide()).not.toContain(ACCOUNT);
  });
});
