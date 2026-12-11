import { createHash } from 'node:crypto';

import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  UnauthorizedException,
} from '@nestjs/common';

import {
  GOOGLE_CHALLENGE_SECRET_POLICY,
  GoogleChallengeSecretService,
} from './google-challenge-secret.service.js';

import {
  isValidGoogleNonce,
} from './google-credential.policy.js';

const VALID_SECRET =
  Buffer.alloc(32, 17).toString('base64url');

const OTHER_SECRET =
  Buffer.alloc(32, 18).toString('base64url');

describe('GoogleChallengeSecretService', () => {
  const service = new GoogleChallengeSecretService();

  describe('security policy', () => {
    it('uses 256-bit secrets', () => {
      expect(
        GOOGLE_CHALLENGE_SECRET_POLICY.randomBytes,
      ).toBe(32);
    });

    it('uses canonical 43-character encoding', () => {
      expect(
        GOOGLE_CHALLENGE_SECRET_POLICY.secretLength,
      ).toBe(43);
    });

    it('uses 64-character SHA-256 hashes', () => {
      expect(
        GOOGLE_CHALLENGE_SECRET_POLICY.hashLength,
      ).toBe(64);
    });

    it('uses a five-minute challenge lifetime', () => {
      expect(
        GOOGLE_CHALLENGE_SECRET_POLICY.ttlSeconds,
      ).toBe(300);
    });

    it('freezes the security policy', () => {
      expect(
        Object.isFrozen(GOOGLE_CHALLENGE_SECRET_POLICY),
      ).toBe(true);
    });
  });

  describe('secret generation', () => {
    it('generates canonical independent secrets', () => {
      const result = service.generate();

      expect(isValidGoogleNonce(result.nonce)).toBe(true);

      expect(
        isValidGoogleNonce(result.browserBinding),
      ).toBe(true);

      expect(result.nonce).not.toBe(
        result.browserBinding,
      );

      expect(
        Buffer.from(result.nonce, 'base64url').length,
      ).toBe(32);

      expect(
        Buffer.from(
          result.browserBinding,
          'base64url',
        ).length,
      ).toBe(32);
    });

    it('generates lowercase hexadecimal hashes', () => {
      const result = service.generate();

      expect(result.nonceHash).toMatch(
        /^[0-9a-f]{64}$/,
      );

      expect(result.browserBindingHash).toMatch(
        /^[0-9a-f]{64}$/,
      );
    });

    it('returns hashes matching the generated secrets', () => {
      const result = service.generate();

      expect(result.nonceHash).toBe(
        service.hashNonce(result.nonce),
      );

      expect(result.browserBindingHash).toBe(
        service.hashBrowserBinding(
          result.browserBinding,
        ),
      );
    });

    it('returns an immutable result', () => {
      expect(
        Object.isFrozen(service.generate()),
      ).toBe(true);
    });

    it('returns only the intended fields', () => {
      expect(
        Object.keys(service.generate()).sort(),
      ).toEqual([
        'browserBinding',
        'browserBindingHash',
        'nonce',
        'nonceHash',
      ]);
    });

    it('generates fresh secrets across repeated calls', () => {
      const secrets = new Set<string>();

      for (let index = 0; index < 100; index++) {
        const result = service.generate();

        secrets.add(result.nonce);
        secrets.add(result.browserBinding);
      }

      expect(secrets.size).toBe(200);
    });

    it('does not return raw secrets as hashes', () => {
      const result = service.generate();

      expect(result.nonceHash).not.toBe(
        result.nonce,
      );

      expect(result.browserBindingHash).not.toBe(
        result.browserBinding,
      );
    });
  });

  describe('domain-separated hashing', () => {
    it('uses the expected nonce hash domain', () => {
      const expected = createHash('sha256')
        .update(
          'cricket-auction:google-challenge:v1:nonce:',
          'utf8',
        )
        .update(VALID_SECRET, 'ascii')
        .digest('hex');

      expect(
        service.hashNonce(VALID_SECRET),
      ).toBe(expected);
    });

    it('uses the expected browser-binding hash domain', () => {
      const expected = createHash('sha256')
        .update(
          'cricket-auction:google-challenge:v1:browser-binding:',
          'utf8',
        )
        .update(VALID_SECRET, 'ascii')
        .digest('hex');

      expect(
        service.hashBrowserBinding(VALID_SECRET),
      ).toBe(expected);
    });

    it('separates nonce and browser-binding hashes', () => {
      expect(
        service.hashNonce(VALID_SECRET),
      ).not.toBe(
        service.hashBrowserBinding(VALID_SECRET),
      );
    });

    it('hashes the same nonce deterministically', () => {
      expect(
        service.hashNonce(VALID_SECRET),
      ).toBe(
        service.hashNonce(VALID_SECRET),
      );
    });

    it('hashes the same binding deterministically', () => {
      expect(
        service.hashBrowserBinding(VALID_SECRET),
      ).toBe(
        service.hashBrowserBinding(VALID_SECRET),
      );
    });

    it('distinguishes different nonces', () => {
      expect(
        service.hashNonce(VALID_SECRET),
      ).not.toBe(
        service.hashNonce(OTHER_SECRET),
      );
    });

    it('distinguishes different browser bindings', () => {
      expect(
        service.hashBrowserBinding(VALID_SECRET),
      ).not.toBe(
        service.hashBrowserBinding(OTHER_SECRET),
      );
    });

    it('does not use an unscoped SHA-256 hash', () => {
      const unscoped = createHash('sha256')
        .update(VALID_SECRET, 'ascii')
        .digest('hex');

      expect(
        service.hashNonce(VALID_SECRET),
      ).not.toBe(unscoped);

      expect(
        service.hashBrowserBinding(VALID_SECRET),
      ).not.toBe(unscoped);
    });
  });

  describe('malformed secret rejection', () => {
    const invalidValues: unknown[] = [
      undefined,
      null,
      false,
      true,
      123,
      NaN,
      {},
      [],
      Buffer.alloc(32),
      '',
      ' ',
      'invalid',
      'A'.repeat(42),
      'A'.repeat(44),
      'A'.repeat(42) + 'B',
      'A'.repeat(42) + '=',
      'A'.repeat(42) + '+',
      'A'.repeat(42) + '/',
      VALID_SECRET + '=',
      VALID_SECRET + '\n',
      ' ' + VALID_SECRET,
      VALID_SECRET + ' ',
      'A'.repeat(42) + '\0',
      'A'.repeat(42) + 'é',
      'A'.repeat(8193),
    ];

    it.each(invalidValues)(
      'rejects malformed nonce %#',
      (value) => {
        expect(
          () => service.hashNonce(value),
        ).toThrow(UnauthorizedException);
      },
    );

    it.each(invalidValues)(
      'rejects malformed browser binding %#',
      (value) => {
        expect(
          () => service.hashBrowserBinding(value),
        ).toThrow(UnauthorizedException);
      },
    );

    it('sanitizes malformed secret errors', () => {
      const marker = 'SYNTHETIC_PRIVATE_SECRET';

      for (const hash of [
        service.hashNonce.bind(service),
        service.hashBrowserBinding.bind(service),
      ]) {
        try {
          hash(marker);
          throw new Error('Expected rejection');
        } catch (error) {
          expect(error).toBeInstanceOf(
            UnauthorizedException,
          );

          const exception =
            error as UnauthorizedException;

          expect(exception.getStatus()).toBe(401);

          expect(exception.message).toBe(
            'Invalid or expired Google authentication challenge.',
          );

          expect(
            JSON.stringify(exception.getResponse()),
          ).not.toContain(marker);
        }
      }
    });
  });
});
