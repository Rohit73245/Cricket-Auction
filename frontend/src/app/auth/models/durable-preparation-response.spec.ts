import { describe, expect, it } from 'vitest';

import {
  parseDurablePreparationResponse,
} from './auth-response.validation';

const requestId = '18000000-0000-4000-8000-000000000001';
const operationId = '18000000-0000-4000-8000-000000000002';

const fixture = {
  requestId,
  operationId,
  kind: 'EMAIL_LOGIN',
  operationSlot: 'a'.repeat(64),
  expiresAt: '2026-12-16T00:00:00.000Z',
};

describe('durable preparation response validation', () => {
  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_CHALLENGE',
    'GOOGLE_LOGIN',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ] as const)('accepts and freezes %s', kind => {
    const result = parseDurablePreparationResponse(
      { ...fixture, kind },
      requestId,
      kind,
    );

    expect(result).toEqual({ ...fixture, kind });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each([
    null,
    [],
    {},
    { ...fixture, requestId: operationId },
    { ...fixture, requestId: 'invalid' },
    { ...fixture, requestId: requestId + ' ' },
    { ...fixture, requestId: undefined },
    { ...fixture, operationId: requestId },
    { ...fixture, operationId: 'invalid' },
    { ...fixture, kind: 'GOOGLE_ENROLLMENT' },
    { ...fixture, kind: 'GOOGLE_LOGIN' },
    { ...fixture, kind: 'SESSION_LOGOUT' },
    { ...fixture, operationSlot: 'a'.repeat(63) },
    { ...fixture, operationSlot: 'A'.repeat(64) },
    { ...fixture, expiresAt: 'invalid' },
    { ...fixture, expiresAt: '2026-12-16T05:30:00+05:30' },
    { ...fixture, recoveryCredential: 'unexpected' },
    { ...fixture, accessToken: 'unexpected' },
    { ...fixture, extra: undefined },
  ])('rejects malformed or mismatched response %#', value => {
    expect(() => parseDurablePreparationResponse(
      value,
      requestId,
      'EMAIL_LOGIN',
    )).toThrow();
  });

  it('rejects an accessor without evaluating it', () => {
    let evaluated = false;

    const value = {
      ...fixture,
      get requestId() {
        evaluated = true;
        return requestId;
      },
    };

    expect(() => parseDurablePreparationResponse(
      value,
      requestId,
      'EMAIL_LOGIN',
    )).toThrow();

    expect(evaluated).toBe(false);
  });

  it('rejects unexpected symbol properties', () => {
    expect(() => parseDurablePreparationResponse(
      { ...fixture, [Symbol('extra')]: true },
      requestId,
      'EMAIL_LOGIN',
    )).toThrow();
  });
});
