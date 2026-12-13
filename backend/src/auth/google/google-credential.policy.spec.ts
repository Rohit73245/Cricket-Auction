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
        fullName: 'Synthetic Player',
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
          'fullName',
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


describe('Verified Google full-name extraction', () => {
  const validNames: Array<[string, string]> = [
    ['Synthetic Player', 'Synthetic Player'],
    ['  Synthetic Player  ', 'Synthetic Player'],
    ['रोहित भोसले', 'रोहित भोसले'],
    ['José García', 'José García'],
    ['山田 太郎', '山田 太郎'],
    ["Anne-Marie O'Connor", "Anne-Marie O'Connor"],
    ['A  B', 'A  B'],
    ['AB', 'AB'],
    ['A'.repeat(100), 'A'.repeat(100)],
    ['𐐀'.repeat(100), '𐐀'.repeat(100)],
    ['\u00a0Synthetic Player\u00a0', 'Synthetic Player'],
  ];

  it.each(validNames)(
    'preserves or normalizes valid name %#',
    (input, expected) => {
      const result = validate(claims({ name: input }));

      expect(result).toEqual({
        subject: '123456789012345678901',
        email: 'player@example.com',
        emailOwnership: 'LOCAL_VERIFICATION_REQUIRED',
        fullName: expected,
      });

      expect(Object.isFrozen(result)).toBe(true);
    },
  );

  const invalidNames: unknown[] = [
    undefined,
    null,
    true,
    false,
    123,
    {},
    [],
    ['Synthetic Player'],
    '',
    '   ',
    '\u00a0',
    'A',
    ' A ',
    'A'.repeat(101),
    '𐐀'.repeat(101),
    'Synthetic\0Player',
    'Synthetic\nPlayer',
    'Synthetic\rPlayer',
    'Synthetic\tPlayer',
    '\tSynthetic Player',
    'Synthetic Player\n',
    'Synthetic\u007fPlayer',
    'Synthetic\u0085Player',
    'Synthetic\uD800Player',
    'Synthetic\uDC00Player',
  ];

  it.each(invalidNames.map((name) => ({ name })))(
    'uses nullable fallback for invalid name %#',
    ({ name }) => {
      const result = validate(claims({ name }));

      expect(result).toEqual({
        subject: '123456789012345678901',
        email: 'player@example.com',
        emailOwnership: 'LOCAL_VERIFICATION_REQUIRED',
        fullName: null,
      });

      expect(Object.isFrozen(result)).toBe(true);
    },
  );

  it('uses null when the name claim is absent', () => {
    const payload = claims();

    expect(
      Object.prototype.hasOwnProperty.call(payload, 'name'),
    ).toBe(false);

    expect(validate(payload)?.fullName).toBeNull();
  });

  it('does not trust an injected fullName property', () => {
    const result = validate(claims({
      fullName: 'Injected Name',
    }));

    expect(result).not.toBeNull();
    expect(result?.fullName).toBeNull();
  });

  it('uses the verified name rather than injected fullName', () => {
    const result = validate(claims({
      name: 'Verified Name',
      fullName: 'Injected Name',
    }));

    expect(result?.fullName).toBe('Verified Name');
  });

  it('does not construct a name from other claims', () => {
    const result = validate(claims({
      given_name: 'Synthetic',
      family_name: 'Player',
      nickname: 'Player',
    }));

    expect(result).not.toBeNull();
    expect(result?.fullName).toBeNull();
  });

  const invalidIdentityClaims: Array<Record<string, unknown>> = [
    { iss: 'https://example.com' },
    { aud: 'wrong-audience' },
    { azp: 'wrong-presenter' },
    { sub: '' },
    { email_verified: false },
    { email: 'invalid-email' },
    { nonce: OTHER_NONCE },
    { exp: NOW },
    { iat: NOW + 61 },
  ];

  it.each(invalidIdentityClaims.map((overrides) => ({ overrides })))(
    'rejects invalid identity despite valid name %#',
    ({ overrides }) => {
      expect(validate(claims({
        name: 'Valid Name',
        ...overrides,
      }))).toBeNull();
    },
  );

  it('does not mutate the original name claim', () => {
    const payload = claims({
      name: '  Synthetic Player  ',
    });

    const original = { ...payload };

    expect(validate(payload)?.fullName)
      .toBe('Synthetic Player');

    expect(payload).toEqual(original);
  });

  it('does not change authoritative email classification', () => {
    const result = validate(claims({
      email: 'Player@GMAIL.COM',
      name: 'Synthetic Player',
    }));

    expect(result).toEqual({
      subject: '123456789012345678901',
      email: 'player@gmail.com',
      emailOwnership: 'GOOGLE_AUTHORITATIVE',
      fullName: 'Synthetic Player',
    });
  });
});
