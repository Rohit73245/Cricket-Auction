import 'reflect-metadata';

import { Test } from '@nestjs/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AuthModule } from './auth.module.js';

import {
  AUTH_CONFIG,
  AuthConfigModule,
} from '../config/auth-config.module.js';

import {
  AuthConfigurationError,
  type AuthConfig,
} from '../config/auth.config.js';

const TEST_SECRET =
  'a92c5e71f803d6b419ce027ab584f3d6' +
  'e7148b2c903fa65d17bc084e6a293f51' +
  '38d7a901c5e24fb6830da759e14c62b8' +
  'f5069d3a7b12e84c95af360d2e718bc4';

describe('Authentication module initialization', () => {
  beforeEach(() => {
    const keys = [
      'NODE_ENV',
      'PORT',
      'FRONTEND_URL',
      'AUTH_JWT_SECRET',
      'AUTH_JWT_ISSUER',
      'AUTH_JWT_AUDIENCE',
      'AUTH_ACCESS_TOKEN_TTL_SECONDS',
      'AUTH_REFRESH_TOKEN_TTL_SECONDS',
      'AUTH_EMAIL_VERIFICATION_TTL_SECONDS',
      'AUTH_PASSWORD_RESET_TTL_SECONDS',
      'AUTH_COOKIE_SECURE',
      'GOOGLE_CLIENT_ID',
      'SMTP_HOST',
      'SMTP_PORT',
      'SMTP_SECURE',
      'SMTP_USER',
      'SMTP_PASSWORD',
      'MAIL_FROM',
    ];

    for (const key of keys) {
      vi.stubEnv(key, undefined);
    }

    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('AUTH_JWT_SECRET', TEST_SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('initializes with its configuration dependency', async () => {
    const module = await Test.createTestingModule({
      imports: [AuthModule],
    }).compile();

    try {
      await module.init();

      expect(module.get(AuthModule)).toBeInstanceOf(
        AuthModule,
      );

      const config = module
        .select(AuthConfigModule)
        .get<AuthConfig>(
          AUTH_CONFIG,
          { strict: true },
        );

      expect(config.environment).toBe('test');
      expect(config.jwt.secret).toBe(TEST_SECRET);
    } finally {
      await module.close();
    }
  });

  it('rejects initialization when configuration is invalid', async () => {
    vi.stubEnv('AUTH_JWT_SECRET', undefined);

    await expect(
      Test.createTestingModule({
        imports: [AuthModule],
      }).compile(),
    ).rejects.toBeInstanceOf(AuthConfigurationError);
  });
});
