import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';

import {
  Body,
  Controller,
  Post,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';

import { Test } from '@nestjs/testing';

import { IsString } from 'class-validator';

import request from 'supertest';

import { AuthBody } from './auth-body.decorator.js';

import { RegisterDto } from '../dto/register.dto.js';
import { LoginDto } from '../dto/login.dto.js';

const REGISTER = Object.freeze({
  fullName: 'Synthetic User',
  username: 'Synthetic_45',
  email: 'synthetic@example.com',
  password: 'Synthetic123',
  confirmPassword: 'Synthetic123',
});

const LOGIN = Object.freeze({
  identifier: 'Synthetic_45',
  password: 'Synthetic123',
});

const INVALID_RESPONSE = Object.freeze({
  statusCode: 400,
  message: 'Invalid authentication request.',
  error: 'Bad Request',
});

const handlerCalls = {
  register: 0,
  login: 0,
};

class OrdinaryDto {
  @IsString()
  name!: string;
}

@Controller('validation-probe')
class ValidationProbeController {
  @Post('register')
  register(
    @AuthBody('REGISTER') body: RegisterDto,
  ) {
    handlerCalls.register += 1;

    return {
      accepted: true,
      dto: body instanceof RegisterDto,
      passwordPreserved:
        body.password === body.confirmPassword,
    };
  }

  @Post('login')
  login(
    @AuthBody('LOGIN') body: LoginDto,
  ) {
    handlerCalls.login += 1;

    return {
      accepted: true,
      dto: body instanceof LoginDto,
      passwordPreserved:
        body.password === '  Synthetic123  ',
    };
  }

  @Post('ordinary')
  ordinary(@Body() body: OrdinaryDto) {
    return {
      accepted: true,
      dto: body instanceof OrdinaryDto,
    };
  }
}

describe('Authentication body HTTP integration', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ValidationProbeController],
    }).compile();

    app = module.createNestApplication({
      logger: false,
    });

    app.setGlobalPrefix('api/v1');

    // Match the current production global pipe.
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
    await app?.close();
  });

  function endpoint(route: string) {
    return request(app.getHttpServer())
      .post(`/api/v1/validation-probe/${route}`);
  }

  it('accepts valid registration through HTTP',
    async () => {
      const before = handlerCalls.register;

      const response = await endpoint('register')
        .send(REGISTER)
        .expect(201);

      expect(response.body).toEqual({
        accepted: true,
        dto: true,
        passwordPreserved: true,
      });

      expect(handlerCalls.register)
        .toBe(before + 1);

      expect(response.text)
        .not.toContain(REGISTER.password);
    },
  );

  it.each([
    'Synthetic_45',
    'synthetic@example.com',
    '  SYNTHETIC_45  ',
  ])('accepts login identifier %s',
    async identifier => {
      const before = handlerCalls.login;

      const response = await endpoint('login')
        .send({
          ...LOGIN,
          identifier,
        })
        .expect(201);

      expect(response.body).toEqual({
        accepted: true,
        dto: true,
        passwordPreserved: false,
      });

      expect(handlerCalls.login)
        .toBe(before + 1);

      expect(response.text)
        .not.toContain(LOGIN.password);
    },
  );

  it('preserves login password whitespace',
    async () => {
      const response = await endpoint('login')
        .send({
          ...LOGIN,
          password: '  Synthetic123  ',
        })
        .expect(201);

      expect(response.body).toEqual({
        accepted: true,
        dto: true,
        passwordPreserved: true,
      });
    },
  );

  const configurations = [
    {
      route: 'register' as const,
      valid: REGISTER,
    },
    {
      route: 'login' as const,
      valid: LOGIN,
    },
  ];

  describe.each(configurations)(
    '$route HTTP validation',
    ({ route, valid }) => {
      async function rejectJson(body: string) {
        const before = handlerCalls[route];

        const response = await endpoint(route)
          .set('Content-Type', 'application/json')
          .send(body)
          .expect(400);

        expect(response.body)
          .toEqual(INVALID_RESPONSE);

        expect(handlerCalls[route]).toBe(before);

        expect(response.headers['set-cookie'])
          .toBeUndefined();
      }

      it.each([
        '{}',
        '[]',
        JSON.stringify([valid]),
      ])('rejects invalid JSON body structure',
        async body => {
          await rejectJson(body);
        },
      );

      it.each(Object.keys(valid))(
        'rejects missing field %s',
        async field => {
          const body: Record<string, unknown> = {
            ...valid,
          };

          delete body[field];

          await rejectJson(JSON.stringify(body));
        },
      );

      const invalidValues: unknown[] = [
        null,
        12345678,
        true,
        [],
        {},
        ['Synthetic123'],
      ];

      const invalidTypeCases = Object.keys(valid)
        .flatMap(field =>
          invalidValues.map(value => ({
            field,
            value,
          })),
        );

      it.each(invalidTypeCases)(
        'rejects incorrect type for $field',
        async ({ field, value }) => {
          await rejectJson(JSON.stringify({
            ...valid,
            [field]: value,
          }));
        },
      );

      it.each([
        'role',
        'isAdmin',
        'passwordHash',
        'SyntheticSecretProbe123!',
        'constructor',
        'prototype',
        '__proto__',
        'toString',
        'hasOwnProperty',
      ])('rejects unexpected property %s',
        async key => {
          await rejectJson(JSON.stringify({
            ...valid,
            [key]: 'SyntheticValueProbe123!',
          }));
        },
      );

      it('rejects prototype-related JSON properties',
        async () => {
          const body =
            JSON.stringify(valid).slice(0, -1) +
            ',"__proto__":{"polluted":true}}';

          await rejectJson(body);

          expect(Object.hasOwn(
            Object.prototype,
            'polluted',
          )).toBe(false);
        },
      );

      it.each([
        '',
        'short',
        ' '.repeat(8),
        'a'.repeat(129),
        'abc\u0000defg',
        '\uD800'.repeat(8),
      ])('rejects invalid synthetic password',
        async password => {
          await rejectJson(JSON.stringify({
            ...valid,
            password,
          }));
        },
      );

      it('does not reflect unexpected property names',
        async () => {
          const secret = 'SyntheticSecretKey123!';

          const before = handlerCalls[route];

          const response = await endpoint(route)
            .send({
              ...valid,
              [secret]: 'SyntheticSecretValue123!',
            })
            .expect(400);

          expect(response.body)
            .toEqual(INVALID_RESPONSE);

          expect(response.text)
            .not.toContain(secret);

          expect(response.text)
            .not.toContain('SyntheticSecretValue123!');

          expect(handlerCalls[route]).toBe(before);
        },
      );
    },
  );

  it('rejects mismatched registration passwords',
    async () => {
      const before = handlerCalls.register;

      const response = await endpoint('register')
        .send({
          ...REGISTER,
          confirmPassword: 'DifferentSynthetic123',
        })
        .expect(400);

      expect(response.body)
        .toEqual(INVALID_RESPONSE);

      expect(handlerCalls.register).toBe(before);
    },
  );

  it('rejects invalid login identifier',
    async () => {
      const before = handlerCalls.login;

      const response = await endpoint('login')
        .send({
          ...LOGIN,
          identifier: 'invalid@example',
        })
        .expect(400);

      expect(response.body)
        .toEqual(INVALID_RESPONSE);

      expect(handlerCalls.login).toBe(before);
    },
  );

  it('preserves ordinary global DTO transformation',
    async () => {
      const response = await endpoint('ordinary')
        .send({ name: 'Ordinary probe' })
        .expect(201);

      expect(response.body).toEqual({
        accepted: true,
        dto: true,
      });
    },
  );

  it('preserves ordinary global whitelist validation',
    async () => {
      const response = await endpoint('ordinary')
        .send({
          name: 'Ordinary probe',
          extra: true,
        })
        .expect(400);

      expect(response.body.message).toEqual([
        'property extra should not exist',
      ]);
    },
  );

  it('preserves ordinary global type validation',
    async () => {
      const response = await endpoint('ordinary')
        .send({ name: 123 })
        .expect(400);

      expect(response.body.message).toEqual([
        'name must be a string',
      ]);
    },
  );
});
