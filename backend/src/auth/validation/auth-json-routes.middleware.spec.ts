import {
  Controller,
  Module,
  Post,
  Body,
  type INestApplication,
} from '@nestjs/common';

import { NestFactory } from '@nestjs/core';

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';

import request from 'supertest';

import {
  requiresStrictAuthJson,
  createAuthJsonRoutesMiddleware,
} from './auth-json-routes.middleware.js';

describe('Authentication JSON route policy', () => {
  it.each([
    '/api/v1/auth/login',
    '/api/v1/auth/register',
    '/api/v1/auth/LOGIN',
    '/api/v1/auth/REGISTER',
    '/API/V1/AUTH/LOGIN',
    '/API/V1/AUTH/REGISTER',
    '/api/v1/auth/login/',
    '/api/v1/auth/register/',
    '/api/v1/auth/login//',
    '/api/v1/auth/register//',
    '/api/v1/auth/verify-email',
    '/api/v1/auth/resend-verification',
    '/API/V1/AUTH/VERIFY-EMAIL',
    '/API/V1/AUTH/RESEND-VERIFICATION',
    '/api/v1/auth/verify-email/',
    '/api/v1/auth/resend-verification/',
    '/api/v1/auth/verify-email//',
    '/api/v1/auth/resend-verification//',
  ])('protects POST %s', path => {
    expect(
      requiresStrictAuthJson('POST', path),
    ).toBe(true);
  });

  it.each([
    '/api/v1/auth',
    '/api/v1/auth/refresh',
    '/api/v1/auth/logout',
    '/api/v1/auth/logout-all',
    '/api/v1/auth/google',
    '/api/v1/auth/login-extra',
    '/api/v1/auth/register-extra',
    '/api/v1/auth/verify-email-extra',
    '/api/v1/auth/resend-verification-extra',
    '/api/v1/auth/verify-email/extra',
    '/api/v1/auth/resend-verification/extra',
    '/api/v1/auth/%76erify-email',
    '/api/v1/auth//resend-verification',
    '/api/v1/auth/login/extra',
    '/api/v1/auth/register/extra',
    '/api/v1/auctions',
    '/api/v1/players',
    '/api/v1/health',
    '/auth/login',
    '/auth/register',
    '/api/v2/auth/login',
    '/api/v1/authentication/login',
    '/api/v1/auth/%6Cogin',
    '/api/v1/auth//login',
    '/',
    '',
  ])('does not select POST %s', path => {
    expect(
      requiresStrictAuthJson('POST', path),
    ).toBe(false);
  });

  it.each([
    'GET',
    'HEAD',
    'OPTIONS',
    'PUT',
    'PATCH',
    'DELETE',
  ])('does not select %s requests', method => {
    expect(
      requiresStrictAuthJson(
        method,
        '/api/v1/auth/login',
      ),
    ).toBe(false);

    expect(
      requiresStrictAuthJson(
        method,
        '/api/v1/auth/register',
      ),
    ).toBe(false);
  });
});

@Controller()
class RouteProbeController {
  @Post('auth/login')
  login(@Body() body: unknown) {
    return body;
  }

  @Post('auth/register')
  register(@Body() body: unknown) {
    return body;
  }

  @Post('auth/verify-email')
  verifyEmail(@Body() body: unknown) {
    return body;
  }

  @Post('auth/resend-verification')
  resendVerification(@Body() body: unknown) {
    return body;
  }

  @Post('auth/refresh')
  refresh() {
    return { accepted: true };
  }

  @Post('auth/logout')
  logout() {
    return { accepted: true };
  }

  @Post('ordinary')
  ordinary(@Body() body: unknown) {
    return body;
  }
}

@Module({
  controllers: [RouteProbeController],
})
class RouteProbeModule {}

describe('Authentication JSON route integration', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await NestFactory.create(
      RouteProbeModule,
      { logger: false },
    );

    app.setGlobalPrefix('api/v1');

    app.enableCors({
      origin: 'http://localhost:4200',
      credentials: true,
    });

    app.use(createAuthJsonRoutesMiddleware());

    await app.init();
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it.each([
    'login',
    'register',
    'LOGIN',
    'REGISTER',
    'login/',
    'register/',
    'login?source=test',
    'register?source=test',
    'verify-email',
    'resend-verification',
    'VERIFY-EMAIL',
    'RESEND-VERIFICATION',
    'verify-email/',
    'resend-verification/',
    'verify-email?source=test',
    'resend-verification?source=test',
  ])('preserves valid JSON on %s', async route => {
    const response = await request(
      app.getHttpServer(),
    )
      .post(`/api/v1/auth/${route}`)
      .send({ probe: 'valid' })
      .expect(201);

    expect(response.body).toEqual({
      probe: 'valid',
    });
  });

  it.each([
    'login',
    'register',
    'LOGIN',
    'REGISTER',
    'login/',
    'register/',
    'login?source=test',
    'register?source=test',
    'verify-email',
    'resend-verification',
    'VERIFY-EMAIL',
    'RESEND-VERIFICATION',
    'verify-email/',
    'resend-verification/',
    'verify-email?source=test',
    'resend-verification?source=test',
  ])('rejects duplicate JSON on %s', async route => {
    const response = await request(
      app.getHttpServer(),
    )
      .post(`/api/v1/auth/${route}`)
      .set('Content-Type', 'application/json')
      .send('{"probe":1,"probe":2}')
      .expect(400);

    expect(response.body).toEqual({
      statusCode: 400,
      message: 'Invalid authentication request.',
      error: 'Bad Request',
    });
  });

  it.each([
    'login',
    'register',
    'verify-email',
    'resend-verification',
  ])('rejects form requests on %s', async route => {
    await request(app.getHttpServer())
      .post(`/api/v1/auth/${route}`)
      .type('form')
      .send({ probe: 'valid' })
      .expect(415);
  });

  it.each([
    'refresh',
    'logout',
  ])('preserves bodyless %s', async route => {
    const response = await request(
      app.getHttpServer(),
    )
      .post(`/api/v1/auth/${route}`)
      .expect(201);

    expect(response.body).toEqual({
      accepted: true,
    });
  });

  it('preserves ordinary JSON parsing', async () => {
    const response = await request(
      app.getHttpServer(),
    )
      .post('/api/v1/ordinary')
      .send({ probe: 'ordinary' })
      .expect(201);

    expect(response.body).toEqual({
      probe: 'ordinary',
    });
  });

  it('preserves ordinary form parsing', async () => {
    const response = await request(
      app.getHttpServer(),
    )
      .post('/api/v1/ordinary')
      .type('form')
      .send({ probe: 'ordinary' })
      .expect(201);

    expect(response.body).toEqual({
      probe: 'ordinary',
    });
  });

  it('preserves ordinary duplicate-key behaviour',
    async () => {
      const response = await request(
        app.getHttpServer(),
      )
        .post('/api/v1/ordinary')
        .set('Content-Type', 'application/json')
        .send('{"probe":1,"probe":2}')
        .expect(201);

      expect(response.body).toEqual({
        probe: 2,
      });
    },
  );

  it.each([
    'login',
    'register',
    'verify-email',
    'resend-verification',
  ])('preserves CORS preflight on %s', async route => {
    const response = await request(
      app.getHttpServer(),
    )
      .options(`/api/v1/auth/${route}`)
      .set('Origin', 'http://localhost:4200')
      .set('Access-Control-Request-Method', 'POST')
      .set(
        'Access-Control-Request-Headers',
        'content-type',
      )
      .expect(204);

    expect(
      response.headers['access-control-allow-origin'],
    ).toBe('http://localhost:4200');
  });

  it.each([
    '%6Cogin',
    'registe%72',
    '/login',
    '/register',
    '%76erify-email',
    'resend-verificatio%6e',
    '/verify-email',
    '/resend-verification',
  ])('does not expose alternate route %s',
    async route => {
      await request(app.getHttpServer())
        .post(`/api/v1/auth/${route}`)
        .send({ probe: 'valid' })
        .expect(404);
    },
  );
});


describe('Email authentication JSON method policy', () => {
  it.each([
    'GET',
    'HEAD',
    'OPTIONS',
    'PUT',
    'PATCH',
    'DELETE',
  ])('does not select %s email requests', method => {
    for (const route of [
      'verify-email',
      'resend-verification',
    ]) {
      expect(
        requiresStrictAuthJson(
          method,
          `/api/v1/auth/${route}`,
        ),
      ).toBe(false);
    }
  });
});

describe('Abandonment JSON route policy', () => {
  const routes = [
    '/api/v1/auth/coordinated/operation/abandonment-status',
    '/api/v1/auth/coordinated/operation/abandon',
  ];

  it.each(routes)('protects POST %s', route => {
    for (const path of [
      route,
      route.toUpperCase(),
      route + '/',
      route + '//',
    ]) {
      expect(requiresStrictAuthJson('POST', path))
        .toBe(true);
    }
  });

  it.each(routes)('rejects unrelated route variants %s', route => {
    for (const path of [
      route + '-extra',
      route + '/extra',
    ]) {
      expect(requiresStrictAuthJson('POST', path))
        .toBe(false);
    }
  });

  it.each([
    'GET',
    'HEAD',
    'OPTIONS',
    'PUT',
    'PATCH',
    'DELETE',
  ])('does not select %s abandonment requests', method => {
    for (const route of routes) {
      expect(requiresStrictAuthJson(method, route))
        .toBe(false);
    }
  });
});
