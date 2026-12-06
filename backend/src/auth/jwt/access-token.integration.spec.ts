import 'reflect-metadata';

import {
  Inject,
  Injectable,
} from '@nestjs/common';

import { Test } from '@nestjs/testing';

import {
  randomBytes,
  randomUUID,
} from 'node:crypto';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  AuthModule,
} from '../auth.module.js';

import {
  AccessTokenService,
} from './access-token.service.js';

@Injectable()
class TokenConsumer {
  constructor(
    @Inject(AccessTokenService)
    readonly tokens: AccessTokenService,
  ) {}
}

describe('Access token module integration', () => {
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

    vi.stubEnv(
      'AUTH_JWT_SECRET',
      randomBytes(64).toString('hex'),
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('exports the access token service to importing modules', async () => {
    const module = await Test.createTestingModule({
      imports: [AuthModule],
      providers: [TokenConsumer],
    }).compile();

    try {
      await module.init();

      const consumer = module.get(TokenConsumer);

      expect(consumer.tokens).toBeInstanceOf(
        AccessTokenService,
      );

      expect(consumer.tokens).toBe(
        module.get(AccessTokenService),
      );
    } finally {
      await module.close();
    }
  });

  it('issues and verifies tokens through real dependency injection', async () => {
    const module = await Test.createTestingModule({
      imports: [AuthModule],
      providers: [TokenConsumer],
    }).compile();

    try {
      await module.init();

      const service = module.get(TokenConsumer).tokens;

      const identity = {
        userId: randomUUID(),
        sessionId: randomUUID(),
      };

      const result = await service.issue(identity);

      const verified = await service.verify(
        result.accessToken,
      );

      expect(verified.userId).toBe(identity.userId);
      expect(verified.sessionId).toBe(identity.sessionId);
      expect(result.expiresIn).toBe(900);
    } finally {
      await module.close();
    }
  });

  it('respects injected custom configuration', async () => {
    vi.stubEnv(
      'AUTH_ACCESS_TOKEN_TTL_SECONDS',
      '300',
    );

    vi.stubEnv('AUTH_JWT_ISSUER', 'integration-api');
    vi.stubEnv('AUTH_JWT_AUDIENCE', 'integration-web');

    const module = await Test.createTestingModule({
      imports: [AuthModule],
    }).compile();

    try {
      const service = module.get(AccessTokenService);

      const result = await service.issue({
        userId: randomUUID(),
        sessionId: randomUUID(),
      });

      const verified = await service.verify(
        result.accessToken,
      );

      expect(result.expiresIn).toBe(300);

      expect(
        verified.expiresAt - verified.issuedAt,
      ).toBe(300);
    } finally {
      await module.close();
    }
  });
});
