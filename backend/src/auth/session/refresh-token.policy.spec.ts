import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  randomBytes,
} from 'node:crypto';

import {
  REFRESH_TOKEN_POLICY,
  isCanonicalRefreshToken,
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

const BASE64URL_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  + 'abcdefghijklmnopqrstuvwxyz'
  + '0123456789-_';

const CANONICAL_FINAL_CHARACTERS =
  'AEIMQUYcgkosw048';

const VALID_TOKEN = Buffer.alloc(32)
  .toString('base64url');

const VALID_HASH = 'a'.repeat(64);

const INVALID_TYPES: unknown[] = [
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
  new String(VALID_TOKEN),
  Buffer.alloc(32),
  () => VALID_TOKEN,
];

describe('Refresh-token security policy', () => {
  describe('immutable security constants', () => {
    it('defines the exact approved security policy', () => {
      expect(REFRESH_TOKEN_POLICY).toEqual({
        randomBytes: 32,
        tokenEncoding: 'base64url',
        tokenLength: 43,
        hashAlgorithm: 'sha256',
        hashEncoding: 'hex',
        hashLength: 64,
        concurrentRefreshToleranceMs: 5000,
      });
    });

    it('freezes the security policy', () => {
      expect(
        Object.isFrozen(REFRESH_TOKEN_POLICY),
      ).toBe(true);
    });

    it('rejects runtime modification', () => {
      expect(
        Reflect.set(
          REFRESH_TOKEN_POLICY,
          'randomBytes',
          16,
        ),
      ).toBe(false);

      expect(
        REFRESH_TOKEN_POLICY.randomBytes,
      ).toBe(32);
    });
  });

  describe('canonical refresh-token validation', () => {
    it('accepts the canonical zero-byte fixture', () => {
      expect(
        isCanonicalRefreshToken(VALID_TOKEN),
      ).toBe(true);
    });

    it('accepts the canonical maximum-byte fixture', () => {
      const token = Buffer.alloc(32, 255)
        .toString('base64url');

      expect(
        isCanonicalRefreshToken(token),
      ).toBe(true);
    });

    it('accepts 1000 independently generated tokens', () => {
      for (let index = 0; index < 1000; index++) {
        const token = randomBytes(32)
          .toString('base64url');

        expect(
          isCanonicalRefreshToken(token),
        ).toBe(true);
      }
    });

    it.each([
      0, 1, 16, 31, 32, 40,
      41, 42, 44, 45, 64, 512,
    ])('rejects token length %i', (length) => {
      expect(
        isCanonicalRefreshToken(
          'A'.repeat(length),
        ),
      ).toBe(false);
    });

    it.each(
      INVALID_TYPES.map((value, index) => ({
        index,
        value,
      })),
    )(
      'rejects invalid token type $index',
      ({ value }) => {
        expect(
          isCanonicalRefreshToken(value),
        ).toBe(false);
      },
    );

    it.each([
      '+',
      '/',
      '=',
      '.',
      '%',
      '"',
      "'",
      '\\',
      ':',
      ';',
      ',',
      ' ',
      '\t',
      '\n',
      '\r',
      '\0',
      '\u007f',
      '\u00a0',
      '\u200b',
      '\u2028',
      '\u2029',
      '\ufeff',
      'é',
      'Ａ',
      '\ud800',
      '\udc00',
    ].map((character, index) => ({
      character,
      index,
    })))(
      'rejects invalid token character $index',
      ({ character }) => {
        const token =
          VALID_TOKEN.slice(0, 10)
          + character
          + VALID_TOKEN.slice(11);

        expect(token.length).toBe(43);

        expect(
          isCanonicalRefreshToken(token),
        ).toBe(false);
      },
    );

    it('rejects padded tokens', () => {
      expect(
        isCanonicalRefreshToken(VALID_TOKEN + '='),
      ).toBe(false);
    });

    it('rejects surrounding whitespace', () => {
      expect(
        isCanonicalRefreshToken(
          ' ' + VALID_TOKEN + ' ',
        ),
      ).toBe(false);
    });

    it('rejects quoted tokens', () => {
      expect(
        isCanonicalRefreshToken(
          '"' + VALID_TOKEN + '"',
        ),
      ).toBe(false);
    });

    it('rejects URL-encoded tokens', () => {
      expect(
        isCanonicalRefreshToken(
          '%41' + VALID_TOKEN.slice(1),
        ),
      ).toBe(false);
    });

    it('rejects a token with a trailing newline', () => {
      expect(
        isCanonicalRefreshToken(
          VALID_TOKEN + '\n',
        ),
      ).toBe(false);
    });

    it('rejects a hash presented as a token', () => {
      expect(
        isCanonicalRefreshToken(VALID_HASH),
      ).toBe(false);
    });

    it.each(
      Array.from(BASE64URL_ALPHABET),
    )(
      'validates final Base64URL character %s',
      (character) => {
        const token =
          VALID_TOKEN.slice(0, -1)
          + character;

        const expected =
          CANONICAL_FINAL_CHARACTERS
            .includes(character);

        expect(
          isCanonicalRefreshToken(token),
        ).toBe(expected);
      },
    );

    it('accepts exactly 16 canonical final characters', () => {
      const accepted = Array.from(
        BASE64URL_ALPHABET,
      ).filter((character) =>
        isCanonicalRefreshToken(
          VALID_TOKEN.slice(0, -1)
          + character,
        ),
      );

      expect(accepted.join('')).toBe(
        CANONICAL_FINAL_CHARACTERS,
      );

      expect(accepted.length).toBe(16);
    });

    it('rejects all 48 noncanonical final characters', () => {
      const rejected = Array.from(
        BASE64URL_ALPHABET,
      ).filter((character) =>
        !isCanonicalRefreshToken(
          VALID_TOKEN.slice(0, -1)
          + character,
        ),
      );

      expect(rejected.length).toBe(48);
    });

    it('rejects all aliases of every canonical final character', () => {
      let aliasesChecked = 0;

      for (
        let index = 0;
        index < BASE64URL_ALPHABET.length;
        index += 4
      ) {
        const canonical =
          VALID_TOKEN.slice(0, -1)
          + BASE64URL_ALPHABET[index];

        expect(
          isCanonicalRefreshToken(canonical),
        ).toBe(true);

        for (
          let offset = 1;
          offset <= 3;
          offset++
        ) {
          const alias =
            VALID_TOKEN.slice(0, -1)
            + BASE64URL_ALPHABET[index + offset];

          expect(
            Buffer.from(alias, 'base64url').equals(
              Buffer.from(canonical, 'base64url'),
            ),
          ).toBe(true);

          expect(
            isCanonicalRefreshToken(alias),
          ).toBe(false);

          aliasesChecked++;
        }
      }

      expect(aliasesChecked).toBe(48);
    });
  });

  describe('canonical refresh-token hash validation', () => {
    it.each([
      '0'.repeat(64),
      '9'.repeat(64),
      'a'.repeat(64),
      'f'.repeat(64),
      '0123456789abcdef'.repeat(4),
    ])('accepts canonical hexadecimal fixture', (hash) => {
      expect(
        isCanonicalRefreshTokenHash(hash),
      ).toBe(true);
    });

    it.each([
      0, 1, 32, 43, 62, 63, 65, 66, 128,
    ])('rejects hash length %i', (length) => {
      expect(
        isCanonicalRefreshTokenHash(
          'a'.repeat(length),
        ),
      ).toBe(false);
    });

    it.each(
      INVALID_TYPES.map((value, index) => ({
        index,
        value,
      })),
    )(
      'rejects invalid hash type $index',
      ({ value }) => {
        expect(
          isCanonicalRefreshTokenHash(value),
        ).toBe(false);
      },
    );

    it.each([
      'A',
      'F',
      'G',
      'g',
      'z',
      '-',
      '_',
      '+',
      '/',
      '=',
      '.',
      ' ',
      '\t',
      '\n',
      '\r',
      '\0',
      '\u007f',
      '\u00a0',
      '\u200b',
      '\u2028',
      '\u2029',
      '\ufeff',
      'é',
      'ａ',
      '\ud800',
      '\udc00',
    ].map((character, index) => ({
      character,
      index,
    })))(
      'rejects invalid hash character $index',
      ({ character }) => {
        const hash =
          VALID_HASH.slice(0, 20)
          + character
          + VALID_HASH.slice(21);

        expect(hash.length).toBe(64);

        expect(
          isCanonicalRefreshTokenHash(hash),
        ).toBe(false);
      },
    );

    it('rejects uppercase hexadecimal hashes', () => {
      expect(
        isCanonicalRefreshTokenHash(
          VALID_HASH.toUpperCase(),
        ),
      ).toBe(false);
    });

    it('rejects mixed-case hexadecimal hashes', () => {
      expect(
        isCanonicalRefreshTokenHash(
          'aA'.repeat(32),
        ),
      ).toBe(false);
    });

    it('rejects surrounding whitespace', () => {
      expect(
        isCanonicalRefreshTokenHash(
          ' ' + VALID_HASH + ' ',
        ),
      ).toBe(false);
    });

    it('rejects a trailing newline', () => {
      expect(
        isCanonicalRefreshTokenHash(
          VALID_HASH + '\n',
        ),
      ).toBe(false);
    });

    it('rejects a token presented as a hash', () => {
      expect(
        isCanonicalRefreshTokenHash(VALID_TOKEN),
      ).toBe(false);
    });

    it('rejects hexadecimal prefixes', () => {
      expect(
        isCanonicalRefreshTokenHash(
          '0x' + VALID_HASH.slice(2),
        ),
      ).toBe(false);
    });
  });

  describe('untrusted input safety', () => {
    it('does not coerce objects into token strings', () => {
      let coercions = 0;

      const value = {
        toString() {
          coercions++;
          throw new Error('Unexpected coercion');
        },
      };

      expect(
        isCanonicalRefreshToken(value),
      ).toBe(false);

      expect(coercions).toBe(0);
    });

    it('does not coerce objects into hash strings', () => {
      let coercions = 0;

      const value = {
        toString() {
          coercions++;
          throw new Error('Unexpected coercion');
        },
      };

      expect(
        isCanonicalRefreshTokenHash(value),
      ).toBe(false);

      expect(coercions).toBe(0);
    });

    it('rejects objects without accessing properties', () => {
      let propertyReads = 0;

      const value = new Proxy({}, {
        get() {
          propertyReads++;
          throw new Error('Unexpected property access');
        },
      });

      expect(
        isCanonicalRefreshToken(value),
      ).toBe(false);

      expect(
        isCanonicalRefreshTokenHash(value),
      ).toBe(false);

      expect(propertyReads).toBe(0);
    });

    it('rejects oversized inputs', () => {
      const oversized = 'a'.repeat(100000);

      expect(
        isCanonicalRefreshToken(oversized),
      ).toBe(false);

      expect(
        isCanonicalRefreshTokenHash(oversized),
      ).toBe(false);
    });
  });
});
