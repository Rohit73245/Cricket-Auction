import {
  Body,
  Controller,
  Module,
  Post,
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

const routes = [
  'context/confirm',
  'context/prepare',
  'google/challenge/acknowledge',
  'google/challenge/issue',
  'google/enrollment',
  'google/enrollment/continue',
  'google/enrollment/verify-successor',
  'google/login',
  'login',
  'operation/abandon',
  'operation/abandonment-status',
  'operation/confirm',
  'operation/preparation-cancel',
  'operation/preparation-prepare',
  'operation/preparation-status',
  'operation/prepare',
  'operation/status',
  'session/acknowledge',
  'session/reconcile',
  'session/recover',
  'session/refresh',
  'session/restore',
  'session/restore-acknowledged-login',
] as const;

const prefix = '/api/v1/auth/coordinated/';

describe('Coordinated authentication JSON policy', () => {
  it.each(routes)('protects %s and route variants', route => {
    const path = prefix + route;

    for (const variant of [
      path,
      path.toUpperCase(),
      path + '/',
      path + '//',
    ]) {
      expect(
        requiresStrictAuthJson('POST', variant),
      ).toBe(true);
    }
  });

  it.each(routes)('rejects unrelated paths for %s', route => {
    for (const path of [
      prefix + route + '/extra',
      prefix + route + '-extra',
      prefix + '/' + route,
      '/api/v2/auth/coordinated/' + route,
    ]) {
      expect(
        requiresStrictAuthJson('POST', path),
      ).toBe(false);
    }
  });

  it.each(routes)('excludes other methods for %s', route => {
    for (const method of [
      'GET',
      'HEAD',
      'OPTIONS',
      'PUT',
      'PATCH',
      'DELETE',
    ]) {
      expect(
        requiresStrictAuthJson(method, prefix + route),
      ).toBe(false);
    }
  });
});

@Controller('auth/coordinated')
class CoordinatedJsonProbeController {
  @Post('context/confirm')
  probe0(@Body() body: unknown) {
    return body;
  }

  @Post('context/prepare')
  probe1(@Body() body: unknown) {
    return body;
  }

  @Post('google/challenge/acknowledge')
  probe2(@Body() body: unknown) {
    return body;
  }

  @Post('google/challenge/issue')
  probe3(@Body() body: unknown) {
    return body;
  }

  @Post('google/enrollment')
  probe4(@Body() body: unknown) {
    return body;
  }

  @Post('google/enrollment/continue')
  probe5(@Body() body: unknown) {
    return body;
  }

  @Post('google/enrollment/verify-successor')
  probe6(@Body() body: unknown) {
    return body;
  }

  @Post('google/login')
  probe7(@Body() body: unknown) {
    return body;
  }

  @Post('login')
  probe8(@Body() body: unknown) {
    return body;
  }

  @Post('operation/abandon')
  probe9(@Body() body: unknown) {
    return body;
  }

  @Post('operation/abandonment-status')
  probe10(@Body() body: unknown) {
    return body;
  }

  @Post('operation/confirm')
  probe11(@Body() body: unknown) {
    return body;
  }

  @Post('operation/preparation-cancel')
  probe12(@Body() body: unknown) {
    return body;
  }

  @Post('operation/preparation-prepare')
  probe13(@Body() body: unknown) {
    return body;
  }

  @Post('operation/preparation-status')
  probe14(@Body() body: unknown) {
    return body;
  }

  @Post('operation/prepare')
  probe15(@Body() body: unknown) {
    return body;
  }

  @Post('operation/status')
  probe16(@Body() body: unknown) {
    return body;
  }

  @Post('session/acknowledge')
  probe17(@Body() body: unknown) {
    return body;
  }

  @Post('session/reconcile')
  probe18(@Body() body: unknown) {
    return body;
  }

  @Post('session/recover')
  probe19(@Body() body: unknown) {
    return body;
  }

  @Post('session/refresh')
  probe20(@Body() body: unknown) {
    return body;
  }

  @Post('session/restore')
  probe21(@Body() body: unknown) {
    return body;
  }

  @Post('session/restore-acknowledged-login')
  probeAcknowledgedLoginRestore(@Body() body: unknown) {
    return body;
  }
}

@Module({
  controllers: [CoordinatedJsonProbeController],
})
class CoordinatedJsonProbeModule {}

describe('Coordinated authentication JSON integration', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await NestFactory.create(
      CoordinatedJsonProbeModule,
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
    if (app) await app.close();
  });

  it.each(routes)('accepts valid JSON on %s', async route => {
    const result = await request(app.getHttpServer())
      .post(prefix + route)
      .send({ probe: 'valid' })
      .expect(201);

    expect(result.body).toEqual({ probe: 'valid' });
  });

  it.each(routes)('accepts empty JSON objects on %s', async route => {
    const result = await request(app.getHttpServer())
      .post(prefix + route)
      .send({})
      .expect(201);

    expect(result.body).toEqual({});
  });

  it.each(routes)('rejects duplicate keys on %s', async route => {
    for (const path of [
      prefix + route,
      (prefix + route).toUpperCase(),
      prefix + route + '/',
      prefix + route + '?source=test',
    ]) {
      await request(app.getHttpServer())
        .post(path)
        .set('Content-Type', 'application/json')
        .send('{"probe":1,"probe":2}')
        .expect(400);
    }
  });

  it.each(routes)('rejects malformed JSON on %s', async route => {
    await request(app.getHttpServer())
      .post(prefix + route)
      .set('Content-Type', 'application/json')
      .send('{"probe":')
      .expect(400);
  });

  it.each(routes)('rejects form bodies on %s', async route => {
    await request(app.getHttpServer())
      .post(prefix + route)
      .type('form')
      .send({ probe: 'valid' })
      .expect(415);
  });

  it.each(routes)('preserves CORS preflight on %s', async route => {
    const result = await request(app.getHttpServer())
      .options(prefix + route)
      .set('Origin', 'http://localhost:4200')
      .set('Access-Control-Request-Method', 'POST')
      .set(
        'Access-Control-Request-Headers',
        'content-type',
      )
      .expect(204);

    expect(
      result.headers['access-control-allow-origin'],
    ).toBe('http://localhost:4200');
  });
});
