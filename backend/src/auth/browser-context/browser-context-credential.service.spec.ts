import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  BrowserContextCredentialService,
} from './browser-context-credential.service.js';

describe('BrowserContextCredentialService', () => {
  const service = new BrowserContextCredentialService();

  const canonicalCredential =
    Buffer.alloc(32).toString('base64url');

  it('generates a canonical 256-bit credential', () => {
    const result = service.generate();

    expect(result.credential).toHaveLength(43);
    expect(
      Buffer.from(result.credential, 'base64url'),
    ).toHaveLength(32);

    expect(
      service.isValidCredential(result.credential),
    ).toBe(true);
  });

  it('generates a valid 256-bit cookie slot', () => {
    const result = service.generate();

    expect(result.cookieSlot).toHaveLength(64);
    expect(
      service.isValidCookieSlot(result.cookieSlot),
    ).toBe(true);
  });

  it('returns the correct SHA-256 credential hash', () => {
    const result = service.generate();

    expect(result.credentialHash).toBe(
      createHash('sha256')
        .update(result.credential, 'ascii')
        .digest('hex'),
    );
  });

  it('returns an immutable credential result', () => {
    expect(Object.isFrozen(service.generate())).toBe(true);
  });

  it('generates distinct credentials and slots', () => {
    const generated = Array.from(
      { length: 128 },
      () => service.generate(),
    );

    expect(
      new Set(generated.map((item) => item.credential)).size,
    ).toBe(128);

    expect(
      new Set(generated.map((item) => item.cookieSlot)).size,
    ).toBe(128);
  });

  it('accepts canonical credential encoding', () => {
    expect(
      service.isValidCredential(canonicalCredential),
    ).toBe(true);
  });

  it.each([
    null,
    undefined,
    123,
    {},
    [],
    '',
    'A'.repeat(42),
    'A'.repeat(44),
    'A'.repeat(42) + '=',
    'A'.repeat(42) + '+',
    'A'.repeat(42) + '/',
    'A'.repeat(42) + 'B',
    'A'.repeat(43) + '\n',
    ' ' + 'A'.repeat(42),
  ])('rejects malformed credential %j', (value) => {
    expect(service.isValidCredential(value)).toBe(false);
    expect(() => service.hashCredential(value)).toThrow(
      'Invalid authentication credential',
    );
  });

  it.each([
    null,
    undefined,
    123,
    {},
    '',
    'a'.repeat(63),
    'a'.repeat(65),
    'A'.repeat(64),
    'z'.repeat(64),
    'a'.repeat(64) + '\n',
  ])('rejects malformed hash and slot %j', (value) => {
    expect(service.isValidHash(value)).toBe(false);
    expect(service.isValidCookieSlot(value)).toBe(false);
  });

  it('accepts canonical lowercase hashes and slots', () => {
    expect(service.isValidHash('a'.repeat(64))).toBe(true);
    expect(
      service.isValidCookieSlot('b'.repeat(64)),
    ).toBe(true);
  });

  it('matches a valid credential and hash', () => {
    const result = service.generate();

    expect(
      service.matchesCredential(
        result.credential,
        result.credentialHash,
      ),
    ).toBe(true);
  });

  it('rejects a different valid credential', () => {
    const first = service.generate();
    const second = service.generate();

    expect(
      service.matchesCredential(
        first.credential,
        second.credentialHash,
      ),
    ).toBe(false);
  });

  it('rejects malformed credentials without throwing', () => {
    expect(
      service.matchesCredential(
        'invalid',
        'a'.repeat(64),
      ),
    ).toBe(false);
  });

  it('rejects malformed expected hashes without throwing', () => {
    expect(
      service.matchesCredential(
        canonicalCredential,
        'invalid',
      ),
    ).toBe(false);
  });

  it('does not include supplied credentials in errors', () => {
    const invalid = 'synthetic-invalid-credential';

    expect(() => service.hashCredential(invalid)).toThrow(
      /^Invalid authentication credential$/,
    );
  });
});
