import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  calculateSessionExpiry,
  SESSION_EXPIRY_POLICY,
} from './session-expiry.policy.js';

const CREATED_AT = Date.parse(
  '2026-12-06T10:00:00.123Z',
);

describe('Session expiry policy', () => {
  it('keeps the policy immutable', () => {
    expect(
      Object.isFrozen(SESSION_EXPIRY_POLICY),
    ).toBe(true);
  });

  it('matches the configured lifetime boundaries', () => {
    expect(SESSION_EXPIRY_POLICY).toEqual({
      minimumTtlSeconds: 3600,
      defaultTtlSeconds: 2592000,
      maximumTtlSeconds: 2592000,
      millisecondsPerSecond: 1000,
    });
  });

  it('calculates an exact 30-day expiry', () => {
    expect(
      calculateSessionExpiry(
        CREATED_AT,
        2592000,
      ).toISOString(),
    ).toBe('2027-01-05T10:00:00.123Z');
  });

  it.each([
    3600,
    3601,
    7200,
    86400,
    604800,
    1296000,
    2591999,
    2592000,
  ])('respects configured TTL %s', (ttl) => {
    expect(
      calculateSessionExpiry(
        CREATED_AT,
        ttl,
      ).getTime(),
    ).toBe(CREATED_AT + ttl * 1000);
  });

  it('does not depend on the current system clock', () => {
    const first = calculateSessionExpiry(
      CREATED_AT,
      2592000,
    );

    const second = calculateSessionExpiry(
      CREATED_AT,
      2592000,
    );

    expect(first.getTime()).toBe(second.getTime());
    expect(first).not.toBe(second);
  });

  it('returns independent Date instances', () => {
    const first = calculateSessionExpiry(
      CREATED_AT,
      3600,
    );

    first.setTime(0);

    expect(
      calculateSessionExpiry(
        CREATED_AT,
        3600,
      ).getTime(),
    ).toBe(CREATED_AT + 3600000);
  });

  it('preserves milliseconds', () => {
    expect(
      calculateSessionExpiry(
        CREATED_AT,
        3600,
      ).getUTCMilliseconds(),
    ).toBe(123);
  });

  it('handles leap-day boundaries', () => {
    const created = Date.parse(
      '2028-02-28T12:00:00Z',
    );

    expect(
      calculateSessionExpiry(
        created,
        86400,
      ).toISOString(),
    ).toBe('2028-02-29T12:00:00.000Z');
  });

  it('uses elapsed time across daylight-saving changes', () => {
    const created = Date.parse(
      '2027-03-14T01:30:00-05:00',
    );

    expect(
      calculateSessionExpiry(
        created,
        86400,
      ).getTime() - created,
    ).toBe(86400000);
  });

  it.each([
    undefined,
    null,
    '',
    '3600',
    true,
    false,
    {},
    [],
    new Date(),
    NaN,
    Infinity,
    -Infinity,
    -1,
    0,
    1,
    3599,
    3600.5,
    2592001,
    Number.MAX_SAFE_INTEGER,
    3600n,
    Symbol('ttl'),
  ])('rejects invalid lifetime %#', (ttl) => {
    expect(() =>
      calculateSessionExpiry(
        CREATED_AT,
        ttl,
      ),
    ).toThrow('Invalid session lifetime.');
  });

  it.each([
    undefined,
    null,
    '',
    '1760000000000',
    true,
    false,
    {},
    [],
    new Date(),
    NaN,
    Infinity,
    -Infinity,
    -1,
    0,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
    1n,
    Symbol('timestamp'),
  ])('rejects invalid timestamp %#', (timestamp) => {
    expect(() =>
      calculateSessionExpiry(
        timestamp,
        3600,
      ),
    ).toThrow(
      'Invalid session creation timestamp.',
    );
  });

  it('rejects arithmetic overflow', () => {
    expect(() =>
      calculateSessionExpiry(
        Number.MAX_SAFE_INTEGER,
        3600,
      ),
    ).toThrow(
      'Invalid session expiry timestamp.',
    );
  });

  it('rejects dates outside the supported range', () => {
    expect(() =>
      calculateSessionExpiry(
        8640000000000000,
        3600,
      ),
    ).toThrow(
      'Invalid session expiry timestamp.',
    );
  });

  it('accepts the exact maximum Date boundary', () => {
    const maximum = 8640000000000000;

    expect(
      calculateSessionExpiry(
        maximum - 3600000,
        3600,
      ).getTime(),
    ).toBe(maximum);
  });

  it('never coerces an untrusted timestamp object', () => {
    let called = false;

    const value = {
      valueOf() {
        called = true;
        return CREATED_AT;
      },
    };

    expect(() =>
      calculateSessionExpiry(value, 3600),
    ).toThrow(TypeError);

    expect(called).toBe(false);
  });

  it('never coerces an untrusted lifetime object', () => {
    let called = false;

    const value = {
      valueOf() {
        called = true;
        return 3600;
      },
    };

    expect(() =>
      calculateSessionExpiry(CREATED_AT, value),
    ).toThrow(TypeError);

    expect(called).toBe(false);
  });
});
