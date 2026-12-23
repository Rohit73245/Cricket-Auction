import { describe, expect, it } from 'vitest';

import {
  createCoordinatedEmailRecoveryTarget,
} from './coordinated-recovery-ownership.policy';

const ID = '18000000-0000-4000-8000-000000000001';

describe('Coordinated email recovery ownership', () => {
  it('creates an immutable exact recovery target', () => {
    const result =
      createCoordinatedEmailRecoveryTarget(ID, '2', 5);

    expect(result).toEqual({
      kind: 'EMAIL_LOGIN',
      operationId: ID,
      contextRevision: '2',
      generation: 5,
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('accepts the initial generation', () => {
    expect(
      createCoordinatedEmailRecoveryTarget(ID, '1', 0),
    ).not.toBeNull();
  });

  it('accepts the maximum database revision', () => {
    expect(
      createCoordinatedEmailRecoveryTarget(
        ID,
        '9223372036854775807',
        Number.MAX_SAFE_INTEGER,
      ),
    ).not.toBeNull();
  });

  it.each([
    null,
    undefined,
    '',
    123,
    {},
    [],
    'invalid',
    '18000000-0000-1000-8000-000000000001',
    '18000000-0000-4000-7000-000000000001',
    '18000000-0000-4000-8000-00000000000A',
    ID + ' ',
    ' ' + ID,
  ])('rejects invalid operation identity %#', value => {
    expect(
      createCoordinatedEmailRecoveryTarget(value, '2', 5),
    ).toBeNull();
  });

  it.each([
    null,
    undefined,
    '',
    2,
    2n,
    {},
    [],
    '0',
    '-1',
    '+2',
    '02',
    '2.0',
    '2e1',
    ' 2',
    '2 ',
    '9223372036854775808',
    '999999999999999999999999',
  ])('rejects invalid context revision %#', value => {
    expect(
      createCoordinatedEmailRecoveryTarget(ID, value, 5),
    ).toBeNull();
  });

  it.each([
    null,
    undefined,
    '',
    '5',
    5n,
    {},
    [],
    NaN,
    Infinity,
    -Infinity,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
  ])('rejects invalid generation %#', value => {
    expect(
      createCoordinatedEmailRecoveryTarget(ID, '2', value),
    ).toBeNull();
  });

  it('does not expose credentials or cookie slots', () => {
    const result =
      createCoordinatedEmailRecoveryTarget(ID, '2', 5);

    expect(Object.keys(result!).sort()).toEqual([
      'contextRevision',
      'generation',
      'kind',
      'operationId',
    ]);
  });

  it('creates independent immutable ownership objects', () => {
    const first =
      createCoordinatedEmailRecoveryTarget(ID, '2', 5);

    const second =
      createCoordinatedEmailRecoveryTarget(ID, '2', 5);

    expect(first).toEqual(second);
    expect(first).not.toBe(second);
  });
});
