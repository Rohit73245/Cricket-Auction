import {
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import {
  AuthEmailTemplateService,
  AUTH_EMAIL_ROUTES,
  type AuthEmailPurpose,
  type AuthEmailTemplateInput,
} from './auth-email-template.service.js';

const NOW = Date.parse(
  '2026-12-10T12:00:00.000Z',
);

const TOKEN = Buffer.alloc(
  32,
  42,
).toString('base64url');

const ORIGIN = 'https://auction.example.test';

const UNAVAILABLE =
  'Email delivery temporarily unavailable. Please try again.';

const CONFIG = {
  environment: 'production',
  frontendOrigin: ORIGIN,
  emailVerificationTtlSeconds: 86400,
  passwordResetTtlSeconds: 900,
} as AuthConfig;

const INPUT: AuthEmailTemplateInput = {
  to: 'recipient@example.test',
  token: TOKEN,
  expiresAt: new Date(
    NOW + 60000,
  ).toISOString(),
};

function fixture(
  patch: Partial<AuthConfig> = {},
) {
  return new AuthEmailTemplateService({
    ...CONFIG,
    ...patch,
  });
}

function extractLink(text: string): URL {
  const links = text.split('\n').filter(
    (line) => /^https?:\/\//.test(line),
  );

  expect(links).toHaveLength(1);

  return new URL(links[0]);
}

describe('AuthEmailTemplateService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('uses the approved internal route mapping', () => {
    expect(AUTH_EMAIL_ROUTES).toEqual({
      EMAIL_VERIFICATION: '/auth/verify-email',
      PASSWORD_RESET: '/auth/reset-password',
    });

    expect(
      Object.isFrozen(AUTH_EMAIL_ROUTES),
    ).toBe(true);
  });

  it.each([
    [
      'EMAIL_VERIFICATION',
      '/auth/verify-email',
      'Verify your Cricket Auction email',
    ],
    [
      'PASSWORD_RESET',
      '/auth/reset-password',
      'Reset your Cricket Auction password',
    ],
  ] as const)(
    'builds a purpose-specific email for %s',
    (purpose, route, subject) => {
      const message = fixture().build(
        purpose,
        INPUT,
      );

      const link = extractLink(message.text);

      expect(message.to).toBe(INPUT.to);
      expect(message.subject).toBe(subject);
      expect(link.origin).toBe(ORIGIN);
      expect(link.pathname).toBe(route);
      expect(link.search).toBe('');
      expect(link.username).toBe('');
      expect(link.password).toBe('');

      expect(
        new URLSearchParams(
          link.hash.slice(1),
        ).get('token'),
      ).toBe(TOKEN);

      expect(
        [...new URLSearchParams(
          link.hash.slice(1),
        ).keys()],
      ).toEqual(['token']);
    },
  );

  it('places the token only in the URL fragment', () => {
    const message = fixture().build(
      'EMAIL_VERIFICATION',
      INPUT,
    );

    const link = extractLink(message.text);

    expect(link.search).toBe('');

    expect(
      link.pathname.includes(TOKEN),
    ).toBe(false);

    expect(
      message.subject.includes(TOKEN),
    ).toBe(false);

    expect(
      message.text.split(TOKEN),
    ).toHaveLength(2);

    link.hash = '';

    expect(link.toString()).toBe(
      ORIGIN + '/auth/verify-email',
    );
  });

  it('includes expiry and security instructions', () => {
    const message = fixture().build(
      'EMAIL_VERIFICATION',
      INPUT,
    );

    expect(message.text).toContain(
      INPUT.expiresAt,
    );

    expect(message.text).toContain('(UTC)');

    expect(message.text).toContain(
      'This link can be used only once.',
    );

    expect(message.text).toContain(
      'Do not share this link with anyone.',
    );

    expect(message.text).toContain(
      'If you did not request this email',
    );
  });

  it('returns only the intended immutable message fields', () => {
    const message = fixture().build(
      'EMAIL_VERIFICATION',
      INPUT,
    );

    expect(Object.keys(message).sort()).toEqual([
      'subject',
      'text',
      'to',
    ]);

    expect(Object.isFrozen(message)).toBe(true);
  });

  it('does not include unrelated sensitive input fields', () => {
    const input = {
      ...INPUT,
      password: 'SYNTHETIC_PRIVATE_PASSWORD',
      tokenHash: 'SYNTHETIC_PRIVATE_HASH',
      userId: 'SYNTHETIC_PRIVATE_ID',
    };

    const message = fixture().build(
      'EMAIL_VERIFICATION',
      input,
    );

    expect(
      JSON.stringify(message),
    ).not.toContain('SYNTHETIC_PRIVATE');
  });

  it('supports localhost HTTP during development', () => {
    const message = fixture({
      environment: 'development',
      frontendOrigin: 'http://localhost:4200',
    }).build('EMAIL_VERIFICATION', INPUT);

    expect(
      extractLink(message.text).origin,
    ).toBe('http://localhost:4200');
  });

  it('supports an explicit trusted HTTPS port', () => {
    const origin =
      'https://auction.example.test:8443';

    const message = fixture({
      frontendOrigin: origin,
    }).build('EMAIL_VERIFICATION', INPUT);

    expect(
      extractLink(message.text).origin,
    ).toBe(origin);
  });

  it.each([
    '',
    'invalid-origin',
    '//auction.example.test',
    'http://auction.example.test',
    'https://auction.example.test/',
    'https://auction.example.test/path',
    'https://auction.example.test?query=1',
    'https://auction.example.test#fragment',
    'https://user:password@auction.example.test',
    'https://auction.example.test@other.example.test',
    'https://auction.example.test\\other',
    'https://auction.example.test\n',
    ' https://auction.example.test',
    'ftp://auction.example.test',
    'javascript:alert(1)',
    'file:///tmp/example',
    null,
    undefined,
    123,
  ])('rejects invalid or noncanonical origins %#', (origin) => {
    const service = fixture({
      frontendOrigin: origin,
    } as Partial<AuthConfig>);

    expect(() =>
      service.build('EMAIL_VERIFICATION', INPUT),
    ).toThrow(UNAVAILABLE);
  });

  it.each([
    '',
    'invalid-token',
    TOKEN.slice(1),
    TOKEN + '=',
    TOKEN + '\n',
    TOKEN + '?',
    TOKEN.slice(0, -1) + '/',
    TOKEN.slice(0, -1) + '+',
    TOKEN.slice(0, -1) + 'p',
    null,
    undefined,
    123,
  ])('rejects malformed or noncanonical tokens %#', (token) => {
    expect(() =>
      fixture().build(
        'EMAIL_VERIFICATION',
        {
          ...INPUT,
          token,
        } as AuthEmailTemplateInput,
      ),
    ).toThrow(UNAVAILABLE);
  });

  it.each([
    '',
    ' ',
    'recipient@example.test\n',
    'recipient@example.test\r\nBcc:other@example.test',
    'recipient@example.test\0',
    'recipient@example.test\t',
    'recipient@example.test\x7f',
    'a'.repeat(255),
    null,
    undefined,
    123,
  ])('rejects unsafe recipient input %#', (to) => {
    expect(() =>
      fixture().build(
        'EMAIL_VERIFICATION',
        {
          ...INPUT,
          to,
        } as AuthEmailTemplateInput,
      ),
    ).toThrow(UNAVAILABLE);
  });

  it.each([
    'UNKNOWN',
    'email_verification',
    'PASSWORD_CHANGE',
    '',
    null,
    undefined,
    123,
  ])('rejects unsupported purposes %#', (purpose) => {
    expect(() =>
      fixture().build(
        purpose as AuthEmailPurpose,
        INPUT,
      ),
    ).toThrow(UNAVAILABLE);
  });

  it.each([
    '',
    'invalid-date',
    '2026-12-10',
    '2026-12-10T12:01:00Z',
    '2026-12-10T17:31:00.000+05:30',
    null,
    undefined,
    NOW + 60000,
  ])('rejects invalid or noncanonical expiry %#', (expiresAt) => {
    expect(() =>
      fixture().build(
        'EMAIL_VERIFICATION',
        {
          ...INPUT,
          expiresAt,
        } as AuthEmailTemplateInput,
      ),
    ).toThrow(UNAVAILABLE);
  });

  it.each([
    ['EMAIL_VERIFICATION', 86400],
    ['PASSWORD_RESET', 900],
  ] as const)(
    'enforces expiry boundaries for %s',
    (purpose, ttl) => {
      const service = fixture();

      for (const offset of [
        -1,
        0,
        ttl * 1000 + 1,
      ]) {
        expect(() =>
          service.build(purpose, {
            ...INPUT,
            expiresAt: new Date(
              NOW + offset,
            ).toISOString(),
          }),
        ).toThrow(UNAVAILABLE);
      }

      for (const offset of [
        1,
        ttl * 1000 - 1,
        ttl * 1000,
      ]) {
        expect(() =>
          service.build(purpose, {
            ...INPUT,
            expiresAt: new Date(
              NOW + offset,
            ).toISOString(),
          }),
        ).not.toThrow();
      }
    },
  );

  it.each([
    0,
    -1,
    1.5,
    NaN,
    Infinity,
    86401,
  ])('rejects invalid verification TTL %#', (ttl) => {
    expect(() =>
      fixture({
        emailVerificationTtlSeconds: ttl,
      }).build('EMAIL_VERIFICATION', INPUT),
    ).toThrow(UNAVAILABLE);
  });

  it.each([
    0,
    -1,
    1.5,
    NaN,
    Infinity,
    901,
  ])('rejects invalid reset TTL %#', (ttl) => {
    expect(() =>
      fixture({
        passwordResetTtlSeconds: ttl,
      }).build('PASSWORD_RESET', INPUT),
    ).toThrow(UNAVAILABLE);
  });

  it('enforces a shorter configured verification TTL', () => {
    const service = fixture({
      emailVerificationTtlSeconds: 60,
    });

    expect(() =>
      service.build('EMAIL_VERIFICATION', INPUT),
    ).not.toThrow();

    expect(() =>
      service.build('EMAIL_VERIFICATION', {
        ...INPUT,
        expiresAt: new Date(
          NOW + 60001,
        ).toISOString(),
      }),
    ).toThrow(UNAVAILABLE);
  });

  it('enforces a shorter configured password reset TTL', () => {
    const service = fixture({
      passwordResetTtlSeconds: 60,
    });

    expect(() =>
      service.build('PASSWORD_RESET', INPUT),
    ).not.toThrow();

    expect(() =>
      service.build('PASSWORD_RESET', {
        ...INPUT,
        expiresAt: new Date(
          NOW + 60001,
        ).toISOString(),
      }),
    ).toThrow(UNAVAILABLE);
  });

  it('does not apply verification TTL to password reset', () => {
    const input = {
      ...INPUT,
      expiresAt: new Date(
        NOW + 3600000,
      ).toISOString(),
    };

    expect(() =>
      fixture().build(
        'EMAIL_VERIFICATION',
        input,
      ),
    ).not.toThrow();

    expect(() =>
      fixture().build(
        'PASSWORD_RESET',
        input,
      ),
    ).toThrow(UNAVAILABLE);
  });

  it.each([
    null,
    undefined,
    {},
  ])('rejects malformed input objects %#', (input) => {
    expect(() =>
      fixture().build(
        'EMAIL_VERIFICATION',
        input as AuthEmailTemplateInput,
      ),
    ).toThrow(UNAVAILABLE);
  });

  it('sanitizes internal failures without exposing secrets', () => {
    const input = {
      ...INPUT,
      get token(): string {
        throw new Error(
          'SYNTHETIC_PRIVATE_TOKEN',
        );
      },
    };

    let failure: unknown;

    try {
      fixture().build(
        'EMAIL_VERIFICATION',
        input,
      );
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(
      ServiceUnavailableException,
    );

    const error =
      failure as ServiceUnavailableException;

    expect(error.getStatus()).toBe(503);
    expect(error.message).toBe(UNAVAILABLE);

    expect(
      JSON.stringify(error.getResponse()),
    ).not.toContain('SYNTHETIC_PRIVATE_TOKEN');
  });

  it('does not mutate the input object', () => {
    const input = Object.freeze({
      ...INPUT,
    });

    fixture().build(
      'EMAIL_VERIFICATION',
      input,
    );

    expect(input).toEqual(INPUT);
  });
});
