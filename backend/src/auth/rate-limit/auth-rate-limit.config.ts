import type {
  ThrottlerModuleOptions,
} from '@nestjs/throttler';

import {
  AUTH_RATE_LIMIT_MESSAGE,
  getAuthIpRateLimit,
} from './auth-rate-limit.policy.js';

export const AUTH_THROTTLER_NAME = 'default';

export const AUTH_RATE_LIMIT_IPV6_PREFIX = 64;

/**
 * Creates fresh authentication throttler options.
 *
 * Endpoint-specific policies will override the default
 * policy through explicit authentication decorators.
 *
 * This configuration does not register a global guard.
 */
export function createAuthRateLimitOptions():
  ThrottlerModuleOptions {
  const defaultPolicy = getAuthIpRateLimit('login');

  return {
    throttlers: [
      {
        name: AUTH_THROTTLER_NAME,
        limit: defaultPolicy.limit,
        ttl: defaultPolicy.ttl,
        blockDuration: defaultPolicy.blockDuration,
      },
    ],

    ipv6SubnetPrefix: AUTH_RATE_LIMIT_IPV6_PREFIX,

    setHeaders: true,

    errorMessage: AUTH_RATE_LIMIT_MESSAGE,
  };
}
