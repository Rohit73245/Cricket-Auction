import { describe, expect, it } from 'vitest';

import {
  parseCoordinatedSessionReconciliationResponse as parse,
  AuthResponseValidationError,
} from './auth-response.validation';

const VALID = {
  operationId: '11111111-1111-4111-8111-111111111111',
  userId: '18000000-0000-4000-8000-000000000003',
  sessionId: '18000000-0000-4000-8000-000000000004',
  contextRevision: '2',
  contextExpiresAt: '2027-01-14T00:00:00.000Z',
  sessionCreatedAt: '2026-12-15T00:00:00.000Z',
  sessionExpiresAt: '2027-01-14T00:00:00.000Z',
  refreshCookieSlot: 'a'.repeat(64),
  refreshGeneration: '0',
};

describe('authoritative session reconciliation validation', () => {
  it('accepts and freezes exact non-secret metadata', () => {
    const result = parse(VALID);
    expect(result).toEqual(VALID);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('accepts a rotated refresh generation', () => {
    expect(parse({
      ...VALID,
      refreshGeneration: '3',
    }).refreshGeneration).toBe('3');
  });

  it.each([
    null,
    undefined,
    [],
    {},
    { ...VALID, accessToken: 'unexpected' },
    { ...VALID, refreshToken: 'unexpected' },
    { ...VALID, user: {} },
    { ...VALID, operationId: 'invalid' },
    { ...VALID, contextRevision: '0' },
    { ...VALID, contextRevision: '1' },
    { ...VALID, contextRevision: '02' },
    { ...VALID, contextRevision: '-1' },
    { ...VALID, refreshGeneration: '-1' },
    { ...VALID, refreshGeneration: '01' },
    { ...VALID, refreshGeneration: 0 },
    { ...VALID, refreshCookieSlot: 'A'.repeat(64) },
    { ...VALID, refreshCookieSlot: 'a'.repeat(63) },
    { ...VALID, refreshCookieSlot: 'g'.repeat(64) },
    { ...VALID, sessionCreatedAt: 'invalid' },
    { ...VALID, sessionExpiresAt: 'invalid' },
    { ...VALID, contextExpiresAt: '2027-01-15T00:00:00.000Z' },
    {
      ...VALID,
      contextExpiresAt: '2027-01-15T00:00:00.000Z',
      sessionExpiresAt: '2027-01-15T00:00:00.000Z',
    },
  ])('rejects invalid metadata %#', value => {
    expect(() => parse(value))
      .toThrow(AuthResponseValidationError);
  });

  it.each(Object.keys(VALID))(
    'rejects missing field %s',
    field => {
      const value: Record<string, unknown> = { ...VALID };
      delete value[field];
      expect(() => parse(value))
        .toThrow(AuthResponseValidationError);
    },
  );
});


describe('authoritative reconciliation identities', () => {
  it.each(['userId', 'sessionId'] as const)(
    'rejects missing %s',
    field => {
      const value: Record<string, unknown> = { ...VALID };
      delete value[field];
      expect(() => parse(value))
        .toThrow(AuthResponseValidationError);
    },
  );

  it.each(['userId', 'sessionId'] as const)(
    'rejects malformed %s',
    field => {
      for (const value of [
        null, undefined, 123, '', 'invalid',
        '00000000-0000-0000-0000-000000000000',
      ]) {
        expect(() => parse({
          ...VALID,
          [field]: value,
        })).toThrow(AuthResponseValidationError);
      }
    },
  );

  it('preserves the two exact verified identities', () => {
    const result = parse(VALID);
    expect(result.userId).toBe(VALID.userId);
    expect(result.sessionId).toBe(VALID.sessionId);
    expect(Object.isFrozen(result)).toBe(true);
  });
});
