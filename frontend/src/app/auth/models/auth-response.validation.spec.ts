import { describe, expect, it } from 'vitest';

import {
  AuthResponseValidationError,
  parseAccessCredentialsResponse,
  parseForgotPasswordResponse,
  parseGoogleAuthenticationResponse,
  parseGoogleChallengeResponse,
  parseGoogleEnrollmentResponse,
  parseLogoutResponse,
  parseOwnAccountResponse,
  parseResendVerificationResponse,
  parseResetPasswordResponse,
  parseVerifyEmailResponse,
} from './auth-response.validation';

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const OTHER_USER_ID =
  '22222222-2222-4222-8222-222222222222';

const TIMESTAMP = '2026-12-11T12:00:00.000Z';

const SYNTHETIC_TOKEN = 'fixture.header.signature';

const credentials = {
  userId: USER_ID,
  accessToken: SYNTHETIC_TOKEN,
  tokenType: 'Bearer',
  expiresIn: 900,
} as const;

const account = {
  id: USER_ID,
  fullName: 'Fixture User',
  username: 'fixture_user',
  email: 'fixture@example.invalid',
  emailVerified: false,
  createdAt: TIMESTAMP,
  updatedAt: TIMESTAMP,
} as const;

const challenge = {
  nonce: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  expiresAt: TIMESTAMP,
};

const authenticated = {
  status: 'AUTHENTICATED',
  ...credentials,
} as const;

const registrationRequired = {
  status: 'REGISTRATION_REQUIRED',
  token: 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA',
  expiresAt: TIMESTAMP,
  fullName: 'Fixture User',
} as const;

const enrollment = {
  ...authenticated,
  account,
};

type Parser = (value: unknown) => unknown;

function expectInvalid(
  parser: Parser,
  value: unknown,
): void {
  let caught: unknown;

  try {
    parser(value);
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(
    AuthResponseValidationError,
  );

  expect(caught).toMatchObject({
    name: 'AuthResponseValidationError',
    message: 'Invalid authentication response.',
  });

  expect(
    Object.prototype.hasOwnProperty.call(
      caught,
      'cause',
    ),
  ).toBe(false);
}

describe('authentication response validation', () => {
  describe('access credentials', () => {
    it('accepts valid credentials', () => {
      expect(
        parseAccessCredentialsResponse(credentials),
      ).toEqual(credentials);
    });

    it('returns a separate response object', () => {
      expect(
        parseAccessCredentialsResponse(credentials),
      ).not.toBe(credentials);
    });

    it.each([60, 61, 899, 900])(
      'accepts expiry of %s seconds',
      (expiresIn) => {
        expect(
          parseAccessCredentialsResponse({
            ...credentials,
            expiresIn,
          }).expiresIn,
        ).toBe(expiresIn);
      },
    );

    it.each([
      0,
      -1,
      59,
      901,
      60.5,
      NaN,
      Infinity,
      '900',
      null,
      undefined,
    ])('rejects invalid expiry %s', (expiresIn) => {
      expectInvalid(
        parseAccessCredentialsResponse,
        { ...credentials, expiresIn },
      );
    });

    it.each([
      '',
      ' ',
      'not-a-jwt',
      'a.b',
      'a.b.c.d',
      'a..c',
      'a.b.c=',
      'a.b.c ',
      'a.b.\nc',
      null,
      123,
    ])('rejects invalid token format %s', (accessToken) => {
      expectInvalid(
        parseAccessCredentialsResponse,
        { ...credentials, accessToken },
      );
    });

    it.each([
      'bearer',
      'Basic',
      '',
      null,
      undefined,
    ])('rejects invalid token type %s', (tokenType) => {
      expectInvalid(
        parseAccessCredentialsResponse,
        { ...credentials, tokenType },
      );
    });

    it.each([
      '',
      'invalid-uuid',
      '11111111-1111-1111-8111-111111111111',
      '11111111-1111-4111-1111-111111111111',
      null,
      123,
    ])('rejects invalid user ID %s', (userId) => {
      expectInvalid(
        parseAccessCredentialsResponse,
        { ...credentials, userId },
      );
    });

    it.each(Object.keys(credentials))(
      'rejects missing property %s',
      (key) => {
        const incomplete: Record<string, unknown> = {
          ...credentials,
        };

        delete incomplete[key];

        expectInvalid(
          parseAccessCredentialsResponse,
          incomplete,
        );
      },
    );

    it.each([
      'refreshToken',
      'passwordHash',
      'sessionId',
      'browserBinding',
      'unexpected',
    ])('rejects unexpected property %s', (key) => {
      expectInvalid(
        parseAccessCredentialsResponse,
        {
          ...credentials,
          [key]: 'synthetic-private-value',
        },
      );
    });
  });

  describe('response object boundaries', () => {
    it.each([
      null,
      undefined,
      true,
      123,
      'response',
      [],
      {},
    ])('rejects malformed response %s', (value) => {
      expectInvalid(
        parseAccessCredentialsResponse,
        value,
      );
    });

    it('rejects inherited credential properties', () => {
      expectInvalid(
        parseAccessCredentialsResponse,
        Object.create(credentials),
      );
    });

    it('rejects unexpected symbol properties', () => {
      expectInvalid(
        parseAccessCredentialsResponse,
        {
          ...credentials,
          [Symbol('unexpected')]: true,
        },
      );
    });

    it('rejects non-enumerable extra properties', () => {
      const value = { ...credentials };

      Object.defineProperty(value, 'hidden', {
        value: 'synthetic-private-value',
      });

      expectInvalid(
        parseAccessCredentialsResponse,
        value,
      );
    });

    it('rejects accessors without invoking them', () => {
      let invoked = false;

      const value = { ...credentials };

      Object.defineProperty(value, 'accessToken', {
        get() {
          invoked = true;
          return SYNTHETIC_TOKEN;
        },
      });

      expectInvalid(
        parseAccessCredentialsResponse,
        value,
      );

      expect(invoked).toBe(false);
    });

    it('accepts a null-prototype data record', () => {
      const value = Object.assign(
        Object.create(null),
        credentials,
      );

      expect(
        parseAccessCredentialsResponse(value),
      ).toEqual(credentials);
    });
  });

  describe('account responses', () => {
    it('accepts a valid unverified account', () => {
      expect(
        parseOwnAccountResponse(account),
      ).toEqual(account);
    });

    it('accepts a verified account', () => {
      expect(
        parseOwnAccountResponse({
          ...account,
          emailVerified: true,
        }).emailVerified,
      ).toBe(true);
    });

    it('returns a separate account object', () => {
      expect(
        parseOwnAccountResponse(account),
      ).not.toBe(account);
    });

    it.each(Object.keys(account))(
      'rejects missing account property %s',
      (key) => {
        const incomplete: Record<string, unknown> = {
          ...account,
        };

        delete incomplete[key];

        expectInvalid(
          parseOwnAccountResponse,
          incomplete,
        );
      },
    );

    it.each([
      'fullName',
      'username',
      'email',
    ])('rejects empty account property %s', (key) => {
      expectInvalid(
        parseOwnAccountResponse,
        { ...account, [key]: '   ' },
      );
    });

    it.each([
      'true',
      1,
      null,
      undefined,
    ])('rejects invalid verification flag %s', (emailVerified) => {
      expectInvalid(
        parseOwnAccountResponse,
        { ...account, emailVerified },
      );
    });

    it.each([
      '',
      'invalid',
      '2026-12-11',
      '2026-12-11T12:00:00Z',
      '2026-12-11T12:00:00.000+00:00',
      '2026-02-30T12:00:00.000Z',
      '2026-13-11T12:00:00.000Z',
      null,
      123,
    ])('rejects invalid timestamp %s', (timestamp) => {
      expectInvalid(
        parseOwnAccountResponse,
        { ...account, createdAt: timestamp },
      );

      expectInvalid(
        parseOwnAccountResponse,
        { ...account, updatedAt: timestamp },
      );
    });

    it('rejects internal account credentials', () => {
      expectInvalid(
        parseOwnAccountResponse,
        {
          ...account,
          passwordHash: 'synthetic-private-value',
        },
      );
    });
  });

  describe('email verification and password reset', () => {
    it('accepts successful email verification', () => {
      expect(
        parseVerifyEmailResponse({ verified: true }),
      ).toEqual({ verified: true });
    });

    it('accepts successful password reset', () => {
      expect(
        parseResetPasswordResponse({ reset: true }),
      ).toEqual({ reset: true });
    });

    it.each([false, 'true', 1, null, undefined])(
      'rejects invalid success flag %s',
      (value) => {
        expectInvalid(
          parseVerifyEmailResponse,
          { verified: value },
        );

        expectInvalid(
          parseResetPasswordResponse,
          { reset: value },
        );
      },
    );

    it('rejects unexpected verification credentials', () => {
      expectInvalid(
        parseVerifyEmailResponse,
        {
          verified: true,
          accessToken: SYNTHETIC_TOKEN,
        },
      );
    });

    it('rejects unexpected password reset credentials', () => {
      expectInvalid(
        parseResetPasswordResponse,
        {
          reset: true,
          accessToken: SYNTHETIC_TOKEN,
        },
      );
    });
  });

  describe.each([
    [
      'resend verification',
      parseResendVerificationResponse,
    ],
    [
      'forgot password',
      parseForgotPasswordResponse,
    ],
  ] as const)('%s response', (_label, parser) => {
    it('accepts a generic message', () => {
      const value = {
        message: 'Synthetic generic response.',
      };

      expect(parser(value)).toEqual(value);
    });

    it.each(['', ' ', null, 123, undefined])(
      'rejects invalid message %s',
      (message) => {
        expectInvalid(parser, { message });
      },
    );

    it('rejects extra account information', () => {
      expectInvalid(parser, {
        message: 'Synthetic generic response.',
        accountExists: true,
      });
    });

    it('rejects missing message', () => {
      expectInvalid(parser, {});
    });
  });

  describe('Google challenge responses', () => {
    it('accepts a valid challenge', () => {
      expect(
        parseGoogleChallengeResponse(challenge),
      ).toEqual(challenge);
    });

    it.each(['', ' ', null, 123])(
      'rejects invalid nonce %s',
      (nonce) => {
        expectInvalid(
          parseGoogleChallengeResponse,
          { ...challenge, nonce },
        );
      },
    );

    it('rejects an invalid expiry timestamp', () => {
      expectInvalid(
        parseGoogleChallengeResponse,
        { ...challenge, expiresAt: 'invalid' },
      );
    });

    it('rejects browser-binding credentials', () => {
      expectInvalid(
        parseGoogleChallengeResponse,
        {
          ...challenge,
          browserBinding: 'synthetic-private-value',
        },
      );
    });
  });

  describe('Google authentication responses', () => {
    it('accepts authenticated response', () => {
      expect(
        parseGoogleAuthenticationResponse(authenticated),
      ).toEqual(authenticated);
    });

    it('accepts registration-required response', () => {
      expect(
        parseGoogleAuthenticationResponse(
          registrationRequired,
        ),
      ).toEqual(registrationRequired);
    });

    it.each([
      null,
      undefined,
      'authenticated',
      'UNKNOWN',
      123,
    ])('rejects invalid status %s', (status) => {
      expectInvalid(
        parseGoogleAuthenticationResponse,
        { ...authenticated, status },
      );
    });

    it('rejects mixed response variants', () => {
      expectInvalid(
        parseGoogleAuthenticationResponse,
        {
          ...registrationRequired,
          ...credentials,
        },
      );
    });

    it('rejects invalid enrollment token', () => {
      expectInvalid(
        parseGoogleAuthenticationResponse,
        { ...registrationRequired, token: '' },
      );
    });

    it('rejects invalid enrollment expiry', () => {
      expectInvalid(
        parseGoogleAuthenticationResponse,
        {
          ...registrationRequired,
          expiresAt: 'invalid',
        },
      );
    });

    it('rejects malformed access credentials', () => {
      expectInvalid(
        parseGoogleAuthenticationResponse,
        { ...authenticated, expiresIn: 0 },
      );
    });

    it('rejects status accessors without invoking them', () => {
      let invoked = false;

      const value = { ...authenticated };

      Object.defineProperty(value, 'status', {
        get() {
          invoked = true;
          return 'AUTHENTICATED';
        },
      });

      expectInvalid(
        parseGoogleAuthenticationResponse,
        value,
      );

      expect(invoked).toBe(false);
    });
  });

  describe('Google enrollment responses', () => {
    it('accepts matching account and credentials', () => {
      expect(
        parseGoogleEnrollmentResponse(enrollment),
      ).toEqual(enrollment);
    });

    it('returns a separate nested account object', () => {
      expect(
        parseGoogleEnrollmentResponse(enrollment).account,
      ).not.toBe(account);
    });

    it('rejects mismatched account identity', () => {
      expectInvalid(
        parseGoogleEnrollmentResponse,
        {
          ...enrollment,
          account: {
            ...account,
            id: OTHER_USER_ID,
          },
        },
      );
    });

    it('rejects invalid nested account', () => {
      expectInvalid(
        parseGoogleEnrollmentResponse,
        {
          ...enrollment,
          account: {
            ...account,
            emailVerified: 'true',
          },
        },
      );
    });

    it('rejects incorrect status', () => {
      expectInvalid(
        parseGoogleEnrollmentResponse,
        {
          ...enrollment,
          status: 'REGISTRATION_REQUIRED',
        },
      );
    });

    it('rejects missing account', () => {
      expectInvalid(
        parseGoogleEnrollmentResponse,
        authenticated,
      );
    });

    it('rejects unexpected nested credentials', () => {
      expectInvalid(
        parseGoogleEnrollmentResponse,
        {
          ...enrollment,
          account: {
            ...account,
            passwordHash: 'synthetic-private-value',
          },
        },
      );
    });
  });

  describe('logout responses', () => {
    it('accepts an empty HTTP response', () => {
      expect(
        parseLogoutResponse(null),
      ).toBeUndefined();
    });

    it.each([
      undefined,
      '',
      {},
      [],
      true,
      0,
    ])('rejects unexpected logout body %s', (value) => {
      expectInvalid(parseLogoutResponse, value);
    });
  });

  describe('error sanitization', () => {
    it('does not expose rejected credential values', () => {
      const privateValue = 'synthetic-private-marker';

      try {
        parseAccessCredentialsResponse({
          ...credentials,
          refreshToken: privateValue,
        });

        throw new Error('Expected rejection.');
      } catch (error) {
        expect(error).toBeInstanceOf(
          AuthResponseValidationError,
        );

        expect(String(error)).not.toContain(privateValue);

        expect(String(error)).not.toContain(
          SYNTHETIC_TOKEN,
        );

        expect(JSON.stringify(error)).not.toContain(
          privateValue,
        );

        expect(JSON.stringify(error)).not.toContain(
          SYNTHETIC_TOKEN,
        );
      }
    });
  });
});


describe('Google verified full-name response contract', () => {
  it.each([
    null,
    'AB',
    'Fixture User',
    'रोहित भोसले',
    'José García',
    '山田 太郎',
    "Anne-Marie O'Connor",
    'A'.repeat(100),
    '😀'.repeat(100),
  ])('accepts canonical full name %#', (fullName) => {
    const value = {
      ...registrationRequired,
      fullName,
    };

    expect(
      parseGoogleAuthenticationResponse(value),
    ).toEqual(value);
  });

  it.each([
    undefined,
    '',
    ' ',
    'A',
    '😀',
    ' Fixture User',
    'Fixture User ',
    '\tFixture User',
    'Fixture\nUser',
    'Fixture\rUser',
    'Fixture\u0000User',
    'Fixture\u007fUser',
    '\uD800Name',
    'Name\uDC00',
    'A'.repeat(101),
    '😀'.repeat(101),
    123,
    true,
    false,
    {},
    [],
    ['Fixture User'],
    new String('Fixture User'),
  ].map((value) => [value]))(
    'rejects malformed or noncanonical full name %#',
    (fullName) => {
      expectInvalid(
        parseGoogleAuthenticationResponse,
        {
          ...registrationRequired,
          fullName,
        },
      );
    },
  );

  it('rejects an omitted full-name field', () => {
    const value: Record<string, unknown> = {
      ...registrationRequired,
    };

    delete value['fullName'];

    expectInvalid(
      parseGoogleAuthenticationResponse,
      value,
    );
  });

  it('rejects a full-name accessor without invoking it', () => {
    let invoked = false;

    const value = { ...registrationRequired };

    Object.defineProperty(value, 'fullName', {
      get() {
        invoked = true;
        return 'Fixture User';
      },
    });

    expectInvalid(
      parseGoogleAuthenticationResponse,
      value,
    );

    expect(invoked).toBe(false);
  });

  it('rejects inherited full-name data', () => {
    const value: Record<string, unknown> = {
      ...registrationRequired,
    };

    delete value['fullName'];

    Object.setPrototypeOf(value, {
      fullName: 'Fixture User',
    });

    expectInvalid(
      parseGoogleAuthenticationResponse,
      value,
    );
  });

  it('rejects a non-enumerable full-name field', () => {
    const value = { ...registrationRequired };

    Object.defineProperty(value, 'fullName', {
      enumerable: false,
    });

    expectInvalid(
      parseGoogleAuthenticationResponse,
      value,
    );
  });

  it('accepts a null-prototype response record', () => {
    const value = Object.assign(
      Object.create(null),
      registrationRequired,
    );

    expect(
      parseGoogleAuthenticationResponse(value),
    ).toEqual(registrationRequired);
  });

  it.each([
    'email',
    'subject',
    'browserBinding',
    'refreshToken',
    'passwordHash',
    'accessToken',
    'givenName',
    'role',
  ])('rejects additional field %s', (key) => {
    expectInvalid(
      parseGoogleAuthenticationResponse,
      {
        ...registrationRequired,
        [key]: 'synthetic-private-value',
      },
    );
  });

  it('rejects name data in the authenticated variant', () => {
    expectInvalid(
      parseGoogleAuthenticationResponse,
      {
        ...authenticated,
        fullName: 'Fixture User',
      },
    );
  });

  it('does not expose rejected name or token data', () => {
    const marker = 'synthetic-private-name-marker';

    let caught: unknown;

    try {
      parseGoogleAuthenticationResponse({
        ...registrationRequired,
        fullName: marker + '\u0000',
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(
      AuthResponseValidationError,
    );

    expect(String(caught)).not.toContain(marker);

    expect(String(caught)).not.toContain(
      registrationRequired.token,
    );

    expect(JSON.stringify(caught)).not.toContain(marker);

    expect(JSON.stringify(caught)).not.toContain(
      registrationRequired.token,
    );
  });
});


describe('Enumerable authentication response properties', () => {
  it.each(Object.keys(credentials))(
    'rejects a hidden required credential property %s',
    (key) => {
      const value = { ...credentials };

      Object.defineProperty(value, key, {
        enumerable: false,
      });

      expectInvalid(
        parseAccessCredentialsResponse,
        value,
      );
    },
  );

  it.each(Object.keys(registrationRequired))(
    'rejects a hidden Google registration property %s',
    (key) => {
      const value = { ...registrationRequired };

      Object.defineProperty(value, key, {
        enumerable: false,
      });

      expectInvalid(
        parseGoogleAuthenticationResponse,
        value,
      );
    },
  );

  it.each(Object.keys(authenticated))(
    'rejects a hidden Google authenticated property %s',
    (key) => {
      const value = { ...authenticated };

      Object.defineProperty(value, key, {
        enumerable: false,
      });

      expectInvalid(
        parseGoogleAuthenticationResponse,
        value,
      );
    },
  );

  it('accepts frozen enumerable credentials', () => {
    const value = Object.freeze({ ...credentials });

    expect(
      parseAccessCredentialsResponse(value),
    ).toEqual(credentials);
  });

  it('accepts a frozen Google registration response', () => {
    const value = Object.freeze({
      ...registrationRequired,
    });

    expect(
      parseGoogleAuthenticationResponse(value),
    ).toEqual(registrationRequired);
  });

  it('accepts a frozen Google authenticated response', () => {
    const value = Object.freeze({ ...authenticated });

    expect(
      parseGoogleAuthenticationResponse(value),
    ).toEqual(authenticated);
  });

  it('accepts a normal JSON registration response', () => {
    const value = JSON.parse(
      JSON.stringify(registrationRequired),
    );

    expect(
      parseGoogleAuthenticationResponse(value),
    ).toEqual(registrationRequired);
  });
});
