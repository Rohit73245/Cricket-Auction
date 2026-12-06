import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  UnauthorizedException,
} from '@nestjs/common';

import type {
  Request,
  Response,
} from 'express';

import {
  parseAuthConfig,
} from '../../config/auth.config.js';

import {
  RefreshCookieService,
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
} from './refresh-cookie.service.js';

const TEST_SECRET =
  'a92c5e71f803d6b419ce027ab584f3d6'
  + 'e7148b2c903fa65d17bc084e6a293f51'
  + '38d7a901c5e24fb6830da759e14c62b8'
  + 'f5069d3a7b12e84c95af360d2e718bc4';

const NOW = Date.parse(
  '2026-01-01T12:00:00.000Z',
);

const TOKEN =
  'synthetic_refresh_token-123456789';

const DAY = 86400000;

function makeConfig(
  overrides: Record<string, string> = {},
) {
  return parseAuthConfig({
    NODE_ENV: 'test',
    AUTH_JWT_SECRET: TEST_SECRET,
    ...overrides,
  });
}

function makeResponse() {
  const cookie = vi.fn();
  const clearCookie = vi.fn();

  const response = {
    cookie,
    clearCookie,
  } as unknown as Pick<
    Response,
    'cookie' | 'clearCookie'
  >;

  return {
    response,
    cookie,
    clearCookie,
  };
}

function makeRequest(
  cookies: unknown,
  rawCookie?: string,
): Pick<Request, 'cookies' | 'headers'> {
  return {
    cookies: cookies as Record<string, unknown>,
    headers: rawCookie === undefined
      ? {}
      : { cookie: rawCookie },
  };
}

function expectUnauthorized(
  operation: () => unknown,
) {
  expect(operation).toThrow(
    UnauthorizedException,
  );

  expect(operation).toThrow(
    'Invalid refresh token cookie.',
  );
}

describe('RefreshCookieService', () => {
  let service: RefreshCookieService;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);

    service = new RefreshCookieService(
      makeConfig(),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('cookie attributes', () => {
    it('uses the approved cookie name', () => {
      expect(REFRESH_COOKIE_NAME).toBe(
        'cricket_auction_refresh',
      );
    });

    it('uses the authentication path', () => {
      expect(REFRESH_COOKIE_PATH).toBe(
        '/api/v1/auth',
      );
    });

    it('sets exact local security attributes', () => {
      const { response, cookie } =
        makeResponse();

      service.set(
        response,
        TOKEN,
        new Date(NOW + DAY),
      );

      expect(cookie).toHaveBeenCalledTimes(1);

      expect(cookie).toHaveBeenCalledWith(
        REFRESH_COOKIE_NAME,
        TOKEN,
        {
          httpOnly: true,
          secure: false,
          sameSite: 'lax',
          path: REFRESH_COOKIE_PATH,
          maxAge: DAY,
        },
      );
    });

    it('does not set a Domain attribute', () => {
      const { response, cookie } =
        makeResponse();

      service.set(
        response,
        TOKEN,
        new Date(NOW + DAY),
      );

      expect(
        cookie.mock.calls[0][2],
      ).not.toHaveProperty('domain');
    });

    it('supports secure local configuration', () => {
      const secureService =
        new RefreshCookieService(
          makeConfig({
            AUTH_COOKIE_SECURE: 'true',
          }),
        );

      const { response, cookie } =
        makeResponse();

      secureService.set(
        response,
        TOKEN,
        new Date(NOW + DAY),
      );

      expect(
        cookie.mock.calls[0][2].secure,
      ).toBe(true);
    });

    it('enforces Secure in production', () => {
      const productionService =
        new RefreshCookieService(
          makeConfig({
            NODE_ENV: 'production',
            FRONTEND_URL:
              'https://auction.example.com',
            AUTH_COOKIE_SECURE: 'true',
          }),
        );

      const { response, cookie } =
        makeResponse();

      productionService.set(
        response,
        TOKEN,
        new Date(NOW + DAY),
      );

      expect(
        cookie.mock.calls[0][2],
      ).toEqual({
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: REFRESH_COOKIE_PATH,
        maxAge: DAY,
      });
    });
  });

  describe('cookie lifetime', () => {
    it.each([
      [1000, 1000],
      [1999, 1000],
      [2000, 2000],
      [60000, 60000],
      [DAY, DAY],
      [30 * DAY, 30 * DAY],
      [31 * DAY, 30 * DAY],
      [60 * DAY, 30 * DAY],
    ])(
      'bounds remaining lifetime %i to %i',
      (remaining, expected) => {
        const { response, cookie } =
          makeResponse();

        service.set(
          response,
          TOKEN,
          new Date(NOW + remaining),
        );

        expect(
          cookie.mock.calls[0][2].maxAge,
        ).toBe(expected);
      },
    );

    it.each([
      -DAY,
      -1000,
      -1,
      0,
      1,
      999,
    ])(
      'rejects unusable remaining lifetime %i',
      remaining => {
        const { response, cookie } =
          makeResponse();

        expect(() => service.set(
          response,
          TOKEN,
          new Date(NOW + remaining),
        )).toThrow(
          'Refresh session has expired.',
        );

        expect(cookie).not.toHaveBeenCalled();
      },
    );

    it('honors a shorter configured TTL', () => {
      const shortService =
        new RefreshCookieService(
          makeConfig({
            AUTH_REFRESH_TOKEN_TTL_SECONDS:
              '3600',
          }),
        );

      const { response, cookie } =
        makeResponse();

      shortService.set(
        response,
        TOKEN,
        new Date(NOW + DAY),
      );

      expect(
        cookie.mock.calls[0][2].maxAge,
      ).toBe(3600000);
    });

    it.each([
      new Date('invalid'),
      undefined,
      null,
      '2026-02-01',
      123456789,
      {},
    ])(
      'rejects invalid expiry value %#',
      expiry => {
        const { response, cookie } =
          makeResponse();

        expect(() => service.set(
          response,
          TOKEN,
          expiry as Date,
        )).toThrow(
          'Invalid refresh session expiry.',
        );

        expect(cookie).not.toHaveBeenCalled();
      },
    );
  });

  describe('valid token transport', () => {
    it.each([
      TOKEN,
      'a',
      'ABC123_-',
      'session.token',
      'one.two.three',
      'a'.repeat(512),
    ])(
      'accepts valid transport token %#',
      token => {
        const { response, cookie } =
          makeResponse();

        service.set(
          response,
          token,
          new Date(NOW + DAY),
        );

        expect(cookie).toHaveBeenCalledTimes(1);

        expect(service.read(
          makeRequest(
            { [REFRESH_COOKIE_NAME]: token },
            `${REFRESH_COOKIE_NAME}=${token}`,
          ),
        )).toBe(token);
      },
    );
  });

  describe('invalid token transport', () => {
    const invalidTokens = [
      '',
      ' ',
      ' token',
      'token ',
      'token\n',
      'token\r',
      'token\t',
      'token token',
      'token;other',
      'token=value',
      'token+value',
      'token/value',
      'token%20value',
      '"token"',
      '.token',
      'token.',
      'token..value',
      'a'.repeat(513),
      'नमस्ते',
      null,
      undefined,
      123,
      true,
      {},
      [],
    ];

    it.each(invalidTokens)(
      'rejects invalid issuance token %#',
      token => {
        const { response, cookie } =
          makeResponse();

        expect(() => service.set(
          response,
          token as string,
          new Date(NOW + DAY),
        )).toThrow(
          'Invalid refresh token value.',
        );

        expect(cookie).not.toHaveBeenCalled();
      },
    );

    it.each(invalidTokens)(
      'rejects invalid incoming token %#',
      token => {
        expectUnauthorized(
          () => service.read(
            makeRequest({
              [REFRESH_COOKIE_NAME]: token,
            }),
          ),
        );
      },
    );
  });

  describe('cookie reading', () => {
    it('returns null for a missing cookie', () => {
      expect(service.read(
        makeRequest({}),
      )).toBeNull();
    });

    it('returns null for unrelated cookies', () => {
      expect(service.read(
        makeRequest(
          { theme: 'dark' },
          'theme=dark',
        ),
      )).toBeNull();
    });

    it.each([
      undefined,
      null,
      [],
      'invalid',
      123,
    ])(
      'handles missing parser data %#',
      cookies => {
        expect(service.read(
          makeRequest(cookies),
        )).toBeNull();
      },
    );

    it('accepts a valid cookie among other cookies', () => {
      expect(service.read(
        makeRequest(
          {
            theme: 'dark',
            [REFRESH_COOKIE_NAME]: TOKEN,
          },
          `theme=dark; ${REFRESH_COOKIE_NAME}=${TOKEN}`,
        ),
      )).toBe(TOKEN);
    });

    it('supports null-prototype cookie objects', () => {
      const cookies = Object.create(null);

      cookies[REFRESH_COOKIE_NAME] = TOKEN;

      expect(service.read(
        makeRequest(
          cookies,
          `${REFRESH_COOKIE_NAME}=${TOKEN}`,
        ),
      )).toBe(TOKEN);
    });

    it('ignores inherited cookie properties', () => {
      const cookies = Object.create({
        [REFRESH_COOKIE_NAME]: TOKEN,
      });

      expect(service.read(
        makeRequest(cookies),
      )).toBeNull();
    });

    it('rejects a raw cookie missing from parser output', () => {
      expectUnauthorized(
        () => service.read(
          makeRequest(
            {},
            `${REFRESH_COOKIE_NAME}=${TOKEN}`,
          ),
        ),
      );
    });

    it.each([
      undefined,
      null,
      [],
      'invalid',
      123,
    ])(
      'rejects unusable parser output %# when cookie exists',
      cookies => {
        expectUnauthorized(
          () => service.read(
            makeRequest(
              cookies,
              `${REFRESH_COOKIE_NAME}=${TOKEN}`,
            ),
          ),
        );
      },
    );

    it.each([
      `${REFRESH_COOKIE_NAME}=${TOKEN}; ${REFRESH_COOKIE_NAME}=${TOKEN}`,

      `${REFRESH_COOKIE_NAME}=${TOKEN}; ${REFRESH_COOKIE_NAME}=different`,

      `${REFRESH_COOKIE_NAME}=; ${REFRESH_COOKIE_NAME}=${TOKEN}`,

      `${REFRESH_COOKIE_NAME}=${TOKEN}; theme=dark; ${REFRESH_COOKIE_NAME}=other`,

      `${REFRESH_COOKIE_NAME}=${TOKEN};  ${REFRESH_COOKIE_NAME} =other`,
    ])(
      'rejects duplicate refresh cookies %#',
      rawCookie => {
        expectUnauthorized(
          () => service.read(
            makeRequest(
              {
                [REFRESH_COOKIE_NAME]: TOKEN,
              },
              rawCookie,
            ),
          ),
        );
      },
    );
  });

  describe('strict raw cookie validation', () => {
    it('rejects a parsed token without a raw cookie', () => {
      expectUnauthorized(
        () => service.read(
          makeRequest({
            [REFRESH_COOKIE_NAME]: TOKEN,
          }),
        ),
      );
    });

    it('rejects a parsed token with an empty raw header', () => {
      expectUnauthorized(
        () => service.read(
          makeRequest(
            { [REFRESH_COOKIE_NAME]: TOKEN },
            '',
          ),
        ),
      );
    });

    it('rejects a parsed token with only unrelated raw cookies', () => {
      expectUnauthorized(
        () => service.read(
          makeRequest(
            { [REFRESH_COOKIE_NAME]: TOKEN },
            'theme=dark',
          ),
        ),
      );
    });

    it('rejects raw and parsed token mismatches', () => {
      expectUnauthorized(
        () => service.read(
          makeRequest(
            { [REFRESH_COOKIE_NAME]: 'different' },
            `${REFRESH_COOKIE_NAME}=${TOKEN}`,
          ),
        ),
      );
    });

    it.each([
      REFRESH_COOKIE_NAME,

      `${REFRESH_COOKIE_NAME} `,

      `${REFRESH_COOKIE_NAME}; ${REFRESH_COOKIE_NAME}=${TOKEN}`,

      `${REFRESH_COOKIE_NAME}=${TOKEN}; ${REFRESH_COOKIE_NAME}`,

      `${REFRESH_COOKIE_NAME}="${TOKEN}"`,

      `${REFRESH_COOKIE_NAME}=%73ynthetic_refresh_token-123456789`,

      `${REFRESH_COOKIE_NAME} =${TOKEN}`,

      `${REFRESH_COOKIE_NAME}\t=${TOKEN}`,

      `${REFRESH_COOKIE_NAME}= ${TOKEN}`,

      `${REFRESH_COOKIE_NAME}=\t${TOKEN}`,

      `${REFRESH_COOKIE_NAME}=${TOKEN} `,

      `${REFRESH_COOKIE_NAME}=${TOKEN}\t`,

      `${REFRESH_COOKIE_NAME}=${TOKEN}=extra`,

      `${REFRESH_COOKIE_NAME}=${TOKEN}, ${REFRESH_COOKIE_NAME}=other`,

      `${REFRESH_COOKIE_NAME}=j:%22${TOKEN}%22`,

      `${REFRESH_COOKIE_NAME}=s:${TOKEN}`,

      `${REFRESH_COOKIE_NAME}=token%ZZ`,

      `${REFRESH_COOKIE_NAME}=token%3Bother`,

      `${REFRESH_COOKIE_NAME}=`,

      `${REFRESH_COOKIE_NAME}=${'a'.repeat(513)}`,
    ])(
      'rejects noncanonical raw refresh cookie %#',
      rawCookie => {
        expectUnauthorized(
          () => service.read(
            makeRequest(
              { [REFRESH_COOKIE_NAME]: TOKEN },
              rawCookie,
            ),
          ),
        );
      },
    );

    it('rejects a bare refresh name without parser output', () => {
      expectUnauthorized(
        () => service.read(
          makeRequest({}, REFRESH_COOKIE_NAME),
        ),
      );
    });

    it.each([
      null,
      123,
      true,
      {},
      [],
      [`${REFRESH_COOKIE_NAME}=${TOKEN}`],
    ].map(value => ({ value })))(
      'rejects malformed raw header type %#',
      ({ value }) => {
        expectUnauthorized(
          () => service.read(
            makeRequest(
              { [REFRESH_COOKIE_NAME]: TOKEN },
              value as unknown as string,
            ),
          ),
        );
      },
    );

    it.each([
      `${REFRESH_COOKIE_NAME}=${TOKEN}`,

      `theme=dark; ${REFRESH_COOKIE_NAME}=${TOKEN}`,

      `theme=dark;${REFRESH_COOKIE_NAME}=${TOKEN}`,

      `theme=dark;  ${REFRESH_COOKIE_NAME}=${TOKEN}`,

      `theme=dark;\t${REFRESH_COOKIE_NAME}=${TOKEN}`,

      `${REFRESH_COOKIE_NAME}=${TOKEN}; theme=dark`,

      `theme=dark; theme=light; ${REFRESH_COOKIE_NAME}=${TOKEN}`,

      `malformed; ${REFRESH_COOKIE_NAME}=${TOKEN}`,

      `${REFRESH_COOKIE_NAME.toUpperCase()}=other; ${REFRESH_COOKIE_NAME}=${TOKEN}`,
    ])(
      'accepts an unambiguous canonical refresh cookie %#',
      rawCookie => {
        expect(service.read(
          makeRequest(
            { [REFRESH_COOKIE_NAME]: TOKEN },
            rawCookie,
          ),
        )).toBe(TOKEN);
      },
    );

    it.each([
      '',
      'theme=dark',
      'theme=dark; theme=light',
      'malformed',
      `${REFRESH_COOKIE_NAME.toUpperCase()}=${TOKEN}`,
    ])(
      'returns null when no refresh cookie exists %#',
      rawCookie => {
        expect(service.read(
          makeRequest({}, rawCookie),
        )).toBeNull();
      },
    );

    it('rejects a transformed JSON cookie value', () => {
      expectUnauthorized(
        () => service.read(
          makeRequest(
            { [REFRESH_COOKIE_NAME]: TOKEN },
            `${REFRESH_COOKIE_NAME}=j:%22${TOKEN}%22`,
          ),
        ),
      );
    });

    it('rejects a transformed percent-encoded value', () => {
      expectUnauthorized(
        () => service.read(
          makeRequest(
            { [REFRESH_COOKIE_NAME]: TOKEN },
            `${REFRESH_COOKIE_NAME}=%73${TOKEN.slice(1)}`,
          ),
        ),
      );
    });
  });

  describe('cookie clearing', () => {
    it('clears with matching local attributes', () => {
      const { response, clearCookie } =
        makeResponse();

      service.clear(response);

      expect(
        clearCookie,
      ).toHaveBeenCalledTimes(1);

      expect(
        clearCookie,
      ).toHaveBeenCalledWith(
        REFRESH_COOKIE_NAME,
        {
          httpOnly: true,
          secure: false,
          sameSite: 'lax',
          path: REFRESH_COOKIE_PATH,
        },
      );
    });

    it('clears with matching production attributes', () => {
      const productionService =
        new RefreshCookieService(
          makeConfig({
            NODE_ENV: 'production',
            FRONTEND_URL:
              'https://auction.example.com',
            AUTH_COOKIE_SECURE: 'true',
          }),
        );

      const { response, clearCookie } =
        makeResponse();

      productionService.clear(response);

      expect(
        clearCookie,
      ).toHaveBeenCalledWith(
        REFRESH_COOKIE_NAME,
        {
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          path: REFRESH_COOKIE_PATH,
        },
      );
    });

    it('does not pass expiry or maxAge when clearing', () => {
      const { response, clearCookie } =
        makeResponse();

      service.clear(response);

      const options =
        clearCookie.mock.calls[0][1];

      expect(options).not.toHaveProperty(
        'expires',
      );

      expect(options).not.toHaveProperty(
        'maxAge',
      );
    });
  });

  describe('credential protection', () => {
    it('does not disclose rejected token values', () => {
      const invalid =
        'private synthetic token value';

      const { response } = makeResponse();

      try {
        service.set(
          response,
          invalid,
          new Date(NOW + DAY),
        );

        throw new Error(
          'Expected issuance rejection.',
        );
      } catch (error) {
        expect(error).toBeInstanceOf(
          TypeError,
        );

        expect(
          (error as Error).message,
        ).not.toContain(invalid);
      }
    });

    it('does not disclose incoming invalid tokens', () => {
      const invalid =
        'private synthetic cookie value';

      try {
        service.read(
          makeRequest({
            [REFRESH_COOKIE_NAME]: invalid,
          }),
        );

        throw new Error(
          'Expected cookie rejection.',
        );
      } catch (error) {
        expect(error).toBeInstanceOf(
          UnauthorizedException,
        );

        expect(
          (error as Error).message,
        ).not.toContain(invalid);
      }
    });
  });
});
