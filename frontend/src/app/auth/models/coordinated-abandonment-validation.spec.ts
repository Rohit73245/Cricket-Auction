import { describe, expect, it, vi } from 'vitest';

import {
  AuthResponseValidationError,
  parseCoordinatedAbandonmentStatusResponse as discover,
  parseCoordinatedAbandonmentResponse as cancel,
} from './auth-response.validation';

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const VALID = {
  outcome: 'ABANDONABLE',
  operationId: ID,
  kind: 'EMAIL_LOGIN',
  expiresAt: '2026-12-16T10:00:00.000Z',
};

describe('Coordinated abandonment response validation', () => {
  it('accepts absence of an unresolved preparation', () => {
    const result = discover({ outcome: 'NONE' });

    expect(result).toEqual({ outcome: 'NONE' });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_CHALLENGE',
    'GOOGLE_LOGIN',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('accepts eligible preparation kind %s', kind => {
    const response = { ...VALID, kind };
    const result = discover(response);

    expect(result).toEqual(response);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each([
    null,
    undefined,
    [],
    {},
    { outcome: 'NONE', operationId: ID },
    { ...VALID, kind: 'GOOGLE_ENROLLMENT' },
    { ...VALID, kind: 'PASSWORD_RESET' },
    { ...VALID, kind: 'SESSION_LOGOUT' },
    { ...VALID, kind: 'UNKNOWN' },
    { ...VALID, operationId: 'invalid' },
    { ...VALID, operationId: ID + ' ' },
    { ...VALID, operationId: ID + '\\n' },
    { ...VALID, operationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'.toUpperCase() },
    { ...VALID, expiresAt: 'invalid' },
    { ...VALID, recoveryCredential: 'synthetic-secret' },
    { ...VALID, recoveryCookieSlot: 'synthetic-slot' },
    { ...VALID, outcome: 'CANCELLED' },
    { outcome: 'ABANDONABLE' },
  ])('rejects invalid discovery response %#', value => {
    expect(() => discover(value))
      .toThrow(AuthResponseValidationError);
  });

  it('rejects accessor outcomes without invoking them', () => {
    const getter = vi.fn(() => 'NONE');

    const value = Object.defineProperty({}, 'outcome', {
      enumerable: true,
      get: getter,
    });

    expect(() => discover(value))
      .toThrow(AuthResponseValidationError);

    expect(getter).not.toHaveBeenCalled();
  });

  it('rejects accessor operation identifiers', () => {
    const getter = vi.fn(() => ID);

    const value = Object.defineProperty(
      { ...VALID },
      'operationId',
      { enumerable: true, get: getter },
    );

    expect(() => discover(value))
      .toThrow(AuthResponseValidationError);

    expect(getter).not.toHaveBeenCalled();
  });

  it('accepts cancellation of the exact requested operation', () => {
    const response = {
      operationId: ID,
      cancelled: true,
    };

    const result = cancel(response, ID);

    expect(result).toEqual(response);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each([
    null,
    {},
    { operationId: OTHER, cancelled: true },
    { operationId: ID, cancelled: false },
    { operationId: ID, cancelled: 'true' },
    { operationId: ID, cancelled: true, token: 'secret' },
    { cancelled: true },
    { operationId: ID + ' ', cancelled: true },
  ])('rejects unconfirmed or substituted cancellation %#', value => {
    expect(() => cancel(value, ID))
      .toThrow(AuthResponseValidationError);
  });
});
