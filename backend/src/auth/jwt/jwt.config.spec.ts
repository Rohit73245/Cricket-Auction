import { randomBytes } from 'node:crypto';

import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  parseAuthConfig,
} from '../../config/auth.config.js';

import {
  createJwtOptions,
} from './jwt.config.js';

const secret = randomBytes(64).toString('hex');

function configuration(
  overrides: Record<string, string> = {},
) {
  return parseAuthConfig({
    NODE_ENV: 'test',
    AUTH_JWT_SECRET: secret,
    ...overrides,
  });
}

describe('JWT configuration factory', () => {
  it('decodes the signing secret into 64 bytes', () => {
    const options = createJwtOptions(configuration());

    expect(Buffer.isBuffer(options.secret)).toBe(true);

    expect(options.secret).toEqual(
      Buffer.from(secret, 'hex'),
    );
  });

  it('uses HS256 for signing', () => {
    expect(
      createJwtOptions(configuration())
        .signOptions?.algorithm,
    ).toBe('HS256');
  });

  it('allows only HS256 during verification', () => {
    expect(
      createJwtOptions(configuration())
        .verifyOptions?.algorithms,
    ).toEqual(['HS256']);
  });

  it('configures the default issuer', () => {
    const options = createJwtOptions(configuration());

    expect(options.signOptions?.issuer)
      .toBe('cricket-auction-api');

    expect(options.verifyOptions?.issuer)
      .toBe('cricket-auction-api');
  });

  it('configures the default audience', () => {
    const options = createJwtOptions(configuration());

    expect(options.signOptions?.audience)
      .toBe('cricket-auction-web');

    expect(options.verifyOptions?.audience)
      .toBe('cricket-auction-web');
  });

  it('configures a 900-second default lifetime', () => {
    const options = createJwtOptions(configuration());

    expect(options.signOptions?.expiresIn).toBe(900);
    expect(options.verifyOptions?.maxAge).toBe(900);
  });

  it('respects a shorter configured lifetime', () => {
    const options = createJwtOptions(configuration({
      AUTH_ACCESS_TOKEN_TTL_SECONDS: '300',
    }));

    expect(options.signOptions?.expiresIn).toBe(300);
    expect(options.verifyOptions?.maxAge).toBe(300);
  });

  it('respects a custom issuer and audience', () => {
    const options = createJwtOptions(configuration({
      AUTH_JWT_ISSUER: 'test-api',
      AUTH_JWT_AUDIENCE: 'test-web',
    }));

    expect(options.signOptions?.issuer).toBe('test-api');
    expect(options.verifyOptions?.issuer).toBe('test-api');

    expect(options.signOptions?.audience).toBe('test-web');
    expect(options.verifyOptions?.audience).toBe('test-web');
  });

  it('enforces expiration validation', () => {
    expect(
      createJwtOptions(configuration())
        .verifyOptions?.ignoreExpiration,
    ).toBe(false);
  });

  it('enforces not-before validation', () => {
    expect(
      createJwtOptions(configuration())
        .verifyOptions?.ignoreNotBefore,
    ).toBe(false);
  });

  it('uses zero clock tolerance', () => {
    expect(
      createJwtOptions(configuration())
        .verifyOptions?.clockTolerance,
    ).toBe(0);
  });

  it('disables payload mutation', () => {
    expect(
      createJwtOptions(configuration())
        .signOptions?.mutatePayload,
    ).toBe(false);
  });

  it('includes the issuance timestamp', () => {
    expect(
      createJwtOptions(configuration())
        .signOptions?.noTimestamp,
    ).toBe(false);
  });
});
