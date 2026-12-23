import { describe, expect, it } from 'vitest';

import {
  selectRestorationSuccessorCandidate,
} from './restoration-successor-recovery.policy';

const ORIGINAL = '10000000-0000-4000-8000-000000000001';
const SUCCESSOR = '10000000-0000-4000-8000-000000000002';

function select(
  revision: unknown = '2',
  generation: unknown = '0',
  original: unknown = '1',
  kind: unknown = 'SESSION_RESTORE',
  successor: unknown = SUCCESSOR,
  predecessor: unknown = ORIGINAL,
) {
  return selectRestorationSuccessorCandidate(
    predecessor,
    original,
    successor,
    kind,
    revision,
    generation,
  );
}

describe('Restoration successor recovery candidate policy', () => {
  it('identifies the exact precommit revision', () => {
    const result = select();

    expect(result).toEqual({
      operationId: SUCCESSOR,
      originalRevision: '1',
      preparedRevision: '2',
      committedRevision: '3',
      localPhase: 'PREPARED_REVISION',
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('identifies the exact committed revision', () => {
    expect(select('3', '1')).toEqual({
      operationId: SUCCESSOR,
      originalRevision: '1',
      preparedRevision: '2',
      committedRevision: '3',
      localPhase: 'COMMITTED_REVISION',
    });
  });

  it.each([
    ['1', '0'],
    ['2', '1'],
    ['3', '0'],
    ['3', '2'],
    ['4', '1'],
    ['0', '0'],
    ['02', '0'],
    ['2', 0],
    ['3', 1],
    [null, '0'],
  ])('rejects inconsistent revision and generation %#', (
    revision, generation,
  ) => {
    expect(select(revision, generation)).toBeNull();
  });

  it.each([
    'EMAIL_LOGIN',
    'SESSION_REFRESH',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
    'SESSION_LOGOUT',
    null,
  ])('rejects unrelated operation kind %#', kind => {
    expect(select('2', '0', '1', kind)).toBeNull();
  });

  it.each([
    '',
    'invalid',
    ORIGINAL,
    null,
  ])('rejects invalid successor identity %#', successor => {
    expect(select(
      '2', '0', '1', 'SESSION_RESTORE', successor,
    )).toBeNull();
  });

  it('rejects an invalid predecessor identity', () => {
    expect(select(
      '2', '0', '1', 'SESSION_RESTORE',
      SUCCESSOR, 'invalid',
    )).toBeNull();
  });

  it.each([
    '0',
    '-1',
    '01',
    '1e2',
    '1.5',
    '9223372036854775806',
    '9223372036854775807',
    '9223372036854775808',
    1,
    null,
  ])('rejects invalid original revision %#', original => {
    expect(select('2', '0', original)).toBeNull();
  });

  it('supports the highest valid committed revision', () => {
    expect(select(
      '9223372036854775807',
      '1',
      '9223372036854775805',
    )?.committedRevision).toBe('9223372036854775807');
  });

  it('preserves precision beyond JavaScript safe integers', () => {
    expect(select(
      '9007199254740994',
      '1',
      '9007199254740992',
    )?.preparedRevision).toBe('9007199254740993');
  });
});
