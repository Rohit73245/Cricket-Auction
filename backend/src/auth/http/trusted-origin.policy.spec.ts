import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  parseAuthConfig,
} from '../../config/auth.config.js';

import {
  isTrustedOrigin,
} from './trusted-origin.policy.js';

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

describe('Trusted origin policy', () => {
  const config = makeConfig();

  it('accepts the exact configured origin', () => {
    expect(
      isTrustedOrigin(TRUSTED, config),
    ).toBe(true);
  });

  const rejected: unknown[] = [
    undefined,
    null,
    '',
    'null',
    false,
    true,
    123,
    {},
    [],
    [TRUSTED],
    new String(TRUSTED),
    'http://localhost:4300',
    'http://localhost',
    'http://127.0.0.1:4200',
    'http://[::1]:4200',
    'https://localhost:4200',
    'http://LOCALHOST:4200',
    'https://unknown.example',
    'http://localhost.evil.example:4200',
    'http://user@localhost:4200',
    TRUSTED + '/',
    TRUSTED + '/login',
    TRUSTED + '?query=1',
    TRUSTED + '#fragment',
    TRUSTED + ', https://unknown.example',
    TRUSTED + ' https://unknown.example',
    TRUSTED + ',' + TRUSTED,
    ' ' + TRUSTED,
    TRUSTED + ' ',
    TRUSTED + '\n',
    TRUSTED + '\r',
    TRUSTED + '\t',
    TRUSTED + '\0',
  ];

  it.each(
    rejected.map(value => ({ value })),
  )(
    'rejects untrusted origin %#',
    ({ value }) => {
      expect(
        isTrustedOrigin(value, config),
      ).toBe(false);
    },
  );

  it('uses the normalized configured origin', () => {
    const normalized = makeConfig({
      FRONTEND_URL: TRUSTED + '/',
    });

    expect(
      isTrustedOrigin(TRUSTED, normalized),
    ).toBe(true);

    expect(
      isTrustedOrigin(TRUSTED + '/', normalized),
    ).toBe(false);
  });

  it('supports an explicitly configured alternate port', () => {
    const alternate = makeConfig({
      FRONTEND_URL: 'http://localhost:4300',
    });

    expect(
      isTrustedOrigin(
        'http://localhost:4300',
        alternate,
      ),
    ).toBe(true);

    expect(
      isTrustedOrigin(TRUSTED, alternate),
    ).toBe(false);
  });

  it('supports explicitly configured IPv4 origins', () => {
    const alternate = makeConfig({
      FRONTEND_URL: 'http://127.0.0.1:4200',
    });

    expect(
      isTrustedOrigin(
        'http://127.0.0.1:4200',
        alternate,
      ),
    ).toBe(true);

    expect(
      isTrustedOrigin(TRUSTED, alternate),
    ).toBe(false);
  });

  it('supports explicitly configured IPv6 origins', () => {
    const alternate = makeConfig({
      FRONTEND_URL: 'http://[::1]:4200',
    });

    expect(
      isTrustedOrigin(
        'http://[::1]:4200',
        alternate,
      ),
    ).toBe(true);
  });

  it('isolates production from development origins', () => {
    const production = makeConfig({
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://auction.example.com',
      AUTH_COOKIE_SECURE: 'true',
    });

    expect(
      isTrustedOrigin(
        'https://auction.example.com',
        production,
      ),
    ).toBe(true);

    expect(
      isTrustedOrigin(TRUSTED, production),
    ).toBe(false);

    expect(
      isTrustedOrigin(
        'http://auction.example.com',
        production,
      ),
    ).toBe(false);
  });

  it('does not trust production subdomains automatically', () => {
    const production = makeConfig({
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://auction.example.com',
      AUTH_COOKIE_SECURE: 'true',
    });

    expect(
      isTrustedOrigin(
        'https://other.auction.example.com',
        production,
      ),
    ).toBe(false);
  });
});
