import type {
  GoogleChallengeTiming,
} from './google-challenge-timing.policy.js';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import type { Request, Response } from 'express';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import {
  GOOGLE_ENROLLMENT_BINDING_COOKIE_NAME as NAME,
  GOOGLE_ENROLLMENT_BINDING_COOKIE_PATH as PATH,
  GoogleEnrollmentCookieService,
} from './google-enrollment-cookie.service.js';

import {
  REFRESH_COOKIE_NAME,
} from '../cookies/refresh-cookie.service.js';

const NOW = 1800000000000;
const BINDING = Buffer.alloc(32, 17).toString('base64url');
const OTHER = Buffer.alloc(32, 18).toString('base64url');

function config(
  secure = false,
  environment: AuthConfig['environment'] = 'test',
): AuthConfig {
  return {
    environment,
    cookie: {
      secure,
      httpOnly: true,
      sameSite: 'lax',
    },
  } as AuthConfig;
}

function expiry(ms = 300000): GoogleChallengeTiming {
  return Object.freeze({
    remainingMs: ms,
    observedAtMs: 1000,
  });
}

function request(
  raw: unknown,
  parsed: unknown,
): Pick<Request, 'headers' | 'cookies'> {
  return {
    headers: { cookie: raw },
    cookies: parsed,
  } as Pick<Request, 'headers' | 'cookies'>;
}

function response() {
  const cookie = vi.fn();
  const clearCookie = vi.fn();

  return {
    cookie,
    clearCookie,
    value: {
      cookie,
      clearCookie,
    } as unknown as Response,
  };
}

describe('GoogleEnrollmentCookieService', () => {
  let service: GoogleEnrollmentCookieService;

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    service = new GoogleEnrollmentCookieService(config());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses a separate cookie name', () => {
    expect(NAME).not.toBe(REFRESH_COOKIE_NAME);
    expect(NAME).toBe('cricket_auction_google_enrollment_binding');
  });

  it('uses the dedicated Google enrollment path', () => {
    expect(PATH).toBe('/api/v1/auth/google/enrollment');
  });

  it('sets a host-only protected cookie', () => {
    const res = response();

    service.set(res.value, BINDING, (expiry() as GoogleChallengeTiming));

    expect(res.cookie).toHaveBeenCalledExactlyOnceWith(
      NAME,
      BINDING,
      {
        httpOnly: true,
        secure: false,
        sameSite: 'lax',
        path: PATH,
        maxAge: 300000,
      },
    );

    expect(res.clearCookie).not.toHaveBeenCalled();
  });

  it('uses secure cookies in production', () => {
    const res = response();

    new GoogleEnrollmentCookieService(
      config(true, 'production'),
    ).set(res.value, BINDING, (expiry() as GoogleChallengeTiming));

    expect(res.cookie.mock.calls[0][2].secure).toBe(true);
  });

  it('honors secure configuration in development', () => {
    const res = response();

    new GoogleEnrollmentCookieService(
      config(true, 'development'),
    ).set(res.value, BINDING, (expiry() as GoogleChallengeTiming));

    expect(res.cookie.mock.calls[0][2].secure).toBe(true);
  });

  it('rejects insecure production configuration', () => {
    const res = response();

    expect(() =>
      new GoogleEnrollmentCookieService(
        config(false, 'production'),
      ).set(res.value, BINDING, (expiry() as GoogleChallengeTiming)),
    ).toThrow(ServiceUnavailableException);

    expect(res.cookie).not.toHaveBeenCalled();
  });

  it.each([
    [300000, 300000],
    [299999, 299000],
    [123456, 123000],
    [1000, 1000],
    [1999, 1000],
  ])('bounds remaining lifetime %i to %i', (ms, expected) => {
    const res = response();

    service.set(res.value, BINDING, (expiry(ms) as GoogleChallengeTiming));

    expect(res.cookie.mock.calls[0][2].maxAge).toBe(expected);
  });

  it.each([0, -1, -300000, 1, 999])(
    'rejects unusable remaining lifetime %i',
    (ms) => {
      const res = response();

      expect(() =>
        service.set(res.value, BINDING, (expiry(ms) as GoogleChallengeTiming)),
      ).toThrow(ServiceUnavailableException);

      expect(res.cookie).not.toHaveBeenCalled();
    },
  );

  const invalidSecrets: unknown[] = [
    undefined,
    null,
    false,
    42,
    {},
    [],
    '',
    'short',
    BINDING + '=',
    BINDING + ' ',
    ' ' + BINDING,
    BINDING.slice(0, -1) + 'B',
    BINDING.slice(0, -1) + '+',
    BINDING.slice(0, -1) + '/',
  ];

  for (const [index, value] of invalidSecrets.entries()) {
    it(`rejects invalid binding ${index}`, () => {
      const res = response();

      expect(() =>
        service.set(res.value, value, expiry()),
      ).toThrow(ServiceUnavailableException);

      expect(res.cookie).not.toHaveBeenCalled();
    });
  }

  const invalidExpiries: unknown[] = [
    undefined,
    null,
    false,
    NOW,
    {},
    [],
    '',
    'invalid',
    new Date(NOW + 300000),
    new Date(NOW + 300000).toISOString().replace('.000Z', 'Z'),
    new Date(NOW + 300000).toISOString().replace('Z', '+00:00'),
  ];

  for (const [index, value] of invalidExpiries.entries()) {
    it(`rejects invalid expiry ${index}`, () => {
      const res = response();

      expect(() =>
        service.set(res.value, BINDING, (value) as GoogleChallengeTiming),
      ).toThrow(ServiceUnavailableException);

      expect(res.cookie).not.toHaveBeenCalled();
    });
  }

  it('ignores an invalid application wall clock', () => {
    vi.mocked(Date.now).mockReturnValue(NaN);
    const res = response();

    expect(() =>
      service.set(res.value, BINDING, (expiry() as GoogleChallengeTiming)),
    ).not.toThrow();

    expect(res.cookie).toHaveBeenCalledTimes(1);

    const maxAge = res.cookie.mock.calls[0][2].maxAge;

    expect(maxAge).toBeGreaterThan(0);
    expect(maxAge).toBeLessThanOrEqual(300000);
    expect(maxAge % 1000).toBe(0);
  });

  it('sanitizes cookie-writing errors', () => {
    const res = response();

    res.cookie.mockImplementation(() => {
      throw new Error(BINDING);
    });

    expect(() =>
      service.set(res.value, BINDING, (expiry() as GoogleChallengeTiming)),
    ).toThrow(
      'Google authentication is temporarily unavailable.',
    );
  });

  it('reads a matching raw and parsed cookie', () => {
    expect(
      service.read(
        request(`${NAME}=${BINDING}`, { [NAME]: BINDING }),
      ),
    ).toBe(BINDING);
  });

  it('accepts cookie separator whitespace', () => {
    expect(
      service.read(
        request(
          `other=value; \t${NAME}=${BINDING}`,
          { [NAME]: BINDING },
        ),
      ),
    ).toBe(BINDING);
  });

  it('ignores the separate refresh cookie', () => {
    expect(
      service.read(
        request(
          `${REFRESH_COOKIE_NAME}=refresh; ${NAME}=${BINDING}`,
          {
            [NAME]: BINDING,
            [REFRESH_COOKIE_NAME]: 'refresh',
          },
        ),
      ),
    ).toBe(BINDING);
  });

  it('returns null for an absent cookie', () => {
    expect(service.read(request(undefined, {}))).toBeNull();
  });

  it('returns null for unrelated cookies', () => {
    expect(
      service.read(request('other=value', { other: 'value' })),
    ).toBeNull();
  });

  it('returns null for an empty header', () => {
    expect(service.read(request('', {}))).toBeNull();
  });

  it('supports null-prototype parsed cookie objects', () => {
    const parsed = Object.assign(
      Object.create(null),
      { [NAME]: BINDING },
    );

    expect(
      service.read(request(`${NAME}=${BINDING}`, parsed)),
    ).toBe(BINDING);
  });

  const invalidHeaders: unknown[] = [
    null,
    42,
    false,
    {},
    [`${NAME}=${BINDING}`],
    NAME,
    `${NAME}=`,
    `${NAME} =${BINDING}`,
    `${NAME}= ${BINDING}`,
    `${NAME}=${BINDING} `,
    `${NAME}="${BINDING}"`,
    `${NAME}=${BINDING}=`,
    `${NAME}=%41${BINDING.slice(1)}`,
    `${NAME}=${BINDING}; ${NAME}=${BINDING}`,
    `${NAME}=${BINDING}; ${NAME}=${OTHER}`,
    `${NAME}=${BINDING}; ${NAME}`,
    `${NAME}=${BINDING}, ${NAME}=${OTHER}`,
  ];

  for (const [index, raw] of invalidHeaders.entries()) {
    it(`rejects malformed raw cookie ${index}`, () => {
      expect(() =>
        service.read(request(raw, { [NAME]: BINDING })),
      ).toThrow(UnauthorizedException);
    });
  }

  const invalidParsed: unknown[] = [
    undefined,
    null,
    false,
    42,
    {},
    [],
    { [NAME]: undefined },
    { [NAME]: null },
    { [NAME]: OTHER },
    { [NAME]: [BINDING] },
    { [NAME]: BINDING + '=' },
    Object.create({ [NAME]: BINDING }),
  ];

  for (const [index, parsed] of invalidParsed.entries()) {
    it(`rejects invalid parsed cookie ${index}`, () => {
      expect(() =>
        service.read(request(`${NAME}=${BINDING}`, parsed)),
      ).toThrow(UnauthorizedException);
    });
  }

  it('rejects a parsed-only cookie', () => {
    expect(() =>
      service.read(request(undefined, { [NAME]: BINDING })),
    ).toThrow(UnauthorizedException);
  });

  it('rejects an unrelated raw header with parsed binding', () => {
    expect(() =>
      service.read(
        request('other=value', { [NAME]: BINDING }),
      ),
    ).toThrow(UnauthorizedException);
  });

  it('clears only the Google enrollment binding cookie', () => {
    const res = response();

    service.clear(res.value);

    expect(res.clearCookie).toHaveBeenCalledExactlyOnceWith(
      NAME,
      {
        httpOnly: true,
        secure: false,
        sameSite: 'lax',
        path: PATH,
      },
    );

    expect(res.cookie).not.toHaveBeenCalled();
  });

  it('clears with secure production attributes', () => {
    const res = response();

    new GoogleEnrollmentCookieService(
      config(true, 'production'),
    ).clear(res.value);

    expect(res.clearCookie.mock.calls[0][1]).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: PATH,
    });
  });

  it('rejects insecure production clearing', () => {
    const res = response();

    expect(() =>
      new GoogleEnrollmentCookieService(
        config(false, 'production'),
      ).clear(res.value),
    ).toThrow(ServiceUnavailableException);

    expect(res.clearCookie).not.toHaveBeenCalled();
  });

  it('sanitizes cookie-clearing errors', () => {
    const res = response();

    res.clearCookie.mockImplementation(() => {
      throw new Error(BINDING);
    });

    expect(() =>
      service.clear(res.value),
    ).toThrow(
      'Google authentication is temporarily unavailable.',
    );
  });

  it.each([600000, -600000, NaN])(
    'ignores application wall-clock skew %s',
    (skew) => {
      const res = response();

      vi.spyOn(Date, 'now').mockReturnValue(NOW + skew);

      service.set(res.value, BINDING, expiry());

      expect(res.cookie.mock.calls[0][2].maxAge)
        .toBe(300000);
    },
  );

  it('deducts elapsed monotonic delivery time', () => {
    const res = response();
    const timing = expiry();

    vi.spyOn(performance, 'now').mockReturnValue(2500);

    service.set(res.value, BINDING, timing);

    expect(res.cookie.mock.calls[0][2].maxAge)
      .toBe(298000);
  });

  it('uses the database-confirmed remaining lifetime', () => {
    const res = response();

    vi.spyOn(performance, 'now').mockReturnValue(2000);

    service.set(res.value, BINDING, expiry(120000));

    expect(res.cookie.mock.calls[0][2].maxAge)
      .toBe(119000);
  });

  it.each([
    null,
    undefined,
    {},
    { remainingMs: 600000, observedAtMs: 1000 },
    { remainingMs: NaN, observedAtMs: 1000 },
    { remainingMs: 300000, observedAtMs: NaN },
    { remainingMs: 300000, observedAtMs: 1001 },
  ])('rejects invalid internal timing %#', (timing) => {
    const res = response();

    expect(() =>
      service.set(
        res.value,
        BINDING,
        timing as GoogleChallengeTiming,
      ),
    ).toThrow(ServiceUnavailableException);

    expect(res.cookie).not.toHaveBeenCalled();
  });

  it('rejects expiry during delivery', () => {
    const res = response();
    const timing = expiry();

    vi.spyOn(performance, 'now').mockReturnValue(301000);

    expect(() =>
      service.set(res.value, BINDING, timing),
    ).toThrow(ServiceUnavailableException);

    expect(res.cookie).not.toHaveBeenCalled();
  });

  it('rejects less than one second remaining', () => {
    const res = response();
    const timing = expiry();

    vi.spyOn(performance, 'now').mockReturnValue(300001);

    expect(() =>
      service.set(res.value, BINDING, timing),
    ).toThrow(ServiceUnavailableException);

    expect(res.cookie).not.toHaveBeenCalled();
  });
});


describe('Google enrollment cookie isolation', () => {
  const CHALLENGE_NAME = 'cricket_auction_google_binding';

  beforeEach(() => {
    vi.spyOn(performance, 'now').mockReturnValue(1000);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses a different name from the challenge cookie', () => {
    expect(NAME).not.toBe(CHALLENGE_NAME);
    expect(NAME).not.toBe(REFRESH_COOKIE_NAME);
  });

  it('restricts delivery to the enrollment path', () => {
    expect(PATH).toBe('/api/v1/auth/google/enrollment');
    expect(PATH).not.toBe('/api/v1/auth/google');
  });

  it('does not accept a challenge cookie as enrollment binding', () => {
    const service = new GoogleEnrollmentCookieService(config());

    expect(
      service.read(
        request(
          `${CHALLENGE_NAME}=${BINDING}`,
          { [CHALLENGE_NAME]: BINDING },
        ),
      ),
    ).toBeNull();
  });

  it('reads enrollment independently of the challenge cookie', () => {
    const service = new GoogleEnrollmentCookieService(config());

    expect(
      service.read(
        request(
          `${CHALLENGE_NAME}=${OTHER}; ${NAME}=${BINDING}`,
          {
            [CHALLENGE_NAME]: OTHER,
            [NAME]: BINDING,
          },
        ),
      ),
    ).toBe(BINDING);
  });

  it('rejects duplicate enrollment cookies alongside a challenge', () => {
    const service = new GoogleEnrollmentCookieService(config());

    expect(() =>
      service.read(
        request(
          `${CHALLENGE_NAME}=${OTHER}; ${NAME}=${BINDING}; ${NAME}=${OTHER}`,
          {
            [CHALLENGE_NAME]: OTHER,
            [NAME]: BINDING,
          },
        ),
      ),
    ).toThrow(UnauthorizedException);
  });

  it('clears enrollment without clearing challenge or refresh', () => {
    const service = new GoogleEnrollmentCookieService(config());
    const res = response();

    service.clear(res.value);

    expect(res.clearCookie).toHaveBeenCalledTimes(1);
    expect(res.clearCookie.mock.calls[0][0]).toBe(NAME);
    expect(res.clearCookie.mock.calls[0][0]).not.toBe(CHALLENGE_NAME);
    expect(res.clearCookie.mock.calls[0][0]).not.toBe(REFRESH_COOKIE_NAME);
    expect(res.clearCookie.mock.calls[0][1].path).toBe(PATH);
  });

  it('does not write the challenge or refresh cookie', () => {
    const service = new GoogleEnrollmentCookieService(config());
    const res = response();

    service.set(res.value, BINDING, expiry());

    expect(res.cookie).toHaveBeenCalledTimes(1);
    expect(res.cookie.mock.calls[0][0]).toBe(NAME);
    expect(res.cookie.mock.calls[0][0]).not.toBe(CHALLENGE_NAME);
    expect(res.cookie.mock.calls[0][0]).not.toBe(REFRESH_COOKIE_NAME);
  });

  it('sanitizes malformed enrollment binding errors', () => {
    const service = new GoogleEnrollmentCookieService(config());

    expect(() =>
      service.read(
        request(
          `${NAME}=private-invalid-binding`,
          { [NAME]: 'private-invalid-binding' },
        ),
      ),
    ).toThrow('Invalid or expired Google enrollment.');
  });
});
