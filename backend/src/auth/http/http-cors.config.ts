import type {
  INestApplication,
} from '@nestjs/common';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import {
  isTrustedOrigin,
} from './trusted-origin.policy.js';

type HttpCorsOptions = Exclude<
  NonNullable<
    Parameters<INestApplication['enableCors']>[0]
  >,
  (...args: any[]) => any
>;

export function createHttpCorsOptions(
  config: AuthConfig,
): HttpCorsOptions {
  return {
    origin: (
      origin: string | undefined,
      callback: (
        error: Error | null,
        allowed?: boolean,
      ) => void,
    ) => {
      callback(
        null,
        isTrustedOrigin(origin, config),
      );
    },

    credentials: true,

    methods: [
      'GET',
      'POST',
      'PUT',
      'PATCH',
      'DELETE',
      'OPTIONS',
    ],

    allowedHeaders: [
      'Content-Type',
      'Authorization',
    ],

    exposedHeaders: [
      'Retry-After',
      'X-RateLimit-Limit',
      'X-RateLimit-Remaining',
      'X-RateLimit-Reset',
    ],

    preflightContinue: false,

    optionsSuccessStatus: 204,
  };
}
