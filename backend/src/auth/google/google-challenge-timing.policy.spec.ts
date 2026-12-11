import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  createGoogleChallengeTiming,
  googleChallengeCookieMaxAge,
} from './google-challenge-timing.policy.js';

const DB_NOW = 1800000000000;
const EXPIRY = DB_NOW + 300000;

describe('Google challenge timing policy', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('creates immutable database-derived timing', () => {
    const timing = createGoogleChallengeTiming(
      EXPIRY, DB_NOW, 100,
    );

    expect(timing).toEqual({
      remainingMs: 300000,
      observedAtMs: 100,
    });

    expect(Object.isFrozen(timing)).toBe(true);
  });

  it.each([
    [0, 300000],
    [1, 299000],
    [999, 299000],
    [1000, 299000],
    [1234.5, 298000],
    [10000, 290000],
    [299000, 1000],
  ])('accounts for elapsed time %s', (elapsed, expected) => {
    const timing = createGoogleChallengeTiming(
      EXPIRY, DB_NOW, 100,
    );

    expect(
      googleChallengeCookieMaxAge(timing, 100 + elapsed),
    ).toBe(expected);
  });

  it('uses the remaining database lifetime', () => {
    const timing = createGoogleChallengeTiming(
      DB_NOW + 123456, DB_NOW, 100,
    );

    expect(
      googleChallengeCookieMaxAge(timing, 100),
    ).toBe(123000);
  });

  it.each([
    299001,
    299999,
    300000,
    300001,
    600000,
  ])('rejects insufficient lifetime %s', (elapsed) => {
    const timing = createGoogleChallengeTiming(
      EXPIRY, DB_NOW, 100,
    );

    expect(() =>
      googleChallengeCookieMaxAge(timing, 100 + elapsed),
    ).toThrow(ServiceUnavailableException);
  });

  it.each([
    -1,
    0,
    300001,
    NaN,
    Infinity,
    1.5,
  ])('rejects invalid database lifetime %s', (remaining) => {
    expect(() =>
      createGoogleChallengeTiming(
        DB_NOW + remaining, DB_NOW, 100,
      ),
    ).toThrow(ServiceUnavailableException);
  });

  it.each([
    NaN,
    Infinity,
    -Infinity,
    -1,
    Number.MAX_SAFE_INTEGER + 1,
  ])('rejects invalid monotonic observation %s', (value) => {
    expect(() =>
      createGoogleChallengeTiming(EXPIRY, DB_NOW, value),
    ).toThrow(ServiceUnavailableException);
  });

  it.each([
    NaN,
    Infinity,
    -1,
    99,
    Number.MAX_SAFE_INTEGER + 1,
  ])('rejects invalid delivery time %s', (value) => {
    const timing = createGoogleChallengeTiming(
      EXPIRY, DB_NOW, 100,
    );

    expect(() =>
      googleChallengeCookieMaxAge(timing, value),
    ).toThrow(ServiceUnavailableException);
  });

  it.each([
    600000,
    -600000,
    NaN,
  ])('ignores application wall-clock changes %s', (skew) => {
    vi.spyOn(Date, 'now').mockReturnValue(DB_NOW + skew);

    const timing = createGoogleChallengeTiming(
      EXPIRY, DB_NOW, 100,
    );

    expect(
      googleChallengeCookieMaxAge(timing, 1100),
    ).toBe(299000);
  });

  it('uses the current monotonic clock by default', () => {
    vi.spyOn(performance, 'now').mockReturnValue(2100);

    const timing = createGoogleChallengeTiming(
      EXPIRY, DB_NOW, 100,
    );

    expect(
      googleChallengeCookieMaxAge(timing),
    ).toBe(298000);
  });

  it('never extends lifetime across repeated calculations', () => {
    const timing = createGoogleChallengeTiming(
      EXPIRY, DB_NOW, 100,
    );

    expect(
      googleChallengeCookieMaxAge(timing, 1100),
    ).toBe(299000);

    expect(
      googleChallengeCookieMaxAge(timing, 5100),
    ).toBe(295000);
  });
});
