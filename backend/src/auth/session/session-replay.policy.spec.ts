import { describe, expect, it } from 'vitest';

import { REFRESH_TOKEN_POLICY } from './refresh-token.policy.js';

import {
  classifyConsumedRefreshToken,
  isSessionExpiredAt,
} from './session-replay.policy.js';

const BASE = 1_800_000_000_000;
const MAX_DATE = 8_640_000_000_000_000;

const invalidTimestamps: unknown[] = [
  undefined,
  null,
  true,
  false,
  '',
  '1800000000000',
  'invalid',
  0,
  -1,
  -0,
  0.5,
  BASE + 0.5,
  NaN,
  Infinity,
  -Infinity,
  Number.MAX_SAFE_INTEGER,
  MAX_DATE + 1,
  1n,
  Symbol('timestamp'),
  {},
  [],
  [BASE],
  new Date(BASE),
  new Date(NaN),
  new Number(BASE),
];

describe('Session replay policy', () => {
  it('preserves the approved five-second tolerance', () => {
    expect(
      REFRESH_TOKEN_POLICY.concurrentRefreshToleranceMs,
    ).toBe(5000);
  });

  describe('consumed refresh-token classification', () => {
    it.each([0, 1, 100, 1000, 4999, 5000])(
      'classifies %i milliseconds as a duplicate',
      (elapsedMs) => {
        expect(
          classifyConsumedRefreshToken(
            BASE,
            BASE + elapsedMs,
          ),
        ).toBe('DUPLICATE');
      },
    );

    it.each([5001, 5002, 6000, 60_000, 86_400_000])(
      'classifies %i milliseconds as replay',
      (elapsedMs) => {
        expect(
          classifyConsumedRefreshToken(
            BASE,
            BASE + elapsedMs,
          ),
        ).toBe('REPLAY');
      },
    );

    it.each([-1, -4999, -5000, -5001])(
      'rejects negative elapsed time %i',
      (elapsedMs) => {
        expect(() =>
          classifyConsumedRefreshToken(
            BASE,
            BASE + elapsedMs,
          ),
        ).toThrow(
          'Invalid refresh replay timestamp.',
        );
      },
    );

    it('accepts the minimum supported timestamp', () => {
      expect(
        classifyConsumedRefreshToken(1, 1),
      ).toBe('DUPLICATE');
    });

    it('accepts the maximum supported timestamp', () => {
      expect(
        classifyConsumedRefreshToken(
          MAX_DATE,
          MAX_DATE,
        ),
      ).toBe('DUPLICATE');
    });

    it('classifies a large valid elapsed interval', () => {
      expect(
        classifyConsumedRefreshToken(1, MAX_DATE),
      ).toBe('REPLAY');
    });

    it('handles the tolerance boundary near the maximum date', () => {
      expect(
        classifyConsumedRefreshToken(
          MAX_DATE - 5000,
          MAX_DATE,
        ),
      ).toBe('DUPLICATE');

      expect(
        classifyConsumedRefreshToken(
          MAX_DATE - 5001,
          MAX_DATE,
        ),
      ).toBe('REPLAY');
    });

    it('does not read the system clock', () => {
      const consumedAt = 1000;
      const now = 6000;

      expect(
        classifyConsumedRefreshToken(consumedAt, now),
      ).toBe('DUPLICATE');
    });

    invalidTimestamps.forEach((value, index) => {
      it(`rejects invalid consumed timestamp ${index}`, () => {
        expect(() =>
          classifyConsumedRefreshToken(value, BASE),
        ).toThrow(TypeError);
      });

      it(`rejects invalid current timestamp ${index}`, () => {
        expect(() =>
          classifyConsumedRefreshToken(BASE, value),
        ).toThrow(TypeError);
      });
    });

    it('does not coerce untrusted timestamp objects', () => {
      let coercionAttempts = 0;

      const value = {
        valueOf() {
          coercionAttempts++;
          return BASE;
        },
        toString() {
          coercionAttempts++;
          return String(BASE);
        },
      };

      expect(() =>
        classifyConsumedRefreshToken(value, BASE),
      ).toThrow(TypeError);

      expect(() =>
        classifyConsumedRefreshToken(BASE, value),
      ).toThrow(TypeError);

      expect(coercionAttempts).toBe(0);
    });
  });

  describe('session expiry boundary', () => {
    it.each([1, 1000, 5000, 86_400_000])(
      'keeps a session unexpired %i milliseconds before expiry',
      (remainingMs) => {
        expect(
          isSessionExpiredAt(
            BASE + remainingMs,
            BASE,
          ),
        ).toBe(false);
      },
    );

    it('expires a session at the exact expiry timestamp', () => {
      expect(
        isSessionExpiredAt(BASE, BASE),
      ).toBe(true);
    });

    it.each([1, 1000, 5000, 86_400_000])(
      'rejects a session %i milliseconds after expiry',
      (elapsedMs) => {
        expect(
          isSessionExpiredAt(
            BASE,
            BASE + elapsedMs,
          ),
        ).toBe(true);
      },
    );

    it('handles the minimum supported timestamp', () => {
      expect(
        isSessionExpiredAt(1, 1),
      ).toBe(true);
    });

    it('handles the maximum supported timestamp', () => {
      expect(
        isSessionExpiredAt(MAX_DATE, MAX_DATE - 1),
      ).toBe(false);

      expect(
        isSessionExpiredAt(MAX_DATE, MAX_DATE),
      ).toBe(true);
    });

    invalidTimestamps.forEach((value, index) => {
      it(`rejects invalid expiry timestamp ${index}`, () => {
        expect(() =>
          isSessionExpiredAt(value, BASE),
        ).toThrow(TypeError);
      });

      it(`rejects invalid expiry-check timestamp ${index}`, () => {
        expect(() =>
          isSessionExpiredAt(BASE, value),
        ).toThrow(TypeError);
      });
    });

    it('does not coerce expiry timestamp objects', () => {
      let coercionAttempts = 0;

      const value = {
        valueOf() {
          coercionAttempts++;
          return BASE;
        },
      };

      expect(() =>
        isSessionExpiredAt(value, BASE),
      ).toThrow(TypeError);

      expect(() =>
        isSessionExpiredAt(BASE, value),
      ).toThrow(TypeError);

      expect(coercionAttempts).toBe(0);
    });
  });
});
