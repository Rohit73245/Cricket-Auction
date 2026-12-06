import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  AUTH_THROTTLER_NAME,
  AUTH_RATE_LIMIT_IPV6_PREFIX,
  createAuthRateLimitOptions,
} from './auth-rate-limit.config.js';

import {
  AUTH_RATE_LIMIT_MESSAGE,
  AUTH_IP_RATE_LIMITS,
} from './auth-rate-limit.policy.js';

function getOptions() {
  const options = createAuthRateLimitOptions();

  if (Array.isArray(options)) {
    throw new Error(
      'Expected object-based throttler configuration.',
    );
  }

  return options;
}

describe('Authentication throttler configuration', () => {
  it('uses the default throttler name', () => {
    expect(AUTH_THROTTLER_NAME).toBe('default');

    expect(
      getOptions().throttlers[0]?.name,
    ).toBe('default');
  });

  it('registers exactly one throttler', () => {
    expect(
      getOptions().throttlers,
    ).toHaveLength(1);
  });

  it('uses the approved login request limit', () => {
    expect(
      getOptions().throttlers[0]?.limit,
    ).toBe(50);
  });

  it('uses the approved default time window', () => {
    expect(
      getOptions().throttlers[0]?.ttl,
    ).toBe(900_000);
  });

  it('defines no additional blocking duration', () => {
    expect(
      getOptions().throttlers[0]?.blockDuration,
    ).toBe(0);
  });

  it('groups IPv6 addresses using a /64 prefix', () => {
    expect(
      AUTH_RATE_LIMIT_IPV6_PREFIX,
    ).toBe(64);

    expect(
      getOptions().ipv6SubnetPrefix,
    ).toBe(64);
  });

  it('enables rate limit response headers', () => {
    expect(
      getOptions().setHeaders,
    ).toBe(true);
  });

  it('uses the generic rate limit error message', () => {
    expect(
      getOptions().errorMessage,
    ).toBe(AUTH_RATE_LIMIT_MESSAGE);
  });

  it('creates independent configuration objects', () => {
    const first = getOptions();
    const second = getOptions();

    expect(first).not.toBe(second);

    expect(
      first.throttlers,
    ).not.toBe(second.throttlers);

    expect(
      first.throttlers[0],
    ).not.toBe(second.throttlers[0]);

    expect(first).toEqual(second);
  });

  it('does not mutate the centralized policy', () => {
    const options = getOptions();

    options.throttlers[0]!.limit = 999;
    options.throttlers[0]!.ttl = 1000;

    expect(
      AUTH_IP_RATE_LIMITS.login,
    ).toEqual({
      limit: 50,
      ttl: 900_000,
      blockDuration: 0,
    });

    expect(
      getOptions().throttlers[0]?.limit,
    ).toBe(50);

    expect(
      getOptions().throttlers[0]?.ttl,
    ).toBe(900_000);
  });
});
