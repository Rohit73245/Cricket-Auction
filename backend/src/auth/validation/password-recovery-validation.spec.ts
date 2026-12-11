import {
  BadRequestException,
} from '@nestjs/common';

import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  AuthBodyValidationPipe,
} from './auth-body-validation.pipe.js';

import {
  ForgotPasswordDto,
  ResetPasswordDto,
} from '../dto/password-recovery.dto.js';

const TOKEN = Buffer.alloc(
  32,
  42,
).toString('base64url');

const PASSWORD = 'Synthetic-password-123';

const VALID_RESET = Object.freeze({
  token: TOKEN,
  password: PASSWORD,
  confirmPassword: PASSWORD,
});

const VALID_FORGOT = Object.freeze({
  email: 'synthetic@example.test',
});

async function forgot(body: unknown) {
  return new AuthBodyValidationPipe(
    'FORGOT_PASSWORD',
  ).transform(body);
}

async function reset(body: unknown) {
  return new AuthBodyValidationPipe(
    'RESET_PASSWORD',
  ).transform(body);
}

describe('Password recovery strict request validation', () => {
  describe('Forgot password', () => {
    it('accepts a valid email', async () => {
      const result = await forgot(VALID_FORGOT);

      expect(result).toBeInstanceOf(ForgotPasswordDto);
      expect(result).toEqual(VALID_FORGOT);
    });

    it('accepts an email requiring normalization', async () => {
      const email = '  Synthetic@Example.test  ';

      const result = await forgot({ email });

      expect(result).toEqual({ email });
    });

    it.each([
      null,
      undefined,
      [],
      '',
      123,
      true,
      {},
    ])('rejects invalid request shape %#', async (body) => {
      await expect(forgot(body)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it.each([
      '',
      ' ',
      'invalid',
      'username',
      'a@',
      '@example.test',
      'a@example',
      'a b@example.test',
      'a@example.test\nb@example.test',
      'Name <a@example.test>',
      'a'.repeat(255) + '@example.test',
      null,
      undefined,
      123,
      true,
      [],
      {},
    ])('rejects invalid email %#', async (email) => {
      await expect(
        forgot({ email }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it.each([
      'token',
      'password',
      'confirmPassword',
      'userId',
      'role',
      'username',
      'emailVerifiedAt',
      'unexpected',
      'constructor',
      '__proto__',
    ])('rejects unexpected field %s', async (field) => {
      await expect(
        forgot({
          ...VALID_FORGOT,
          [field]: 'synthetic',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects an inherited email property', async () => {
      await expect(
        forgot(Object.create(VALID_FORGOT)),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects accessor properties without invoking them', async () => {
      let invoked = false;

      const body = Object.defineProperty({}, 'email', {
        enumerable: true,
        get() {
          invoked = true;
          return VALID_FORGOT.email;
        },
      });

      await expect(forgot(body)).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(invoked).toBe(false);
    });
  });

  describe('Reset password', () => {
    it('accepts the exact valid reset fields', async () => {
      const result = await reset(VALID_RESET);

      expect(result).toBeInstanceOf(ResetPasswordDto);
      expect(result).toEqual(VALID_RESET);
    });

    it.each([
      '12345678',
      'a'.repeat(128),
      '  password  ',
      'Password🔐123',
    ])('preserves a valid password exactly %#', async (password) => {
      const result = await reset({
        ...VALID_RESET,
        password,
        confirmPassword: password,
      });

      expect(result).toEqual({
        token: TOKEN,
        password,
        confirmPassword: password,
      });
    });

    it.each([
      null,
      undefined,
      [],
      '',
      123,
      true,
      {},
    ])('rejects invalid request shape %#', async (body) => {
      await expect(reset(body)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it.each([
      'token',
      'password',
      'confirmPassword',
    ] as const)('rejects missing %s', async (field) => {
      const body: Record<string, unknown> = {
        ...VALID_RESET,
      };

      delete body[field];

      await expect(reset(body)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it.each([
      '',
      ' ',
      TOKEN.slice(1),
      TOKEN + '=',
      TOKEN + 'A',
      TOKEN.slice(0, -1) + 'B',
      '+' + TOKEN.slice(1),
      '/' + TOKEN.slice(1),
      ' ' + TOKEN,
      TOKEN + '\n',
      null,
      undefined,
      123,
      true,
      [],
      {},
    ])('rejects invalid or noncanonical token %#', async (token) => {
      await expect(
        reset({
          ...VALID_RESET,
          token,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it.each([
      '',
      '1234567',
      ' '.repeat(8),
      'a'.repeat(129),
      'password\n123',
      'password\u0000123',
      'password\u007f123',
      'password\ud800123',
      null,
      undefined,
      12345678,
      true,
      [],
      {},
    ])('rejects invalid password %#', async (password) => {
      await expect(
        reset({
          ...VALID_RESET,
          password,
          confirmPassword: password,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it.each([
      PASSWORD.toUpperCase(),
      PASSWORD + ' ',
      ' ' + PASSWORD,
      'Different-password-123',
      '',
      null,
      undefined,
      123,
      true,
      [],
      {},
    ])('rejects mismatched confirmation %#', async (confirmPassword) => {
      await expect(
        reset({
          ...VALID_RESET,
          confirmPassword,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it.each([
      'email',
      'userId',
      'username',
      'role',
      'accessToken',
      'refreshToken',
      'passwordHash',
      'emailVerifiedAt',
      'unexpected',
      'constructor',
      '__proto__',
    ])('rejects unexpected field %s', async (field) => {
      await expect(
        reset({
          ...VALID_RESET,
          [field]: 'synthetic',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects inherited reset fields', async () => {
      await expect(
        reset(Object.create(VALID_RESET)),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects accessors without reading credentials', async () => {
      let invoked = false;

      const body = {
        ...VALID_RESET,
      };

      Object.defineProperty(body, 'password', {
        enumerable: true,
        get() {
          invoked = true;
          return PASSWORD;
        },
      });

      await expect(reset(body)).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(invoked).toBe(false);
    });

    it('does not disclose submitted credentials in validation errors', async () => {
      try {
        await reset({
          ...VALID_RESET,
          confirmPassword: 'Different-secret-password',
        });

        throw new Error('Invalid request was accepted.');
      } catch (error) {
        expect(error).toBeInstanceOf(BadRequestException);

        if (!(error instanceof BadRequestException)) {
          throw error;
        }

        const response = JSON.stringify(
          error.getResponse(),
        );

        expect(response).not.toContain(TOKEN);
        expect(response).not.toContain(PASSWORD);
        expect(response).not.toContain(
          'Different-secret-password',
        );
      }
    });

    it('does not mutate the submitted request', async () => {
      const snapshot = { ...VALID_RESET };

      await reset(VALID_RESET);

      expect(VALID_RESET).toEqual(snapshot);
    });
  });
});
