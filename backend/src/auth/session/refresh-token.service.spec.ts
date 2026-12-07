import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  createHash,
} from 'node:crypto';

import {
  UnauthorizedException,
} from '@nestjs/common';

import {
  RefreshTokenService,
} from './refresh-token.service.js';

import {
  isCanonicalRefreshToken,
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

describe('RefreshTokenService permanent regression', () => {
  const service = new RefreshTokenService();

  it('generates a canonical refresh token', () => {
    const result = service.generate();

    expect(
      isCanonicalRefreshToken(result.token),
    ).toBe(true);
  });

  it('generates a canonical SHA-256 hash', () => {
    const result = service.generate();

    expect(
      isCanonicalRefreshTokenHash(result.tokenHash),
    ).toBe(true);
  });

  it('returns exactly 32 encoded random bytes', () => {
    const result = service.generate();

    expect(
      Buffer.from(result.token, 'base64url').length,
    ).toBe(32);
  });

  it('returns an immutable generated result', () => {
    expect(
      Object.isFrozen(service.generate()),
    ).toBe(true);
  });

  it('returns only the intended result fields', () => {
    expect(
      Object.keys(service.generate()).sort(),
    ).toEqual(['token', 'tokenHash']);
  });

  it('hashes the exact canonical token string', () => {
    const result = service.generate();

    const expected = createHash('sha256')
      .update(result.token, 'utf8')
      .digest('hex');

    expect(
      result.tokenHash === expected,
    ).toBe(true);
  });

  it('reproduces the stored hash for a presented token', () => {
    const result = service.generate();

    expect(
      service.hashPresentedToken(result.token)
        === result.tokenHash,
    ).toBe(true);
  });

  it('produces deterministic hashes', () => {
    const result = service.generate();

    expect(
      service.hashPresentedToken(result.token)
        === service.hashPresentedToken(result.token),
    ).toBe(true);
  });

  it('generates independent tokens and hashes', () => {
    const tokens = new Set<string>();
    const hashes = new Set<string>();

    for (let index = 0; index < 1000; index++) {
      const result = service.generate();

      tokens.add(result.token);
      hashes.add(result.tokenHash);
    }

    expect(tokens.size).toBe(1000);
    expect(hashes.size).toBe(1000);
  });

  it('does not return the plaintext token as its hash', () => {
    const result = service.generate();

    expect(
      result.token === result.tokenHash,
    ).toBe(false);
  });

  it('rejects an empty token', () => {
    expect(
      () => service.hashPresentedToken(''),
    ).toThrow(UnauthorizedException);
  });

  it('rejects a null token', () => {
    expect(
      () => service.hashPresentedToken(null),
    ).toThrow(UnauthorizedException);
  });

  it('rejects a padded token', () => {
    const token = Buffer.alloc(32)
      .toString('base64url');

    expect(
      () => service.hashPresentedToken(token + '='),
    ).toThrow(UnauthorizedException);
  });

  it('rejects a noncanonical token alias', () => {
    const token = Buffer.alloc(32)
      .toString('base64url');

    const alias = token.slice(0, -1) + 'B';

    expect(
      () => service.hashPresentedToken(alias),
    ).toThrow(UnauthorizedException);
  });

  it('rejects whitespace without normalizing it', () => {
    const token = Buffer.alloc(32)
      .toString('base64url');

    expect(
      () => service.hashPresentedToken(' ' + token),
    ).toThrow(UnauthorizedException);
  });

  it('rejects a hash presented as a token', () => {
    const result = service.generate();

    expect(
      () => service.hashPresentedToken(result.tokenHash),
    ).toThrow(UnauthorizedException);
  });

  it('uses a generic malformed-token error', () => {
    expect(
      () => service.hashPresentedToken('invalid'),
    ).toThrow('Invalid refresh token.');
  });
});


describe('RefreshTokenService security boundaries', () => {
  const service = new RefreshTokenService();

  it('matches an independently calculated SHA-256 fixture', () => {
    const token = 'A'.repeat(43);

    const expectedHash = '0f007385b6f9d4b7eeb2748605afe1a984a0a3bfa3f014d09e2a784ce9e5cd1a';

    expect(
      service.hashPresentedToken(token),
    ).toBe(expectedHash);
  });

  it('preserves token case without normalization', () => {
    const first = 'A'.repeat(43);

    const second = 'a' + first.slice(1);

    expect(
      isCanonicalRefreshToken(first),
    ).toBe(true);

    expect(
      isCanonicalRefreshToken(second),
    ).toBe(true);

    expect(
      service.hashPresentedToken(first)
        === service.hashPresentedToken(second),
    ).toBe(false);
  });

  it('rejects untrusted input without coercion', () => {
    let coercions = 0;

    const hostileObject = {
      toString() {
        coercions++;
        throw new Error('Unexpected coercion');
      },
    };

    const invalidInputs: unknown[] = [
      undefined,
      null,
      true,
      false,
      0,
      123,
      NaN,
      Infinity,
      1n,
      Symbol('synthetic'),
      {},
      [],
      new String('A'.repeat(43)),
      Buffer.alloc(32),
      hostileObject,
      () => 'A'.repeat(43),
      'A'.repeat(100000),
    ];

    for (const value of invalidInputs) {
      expect(
        () => service.hashPresentedToken(value),
      ).toThrow(UnauthorizedException);
    }

    expect(coercions).toBe(0);
  });
});
