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
import {
  VerifyEmailDto,
  ResendVerificationDto,
} from '../dto/email-verification.dto.js';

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

          if (
            !(dto instanceof RegisterDto) &&
            !(dto instanceof LoginDto)
          ) {
            throw new Error('Unexpected credential DTO.');
          }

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


describe('Email verification request validation', () => {
  const TOKEN = Buffer.alloc(32, 7).toString('base64url');
  const EMAIL = 'player@example.com';

  const verify = new AuthBodyValidationPipe('VERIFY_EMAIL');

  const resend = new AuthBodyValidationPipe(
    'RESEND_VERIFICATION',
  );

  it('returns the exact verification DTO', async () => {
    const dto = await verify.transform({ token: TOKEN });

    expect(dto).toBeInstanceOf(VerifyEmailDto);
    expect(dto).toEqual({ token: TOKEN });
    expect(Object.keys(dto)).toEqual(['token']);
  });

  it.each([
    EMAIL,
    'PLAYER@EXAMPLE.COM',
    '  Player@Example.COM  ',
  ])('preserves valid submitted email: %s', async email => {
    const input = Object.freeze({ email });
    const dto = await resend.transform(input);

    expect(dto).toBeInstanceOf(ResendVerificationDto);
    expect(dto).toEqual({ email });
    expect(dto).not.toBe(input);
    expect(input.email).toBe(email);
  });

  it.each([
    '',
    ' ',
    TOKEN.slice(1),
    TOKEN + 'A',
    TOKEN + '=',
    ' ' + TOKEN,
    TOKEN + ' ',
    TOKEN + '\n',
    TOKEN.slice(0, -1) + '+',
    TOKEN.slice(0, -1) + '/',
    TOKEN.slice(0, -1) + 'B',
    'a'.repeat(1000),
  ])('rejects malformed or noncanonical tokens', async token => {
    await expectRejected(verify, { token });
  });

  it.each([
    '',
    ' ',
    'player',
    'player@',
    '@example.com',
    'player@example',
    'player example@example.com',
    'Player <player@example.com>',
    'player@example.com,other@example.com',
    'player@example.com\u0000',
    'a'.repeat(255) + '@example.com',
  ])('rejects invalid resend email', async email => {
    await expectRejected(resend, { email });
  });

  const configurations = [
    {
      kind: 'VERIFY_EMAIL' as const,
      field: 'token',
      valid: { token: TOKEN },
    },
    {
      kind: 'RESEND_VERIFICATION' as const,
      field: 'email',
      valid: { email: EMAIL },
    },
  ];

  describe.each(configurations)(
    '$kind strict body security',
    ({ kind, field, valid }) => {
      const pipe = new AuthBodyValidationPipe(kind);

      it.each([
        null,
        undefined,
        false,
        123,
        '',
        [],
        {},
        new Date(),
        new Map(),
        Buffer.from('synthetic'),
      ].map(value => [value]))(
        'rejects invalid body structure',
        async value => {
          await expectRejected(pipe, value);
        },
      );

      it.each([
        null,
        undefined,
        false,
        123,
        [],
        {},
        ['synthetic'],
      ].map(value => [value]))(
        'rejects incorrect field type',
        async value => {
          await expectRejected(pipe, { [field]: value });
        },
      );

      it.each([
        'userId',
        'role',
        'password',
        'passwordHash',
        'emailVerifiedAt',
        'constructor',
        'prototype',
        '__proto__',
        'toString',
        'hasOwnProperty',
        'accessToken',
        'refreshToken',
      ])('rejects unexpected property %s', async key => {
        await expectRejected(pipe, {
          ...valid,
          [key]: 'synthetic',
        });
      });

      it('rejects inherited fields', async () => {
        await expectRejected(pipe, Object.create(valid));
      });

      it('rejects custom prototypes', async () => {
        await expectRejected(
          pipe,
          Object.assign(Object.create({ role: 'ADMIN' }), valid),
        );
      });

      it('accepts valid null-prototype objects', async () => {
        const input = Object.assign(Object.create(null), valid);
        expect(await pipe.transform(input)).toEqual(valid);
      });

      it('rejects symbol properties', async () => {
        await expectRejected(pipe, {
          ...valid,
          [Symbol('synthetic')]: true,
        });
      });

      it('rejects non-enumerable fields', async () => {
        const input = { ...valid };

        Object.defineProperty(input, field, {
          enumerable: false,
        });

        await expectRejected(pipe, input);
      });

      it('rejects accessors without invoking them', async () => {
        const getter = vi.fn(() => 'synthetic');
        const input = { ...valid };

        Object.defineProperty(input, field, {
          enumerable: true,
          get: getter,
        });

        await expectRejected(pipe, input);
        expect(getter).not.toHaveBeenCalled();
      });

      it('rejects JSON prototype pollution fields', async () => {
        const input = JSON.parse(
          JSON.stringify(valid).slice(0, -1) +
          ',"__proto__":{"polluted":true}}',
        );

        await expectRejected(pipe, input);

        expect(
          Object.hasOwn(Object.prototype, 'polluted'),
        ).toBe(false);
      });

      it('does not mutate frozen input', async () => {
        const input = Object.freeze({ ...valid });
        const original = JSON.stringify(input);
        const result = await pipe.transform(input);

        expect(result).toEqual(valid);
        expect(result).not.toBe(input);
        expect(JSON.stringify(input)).toBe(original);
      });

      it('rejects existing credential request bodies', async () => {
        await expectRejected(pipe, REGISTER);
        await expectRejected(pipe, LOGIN);
      });
    },
  );

  it('rejects email-only bodies on verification', async () => {
    await expectRejected(verify, { email: EMAIL });
  });

  it('rejects token-only bodies on resend', async () => {
    await expectRejected(resend, { token: TOKEN });
  });

  it('rejects mixed verification and resend fields', async () => {
    const input = { token: TOKEN, email: EMAIL };

    await expectRejected(verify, input);
    await expectRejected(resend, input);
  });
});
