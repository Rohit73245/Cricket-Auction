import { describe, expect, it } from 'vitest';

import {
  AuthResponseValidationError,
  parseCoordinatedGoogleSuccessorVerificationResponse as parse,
} from './auth-response.validation';

const response = {
  verified: true,
  predecessorOperationId: '11111111-1111-4111-8111-111111111111',
  successorOperationId: '22222222-2222-4222-8222-222222222222',
  contextRevision: '1',
  operationExpiresAt: '2026-12-16T12:00:00.000Z',
  enrollmentExpiresAt: '2026-12-15T12:05:00.000Z',
  enrollmentSlot: 'c'.repeat(64),
};

describe('coordinated Google successor verification validation', () => {
  it('accepts and freezes the exact public response', () => {
    const result = parse(response);
    expect(result).toEqual(response);
    expect(result).not.toBe(response);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each(Object.keys(response))(
    'rejects missing field %s',
    key => {
      const candidate: Record<string, unknown> = { ...response };
      delete candidate[key];
      expect(() => parse(candidate))
        .toThrow(AuthResponseValidationError);
    },
  );

  it.each([
    null,
    undefined,
    [],
    '',
    true,
    1,
    { ...response, verified: false },
    { ...response, verified: 'true' },
    { ...response, contextRevision: '0' },
    { ...response, contextRevision: '01' },
    { ...response, contextRevision: '-1' },
    { ...response, contextRevision: 1 },
    { ...response, contextRevision: '9223372036854775808' },
    { ...response, contextRevision: '1' + String.fromCharCode(10) },
    { ...response, predecessorOperationId: 'invalid' },
    { ...response, successorOperationId: 'invalid' },
    {
      ...response,
      successorOperationId: response.predecessorOperationId,
    },
    {
      ...response,
      successorOperationId:
        response.successorOperationId + String.fromCharCode(10),
    },
    { ...response, enrollmentSlot: 'C'.repeat(64) },
    { ...response, enrollmentSlot: 'c'.repeat(63) },
    { ...response, enrollmentSlot: 'g'.repeat(64) },
    {
      ...response,
      enrollmentSlot: 'c'.repeat(64) + String.fromCharCode(10),
    },
    { ...response, operationExpiresAt: 'invalid' },
    { ...response, enrollmentExpiresAt: 'invalid' },
    {
      ...response,
      enrollmentExpiresAt: '2026-12-17T12:00:00.000Z',
    },
    {
      ...response,
      enrollmentExpiresAt: '2026-12-15T17:35:00.000+05:30',
    },
    { ...response, token: 'synthetic-secret' },
    { ...response, recoveryCredential: 'synthetic-secret' },
    { ...response, accessToken: 'synthetic-secret' },
    { ...response, fullName: 'Unexpected Name' },
    { ...response, [Symbol('unexpected')]: true },
  ])('rejects invalid response %#', candidate => {
    expect(() => parse(candidate))
      .toThrow(AuthResponseValidationError);
  });

  it('rejects accessors without executing them', () => {
    let accessed = false;

    const candidate = Object.defineProperty(
      { ...response },
      'enrollmentSlot',
      {
        enumerable: true,
        get() {
          accessed = true;
          return response.enrollmentSlot;
        },
      },
    );

    expect(() => parse(candidate))
      .toThrow(AuthResponseValidationError);

    expect(accessed).toBe(false);
  });

  it('rejects inherited response fields', () => {
    expect(() => parse(Object.create(response)))
      .toThrow(AuthResponseValidationError);
  });

  it('rejects non-enumerable fields', () => {
    const candidate = Object.defineProperty(
      { ...response },
      'verified',
      { enumerable: false },
    );

    expect(() => parse(candidate))
      .toThrow(AuthResponseValidationError);
  });

  it('does not disclose rejected credential values', () => {
    try {
      parse({ ...response, token: 'private-fixture-marker' });
      throw new Error('Unexpected acceptance');
    } catch (error) {
      expect(error).toBeInstanceOf(AuthResponseValidationError);
      expect(String(error)).not.toContain('private-fixture-marker');
      expect(JSON.stringify(error))
        .not.toContain('private-fixture-marker');
    }
  });
});
