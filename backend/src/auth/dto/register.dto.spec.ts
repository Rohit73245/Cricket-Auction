import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { RegisterDto } from './register.dto.js';

const VALID_REQUEST = Object.freeze({
  fullName: 'Rohit Bhosale',
  username: 'Rohit_45',
  email: 'rohit@example.com',
  password: 'Synthetic123',
  confirmPassword: 'Synthetic123',
});

const OPTIONS = {
  whitelist: true,
  forbidNonWhitelisted: true,
  forbidUnknownValues: true,
  validationError: {
    target: false,
    value: false,
  },
};

async function inspect(body: Record<string, unknown>) {
  const dto = plainToInstance(RegisterDto, body, {
    enableImplicitConversion: false,
  });

  const errors = await validate(dto, OPTIONS);

  return { dto, errors };
}

describe('RegisterDto', () => {
  it('accepts a valid registration request', async () => {
    const { dto, errors } = await inspect({
      ...VALID_REQUEST,
    });

    expect(errors).toHaveLength(0);
    expect(dto).toBeInstanceOf(RegisterDto);
  });

  it('accepts a Unicode full name', async () => {
    const { errors } = await inspect({
      ...VALID_REQUEST,
      fullName: 'रोहित भोसले',
    });

    expect(errors).toHaveLength(0);
  });

  it('preserves username capitalization', async () => {
    const { dto, errors } = await inspect({
      ...VALID_REQUEST,
    });

    expect(errors).toHaveLength(0);
    expect(dto.username).toBe('Rohit_45');
  });

  it('preserves password whitespace exactly', async () => {
    const password = '  Synthetic123  ';

    const { dto, errors } = await inspect({
      ...VALID_REQUEST,
      password,
      confirmPassword: password,
    });

    expect(errors).toHaveLength(0);
    expect(dto.password).toBe(password);
    expect(dto.confirmPassword).toBe(password);
  });

  it('accepts Unicode passwords', async () => {
    const password = '🏏'.repeat(8);

    const { errors } = await inspect({
      ...VALID_REQUEST,
      password,
      confirmPassword: password,
    });

    expect(errors).toHaveLength(0);
  });

  it('accepts normalizable name and email without mutation',
    async () => {
      const fullName = '  Rohit Bhosale  ';
      const email = '  ROHIT@EXAMPLE.COM  ';

      const { dto, errors } = await inspect({
        ...VALID_REQUEST,
        fullName,
        email,
      });

      expect(errors).toHaveLength(0);
      expect(dto.fullName).toBe(fullName);
      expect(dto.email).toBe(email);
    },
  );

  it.each(Object.keys(VALID_REQUEST))(
    'rejects missing field %s',
    async field => {
      const body: Record<string, unknown> = {
        ...VALID_REQUEST,
      };

      delete body[field];

      const { errors } = await inspect(body);

      expect(errors.some(e => e.property === field))
        .toBe(true);
    },
  );

  const invalidValues: unknown[] = [
    null,
    undefined,
    12345678,
    true,
    [],
    {},
  ];

  const invalidTypeCases = Object.keys(
    VALID_REQUEST,
  ).flatMap(field =>
    invalidValues.map(value => ({
      field,
      value,
    })),
  );

  it.each(invalidTypeCases)(
    'rejects invalid type for $field',
    async ({ field, value }) => {
      const { errors } = await inspect({
        ...VALID_REQUEST,
        [field]: value,
      });

      expect(errors.some(e => e.property === field))
        .toBe(true);
    },
  );

  it.each([
    { field: 'fullName', value: ' ' },
    { field: 'fullName', value: 'A' },
    { field: 'fullName', value: 'A'.repeat(101) },
    { field: 'username', value: 'ab' },
    { field: 'username', value: 'a'.repeat(21) },
    { field: 'username', value: 'rohit 45' },
    { field: 'username', value: 'रोहित' },
    { field: 'email', value: 'invalid-email' },
    { field: 'email', value: 'rohit@example' },
    { field: 'email', value: 'rohit @example.com' },
    { field: 'password', value: 'short' },
    { field: 'password', value: ' '.repeat(8) },
    { field: 'password', value: 'a'.repeat(129) },
    { field: 'password', value: 'abc\u0000defg' },
    { field: 'password', value: '\uD800'.repeat(8) },
    { field: 'confirmPassword', value: 'synthetic123' },
    { field: 'confirmPassword', value: 'Synthetic123 ' },
  ])('rejects invalid $field content', async ({
    field,
    value,
  }) => {
    const { errors } = await inspect({
      ...VALID_REQUEST,
      [field]: value,
    });

    expect(errors.some(e => e.property === field))
      .toBe(true);
  });

  it('rejects different Unicode normalization forms',
    async () => {
      const { errors } = await inspect({
        ...VALID_REQUEST,
        password: 'caf\u00E91234',
        confirmPassword: 'cafe\u03011234',
      });

      expect(errors.some(
        e => e.property === 'confirmPassword',
      )).toBe(true);
    },
  );

  it.each([
    'isAdmin',
    'role',
    'emailVerifiedAt',
    'passwordHash',
    'usernameNormalized',
    'id',
  ])('rejects unexpected property %s', async field => {
    const { errors } = await inspect({
      ...VALID_REQUEST,
      [field]: true,
    });

    expect(errors.some(e => e.property === field))
      .toBe(true);
  });

  it('does not expose submitted password values in errors',
    async () => {
      const password = 'Probe7!';

      const { errors } = await inspect({
        ...VALID_REQUEST,
        password,
        confirmPassword: 'DifferentSynthetic123',
      });

      expect(errors.length).toBeGreaterThan(0);

      for (const error of errors) {
        expect(error).not.toHaveProperty('target');
        expect(error).not.toHaveProperty('value');
      }

      const serialized = JSON.stringify(errors);

      expect(serialized).not.toContain(password);
      expect(serialized)
        .not.toContain('DifferentSynthetic123');
    },
  );
});
