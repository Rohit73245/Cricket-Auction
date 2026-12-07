import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { BadRequestException } from '@nestjs/common';

import {
  AuthBodyValidationPipe,
  type AuthBodyKind,
} from './auth-body-validation.pipe.js';

import { RegisterDto } from '../dto/register.dto.js';
import { LoginDto } from '../dto/login.dto.js';

const REGISTER = Object.freeze({
  fullName: 'Rohit Bhosale',
  username: 'Rohit_45',
  email: 'rohit@example.com',
  password: 'Synthetic123',
  confirmPassword: 'Synthetic123',
});

const LOGIN = Object.freeze({
  identifier: 'Rohit_45',
  password: 'Synthetic123',
});

async function expectRejected(
  pipe: AuthBodyValidationPipe,
  body: unknown,
) {
  let caught: unknown;

  try {
    await pipe.transform(body);
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(
    BadRequestException,
  );

  const exception = caught as BadRequestException;

  expect(exception.getStatus()).toBe(400);

  expect(exception.getResponse()).toEqual({
    statusCode: 400,
    message: 'Invalid authentication request.',
    error: 'Bad Request',
  });
}

describe('AuthBodyValidationPipe', () => {
  it('rejects unsupported configuration', () => {
    expect(() => new AuthBodyValidationPipe(
      'UNKNOWN' as AuthBodyKind,
    )).toThrow(
      'Unsupported authentication body type.',
    );
  });

  it('returns a validated registration DTO',
    async () => {
      const pipe = new AuthBodyValidationPipe(
        'REGISTER',
      );

      const dto = await pipe.transform(REGISTER);

      expect(dto).toBeInstanceOf(RegisterDto);
      expect(dto).toEqual(REGISTER);
    },
  );

  it('returns a validated login DTO', async () => {
    const pipe = new AuthBodyValidationPipe(
      'LOGIN',
    );

    const dto = await pipe.transform(LOGIN);

    expect(dto).toBeInstanceOf(LoginDto);
    expect(dto).toEqual(LOGIN);
  });

  const configurations = [
    {
      kind: 'REGISTER' as const,
      valid: REGISTER,
    },
    {
      kind: 'LOGIN' as const,
      valid: LOGIN,
    },
  ];

  describe.each(configurations)(
    '$kind request validation',
    ({ kind, valid }) => {
      const pipe = new AuthBodyValidationPipe(kind);

      it.each([
        null,
        undefined,
        '',
        'Synthetic123',
        123,
        true,
        [],
        [valid],
        {},
        new Date(),
        new Map(),
        new Set(),
        Buffer.from('synthetic'),
        new String('synthetic'),
      ].map(body => [body]))(
        'rejects invalid body structure',
        async body => {
          await expectRejected(pipe, body);
        },
      );

      it.each(Object.keys(valid))(
        'rejects missing field %s',
        async field => {
          const body: Record<string, unknown> = {
            ...valid,
          };

          delete body[field];

          await expectRejected(pipe, body);
        },
      );

      const invalidValues: unknown[] = [
        null,
        undefined,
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
          await expectRejected(pipe, {
            ...valid,
            [field]: value,
          });
        },
      );

      it.each([
        'role',
        'isAdmin',
        'userId',
        'passwordHash',
        'emailVerifiedAt',
        'SyntheticSecretProbe123!',
        'constructor',
        'prototype',
        '__proto__',
        'toString',
        'hasOwnProperty',
      ])(
        'rejects unexpected property %s',
        async key => {
          const body = {
            ...valid,
            [key]: 'SyntheticValueProbe123!',
          };

          await expectRejected(pipe, body);
        },
      );

      it('rejects JSON prototype-related properties',
        async () => {
          const body = JSON.parse(
            JSON.stringify(valid).slice(0, -1) +
            ',"__proto__":{"polluted":true}}',
          );

          expect(
            Object.hasOwn(body, '__proto__'),
          ).toBe(true);

          await expectRejected(pipe, body);

          expect(
            Object.hasOwn(
              Object.prototype,
              'polluted',
            ),
          ).toBe(false);
        },
      );

      it('rejects inherited request fields',
        async () => {
          const body = Object.create(valid);

          await expectRejected(pipe, body);
        },
      );

      it('rejects objects with custom prototypes',
        async () => {
          const body = Object.assign(
            Object.create({ role: 'ADMIN' }),
            valid,
          );

          await expectRejected(pipe, body);
        },
      );

      it('accepts a valid null-prototype object',
        async () => {
          const body = Object.assign(
            Object.create(null),
            valid,
          );

          const dto = await pipe.transform(body);

          expect(dto).toEqual(valid);
        },
      );

      it('rejects symbol properties', async () => {
        const body = {
          ...valid,
          [Symbol('SyntheticSecret')]: true,
        };

        await expectRejected(pipe, body);
      });

      it('rejects non-enumerable properties',
        async () => {
          const body = { ...valid };

          Object.defineProperty(
            body,
            'password',
            { enumerable: false },
          );

          await expectRejected(pipe, body);
        },
      );

      it('rejects accessors without invoking them',
        async () => {
          const getter = vi.fn(
            () => 'Synthetic123',
          );

          const body = { ...valid };

          Object.defineProperty(
            body,
            'password',
            {
              enumerable: true,
              get: getter,
            },
          );

          await expectRejected(pipe, body);

          expect(getter).not.toHaveBeenCalled();
        },
      );

      it('does not mutate submitted credentials',
        async () => {
          const password = '  Synthetic123  ';

          const body = kind === 'REGISTER'
            ? Object.freeze({
                ...REGISTER,
                password,
                confirmPassword: password,
              })
            : Object.freeze({
                ...LOGIN,
                password,
              });

          const original = JSON.stringify(body);

          const dto = await pipe.transform(body);

          expect(dto.password).toBe(password);

          expect(JSON.stringify(body))
            .toBe(original);

          expect(dto).not.toBe(body);
        },
      );

      it.each([
        '',
        'short',
        ' '.repeat(8),
        'a'.repeat(129),
        'abc\u0000defg',
        '\uD800'.repeat(8),
      ])(
        'rejects invalid synthetic passwords',
        async password => {
          await expectRejected(pipe, {
            ...valid,
            password,
          });
        },
      );
    },
  );

  it('rejects mismatched registration passwords',
    async () => {
      const pipe = new AuthBodyValidationPipe(
        'REGISTER',
      );

      await expectRejected(pipe, {
        ...REGISTER,
        confirmPassword: 'DifferentSynthetic123',
      });
    },
  );

  it('rejects invalid registration email',
    async () => {
      const pipe = new AuthBodyValidationPipe(
        'REGISTER',
      );

      await expectRejected(pipe, {
        ...REGISTER,
        email: 'invalid@example',
      });
    },
  );

  it('rejects invalid registration username',
    async () => {
      const pipe = new AuthBodyValidationPipe(
        'REGISTER',
      );

      await expectRejected(pipe, {
        ...REGISTER,
        username: 'invalid username',
      });
    },
  );

  it('rejects invalid registration full name',
    async () => {
      const pipe = new AuthBodyValidationPipe(
        'REGISTER',
      );

      await expectRejected(pipe, {
        ...REGISTER,
        fullName: 'A',
      });
    },
  );

  it('rejects invalid login identifier',
    async () => {
      const pipe = new AuthBodyValidationPipe(
        'LOGIN',
      );

      await expectRejected(pipe, {
        ...LOGIN,
        identifier: 'invalid@example',
      });
    },
  );

  it('rejects registration body on login validation',
    async () => {
      const pipe = new AuthBodyValidationPipe(
        'LOGIN',
      );

      await expectRejected(pipe, REGISTER);
    },
  );

  it('rejects login body on registration validation',
    async () => {
      const pipe = new AuthBodyValidationPipe(
        'REGISTER',
      );

      await expectRejected(pipe, LOGIN);
    },
  );
});
