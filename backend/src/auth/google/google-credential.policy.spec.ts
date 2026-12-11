import { describe, expect, it } from 'vitest';

import {
  GOOGLE_CREDENTIAL_POLICY,
  isValidGoogleCredential,
  isValidGoogleNonce,
  isValidGoogleSubject,
  validateVerifiedGoogleClaims,
} from './google-credential.policy.js';

const NOW = 1_800_000_000;

const AUDIENCE =
  'synthetic-test.apps.googleusercontent.com';

const NONCE = Buffer.alloc(32, 17).toString('base64url');
const OTHER_NONCE = Buffer.alloc(32, 18).toString('base64url');

function claims(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    iss: 'https://accounts.google.com',
    aud: AUDIENCE,
    sub: '123456789012345678901',
    email: 'Player@Example.com',
    email_verified: true,
    iat: NOW - 60,
    exp: NOW + 3540,
    nonce: NONCE,
    ...overrides,
  };
}

function validate(
  payload: unknown = claims(),
  audience: unknown = AUDIENCE,
  nonce: unknown = NONCE,
  now: number = NOW,
) {
  return validateVerifiedGoogleClaims(
    payload,
    audience,
    nonce,
    now,
  );
}

describe('Google credential policy', () => {
  describe('credential format', () => {
    it.each([
      'YQ.Yg.Yw',
      'e30.e30.AA',
      'AA.AA.AA',
      '____.____.____',
    ])('accepts canonical compact format: %s', (value) => {
      expect(isValidGoogleCredential(value)).toBe(true);
    });

    it.each([
      undefined,
      null,
      false,
      123,
      {},
      [],
      '',
      ' ',
      'YQ',
      'YQ.Yg',
      'YQ.Yg.Yw.ZA',
      '.Yg.Yw',
      'YQ..Yw',
      'YQ.Yg.',
      'YQ=.Yg.Yw',
      'YR.Yg.Yw',
      'A.Yg.Yw',
      'YQ.Yg.Yw\n',
      ' YQ.Yg.Yw',
      'YQ.Yg.Yw ',
      'YQ.Yg.+w',
      'YQ.Yg./w',
      'YQ.Yg.é',
      'YQ.Yg.Yw\0',
    ])('rejects malformed credential %#', (value) => {
      expect(isValidGoogleCredential(value)).toBe(false);
    });

    it('accepts the exact maximum credential length', () => {
      const value = `${'A'.repeat(8186)}.AA.AA`;

      expect(value.length).toBe(8192);
      expect(isValidGoogleCredential(value)).toBe(true);
    });

    it('rejects a credential above the maximum length', () => {
      const value = `${'A'.repeat(8188)}.AA.AA`;

      expect(value.length).toBeGreaterThan(8192);
      expect(isValidGoogleCredential(value)).toBe(false);
    });
  });

  describe('nonce format', () => {
    it.each([
      NONCE,
      OTHER_NONCE,
      Buffer.alloc(32).toString('base64url'),
      Buffer.alloc(32, 255).toString('base64url'),
    ])('accepts canonical 256-bit nonce %#', (value) => {
      expect(isValidGoogleNonce(value)).toBe(true);
    });

    it.each([
      undefined,
      null,
      false,
      123,
      {},
      [],
      '',
      'A'.repeat(42),
      'A'.repeat(44),
      'A'.repeat(42) + 'B',
      'A'.repeat(42) + '=',
      'A'.repeat(42) + '+',
      'A'.repeat(42) + '/',
      'A'.repeat(42) + '\n',
      NONCE + ' ',
      Buffer.alloc(31).toString('base64url'),
      Buffer.alloc(33).toString('base64url'),
    ])('rejects invalid nonce %#', (value) => {
      expect(isValidGoogleNonce(value)).toBe(false);
    });
  });

  describe('Google subject', () => {
    it.each([
      '123456789012345678901',
      'A',
      'subject-123',
      'a'.repeat(255),
    ])('accepts valid subject %#', (value) => {
      expect(isValidGoogleSubject(value)).toBe(true);
    });

    it.each([
      undefined,
      null,
      false,
      123,
      {},
      [],
      '',
      ' ',
      'a b',
      ' a',
      'a ',
      'a\n',
      'a\t',
      'a\0',
      'a\x7f',
      'é',
      'a'.repeat(256),
    ])('rejects invalid subject %#', (value) => {
      expect(isValidGoogleSubject(value)).toBe(false);
    });
  });

  describe('verified Google claims', () => {
    it('returns only normalized identity fields', () => {
      const result = validate(claims({
        name: 'Synthetic Player',
        picture: 'ignored',
        extra: 'ignored',
      }));

      expect(result).toEqual({
        subject: '123456789012345678901',
        email: 'player@example.com',
        emailOwnership: 'LOCAL_VERIFICATION_REQUIRED',
      });

      expect(Object.isFrozen(result)).toBe(true);
    });


    describe('Google email ownership classification', () => {
      it.each([
        ['player@gmail.com', undefined, 'GOOGLE_AUTHORITATIVE'],
        ['Player@GMAIL.COM', undefined, 'GOOGLE_AUTHORITATIVE'],
        ['player+auction@gmail.com', undefined, 'GOOGLE_AUTHORITATIVE'],
        ['player@example.com', 'example.com', 'GOOGLE_AUTHORITATIVE'],
        ['player@example.com', 'EXAMPLE.COM', 'GOOGLE_AUTHORITATIVE'],
        ['player@dept.example.com', 'dept.example.com', 'GOOGLE_AUTHORITATIVE'],
        ['player@example.com', undefined, 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@yahoo.com', undefined, 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@outlook.com', undefined, 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@googlemail.com', undefined, 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@gmail.com.example.com', undefined, 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@notgmail.com', undefined, 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', 'other.com', 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@dept.example.com', 'example.com', 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', '', 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', null, 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', true, 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', 123, 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', {}, 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', ['example.com'], 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', ' example.com', 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', 'example.com ', 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', 'example.com.', 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', '.example.com', 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', 'example..com', 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', '-example.com', 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', 'example-.com', 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', 'example.com\n', 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', 'https://example.com', 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', 'example.com:443', 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', 'a'.repeat(254), 'LOCAL_VERIFICATION_REQUIRED'],
        ['player@example.com', 'a'.repeat(64) + '.com', 'LOCAL_VERIFICATION_REQUIRED'],
      ])('classifies email ownership %#', (email, hd, expected) => {
        const result = validate(claims({ email, hd }));

        expect(result).not.toBeNull();
        expect(result?.emailOwnership).toBe(expected);
        expect(Object.isFrozen(result)).toBe(true);
      });

      it('rejects unverified Gmail claims', () => {
        expect(validate(claims({
          email: 'player@gmail.com',
          email_verified: false,
        }))).toBeNull();
      });

      it('rejects unverified Workspace claims', () => {
        expect(validate(claims({
          email: 'player@example.com',
          hd: 'example.com',
          email_verified: false,
        }))).toBeNull();
      });

      it('ignores supplied ownership classification', () => {
        const result = validate(claims({
          emailOwnership: 'GOOGLE_AUTHORITATIVE',
        }));

        expect(result?.emailOwnership)
          .toBe('LOCAL_VERIFICATION_REQUIRED');
      });

      it('does not expose the hosted domain claim', () => {
        const result = validate(claims({
          hd: 'example.com',
        }));

        expect(Object.keys(result!).sort()).toEqual([
          'email',
          'emailOwnership',
          'subject',
        ]);
      });
    });

    it('accepts the alternate Google issuer', () => {
      expect(validate(claims({
        iss: 'accounts.google.com',
      }))).not.toBeNull();
    });

    it('accepts a matching authorized presenter', () => {
      expect(validate(claims({
        azp: AUDIENCE,
      }))).not.toBeNull();
    });

    it('preserves the subject exactly', () => {
      expect(validate(claims({
        sub: 'AbC-123',
      }))?.subject).toBe('AbC-123');
    });

    it.each([
      null,
      false,
      123,
      '',
      [],
      {},
    ])('rejects invalid payload %#', (payload) => {
      expect(validate(payload)).toBeNull();
    });

    const invalidClaims: Array<
      [string, Record<string, unknown>]
    > = [
      ['missing issuer', { iss: undefined }],
      ['HTTP issuer', { iss: 'http://accounts.google.com' }],
      ['issuer suffix', { iss: 'https://accounts.google.com/' }],
      ['foreign issuer', { iss: 'https://example.com' }],
      ['issuer case', { iss: 'ACCOUNTS.GOOGLE.COM' }],
      ['missing audience', { aud: undefined }],
      ['foreign audience', { aud: 'other-client' }],
      ['array audience', { aud: [AUDIENCE] }],
      ['numeric audience', { aud: 123 }],
      ['foreign presenter', { azp: 'other-client' }],
      ['null presenter', { azp: null }],
      ['empty presenter', { azp: '' }],
      ['missing subject', { sub: undefined }],
      ['empty subject', { sub: '' }],
      ['numeric subject', { sub: 123 }],
      ['subject whitespace', { sub: 'a b' }],
      ['oversized subject', { sub: 'a'.repeat(256) }],
      ['missing email', { email: undefined }],
      ['numeric email', { email: 123 }],
      ['invalid email', { email: 'not-an-email' }],
      ['empty email', { email: '' }],
      ['email control', { email: 'a\n@example.com' }],
      ['unverified email', { email_verified: false }],
      ['missing verification', { email_verified: undefined }],
      ['string verification', { email_verified: 'true' }],
      ['numeric verification', { email_verified: 1 }],
      ['missing nonce', { nonce: undefined }],
      ['different nonce', { nonce: OTHER_NONCE }],
      ['malformed nonce', { nonce: 'invalid' }],
      ['missing issuance', { iat: undefined }],
      ['missing expiry', { exp: undefined }],
      ['string issuance', { iat: String(NOW) }],
      ['string expiry', { exp: String(NOW + 60) }],
      ['fractional issuance', { iat: NOW - 0.5 }],
      ['fractional expiry', { exp: NOW + 0.5 }],
      ['NaN issuance', { iat: NaN }],
      ['infinite expiry', { exp: Infinity }],
      ['unsafe expiry', { exp: Number.MAX_SAFE_INTEGER + 1 }],
      ['zero issuance', { iat: 0 }],
      ['negative issuance', { iat: -1 }],
      ['expired token', { exp: NOW - 1 }],
      ['expiry at current time', { exp: NOW }],
      ['expiry before issuance', {
        iat: NOW + 30,
        exp: NOW + 20,
      }],
      ['expiry equals issuance', {
        iat: NOW + 30,
        exp: NOW + 30,
      }],
      ['future issuance beyond tolerance', {
        iat: NOW + 61,
        exp: NOW + 120,
      }],
      ['excessive lifetime', {
        iat: NOW - 60,
        exp: NOW + 3541,
      }],
    ];

    it.each(invalidClaims)(
      'rejects %s',
      (_label, overrides) => {
        expect(validate(claims(overrides))).toBeNull();
      },
    );

    it('accepts expiry one second in the future', () => {
      expect(validate(claims({
        exp: NOW + 1,
      }))).not.toBeNull();
    });

    it('accepts the exact future issuance tolerance', () => {
      expect(validate(claims({
        iat: NOW + 60,
        exp: NOW + 120,
      }))).not.toBeNull();
    });

    it('accepts the exact maximum token lifetime', () => {
      expect(validate(claims({
        iat: NOW - 60,
        exp: NOW + 3540,
      }))).not.toBeNull();
    });

    it.each([
      null,
      '',
      false,
      123,
      [],
      {},
      'different-client',
    ])('rejects invalid expected audience %#', (value) => {
      expect(validate(claims(), value)).toBeNull();
    });

    it.each([
      null,
      '',
      false,
      123,
      [],
      {},
      OTHER_NONCE,
      'A'.repeat(42) + 'B',
    ])('rejects invalid expected nonce %#', (value) => {
      expect(validate(
        claims(), AUDIENCE, value,
      )).toBeNull();
    });

    it.each([
      0,
      -1,
      NaN,
      Infinity,
      NOW + 0.5,
      Number.MAX_SAFE_INTEGER + 1,
    ])('rejects invalid current time %#', (value) => {
      expect(validate(
        claims(), AUDIENCE, NONCE, value,
      )).toBeNull();
    });

    it('does not mutate the supplied claims', () => {
      const payload = Object.freeze(claims());
      const original = { ...payload };

      expect(validate(payload)).not.toBeNull();
      expect(payload).toEqual(original);
    });
  });

  it('preserves the frozen policy limits', () => {
    expect(Object.isFrozen(GOOGLE_CREDENTIAL_POLICY)).toBe(true);

    expect(GOOGLE_CREDENTIAL_POLICY).toEqual({
      maxTokenLength: 8192,
      maxSubjectLength: 255,
      nonceLength: 43,
      clockSkewSeconds: 60,
      maxTokenLifetimeSeconds: 3600,
    });
  });
});
