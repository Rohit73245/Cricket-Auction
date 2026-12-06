import 'reflect-metadata';

import {
  Inject,
  Injectable,
  Module,
} from '@nestjs/common';

import { Test } from '@nestjs/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  AUTH_CONFIG,
  AuthConfigModule,
} from './auth-config.module.js';

import {
  AuthConfigurationError,
  type AuthConfig,
} from './auth.config.js';

const TEST_SECRET =
  'a92c5e71f803d6b419ce027ab584f3d6' +
  'e7148b2c903fa65d17bc084e6a293f51' +
  '38d7a901c5e24fb6830da759e14c62b8' +
  'f5069d3a7b12e84c95af360d2e718bc4';

const CONFIG_KEYS = [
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
] as const;

@Injectable()
class ConfigConsumer {
  constructor(
    @Inject(AUTH_CONFIG)
    readonly config: AuthConfig,
  ) {}
}

@Module({
  providers: [ConfigConsumer],
})
class IsolatedConsumerModule {}

describe('Authentication configuration module', () => {
  beforeEach(() => {
    for (const key of CONFIG_KEYS) {
      vi.stubEnv(key, undefined);
    }

    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('AUTH_JWT_SECRET', TEST_SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const createModule = () =>
    Test.createTestingModule({
      imports: [AuthConfigModule],
    }).compile();

  it('initializes with valid configuration', async () => {
    const module = await createModule();

    try {
      const config = module.get<AuthConfig>(AUTH_CONFIG);

      expect(config.environment).toBe('test');
      expect(config.port).toBe(3000);
      expect(config.jwt.accessTokenTtlSeconds).toBe(900);
      expect(config.google).toBeNull();
      expect(config.smtp).toBeNull();
    } finally {
      await module.close();
    }
  });

  it('reads environment values during module initialization', async () => {
    vi.stubEnv('PORT', '3100');

    const module = await createModule();

    try {
      expect(
        module.get<AuthConfig>(AUTH_CONFIG).port,
      ).toBe(3100);
    } finally {
      await module.close();
    }
  });

  it('preserves the initialized configuration snapshot', async () => {
    const module = await createModule();

    try {
      const config = module.get<AuthConfig>(AUTH_CONFIG);

      vi.stubEnv('PORT', '3200');

      expect(config.port).toBe(3000);
      expect(
        module.get<AuthConfig>(AUTH_CONFIG).port,
      ).toBe(3000);
    } finally {
      await module.close();
    }
  });

  it('injects configuration into an authorized consumer', async () => {
    const module = await Test.createTestingModule({
      imports: [AuthConfigModule],
      providers: [ConfigConsumer],
    }).compile();

    try {
      expect(
        module.get(ConfigConsumer).config,
      ).toBe(module.get(AUTH_CONFIG));
    } finally {
      await module.close();
    }
  });

  it('returns the same singleton configuration instance', async () => {
    const module = await createModule();

    try {
      expect(module.get(AUTH_CONFIG)).toBe(
        module.get(AUTH_CONFIG),
      );
    } finally {
      await module.close();
    }
  });

  it('does not expose configuration globally', async () => {
    await expect(
      Test.createTestingModule({
        imports: [
          AuthConfigModule,
          IsolatedConsumerModule,
        ],
      }).compile(),
    ).rejects.toThrow();
  });

  it('provides immutable configuration objects', async () => {
    const module = await createModule();

    try {
      const config = module.get<AuthConfig>(AUTH_CONFIG);

      expect(Object.isFrozen(config)).toBe(true);
      expect(Object.isFrozen(config.jwt)).toBe(true);
      expect(Object.isFrozen(config.cookie)).toBe(true);
    } finally {
      await module.close();
    }
  });

  it('rejects initialization without a JWT secret', async () => {
    vi.stubEnv('AUTH_JWT_SECRET', undefined);

    await expect(createModule()).rejects.toBeInstanceOf(
      AuthConfigurationError,
    );
  });

  it('rejects initialization with a malformed JWT secret', async () => {
    vi.stubEnv('AUTH_JWT_SECRET', 'invalid-secret');

    await expect(createModule()).rejects.toThrow(
      'AUTH_JWT_SECRET',
    );
  });

  it('rejects initialization with an invalid port', async () => {
    vi.stubEnv('PORT', '65536');

    await expect(createModule()).rejects.toThrow(
      'PORT',
    );
  });

  it('rejects insecure production cookies', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv(
      'FRONTEND_URL',
      'https://auction.example.com',
    );
    vi.stubEnv('AUTH_COOKIE_SECURE', 'false');

    await expect(createModule()).rejects.toThrow(
      'AUTH_COOKIE_SECURE',
    );
  });

  it('rejects insecure production frontend origins', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv(
      'FRONTEND_URL',
      'http://auction.example.com',
    );

    await expect(createModule()).rejects.toThrow(
      'FRONTEND_URL',
    );
  });

  it('does not expose invalid credentials in initialization errors', async () => {
    const invalidSecret = 'private-invalid-test-credential';

    vi.stubEnv('AUTH_JWT_SECRET', invalidSecret);

    const error = await createModule().then(
      async module => {
        await module.close();
        throw new Error('Unexpected initialization success');
      },
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(AuthConfigurationError);

    expect(String(error)).not.toContain(invalidSecret);
  });
});
