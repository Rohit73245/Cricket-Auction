import 'reflect-metadata';

import {
  Controller,
  Get,
  Post,
  HttpCode,
  type INestApplication,
} from '@nestjs/common';

import { Test } from '@nestjs/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { vi } from 'vitest';

import { randomBytes } from 'node:crypto';
import { Agent } from 'node:http';

import request from 'supertest';

import { AuthModule } from '../auth.module.js';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import {
  parseAuthConfig,
} from '../../config/auth.config.js';

import {
  AuthRateLimit,
} from './auth-rate-limit.decorator.js';

@Controller('auth')
class RateLimitTestController {
  @Post('register')
  @HttpCode(200)
  @AuthRateLimit('registration')
  register() {
    return { ok: true };
  }

  @Post('login')
  @HttpCode(200)
  @AuthRateLimit('login')
  login() {
    return { ok: true };
  }

  @Post('google')
  @HttpCode(200)
  @AuthRateLimit('googleAuthentication')
  google() {
    return { ok: true };
  }

  @Post('forgot-password')
  @HttpCode(200)
  @AuthRateLimit('forgotPassword')
  forgotPassword() {
    return { ok: true };
  }

  @Post('reset-password')
  @HttpCode(200)
  @AuthRateLimit('resetPassword')
  resetPassword() {
    return { ok: true };
  }

  @Post('resend-verification')
  @HttpCode(200)
  @AuthRateLimit('resendVerification')
  resendVerification() {
    return { ok: true };
  }

  @Post('verify-email')
  @HttpCode(200)
  @AuthRateLimit('verifyEmail')
  verifyEmail() {
    return { ok: true };
  }

  @Post('refresh')
  @HttpCode(200)
  @AuthRateLimit('refreshToken')
  refresh() {
    return { ok: true };
  }
}

@Controller('auction-probe')
class UnprotectedTestController {
  @Get()
  probe() {
    return { ok: true };
  }
}

async function createTestApp():
  Promise<INestApplication> {
  const config = parseAuthConfig({
    NODE_ENV: 'test',
    FRONTEND_URL: 'http://localhost:4200',
    AUTH_JWT_SECRET:
      randomBytes(64).toString('hex'),
    AUTH_COOKIE_SECURE: 'false',
  });

  const moduleRef =
    await Test.createTestingModule({
      imports: [AuthModule],
      controllers: [
        RateLimitTestController,
        UnprotectedTestController,
      ],
    })
      .overrideProvider(AUTH_CONFIG)
      .useValue(config)
      .compile();

  const app =
    moduleRef.createNestApplication({
      logger: false,
    });

  try {
    app.setGlobalPrefix('api/v1');

    // Explicitly disable proxy trust.
    // Forwarding headers must not determine
    // the client IP in this test environment.
    app.getHttpAdapter()
      .getInstance()
      .set('trust proxy', false);

    // Keep one explicitly listening server alive
    // throughout each test, including concurrent requests.
    await app.listen(0, '127.0.0.1');

    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}

const cases = [
  ['register', 20, 900],
  ['login', 50, 900],
  ['google', 50, 900],
  ['forgot-password', 15, 900],
  ['reset-password', 20, 900],
  ['resend-verification', 15, 900],
  ['verify-email', 30, 900],
  ['refresh', 120, 60],
] as const;

describe('Authentication HTTP rate limiting', () => {
  let app: INestApplication;
  let httpAgent: Agent;

  beforeEach(async () => {
    app = await createTestApp();

    // Bound TCP connections independently of the number
    // of concurrently submitted HTTP requests.
    // This avoids OS-specific listen backlog exhaustion.
    httpAgent = new Agent({
      keepAlive: true,
      maxSockets: 64,
      maxTotalSockets: 64,
      maxFreeSockets: 16,
    });
  });

  afterEach(async () => {
    httpAgent?.destroy();

    if (app) {
      await app.close();
    }
  });

  function post(endpoint: string) {
    return request(app.getHttpServer())
      .post(`/api/v1/auth/${endpoint}`)
      .agent(httpAgent)
      .retry(0)
      .timeout({
        response: 10_000,
        deadline: 20_000,
      });
  }

  async function settleRequests<T>(
    requests: PromiseLike<T>[],
  ): Promise<T[]> {
    const results = await Promise.allSettled(
      requests,
    );

    const errors = results.filter(
      (result): result is PromiseRejectedResult =>
        result.status === 'rejected',
    );

    if (errors.length > 0) {
      throw new AggregateError(
        errors.map((result) => result.reason),
        `${errors.length} HTTP requests failed`,
      );
    }

    return results.map((result) => {
      if (result.status === 'fulfilled') {
        return result.value;
      }

      throw result.reason;
    });
  }

  async function exhaust(
    endpoint: string,
    limit: number,
  ) {
    for (let i = 0; i < limit; i++) {
      await post(endpoint).expect(200);
    }

    await post(endpoint).expect(429);
  }

  it.each(cases)(
    '%s enforces exactly %i requests',
    async (endpoint, limit, windowSeconds) => {
      for (let i = 1; i <= limit; i++) {
        const response =
          await post(endpoint).expect(200);

        expect(response.body).toEqual({
          ok: true,
        });

        expect(
          Number(
            response.headers['x-ratelimit-limit'],
          ),
        ).toBe(limit);

        expect(
          Number(
            response.headers[
              'x-ratelimit-remaining'
            ],
          ),
        ).toBe(limit - i);

        const reset = Number(
          response.headers['x-ratelimit-reset'],
        );

        expect(Number.isFinite(reset)).toBe(true);
        expect(reset).toBeGreaterThan(0);
        expect(reset).toBeLessThanOrEqual(
          windowSeconds,
        );
      }

      const blocked =
        await post(endpoint).expect(429);

      expect(blocked.body.statusCode).toBe(429);

      expect(blocked.body.message).toBe(
        'Too many requests. Please try again later.',
      );

      const retryAfter = Number(
        blocked.headers['retry-after'],
      );

      expect(
        Number.isFinite(retryAfter),
      ).toBe(true);

      expect(retryAfter).toBeGreaterThan(0);

      expect(retryAfter).toBeLessThanOrEqual(
        windowSeconds,
      );

      await post(endpoint).expect(429);
    },
    30_000,
  );

  it(
    'maintains independent endpoint counters',
    async () => {
      await exhaust('forgot-password', 15);

      const login =
        await post('login').expect(200);

      expect(
        Number(
          login.headers['x-ratelimit-remaining'],
        ),
      ).toBe(49);

      const resend =
        await post('resend-verification')
          .expect(200);

      expect(
        Number(
          resend.headers['x-ratelimit-remaining'],
        ),
      ).toBe(14);

      await post('forgot-password').expect(429);
    },
    30_000,
  );

  it(
    'does not trust client-supplied forwarding headers',
    async () => {
      for (let i = 1; i <= 20; i++) {
        await post('register')
          .set(
            'X-Forwarded-For',
            `192.0.2.${i}`,
          )
          .set(
            'X-Real-IP',
            `198.51.100.${i}`,
          )
          .set(
            'Forwarded',
            `for=203.0.113.${i}`,
          )
          .expect(200);
      }

      await post('register')
        .set('X-Forwarded-For', '192.0.2.100')
        .set('X-Real-IP', '198.51.100.100')
        .set('Forwarded', 'for=203.0.113.100')
        .expect(429);

      await post('register').expect(429);
    },
    30_000,
  );

  it(
    'does not throttle unprotected endpoints',
    async () => {
      await exhaust('login', 50);

      for (let i = 0; i < 60; i++) {
        const response = await request(
          app.getHttpServer(),
        )
          .get('/api/v1/auction-probe')
          .expect(200);

        expect(response.body).toEqual({
          ok: true,
        });

        expect(
          response.headers['x-ratelimit-limit'],
        ).toBeUndefined();

        expect(
          response.headers['retry-after'],
        ).toBeUndefined();
      }

      await post('login').expect(429);
    },
    30_000,
  );

  describe('HTTP expiry and recovery', () => {
    const startTime = Date.parse(
      '2026-01-01T10:00:00.000Z',
    );

    it.each([
      ['register', 20, 900_000],
      ['refresh', 120, 60_000],
    ] as const)(
      '%s automatically recovers at the exact expiry boundary',
      async (endpoint, limit, ttl) => {
        vi.useFakeTimers({
          toFake: ['Date'],
        });

        try {
          vi.setSystemTime(startTime);

          for (let i = 0; i < limit; i++) {
            await post(endpoint).expect(200);
          }

          const blocked =
            await post(endpoint).expect(429);

          expect(
            Number(blocked.headers['retry-after']),
          ).toBe(ttl / 1000);

          vi.setSystemTime(
            startTime + ttl - 1,
          );

          const before =
            await post(endpoint).expect(429);

          expect(
            Number(before.headers['retry-after']),
          ).toBe(1);

          vi.setSystemTime(startTime + ttl);

          const recovered =
            await post(endpoint).expect(200);

          expect(recovered.body).toEqual({
            ok: true,
          });

          expect(
            Number(
              recovered.headers[
                'x-ratelimit-remaining'
              ],
            ),
          ).toBe(limit - 1);

          expect(
            recovered.headers['retry-after'],
          ).toBeUndefined();
        } finally {
          vi.useRealTimers();
        }
      },
      30_000,
    );

    it(
      'decreases Retry-After without extending the restriction',
      async () => {
        vi.useFakeTimers({
          toFake: ['Date'],
        });

        try {
          vi.setSystemTime(startTime);

          await exhaust('forgot-password', 15);

          for (const elapsed of [
            1,
            60,
            300,
            600,
            899,
          ]) {
            vi.setSystemTime(
              startTime + elapsed * 1000,
            );

            const blocked =
              await post('forgot-password')
                .expect(429);

            expect(
              Number(
                blocked.headers['retry-after'],
              ),
            ).toBe(900 - elapsed);

            expect(blocked.body.message).toBe(
              'Too many requests. Please try again later.',
            );
          }

          vi.setSystemTime(
            startTime + 900_000,
          );

          const recovered =
            await post('forgot-password')
              .expect(200);

          expect(
            Number(
              recovered.headers[
                'x-ratelimit-remaining'
              ],
            ),
          ).toBe(14);
        } finally {
          vi.useRealTimers();
        }
      },
      30_000,
    );

    it(
      'releases only expired request slots through HTTP',
      async () => {
        vi.useFakeTimers({
          toFake: ['Date'],
        });

        try {
          vi.setSystemTime(startTime);

          for (let i = 0; i < 10; i++) {
            await post('register').expect(200);
          }

          vi.setSystemTime(
            startTime + 300_000,
          );

          for (let i = 0; i < 10; i++) {
            await post('register').expect(200);
          }

          const blocked =
            await post('register').expect(429);

          expect(
            Number(blocked.headers['retry-after']),
          ).toBe(600);

          vi.setSystemTime(
            startTime + 900_000,
          );

          for (let i = 0; i < 10; i++) {
            const response =
              await post('register').expect(200);

            expect(
              Number(
                response.headers[
                  'x-ratelimit-remaining'
                ],
              ),
            ).toBe(9 - i);
          }

          const blockedAgain =
            await post('register').expect(429);

          expect(
            Number(
              blockedAgain.headers['retry-after'],
            ),
          ).toBe(300);

          vi.setSystemTime(
            startTime + 1_200_000,
          );

          const recovered =
            await post('register').expect(200);

          expect(
            Number(
              recovered.headers[
                'x-ratelimit-remaining'
              ],
            ),
          ).toBe(9);
        } finally {
          vi.useRealTimers();
        }
      },
      30_000,
    );

    it(
      'returns a generic rate limit error without internal details',
      async () => {
        await exhaust('register', 20);

        const blocked =
          await post('register').expect(429);

        expect(blocked.body).toEqual({
          statusCode: 429,
          message:
            'Too many requests. Please try again later.',
        });

        expect(
          blocked.headers['set-cookie'],
        ).toBeUndefined();

        expect(
          blocked.headers['retry-after'],
        ).toMatch(/^\d+$/);

        expect(
          Number(blocked.headers['retry-after']),
        ).toBeGreaterThan(0);
      },
      30_000,
    );
  });

  describe('Concurrent request enforcement', () => {
    it.each([
      ['register', 20, 25],
      ['login', 50, 60],
      ['forgot-password', 15, 25],
      ['refresh', 120, 130],
    ] as const)(
      '%s permits exactly %i of %i concurrent requests',
      async (endpoint, limit, total) => {
        const responses = await settleRequests(
          Array.from(
            { length: total },
            () => post(endpoint),
          ),
        );

        const allowed = responses.filter(
          (response) => response.status === 200,
        );

        const blocked = responses.filter(
          (response) => response.status === 429,
        );

        expect(allowed).toHaveLength(limit);

        expect(blocked).toHaveLength(
          total - limit,
        );

        expect(
          allowed.length + blocked.length,
        ).toBe(total);

        for (const response of allowed) {
          expect(response.body).toEqual({
            ok: true,
          });

          expect(
            Number(
              response.headers['x-ratelimit-limit'],
            ),
          ).toBe(limit);
        }

        for (const response of blocked) {
          expect(response.body.statusCode).toBe(429);

          expect(response.body.message).toBe(
            'Too many requests. Please try again later.',
          );

          const retryAfter = Number(
            response.headers['retry-after'],
          );

          expect(
            Number.isFinite(retryAfter),
          ).toBe(true);

          expect(retryAfter).toBeGreaterThan(0);
        }

        await post(endpoint).expect(429);
      },
      30_000,
    );

    it(
      'preserves independent counters during mixed concurrent traffic',
      async () => {
        const [registration, recovery] =
          await settleRequests([
            settleRequests(
              Array.from(
                { length: 25 },
                () => post('register'),
              ),
            ),

            settleRequests(
              Array.from(
                { length: 20 },
                () => post('forgot-password'),
              ),
            ),
          ]);

        expect(
          registration.filter(
            (response) => response.status === 200,
          ),
        ).toHaveLength(20);

        expect(
          registration.filter(
            (response) => response.status === 429,
          ),
        ).toHaveLength(5);

        expect(
          recovery.filter(
            (response) => response.status === 200,
          ),
        ).toHaveLength(15);

        expect(
          recovery.filter(
            (response) => response.status === 429,
          ),
        ).toHaveLength(5);

        const login =
          await post('login').expect(200);

        expect(
          Number(
            login.headers['x-ratelimit-remaining'],
          ),
        ).toBe(49);
      },
      30_000,
    );

    it(
      'enforces the remaining allowance during a concurrent burst',
      async () => {
        for (let i = 0; i < 18; i++) {
          await post('register').expect(200);
        }

        const responses = await settleRequests(
          Array.from(
            { length: 10 },
            () => post('register'),
          ),
        );

        expect(
          responses.filter(
            (response) => response.status === 200,
          ),
        ).toHaveLength(2);

        expect(
          responses.filter(
            (response) => response.status === 429,
          ),
        ).toHaveLength(8);

        await post('register').expect(429);
      },
      30_000,
    );
  });
});
