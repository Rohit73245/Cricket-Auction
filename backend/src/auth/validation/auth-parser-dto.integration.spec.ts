import {
  Controller,
  Module,
  Post,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';

import { NestFactory } from '@nestjs/core';

import type {
  Request,
  Response,
  NextFunction,
} from 'express';

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';

import request from 'supertest';

import {
  AuthBody,
} from './auth-body.decorator.js';

import {
  createAuthJsonMiddleware,
} from './auth-json.middleware.js';

import {
  AUTH_JSON_POLICY,
} from './auth-json.policy.js';

import {
  RegisterDto,
} from '../dto/register.dto.js';

import {
  LoginDto,
} from '../dto/login.dto.js';

const SECRET = ' SyntheticCombined123! ';

const LOGIN = Object.freeze({
  identifier: 'Synthetic_45',
  password: SECRET,
});

const REGISTER = Object.freeze({
  fullName: 'Synthetic User',
  username: 'Synthetic_45',
  email: 'synthetic@example.com',
  password: SECRET,
  confirmPassword: SECRET,
});

const GENERIC_ERROR = {
  statusCode: 400,
  message: 'Invalid authentication request.',
  error: 'Bad Request',
};

let controllerCalls = 0;

@Controller('auth')
class CombinedProbeController {
  @Post('login')
  login(
    @AuthBody('LOGIN') body: LoginDto,
  ) {
    controllerCalls++;

    return {
      accepted: true,
      correctDto: body instanceof LoginDto,
      passwordPreserved:
        body.password === SECRET,
    };
  }

  @Post('register')
  register(
    @AuthBody('REGISTER') body: RegisterDto,
  ) {
    controllerCalls++;

    return {
      accepted: true,
      correctDto: body instanceof RegisterDto,
      passwordPreserved:
        body.password === SECRET,
      confirmationPreserved:
        body.confirmPassword === SECRET,
    };
  }
}

@Module({
  controllers: [CombinedProbeController],
})
class CombinedProbeModule {}

describe('Combined authentication parser and DTO validation', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await NestFactory.create(
      CombinedProbeModule,
      { logger: false },
    );

    app.setGlobalPrefix('api/v1');

    app.enableCors({
      origin: 'http://localhost:4200',
      credentials: true,
    });

    const middleware =
      createAuthJsonMiddleware();

    app.use((
      req: Request,
      res: Response,
      next: NextFunction,
    ) => {
      const path = req.path
        .toLowerCase()
        .replace(/\/+$/, '');

      if (
        req.method === 'POST' &&
        (
          path === '/api/v1/auth/login' ||
          path === '/api/v1/auth/register'
        )
      ) {
        middleware(req, res, next);
        return;
      }

      next();
    });

    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );

    await app.init();
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  function postJson(
    route: string,
    body: string,
  ) {
    return request(app.getHttpServer())
      .post(`/api/v1/auth/${route}`)
      .set('Content-Type', 'application/json')
      .send(body);
  }

  it('passes a validated login DTO to the controller',
    async () => {
      const before = controllerCalls;

      const response = await postJson(
        'login',
        JSON.stringify(LOGIN),
      ).expect(201);

      expect(response.body).toEqual({
        accepted: true,
        correctDto: true,
        passwordPreserved: true,
      });

      expect(controllerCalls).toBe(before + 1);

      expect(response.text)
        .not.toContain(SECRET);
    },
  );

  it('passes a validated registration DTO to the controller',
    async () => {
      const before = controllerCalls;

      const response = await postJson(
        'register',
        JSON.stringify(REGISTER),
      ).expect(201);

      expect(response.body).toEqual({
        accepted: true,
        correctDto: true,
        passwordPreserved: true,
        confirmationPreserved: true,
      });

      expect(controllerCalls).toBe(before + 1);

      expect(response.text)
        .not.toContain(SECRET);
    },
  );

  it.each([
    'login',
    'register',
  ])('accepts a valid exact-limit request on %s',
    async route => {
      const original = JSON.stringify(
        route === 'login' ? LOGIN : REGISTER,
      );

      const body = original + ' '.repeat(
        AUTH_JSON_POLICY.maxBytes -
        Buffer.byteLength(original),
      );

      const before = controllerCalls;

      await postJson(route, body).expect(201);

      expect(controllerCalls).toBe(before + 1);
    },
  );

  const invalidLoginBodies: unknown[] = [
    {},
    { identifier: LOGIN.identifier },
    { password: SECRET },
    { ...LOGIN, identifier: '' },
    { ...LOGIN, identifier: 'ab' },
    { ...LOGIN, identifier: 'invalid user' },
    { ...LOGIN, identifier: 123 },
    { ...LOGIN, identifier: null },
    { ...LOGIN, identifier: [] },
    { ...LOGIN, identifier: {} },
    { ...LOGIN, password: 'short' },
    { ...LOGIN, password: ' '.repeat(8) },
    { ...LOGIN, password: 12345678 },
    { ...LOGIN, password: null },
    { ...LOGIN, password: [] },
    { ...LOGIN, password: {} },
    { ...LOGIN, password: 'a'.repeat(129) },
    { ...LOGIN, password: 'Synthetic\n123!' },
    { ...LOGIN, password: 'Synthetic\u0000!' },
    { ...LOGIN, password: 'Synthetic\uD800!' },
    { ...LOGIN, isAdmin: true },
    { ...LOGIN, role: 'ADMIN' },
    { ...LOGIN, confirmPassword: SECRET },
    { ...LOGIN, [SECRET]: true },
  ];

  it.each(
    invalidLoginBodies.map(
      (body, index) => [index, body] as const,
    ),
  )('rejects invalid login DTO case %i',
    async (_index, body) => {
      const before = controllerCalls;

      const response = await postJson(
        'login',
        JSON.stringify(body),
      ).expect(400);

      expect(response.body).toEqual(GENERIC_ERROR);

      expect(response.text)
        .not.toContain(SECRET.trim());

      expect(response.headers['set-cookie'])
        .toBeUndefined();

      expect(controllerCalls).toBe(before);
    },
  );

  const invalidRegisterBodies: unknown[] = [
    {},
    { ...REGISTER, fullName: '' },
    { ...REGISTER, fullName: 'A' },
    { ...REGISTER, fullName: 'a'.repeat(101) },
    { ...REGISTER, fullName: 123 },
    { ...REGISTER, fullName: null },
    { ...REGISTER, fullName: 'Name\nTest' },
    { ...REGISTER, username: 'ab' },
    { ...REGISTER, username: 'a'.repeat(21) },
    { ...REGISTER, username: 'invalid user' },
    { ...REGISTER, username: 123 },
    { ...REGISTER, email: 'invalid-email' },
    { ...REGISTER, email: null },
    { ...REGISTER, email: 123 },
    { ...REGISTER, password: 'short' },
    { ...REGISTER, password: ' '.repeat(8) },
    { ...REGISTER, password: null },
    { ...REGISTER, password: 12345678 },
    { ...REGISTER, password: 'a'.repeat(129) },
    { ...REGISTER, confirmPassword: null },
    { ...REGISTER, confirmPassword: 'Different123!' },
    { ...REGISTER, confirmPassword: SECRET.trim() },
    { ...REGISTER, isAdmin: true },
    { ...REGISTER, role: 'ADMIN' },
    { ...REGISTER, emailVerifiedAt: '2026-01-01' },
    { ...REGISTER, passwordHash: SECRET },
    { ...REGISTER, usernameNormalized: 'synthetic' },
    { ...REGISTER, id: 'synthetic-id' },
    { ...REGISTER, [SECRET]: true },
  ];

  it.each(
    invalidRegisterBodies.map(
      (body, index) => [index, body] as const,
    ),
  )('rejects invalid registration DTO case %i',
    async (_index, body) => {
      const before = controllerCalls;

      const response = await postJson(
        'register',
        JSON.stringify(body),
      ).expect(400);

      expect(response.body).toEqual(GENERIC_ERROR);

      expect(response.text)
        .not.toContain(SECRET.trim());

      expect(response.headers['set-cookie'])
        .toBeUndefined();

      expect(controllerCalls).toBe(before);
    },
  );

  for (const route of ['login', 'register']) {
    const original = JSON.stringify(
      route === 'login' ? LOGIN : REGISTER,
    );

    const invalidRawBodies = [
      '',
      ' ',
      'null',
      '[]',
      'true',
      '123',
      '"Synthetic"',
      '{"password":',
      '{"password":' + SECRET.trim() + '}',
      original.slice(0, -1) + ',}',
      original.slice(0, -1) +
        ',"password":"Different123!"}',
      original.slice(0, -1) +
        ',"pass\\u0077ord":"Different123!"}',
      original.slice(0, -1) +
        ',"__proto__":{"isAdmin":true}}',
      original.slice(0, -1) +
        ',"constructor":{"prototype":{}}}',
      original.slice(0, -1) +
        ',"prototype":{}}',
      '\uFEFF' + original,
    ];

    it.each(
      invalidRawBodies.map(
        (body, index) => [index, body] as const,
      ),
    )(`rejects raw ${route} case %i`,
      async (_index, body) => {
        const before = controllerCalls;

        const response = await postJson(
          route,
          body,
        ).expect(400);

        expect(response.body)
          .toEqual(GENERIC_ERROR);

        expect(response.text)
          .not.toContain(SECRET.trim());

        expect(response.headers['set-cookie'])
          .toBeUndefined();

        expect(controllerCalls).toBe(before);
      },
    );

    it(`rejects oversized ${route} requests`,
      async () => {
        const before = controllerCalls;

        const oversized = original + ' '.repeat(
          AUTH_JSON_POLICY.maxBytes -
          Buffer.byteLength(original) + 1,
        );

        await postJson(
          route,
          oversized,
        ).expect(413);

        expect(controllerCalls).toBe(before);
      },
    );

    it(`rejects form-encoded ${route} requests`,
      async () => {
        const before = controllerCalls;

        await request(app.getHttpServer())
          .post(`/api/v1/auth/${route}`)
          .type('form')
          .send(
            route === 'login' ? LOGIN : REGISTER,
          )
          .expect(415);

        expect(controllerCalls).toBe(before);
      },
    );
  }

  it('preserves CORS on strict DTO rejection',
    async () => {
      const before = controllerCalls;

      const response = await request(
        app.getHttpServer(),
      )
        .post('/api/v1/auth/login')
        .set('Origin', 'http://localhost:4200')
        .send({
          ...LOGIN,
          isAdmin: true,
        })
        .expect(400);

      expect(response.body).toEqual(GENERIC_ERROR);

      expect(
        response.headers['access-control-allow-origin'],
      ).toBe('http://localhost:4200');

      expect(
        response.headers[
          'access-control-allow-credentials'
        ],
      ).toBe('true');

      expect(controllerCalls).toBe(before);
    },
  );

  it('preserves CORS on parser rejection',
    async () => {
      const before = controllerCalls;

      const response = await request(
        app.getHttpServer(),
      )
        .post('/api/v1/auth/register')
        .set('Origin', 'http://localhost:4200')
        .set('Content-Type', 'application/json')
        .send('{"password":')
        .expect(400);

      expect(response.body).toEqual(GENERIC_ERROR);

      expect(
        response.headers['access-control-allow-origin'],
      ).toBe('http://localhost:4200');

      expect(controllerCalls).toBe(before);
    },
  );
});
