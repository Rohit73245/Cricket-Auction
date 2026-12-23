import { describe, expect, it } from 'vitest';

import {
  selectEmailRecoveryAction,
} from './coordinated-email-recovery-routing.policy';

import type {
  CoordinatedEmailRecoveryTarget,
} from './coordinated-recovery-ownership.policy';

const ID = '18000000-0000-4000-8000-000000000001';

const target: CoordinatedEmailRecoveryTarget =
  Object.freeze({
    kind: 'EMAIL_LOGIN',
    operationId: ID,
    contextRevision: '2',
    generation: 5,
  });

function evidence(
  outcome: unknown,
  contextRevision: unknown = '2',
  operationId: unknown = ID,
) {
  return Object.freeze({
    kind: 'OPERATION_STATUS',
    operationId,
    outcome,
    contextRevision,
  });
}

describe('Authoritative email recovery routing', () => {
  it.each([
    ['PENDING', '2', 'FINALIZE_FAILURE'],
    ['FAILED', '2', 'FINALIZE_FAILURE'],
    ['SESSION_COMMITTED', '3', 'RECOVER_SESSION'],
    ['ACKNOWLEDGED', '3', 'RECONCILE_SESSION'],
    ['RECOVERED', '4', 'FINALIZE_RECOVERY'],
  ])('routes %s at revision %s',
    (outcome, revision, expected) => {
      expect(selectEmailRecoveryAction(
        target,
        evidence(outcome, revision),
      )).toBe(expected);
    },
  );

  it.each([
    ['PENDING', '3'],
    ['FAILED', '3'],
    ['SESSION_COMMITTED', '2'],
    ['SESSION_COMMITTED', '4'],
    ['ACKNOWLEDGED', '2'],
    ['ACKNOWLEDGED', '4'],
    ['RECOVERED', '2'],
    ['RECOVERED', '3'],
    ['RECOVERED', '5'],
    ['SUPERSEDED', '2'],
    ['SUPERSEDED', '3'],
    ['ACCOUNT_COMMITTED', '3'],
    ['REPLAY_REVOKED', '3'],
    ['HANDED_OFF', '3'],
    ['UNKNOWN', '2'],
  ])('keeps restriction for %s at revision %s',
    (outcome, revision) => {
      expect(selectEmailRecoveryAction(
        target,
        evidence(outcome, revision),
      )).toBe('KEEP_RESTRICTED');
    },
  );

  it.each([
    '',
    '0',
    '1',
    '02',
    '-2',
    '2.0',
    '2e0',
    '2 ',
    '2\\n',
    '9223372036854775808',
    2,
    null,
    undefined,
  ])('rejects invalid revision %s', revision => {
    expect(selectEmailRecoveryAction(
      target,
      {
        ...evidence('FAILED'),
        contextRevision: revision,
      },
    )).toBe('KEEP_RESTRICTED');
  });

  it.each([
    null,
    undefined,
    false,
    1,
    'FAILED',
    {},
    { kind: 'RECOVERY_REQUIRED' },
  ])('rejects incomplete evidence %s', value => {
    expect(selectEmailRecoveryAction(
      target, value,
    )).toBe('KEEP_RESTRICTED');
  });

  it('rejects evidence without a context revision', () => {
    expect(selectEmailRecoveryAction(
      target,
      {
        kind: 'OPERATION_STATUS',
        operationId: ID,
        outcome: 'FAILED',
      },
    )).toBe('KEEP_RESTRICTED');
  });

  it('rejects explicitly undefined revision evidence', () => {
    expect(selectEmailRecoveryAction(
      target,
      {
        kind: 'OPERATION_STATUS',
        operationId: ID,
        outcome: 'FAILED',
        contextRevision: undefined,
      },
    )).toBe('KEEP_RESTRICTED');
  });

  it('rejects another operation', () => {
    expect(selectEmailRecoveryAction(
      target,
      evidence(
        'FAILED',
        '2',
        '18000000-0000-4000-8000-000000000002',
      ),
    )).toBe('KEEP_RESTRICTED');
  });

  it('rejects an invalid target generation', () => {
    expect(selectEmailRecoveryAction(
      { ...target, generation: -1 },
      evidence('FAILED'),
    )).toBe('KEEP_RESTRICTED');
  });

  it('rejects an invalid target revision', () => {
    expect(selectEmailRecoveryAction(
      { ...target, contextRevision: '02' },
      evidence('FAILED'),
    )).toBe('KEEP_RESTRICTED');
  });

  it('fails closed when evidence access throws', () => {
    expect(selectEmailRecoveryAction(
      target,
      {
        get kind() {
          throw new Error('Invalid evidence');
        },
      },
    )).toBe('KEEP_RESTRICTED');
  });
});
