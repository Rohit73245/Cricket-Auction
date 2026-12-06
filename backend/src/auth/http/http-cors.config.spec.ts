import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  parseAuthConfig,
} from '../../config/auth.config.js';

import {
  createHttpCorsOptions,
} from './http-cors.config.js';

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

type OriginCallback = (
  origin: unknown,
  callback: (
    error: Error | null,
    allowed?: boolean,
  ) => void,
) => void;

function checkOrigin(
  config: ReturnType<typeof makeConfig>,
  origin: unknown,
  allowed: boolean,
) {
  const options = createHttpCorsOptions(config);

  expect(typeof options.origin).toBe('function');

  const callback = vi.fn();

  const check =
    options.origin as OriginCallback;

  check(origin, callback);

  expect(callback).toHaveBeenCalledTimes(1);

  expect(callback).toHaveBeenCalledWith(
    null,
    allowed,
  );
}

describe('HTTP CORS configuration', () => {
  const config = makeConfig();

  it('enables credential support', () => {
    expect(
      createHttpCorsOptions(config).credentials,
    ).toBe(true);
  });

  it('preserves the approved HTTP methods', () => {
    expect(
      createHttpCorsOptions(config).methods,
    ).toEqual([
      'GET',
      'POST',
      'PUT',
      'PATCH',
      'DELETE',
      'OPTIONS',
    ]);
  });

  it('allows only approved request headers', () => {
    expect(
      createHttpCorsOptions(config).allowedHeaders,
    ).toEqual([
      'Content-Type',
      'Authorization',
    ]);
  });

  it('exposes only approved rate limiting response headers', () => {
    expect(
      createHttpCorsOptions(config).exposedHeaders,
    ).toEqual([
      'Retry-After',
      'X-RateLimit-Limit',
      'X-RateLimit-Remaining',
      'X-RateLimit-Reset',
    ]);
  });

  it('creates independent exposed header arrays', () => {
    const first = createHttpCorsOptions(config);
    const second = createHttpCorsOptions(config);

    expect(first.exposedHeaders).not.toBe(
      second.exposedHeaders,
    );
  });

  it('handles preflight without invoking the next handler', () => {
    expect(
      createHttpCorsOptions(config).preflightContinue,
    ).toBe(false);
  });

  it('uses HTTP 204 for successful preflight', () => {
    expect(
      createHttpCorsOptions(config).optionsSuccessStatus,
    ).toBe(204);
  });

  it('uses a callback instead of a wildcard origin', () => {
    const options = createHttpCorsOptions(config);

    expect(typeof options.origin).toBe('function');
    expect(options.origin).not.toBe('*');
  });

  it('allows the exact configured frontend origin', () => {
    checkOrigin(config, TRUSTED, true);
  });

  const rejected: unknown[] = [
    undefined,
    null,
    '',
    'null',
    false,
    123,
    {},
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
    'denies CORS permission for origin %#',
    ({ value }) => {
      checkOrigin(config, value, false);
    },
  );

  it('does not produce an error for missing Origin', () => {
    checkOrigin(config, undefined, false);
  });

  it('isolates production origins', () => {
    const production = makeConfig({
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://auction.example.com',
      AUTH_COOKIE_SECURE: 'true',
    });

    checkOrigin(
      production,
      'https://auction.example.com',
      true,
    );

    checkOrigin(production, TRUSTED, false);

    checkOrigin(
      production,
      'http://auction.example.com',
      false,
    );
  });

  it('keeps separate configurations isolated', () => {
    const alternate = makeConfig({
      FRONTEND_URL: 'http://localhost:4300',
    });

    checkOrigin(config, TRUSTED, true);
    checkOrigin(alternate, TRUSTED, false);

    checkOrigin(
      alternate,
      'http://localhost:4300',
      true,
    );
  });

  it('creates independent options objects', () => {
    const first = createHttpCorsOptions(config);
    const second = createHttpCorsOptions(config);

    expect(first).not.toBe(second);

    expect(first.methods).not.toBe(second.methods);

    expect(first.allowedHeaders).not.toBe(
      second.allowedHeaders,
    );
  });
});
