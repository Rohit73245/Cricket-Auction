import 'reflect-metadata';

import {
  Controller,
  Get,
  Post,
  HttpCode,
  Inject,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';

import type {
  INestApplication,
} from '@nestjs/common';

import type {
  Request,
  Response,
} from 'express';

import { Test } from '@nestjs/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { randomBytes } from 'node:crypto';

import cookieParser from 'cookie-parser';
import request from 'supertest';

import { AuthModule } from '../auth.module.js';

import {
  AUTH_CONFIG,
  AuthConfigModule,
} from '../../config/auth-config.module.js';

import {
  parseAuthConfig,
} from '../../config/auth.config.js';

import {
  RefreshCookieService,
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
} from '../cookies/refresh-cookie.service.js';

import {
  AuthOriginGuard,
} from './auth-origin.guard.js';

import {
  createHttpCorsOptions,
} from './http-cors.config.js';

const TOKEN = 'synthetic_refresh_token-123456789';

const LOCAL_ORIGIN = 'http://localhost:4200';

const PRODUCTION_ORIGIN =
  'https://auction.example.com';

const BASE = '/api/v1/auth';

const COOKIE = `${REFRESH_COOKIE_NAME}=${TOKEN}`;

@Controller('auth')
class TestAuthController {
  constructor(
    @Inject(RefreshCookieService)
    private readonly cookies: RefreshCookieService,
  ) {}

  @Get('public-probe')
  publicProbe() {
    return { ok: true };
  }

  @Post('issue')
  @HttpCode(200)
  @UseGuards(AuthOriginGuard)
  issue(
    @Res({ passthrough: true })
    response: Response,
  ) {
    this.cookies.set(
      response,
      TOKEN,
      new Date(Date.now() + 60_000),
    );

    return { ok: true };
  }

  @Post('read')
  @HttpCode(200)
  @UseGuards(AuthOriginGuard)
  read(
    @Req() incoming: Request,
  ) {
    const token = this.cookies.read(incoming);

    return {
      present: token !== null,
      matches: token === TOKEN,
    };
  }

  @Post('clear')
  @HttpCode(200)
  @UseGuards(AuthOriginGuard)
  clear(
    @Res({ passthrough: true })
    response: Response,
  ) {
    this.cookies.clear(response);

    return { ok: true };
  }
}

async function createTestApp(
  production = false,
): Promise<INestApplication> {
  const config = parseAuthConfig({
    NODE_ENV: production ? 'production' : 'test',

    FRONTEND_URL: production
      ? PRODUCTION_ORIGIN
      : LOCAL_ORIGIN,

    AUTH_JWT_SECRET:
      randomBytes(64).toString('hex'),

    AUTH_COOKIE_SECURE:
      production ? 'true' : 'false',
  });

  const module = await Test.createTestingModule({
    imports: [AuthModule, AuthConfigModule],
    controllers: [TestAuthController],
  })
    .overrideProvider(AUTH_CONFIG)
    .useValue(config)
    .compile();

  const app = module.createNestApplication({
    logger: false,
  });

  try {
    app.setGlobalPrefix('api/v1');

    app.enableCors(
      createHttpCorsOptions(config),
    );

    app.use(cookieParser());

    await app.init();

    return app;
  } catch (error) {
    await app.close();

    throw error;
  }
}

function getSetCookie(
  headers: Record<string, unknown>,
): string {
  const values = headers['set-cookie'];

  expect(Array.isArray(values)).toBe(true);

  if (
    !Array.isArray(values)
    || values.length !== 1
    || typeof values[0] !== 'string'
  ) {
    throw new Error(
      'Expected exactly one Set-Cookie header.',
    );
  }

  return values[0];
}

describe('Authentication HTTP integration', () => {
  let app: INestApplication;

  beforeEach(async () => {
    app = await createTestApp();
  });

  afterEach(async () => {
    if (app) {
      await app.close();
    }
  });

  describe('HTTP CORS behavior', () => {
    it('allows the exact configured origin', async () => {
      const response = await request(app.getHttpServer())
        .get(`${BASE}/public-probe`)
        .set('Origin', LOCAL_ORIGIN)
        .expect(200);

      expect(
        response.headers['access-control-allow-origin'],
      ).toBe(LOCAL_ORIGIN);

      expect(
        response.headers['access-control-allow-credentials'],
      ).toBe('true');

      expect(response.headers.vary).toContain('Origin');
    });

    it.each([
      'http://localhost:4201',
      'http://127.0.0.1:4200',
      'https://localhost:4200',
      'https://evil.example.com',
      'http://localhost:4200.evil.example.com',
      'null',
    ])(
      'does not grant CORS permission to %s',
      async origin => {
        const response = await request(app.getHttpServer())
          .get(`${BASE}/public-probe`)
          .set('Origin', origin)
          .expect(200);

        expect(
          response.headers['access-control-allow-origin'],
        ).toBeUndefined();

        expect(
          response.headers['access-control-allow-credentials'],
        ).toBeUndefined();
      },
    );

    it('permits public HTTP requests without Origin', async () => {
      const response = await request(app.getHttpServer())
        .get(`${BASE}/public-probe`)
        .expect(200);

      expect(response.body).toEqual({ ok: true });

      expect(
        response.headers['access-control-allow-origin'],
      ).toBeUndefined();
    });

    it('handles trusted credentialed preflight', async () => {
      const response = await request(app.getHttpServer())
        .options(`${BASE}/issue`)
        .set('Origin', LOCAL_ORIGIN)
        .set('Access-Control-Request-Method', 'POST')
        .set(
          'Access-Control-Request-Headers',
          'content-type,authorization',
        )
        .expect(204);

      expect(
        response.headers['access-control-allow-origin'],
      ).toBe(LOCAL_ORIGIN);

      expect(
        response.headers['access-control-allow-credentials'],
      ).toBe('true');

      expect(
        response.headers['access-control-allow-methods']
          .split(','),
      ).toContain('POST');

      expect(
        response.headers['access-control-allow-headers']
          .toLowerCase()
          .split(','),
      ).toEqual([
        'content-type',
        'authorization',
      ]);

      expect(response.headers['set-cookie']).toBeUndefined();
    });

    it('does not authorize untrusted preflight', async () => {
      const response = await request(app.getHttpServer())
        .options(`${BASE}/issue`)
        .set('Origin', 'https://evil.example.com')
        .set('Access-Control-Request-Method', 'POST');

      expect(
        response.headers['access-control-allow-origin'],
      ).toBeUndefined();

      expect(
        response.headers['access-control-allow-credentials'],
      ).toBeUndefined();

      expect(response.headers['set-cookie']).toBeUndefined();
    });
  });

  describe('Authentication origin enforcement', () => {
    it.each([
      'issue',
      'read',
      'clear',
    ])(
      'rejects missing Origin on %s',
      async endpoint => {
        const response = await request(app.getHttpServer())
          .post(`${BASE}/${endpoint}`)
          .set('Cookie', COOKIE)
          .expect(403);

        expect(response.headers['set-cookie']).toBeUndefined();
      },
    );

    it.each([
      'issue',
      'read',
      'clear',
    ])(
      'rejects untrusted Origin on %s',
      async endpoint => {
        const response = await request(app.getHttpServer())
          .post(`${BASE}/${endpoint}`)
          .set('Origin', 'https://evil.example.com')
          .set('Cookie', COOKIE)
          .expect(403);

        expect(response.headers['set-cookie']).toBeUndefined();

        expect(response.body.message).toBe(
          'Request origin is not allowed.',
        );
      },
    );

    it('does not trust Referer as an Origin replacement', async () => {
      await request(app.getHttpServer())
        .post(`${BASE}/issue`)
        .set('Referer', `${LOCAL_ORIGIN}/login`)
        .expect(403);
    });

    it('rejects a combined Origin value', async () => {
      await request(app.getHttpServer())
        .post(`${BASE}/issue`)
        .set(
          'Origin',
          `${LOCAL_ORIGIN}, ${LOCAL_ORIGIN}`,
        )
        .expect(403);
    });

    it('rejects an alternate local port', async () => {
      await request(app.getHttpServer())
        .post(`${BASE}/issue`)
        .set('Origin', 'http://localhost:4201')
        .expect(403);
    });
  });

  describe('Actual cookie issuance', () => {
    it('issues the correct local cookie attributes', async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/issue`)
        .set('Origin', LOCAL_ORIGIN)
        .expect(200);

      const cookie = getSetCookie(response.headers);

      expect(cookie.startsWith(`${COOKIE};`)).toBe(true);

      expect(cookie).toContain('HttpOnly');

      expect(cookie).toContain('SameSite=Lax');

      expect(cookie).toContain(
        `Path=${REFRESH_COOKIE_PATH}`,
      );

      expect(cookie).not.toMatch(/;\s*Domain=/i);

      expect(cookie).not.toMatch(/;\s*Secure(?:;|$)/i);

      const lifetime = Number(
        cookie.match(/Max-Age=(\d+)/)?.[1],
      );

      expect(lifetime).toBeGreaterThan(0);

      expect(lifetime).toBeLessThanOrEqual(60);

      expect(response.body).toEqual({ ok: true });

      expect(JSON.stringify(response.body))
        .not.toContain(TOKEN);
    });

    it('supports a complete cookie issuance and read round trip', async () => {
      const agent = request.agent(app.getHttpServer());

      await agent
        .post(`${BASE}/issue`)
        .set('Origin', LOCAL_ORIGIN)
        .expect(200);

      const response = await agent
        .post(`${BASE}/read`)
        .set('Origin', LOCAL_ORIGIN)
        .expect(200);

      expect(response.body).toEqual({
        present: true,
        matches: true,
      });
    });
  });

  describe('Actual cookie reading', () => {
    it.each([
      COOKIE,
      `theme=dark; ${COOKIE}`,
      `${COOKIE}; theme=dark`,
      `theme=dark; theme=light; ${COOKIE}`,
      `malformed; ${COOKIE}`,
    ])(
      'accepts canonical cookie case %#',
      async cookie => {
        const response = await request(app.getHttpServer())
          .post(`${BASE}/read`)
          .set('Origin', LOCAL_ORIGIN)
          .set('Cookie', cookie)
          .expect(200);

        expect(response.body).toEqual({
          present: true,
          matches: true,
        });
      },
    );

    it('returns no refresh cookie when absent', async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/read`)
        .set('Origin', LOCAL_ORIGIN)
        .expect(200);

      expect(response.body).toEqual({
        present: false,
        matches: false,
      });
    });

    it('preserves unrelated cookies', async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/read`)
        .set('Origin', LOCAL_ORIGIN)
        .set('Cookie', 'theme=dark')
        .expect(200);

      expect(response.body).toEqual({
        present: false,
        matches: false,
      });
    });

    it.each([
      `${COOKIE}; ${COOKIE}`,

      `${COOKIE}; ${REFRESH_COOKIE_NAME}=different`,

      REFRESH_COOKIE_NAME,

      `${REFRESH_COOKIE_NAME}; ${COOKIE}`,

      `${COOKIE}; ${REFRESH_COOKIE_NAME}`,

      `${REFRESH_COOKIE_NAME}="${TOKEN}"`,

      `${REFRESH_COOKIE_NAME}=%73${TOKEN.slice(1)}`,

      `${REFRESH_COOKIE_NAME} =${TOKEN}`,

      `${REFRESH_COOKIE_NAME}= ${TOKEN}`,

      `${REFRESH_COOKIE_NAME}=`,

      `${REFRESH_COOKIE_NAME}=token%ZZ`,

      `${REFRESH_COOKIE_NAME}=token%3Bother`,

      `${REFRESH_COOKIE_NAME}=j:%22${TOKEN}%22`,

      `${REFRESH_COOKIE_NAME}=s:${TOKEN}`,

      `${REFRESH_COOKIE_NAME}=${'a'.repeat(513)}`,

      `${COOKIE}, ${REFRESH_COOKIE_NAME}=different`,
    ])(
      'rejects malformed refresh cookie case %#',
      async cookie => {
        const response = await request(app.getHttpServer())
          .post(`${BASE}/read`)
          .set('Origin', LOCAL_ORIGIN)
          .set('Cookie', cookie)
          .expect(401);

        expect(response.body.message).toBe(
          'Invalid refresh token cookie.',
        );

        expect(JSON.stringify(response.body))
          .not.toContain(TOKEN);

        expect(
          response.headers['set-cookie'],
        ).toBeUndefined();
      },
    );

    it('rejects a malformed cookie from an untrusted origin before cookie validation', async () => {
      await request(app.getHttpServer())
        .post(`${BASE}/read`)
        .set('Origin', 'https://evil.example.com')
        .set('Cookie', `${COOKIE}; ${COOKIE}`)
        .expect(403);
    });
  });

  describe('Actual cookie clearing', () => {
    it('clears the cookie using matching security attributes', async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/clear`)
        .set('Origin', LOCAL_ORIGIN)
        .expect(200);

      const cookie = getSetCookie(response.headers);

      expect(cookie.startsWith(
        `${REFRESH_COOKIE_NAME}=;`,
      )).toBe(true);

      expect(cookie).toContain(
        `Path=${REFRESH_COOKIE_PATH}`,
      );

      expect(cookie).toContain('HttpOnly');

      expect(cookie).toContain('SameSite=Lax');

      expect(cookie).not.toMatch(/;\s*Domain=/i);

      expect(cookie).not.toMatch(/;\s*Secure(?:;|$)/i);

      const expires = cookie.match(
        /Expires=([^;]+)/i,
      )?.[1];

      expect(
        new Date(expires ?? '').getTime(),
      ).toBeLessThan(Date.now());
    });

    it('removes the issued cookie from the HTTP cookie jar', async () => {
      const agent = request.agent(app.getHttpServer());

      await agent
        .post(`${BASE}/issue`)
        .set('Origin', LOCAL_ORIGIN)
        .expect(200);

      const before = await agent
        .post(`${BASE}/read`)
        .set('Origin', LOCAL_ORIGIN)
        .expect(200);

      expect(before.body.present).toBe(true);

      await agent
        .post(`${BASE}/clear`)
        .set('Origin', LOCAL_ORIGIN)
        .expect(200);

      const after = await agent
        .post(`${BASE}/read`)
        .set('Origin', LOCAL_ORIGIN)
        .expect(200);

      expect(after.body).toEqual({
        present: false,
        matches: false,
      });
    });
  });
});

describe('Production HTTP security configuration', () => {
  let app: INestApplication;

  beforeEach(async () => {
    app = await createTestApp(true);
  });

  afterEach(async () => {
    if (app) {
      await app.close();
    }
  });

  it('issues Secure HttpOnly cookies', async () => {
    const response = await request(app.getHttpServer())
      .post(`${BASE}/issue`)
      .set('Origin', PRODUCTION_ORIGIN)
      .expect(200);

    const cookie = getSetCookie(response.headers);

    expect(cookie).toMatch(/;\s*Secure(?:;|$)/i);

    expect(cookie).toContain('HttpOnly');

    expect(cookie).toContain('SameSite=Lax');

    expect(cookie).toContain(
      `Path=${REFRESH_COOKIE_PATH}`,
    );

    expect(cookie).not.toMatch(/;\s*Domain=/i);

    expect(
      response.headers['access-control-allow-origin'],
    ).toBe(PRODUCTION_ORIGIN);

    expect(
      response.headers['access-control-allow-credentials'],
    ).toBe('true');
  });

  it('clears production cookies with Secure preserved', async () => {
    const response = await request(app.getHttpServer())
      .post(`${BASE}/clear`)
      .set('Origin', PRODUCTION_ORIGIN)
      .expect(200);

    const cookie = getSetCookie(response.headers);

    expect(cookie).toMatch(/;\s*Secure(?:;|$)/i);

    expect(cookie).toContain('HttpOnly');

    expect(cookie).toContain('SameSite=Lax');

    expect(cookie).toContain(
      `Path=${REFRESH_COOKIE_PATH}`,
    );
  });

  it.each([
    LOCAL_ORIGIN,
    'http://auction.example.com',
    'https://evil.example.com',
  ])(
    'rejects nonproduction origin %s',
    async origin => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/issue`)
        .set('Origin', origin)
        .expect(403);

      expect(
        response.headers['access-control-allow-origin'],
      ).toBeUndefined();

      expect(
        response.headers['set-cookie'],
      ).toBeUndefined();
    },
  );
});
