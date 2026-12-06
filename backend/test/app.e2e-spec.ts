import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
import { randomBytes } from 'node:crypto';
import { AUTH_CONFIG } from '../src/config/auth-config.module.js';
import { parseAuthConfig } from '../src/config/auth.config.js';
import { AccessTokenService } from '../src/auth/jwt/access-token.service.js';
import { RefreshCookieService } from '../src/auth/cookies/refresh-cookie.service.js';
import { AuthOriginGuard } from '../src/auth/http/auth-origin.guard.js';
import { AuthRateLimitGuard } from '../src/auth/rate-limit/auth-rate-limit.guard.js';

const TEST_AUTH_CONFIG = parseAuthConfig({
  NODE_ENV: 'test',
  FRONTEND_URL: 'http://localhost:4200',
  AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
  AUTH_COOKIE_SECURE: 'false',
});

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(AUTH_CONFIG)
      .useValue(TEST_AUTH_CONFIG)
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('Hello World!');
  });

  it('registers the authentication infrastructure', () => {
    expect(app.get(AUTH_CONFIG)).toBe(TEST_AUTH_CONFIG);

    expect(app.get(AccessTokenService))
      .toBeInstanceOf(AccessTokenService);

    expect(app.get(RefreshCookieService))
      .toBeInstanceOf(RefreshCookieService);

    expect(app.get(AuthOriginGuard))
      .toBeInstanceOf(AuthOriginGuard);

    expect(app.get(AuthRateLimitGuard))
      .toBeInstanceOf(AuthRateLimitGuard);
  });

  afterEach(async () => {
    await app.close();
  });
});
