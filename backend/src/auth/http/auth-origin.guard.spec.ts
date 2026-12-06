import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ForbiddenException,
} from '@nestjs/common';

import type {
  ExecutionContext,
} from '@nestjs/common';

import {
  parseAuthConfig,
} from '../../config/auth.config.js';

import {
  AuthOriginGuard,
} from './auth-origin.guard.js';

const TEST_SECRET =
  'a92c5e71f803d6b419ce027ab584f3d6'
  + 'e7148b2c903fa65d17bc084e6a293f51'
  + '38d7a901c5e24fb6830da759e14c62b8'
  + 'f5069d3a7b12e84c95af360d2e718bc4';

const TRUSTED = 'http://localhost:4200';

function makeConfig(
  overrides: Record<string, string> = {},
) {
  return parseAuthConfig({
    NODE_ENV: 'test',
    AUTH_JWT_SECRET: TEST_SECRET,
    FRONTEND_URL: TRUSTED,
    ...overrides,
  });
}

function makeContext(
  request: unknown,
  type = 'http',
): ExecutionContext {
  return {
    getType: () => type,

    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
}

function makeRequest(
  origin: unknown,
  rawHeaders: unknown = ['Origin', origin],
) {
  return {
    headers: { origin },
    rawHeaders,
  };
}

function expectForbidden(
  operation: () => unknown,
) {
  try {
    operation();

    throw new Error(
      'Expected origin rejection.',
    );
  } catch (error) {
    expect(error).toBeInstanceOf(
      ForbiddenException,
    );

    const forbidden =
      error as ForbiddenException;

    expect(forbidden.getStatus()).toBe(403);

    expect(forbidden.message).toBe(
      'Request origin is not allowed.',
    );
  }
}

describe('AuthOriginGuard', () => {
  const guard = new AuthOriginGuard(
    makeConfig(),
  );

  describe('trusted requests', () => {
    it('allows an exact trusted origin', () => {
      expect(
        guard.canActivate(
          makeContext(makeRequest(TRUSTED)),
        ),
      ).toBe(true);
    });

    it.each([
      'Origin',
      'origin',
      'ORIGIN',
      'oRiGiN',
    ])(
      'accepts header name casing %s',
      name => {
        expect(
          guard.canActivate(
            makeContext(
              makeRequest(
                TRUSTED,
                [name, TRUSTED],
              ),
            ),
          ),
        ).toBe(true);
      },
    );

    it('allows unrelated HTTP headers', () => {
      expect(
        guard.canActivate(
          makeContext(
            makeRequest(
              TRUSTED,
              [
                'Host', 'localhost:3000',
                'Origin', TRUSTED,
                'Content-Type', 'application/json',
              ],
            ),
          ),
        ),
      ).toBe(true);
    });
  });

  describe('untrusted origins', () => {
    const rejected: unknown[] = [
      undefined,
      null,
      '',
      'null',
      false,
      123,
      {},
      [],
      [TRUSTED],
      'http://localhost:4300',
      'http://127.0.0.1:4200',
      'https://localhost:4200',
      'https://unknown.example',
      TRUSTED + '/',
      TRUSTED + '/login',
      TRUSTED + '?query=1',
      TRUSTED + '#fragment',
      TRUSTED + ', ' + TRUSTED,
      TRUSTED + ' https://unknown.example',
      ' ' + TRUSTED,
      TRUSTED + ' ',
      TRUSTED + '\n',
    ];

    it.each(
      rejected.map(value => ({ value })),
    )(
      'rejects untrusted origin %#',
      ({ value }) => {
        expectForbidden(
          () => guard.canActivate(
            makeContext(
              makeRequest(value),
            ),
          ),
        );
      },
    );
  });

  describe('raw header validation', () => {
    const rejected: unknown[] = [
      null,
      {},
      'Origin',
      [],
      ['Origin'],
      ['Origin', TRUSTED, 'Host'],
      [123, TRUSTED],
      ['Origin', 123],
      ['Origin', null],
      ['Host', 'localhost:3000'],
      ['Origin', 'https://unknown.example'],
      ['Origin', TRUSTED + '/'],
      ['Origin', TRUSTED + ' '],
      [' Origin', TRUSTED],
      ['Origin ', TRUSTED],
      ['Origin', TRUSTED, 'origin', TRUSTED],
      [
        'Origin', TRUSTED,
        'Origin', 'https://unknown.example',
      ],
      [
        'Origin', 'https://unknown.example',
        'Origin', TRUSTED,
      ],
      [
        'Origin', TRUSTED,
        'Host', 123,
      ],
    ];

    it.each(
      rejected.map(value => ({ value })),
    )(
      'rejects malformed raw headers %#',
      ({ value }) => {
        expectForbidden(
          () => guard.canActivate(
            makeContext(
              makeRequest(TRUSTED, value),
            ),
          ),
        );
      },
    );

    it('rejects missing rawHeaders', () => {
      expectForbidden(
        () => guard.canActivate(
          makeContext({
            headers: {
              origin: TRUSTED,
            },
          }),
        ),
      );
    });

    it('rejects Referer without Origin', () => {
      expectForbidden(
        () => guard.canActivate(
          makeContext({
            headers: {
              referer: TRUSTED + '/login',
            },

            rawHeaders: [
              'Referer', TRUSTED + '/login',
            ],
          }),
        ),
      );
    });

    it('does not substitute forwarded headers for Origin', () => {
      expectForbidden(
        () => guard.canActivate(
          makeContext({
            headers: {
              'x-forwarded-host': 'localhost:4200',
            },

            rawHeaders: [
              'X-Forwarded-Host', 'localhost:4200',
            ],
          }),
        ),
      );
    });
  });

  describe('invalid request contexts', () => {
    const rejected: unknown[] = [
      undefined,
      null,
      {},
      { headers: null },
      { headers: {} },
      {
        headers: {},
        rawHeaders: ['Origin', TRUSTED],
      },
    ];

    it.each(
      rejected.map(value => ({ value })),
    )(
      'rejects incomplete request %#',
      ({ value }) => {
        expectForbidden(
          () => guard.canActivate(
            makeContext(value),
          ),
        );
      },
    );

    it.each([
      'ws',
      'rpc',
      'graphql',
    ])(
      'rejects non-HTTP context %s',
      type => {
        const switchToHttp = vi.fn();

        const context = {
          getType: () => type,
          switchToHttp,
        } as unknown as ExecutionContext;

        expectForbidden(
          () => guard.canActivate(context),
        );

        expect(
          switchToHttp,
        ).not.toHaveBeenCalled();
      },
    );
  });

  describe('environment isolation', () => {
    const production = new AuthOriginGuard(
      makeConfig({
        NODE_ENV: 'production',
        FRONTEND_URL: 'https://auction.example.com',
        AUTH_COOKIE_SECURE: 'true',
      }),
    );

    it('allows the configured production origin', () => {
      expect(
        production.canActivate(
          makeContext(
            makeRequest(
              'https://auction.example.com',
            ),
          ),
        ),
      ).toBe(true);
    });

    it.each([
      TRUSTED,
      'http://auction.example.com',
      'https://other.auction.example.com',
    ])(
      'rejects unauthorized production origin %s',
      origin => {
        expectForbidden(
          () => production.canActivate(
            makeContext(
              makeRequest(origin),
            ),
          ),
        );
      },
    );

    it('does not disclose rejected origin values', () => {
      const origin =
        'https://private-synthetic.example';

      expectForbidden(
        () => guard.canActivate(
          makeContext(
            makeRequest(origin),
          ),
        ),
      );
    });
  });
});
