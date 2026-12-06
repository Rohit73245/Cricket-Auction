import type {
  JwtModuleOptions,
} from '@nestjs/jwt';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

export function createJwtOptions(
  config: AuthConfig,
): JwtModuleOptions {
  const {
    secret,
    issuer,
    audience,
    accessTokenTtlSeconds,
  } = config.jwt;

  return {
    secret: Buffer.from(secret, 'hex'),

    signOptions: {
      algorithm: 'HS256',
      issuer,
      audience,
      expiresIn: accessTokenTtlSeconds,
      mutatePayload: false,
      noTimestamp: false,
    },

    verifyOptions: {
      algorithms: ['HS256'],
      issuer,
      audience,
      maxAge: accessTokenTtlSeconds,
      ignoreExpiration: false,
      ignoreNotBefore: false,
      clockTolerance: 0,
    },
  };
}
