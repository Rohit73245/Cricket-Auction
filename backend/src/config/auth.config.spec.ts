import { describe, expect, it } from 'vitest';

import {
  AuthConfigurationError,
  parseAuthConfig,
} from './auth.config.js';

// Synthetic test credentials only.
// Never load the actual environment file here.

const TEST_SECRET =
  '9c1d8a73f40e2b65a7d3198c6f50b2e4'
  + 'e831c9f47a625db09f2e4c71b8a563d0'
  + 'd52a7c9e10b483f6c81d3a957e026bf4'
  + '4e6b9d21a83f70c5b62e194ad057c38f';

type TestEnvironment =
  Record<string, string | undefined>;

function makeEnv(
  overrides: TestEnvironment = {},
): TestEnvironment {
  return {
    AUTH_JWT_SECRET: TEST_SECRET,
    ...overrides,
  };
}

function productionEnv(
  overrides: TestEnvironment = {},
): TestEnvironment {
  return makeEnv({
    NODE_ENV: 'production',
    FRONTEND_URL: 'https://auction.example.com',
    ...overrides,
  });
}

function smtpEnv(
  overrides: TestEnvironment = {},
): TestEnvironment {
  return makeEnv({
    SMTP_HOST: 'smtp.example.com',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: 'test@example.com',
    SMTP_PASSWORD: 'synthetic-test-password',
    MAIL_FROM: 'Cricket Auction <test@example.com>',
    ...overrides,
  });
}

describe('Authentication configuration', () => {
  describe('Default configuration', () => {
    it('uses the approved development defaults', () => {
      const config = parseAuthConfig(makeEnv());

      expect(config.environment).toBe('development');
      expect(config.port).toBe(3000);

      expect(config.frontendOrigin)
        .toBe('http://localhost:4200');

      expect(config.jwt.issuer)
        .toBe('cricket-auction-api');

      expect(config.jwt.audience)
        .toBe('cricket-auction-web');

      expect(config.jwt.accessTokenTtlSeconds)
        .toBe(900);

      expect(config.refreshTokenTtlSeconds)
        .toBe(2592000);

      expect(config.emailVerificationTtlSeconds)
        .toBe(86400);

      expect(config.passwordResetTtlSeconds)
        .toBe(900);

      expect(config.cookie).toEqual({
        secure: false,
        httpOnly: true,
        sameSite: 'lax',
      });

      expect(config.google).toBeNull();
      expect(config.smtp).toBeNull();
    });

    it('accepts explicit JWT issuer and audience', () => {
      const config = parseAuthConfig(makeEnv({
        AUTH_JWT_ISSUER: 'test-issuer',
        AUTH_JWT_AUDIENCE: 'test-audience',
      }));

      expect(config.jwt.issuer).toBe('test-issuer');
      expect(config.jwt.audience).toBe('test-audience');
    });

    it('does not mutate the supplied environment', () => {
      const env = makeEnv({
        FRONTEND_URL: ' http://localhost:4200 ',
      });

      const original = { ...env };

      parseAuthConfig(Object.freeze(env));

      expect(env).toEqual(original);
    });
  });

  describe('Application environment', () => {
    it.each([
      'development',
      'test',
    ])('accepts %s', (value) => {
      expect(parseAuthConfig(makeEnv({
        NODE_ENV: value,
      })).environment).toBe(value);
    });

    it('accepts production with secure configuration', () => {
      expect(parseAuthConfig(
        productionEnv(),
      ).environment).toBe('production');
    });

    it.each([
      'staging',
      'prod',
      'Development',
      'unknown',
    ])('rejects invalid environment %s', (value) => {
      expect(() => parseAuthConfig(makeEnv({
        NODE_ENV: value,
      }))).toThrow(/NODE_ENV/);
    });
  });

  describe('Server port', () => {
    it.each([
      ['1', 1],
      ['3001', 3001],
      ['65535', 65535],
    ])('accepts port %s', (raw, expected) => {
      expect(parseAuthConfig(makeEnv({
        PORT: String(raw),
      })).port).toBe(expected);
    });

    it.each([
      '0',
      '-1',
      '65536',
      '3000.5',
      '3e3',
      'abc',
      '99999999999999999999',
    ])('rejects invalid port %s', (value) => {
      expect(() => parseAuthConfig(makeEnv({
        PORT: value,
      }))).toThrow(/PORT/);
    });
  });

  describe('JWT secret', () => {
    it.each([
      undefined,
      '',
      '   ',
    ])('rejects a missing or empty secret', (value) => {
      expect(() => parseAuthConfig(makeEnv({
        AUTH_JWT_SECRET: value,
      }))).toThrow(/AUTH_JWT_SECRET/);
    });

    it.each([
      'short-secret',
      'a'.repeat(127),
      'a'.repeat(129),
      'z'.repeat(128),
      '0'.repeat(128),
      'ab'.repeat(64),
    ])('rejects malformed or obvious weak secrets', (value) => {
      expect(() => parseAuthConfig(makeEnv({
        AUTH_JWT_SECRET: value,
      }))).toThrow(AuthConfigurationError);
    });

    it('accepts a correctly formatted synthetic secret', () => {
      expect(
        parseAuthConfig(makeEnv()).jwt.secret,
      ).toBe(TEST_SECRET);
    });
  });

  describe('Frontend origin', () => {
    it.each([
      ['http://localhost:4200', 'http://localhost:4200'],
      ['http://127.0.0.1:4200', 'http://127.0.0.1:4200'],
      ['https://auction.example.com/', 'https://auction.example.com'],
    ])('normalizes origin %s', (raw, expected) => {
      expect(parseAuthConfig(makeEnv({
        FRONTEND_URL: raw,
      })).frontendOrigin).toBe(expected);
    });

    it.each([
      'not-a-url',
      'localhost:4200',
      'ftp://example.com',
      'javascript:alert(1)',
      'https://user:password@example.com',
      'https://example.com/auction',
      'https://example.com/?token=test',
      'https://example.com/#section',
      '*',
    ])('rejects an invalid frontend origin', (value) => {
      expect(() => parseAuthConfig(makeEnv({
        FRONTEND_URL: value,
      }))).toThrow(/FRONTEND_URL/);
    });
  });

  describe('Production security', () => {
    it('enables secure cookies by default', () => {
      expect(parseAuthConfig(
        productionEnv(),
      ).cookie.secure).toBe(true);
    });

    it('rejects explicitly insecure cookies', () => {
      expect(() => parseAuthConfig(productionEnv({
        AUTH_COOKIE_SECURE: 'false',
      }))).toThrow(/AUTH_COOKIE_SECURE/);
    });

    it('rejects a missing frontend origin', () => {
      expect(() => parseAuthConfig(productionEnv({
        FRONTEND_URL: undefined,
      }))).toThrow(/FRONTEND_URL/);
    });

    it('rejects HTTP frontend origins', () => {
      expect(() => parseAuthConfig(productionEnv({
        FRONTEND_URL: 'http://auction.example.com',
      }))).toThrow(/FRONTEND_URL/);
    });

    it('accepts explicit secure cookies', () => {
      expect(parseAuthConfig(productionEnv({
        AUTH_COOKIE_SECURE: 'true',
      })).cookie.secure).toBe(true);
    });

    it.each([
      'yes',
      '1',
      'TRUE',
      'no',
      '0',
    ])('rejects invalid cookie boolean %s', (value) => {
      expect(() => parseAuthConfig(makeEnv({
        AUTH_COOKIE_SECURE: value,
      }))).toThrow(/AUTH_COOKIE_SECURE/);
    });
  });

  describe('Authentication token lifetimes', () => {
    const limits = [
      {
        key: 'AUTH_ACCESS_TOKEN_TTL_SECONDS',
        min: 60,
        max: 900,
        read: (config: ReturnType<typeof parseAuthConfig>) =>
          config.jwt.accessTokenTtlSeconds,
      },
      {
        key: 'AUTH_REFRESH_TOKEN_TTL_SECONDS',
        min: 3600,
        max: 2592000,
        read: (config: ReturnType<typeof parseAuthConfig>) =>
          config.refreshTokenTtlSeconds,
      },
      {
        key: 'AUTH_EMAIL_VERIFICATION_TTL_SECONDS',
        min: 60,
        max: 86400,
        read: (config: ReturnType<typeof parseAuthConfig>) =>
          config.emailVerificationTtlSeconds,
      },
      {
        key: 'AUTH_PASSWORD_RESET_TTL_SECONDS',
        min: 60,
        max: 900,
        read: (config: ReturnType<typeof parseAuthConfig>) =>
          config.passwordResetTtlSeconds,
      },
    ];

    for (const limit of limits) {
      describe(limit.key, () => {
        it('accepts the minimum lifetime', () => {
          const config = parseAuthConfig(makeEnv({
            [limit.key]: String(limit.min),
          }));

          expect(limit.read(config)).toBe(limit.min);
        });

        it('accepts the maximum lifetime', () => {
          const config = parseAuthConfig(makeEnv({
            [limit.key]: String(limit.max),
          }));

          expect(limit.read(config)).toBe(limit.max);
        });

        it('rejects a value below the minimum', () => {
          expect(() => parseAuthConfig(makeEnv({
            [limit.key]: String(limit.min - 1),
          }))).toThrow(limit.key);
        });

        it('rejects a value above the maximum', () => {
          expect(() => parseAuthConfig(makeEnv({
            [limit.key]: String(limit.max + 1),
          }))).toThrow(limit.key);
        });

        it.each([
          '-1',
          '1.5',
          'abc',
          '1e3',
          '99999999999999999999',
        ])('rejects invalid lifetime %s', (value) => {
          expect(() => parseAuthConfig(makeEnv({
            [limit.key]: value,
          }))).toThrow(limit.key);
        });
      });
    }
  });

  describe('Google configuration', () => {
    it.each([
      undefined,
      '',
      '   ',
    ])('disables unconfigured Google authentication', (value) => {
      expect(parseAuthConfig(makeEnv({
        GOOGLE_CLIENT_ID: value,
      })).google).toBeNull();
    });

    it('accepts a correctly formatted client ID', () => {
      const clientId =
        '123456789-test.apps.googleusercontent.com';

      expect(parseAuthConfig(makeEnv({
        GOOGLE_CLIENT_ID: clientId,
      })).google).toEqual({ clientId });
    });

    it.each([
      'invalid',
      'https://example.com',
      'test.apps.googleusercontent.com.evil.com',
      'test client.apps.googleusercontent.com',
    ])('rejects malformed Google client IDs', (value) => {
      expect(() => parseAuthConfig(makeEnv({
        GOOGLE_CLIENT_ID: value,
      }))).toThrow(/GOOGLE_CLIENT_ID/);
    });
  });

  describe('SMTP configuration', () => {
    it('disables completely empty SMTP configuration', () => {
      expect(parseAuthConfig(makeEnv({
        SMTP_HOST: '',
        SMTP_PORT: '',
        SMTP_SECURE: '',
        SMTP_USER: '',
        SMTP_PASSWORD: '',
        MAIL_FROM: '',
      })).smtp).toBeNull();
    });

    it('accepts complete SMTP configuration', () => {
      expect(parseAuthConfig(smtpEnv()).smtp).toEqual({
        host: 'smtp.example.com',
        port: 587,
        secure: false,
        user: 'test@example.com',
        password: 'synthetic-test-password',
        from: 'Cricket Auction <test@example.com>',
      });
    });

    it('accepts implicit TLS configuration', () => {
      const config = parseAuthConfig(smtpEnv({
        SMTP_PORT: '465',
        SMTP_SECURE: 'true',
      }));

      expect(config.smtp?.port).toBe(465);
      expect(config.smtp?.secure).toBe(true);
    });

    it.each([
      'SMTP_HOST',
      'SMTP_PORT',
      'SMTP_SECURE',
      'SMTP_USER',
      'SMTP_PASSWORD',
      'MAIL_FROM',
    ])('rejects missing SMTP setting %s', (key) => {
      expect(() => parseAuthConfig(smtpEnv({
        [key]: undefined,
      }))).toThrow(key);
    });

    it.each([
      '0',
      '-1',
      '65536',
      '587.5',
      'abc',
    ])('rejects invalid SMTP port %s', (value) => {
      expect(() => parseAuthConfig(smtpEnv({
        SMTP_PORT: value,
      }))).toThrow(/SMTP_PORT/);
    });

    it('rejects an invalid SMTP boolean', () => {
      expect(() => parseAuthConfig(smtpEnv({
        SMTP_SECURE: 'yes',
      }))).toThrow(/SMTP_SECURE/);
    });

    it('preserves whitespace in SMTP passwords', () => {
      const password = ' synthetic password ';

      expect(parseAuthConfig(smtpEnv({
        SMTP_PASSWORD: password,
      })).smtp?.password).toBe(password);
    });

    it('rejects whitespace-only SMTP passwords', () => {
      expect(() => parseAuthConfig(smtpEnv({
        SMTP_PASSWORD: '   ',
      }))).toThrow(/SMTP_PASSWORD/);
    });
  });

  describe('Configuration immutability', () => {
    it('freezes root and nested configuration objects', () => {
      const config = parseAuthConfig(smtpEnv({
        GOOGLE_CLIENT_ID:
          'test.apps.googleusercontent.com',
      }));

      expect(Object.isFrozen(config)).toBe(true);
      expect(Object.isFrozen(config.jwt)).toBe(true);
      expect(Object.isFrozen(config.cookie)).toBe(true);
      expect(Object.isFrozen(config.google)).toBe(true);
      expect(Object.isFrozen(config.smtp)).toBe(true);
    });
  });

  describe('Credential protection', () => {
    it('does not expose malformed JWT secrets in errors', () => {
      const secret = 'synthetic-sensitive-invalid-secret';

      let caught: unknown;

      try {
        parseAuthConfig(makeEnv({
          AUTH_JWT_SECRET: secret,
        }));
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(AuthConfigurationError);
      expect(String(caught)).toContain('AUTH_JWT_SECRET');
      expect(String(caught)).not.toContain(secret);
    });

    it('does not expose credentials from invalid URLs', () => {
      const secret = 'synthetic-url-password';

      let caught: unknown;

      try {
        parseAuthConfig(makeEnv({
          FRONTEND_URL:
            `https://user:${secret}@example.com`,
        }));
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(AuthConfigurationError);
      expect(String(caught)).toContain('FRONTEND_URL');
      expect(String(caught)).not.toContain(secret);
    });

    it('does not expose SMTP passwords in errors', () => {
      const secret = 'synthetic-private-smtp-password';

      let caught: unknown;

      try {
        parseAuthConfig(smtpEnv({
          SMTP_PASSWORD: secret,
          SMTP_PORT: 'invalid',
        }));
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(AuthConfigurationError);
      expect(String(caught)).toContain('SMTP_PORT');
      expect(String(caught)).not.toContain(secret);
    });
  });
});


describe('Authentication configuration security hardening', () => {
  describe('Predictable JWT secrets', () => {
    it.each([
      '0123456789abcdef'.repeat(8),
      'abcdef0123456789'.repeat(8),
      '0123456789abcdef0123456789abcdef'.repeat(4),
      '0123456789abcdef'.repeat(4)
        + '0123456789ABCDEF'.repeat(4),
      '0123456789abcdefabcdef0123456789'.repeat(4),
      '0123456789abcdef'.repeat(2)
        + 'fedcba9876543210'.repeat(2)
        + '0123456789abcdef'.repeat(2)
        + 'fedcba9876543210'.repeat(2),
    ])('rejects predictable repeating secrets', (value) => {
      expect(() => parseAuthConfig(makeEnv({
        AUTH_JWT_SECRET: value,
      }))).toThrow(/AUTH_JWT_SECRET/);
    });
  });

  describe('Strict frontend origin syntax', () => {
    it.each([
      'https:example.com',
      'https:/example.com',
      'https:///example.com',
      'https://example.com/../',
      'https://example.com/./',
      'https://example.com/path/..',
      'https://example.com/?',
      'https://example.com/#',
      'https://example.com\\',
      'https://exam\tple.com',
      'https://example.com\n.evil.com',
      'https://example.com//',
    ])('rejects ambiguous frontend origins', (value) => {
      expect(() => parseAuthConfig(makeEnv({
        FRONTEND_URL: value,
      }))).toThrow(/FRONTEND_URL/);
    });

    it.each([
      'http://localhost:4200',
      'http://127.0.0.1:4200',
      'http://[::1]:4200',
      'https://auction.example.com',
      'https://auction.example.com/',
    ])('preserves valid frontend origins', (value) => {
      expect(parseAuthConfig(makeEnv({
        FRONTEND_URL: value,
      })).frontendOrigin).toBe(new URL(value).origin);
    });
  });
});
