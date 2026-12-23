import { createHash } from 'node:crypto';

import {
  applyDecorators,
  UseGuards,
} from '@nestjs/common';

import { Throttle } from '@nestjs/throttler';

import {
  getAuthIpRateLimit,
  type AuthRateLimitOperation,
} from './auth-rate-limit.policy.js';

import {
  AUTH_THROTTLER_NAME,
} from './auth-rate-limit.config.js';

import {
  AuthRateLimitGuard,
} from './auth-rate-limit.guard.js';

/**
 * Applies an approved IP-based authentication policy
 * to an individual authentication endpoint.
 *
 * Account and session limits are enforced separately
 * by the corresponding authentication services.
 */
export function AuthRateLimit(
  operation: AuthRateLimitOperation,
): MethodDecorator {
  const policy = getAuthIpRateLimit(operation);

  return applyDecorators(
    Throttle({
      [AUTH_THROTTLER_NAME]: {
        limit: policy.limit,
        ttl: policy.ttl,
        blockDuration: policy.blockDuration,
        generateKey: (_context, tracker, name) =>
          createHash('sha256')
            .update(JSON.stringify([
              'cricket-auth-rate-limit-v1',
              operation,
              name,
              tracker,
            ]))
            .digest('hex'),
      },
    }),

    UseGuards(AuthRateLimitGuard),
  );
}
