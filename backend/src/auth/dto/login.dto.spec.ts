import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { LoginDto } from './login.dto.js';

const VALID_REQUEST = Object.freeze({
  identifier: 'Rohit_45',
  password: 'Synthetic123',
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
  const dto = plainToInstance(LoginDto, body, {
    enableImplicitConversion: false,
  });

  const errors = await validate(dto, OPTIONS);

  return { dto, errors };
}

describe('LoginDto', () => {
  it.each([
    'Rohit_45',
    'ROHIT_45',
    'rohit@example.com',
    'ROHIT@EXAMPLE.COM',
    '  Rohit_45  ',
    '  rohit@example.com  ',
  ])('accepts valid identifier %s', async identifier => {
    const { dto, errors } = await inspect({
      ...VALID_REQUEST,
      identifier,
    });

    expect(errors).toHaveLength(0);
    expect(dto).toBeInstanceOf(LoginDto);
    expect(dto.identifier).toBe(identifier);
  });

  it.each([
    'Synthetic123',
    '  Synthetic123  ',
    '🏏'.repeat(8),
    'a'.repeat(128),
    'e\u0301'.repeat(4),
  ])('preserves valid synthetic password %j',
    async password => {
      const { dto, errors } = await inspect({
        ...VALID_REQUEST,
        password,
      });

      expect(errors).toHaveLength(0);
      expect(dto.password).toBe(password);
    },
  );

  it.each(['identifier', 'password'])(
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

  const invalidTypeCases = [
    'identifier',
    'password',
  ].flatMap(field =>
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
    { field: 'identifier', value: '' },
    { field: 'identifier', value: 'ab' },
    { field: 'identifier', value: 'a'.repeat(21) },
    { field: 'identifier', value: 'rohit 45' },
    { field: 'identifier', value: 'rohit@example' },
    { field: 'identifier', value: 'rohit\n' },
    { field: 'identifier', value: '\uD800rohit' },
    { field: 'password', value: '' },
    { field: 'password', value: 'short' },
    { field: 'password', value: ' '.repeat(8) },
    { field: 'password', value: 'a'.repeat(129) },
    { field: 'password', value: 'abc\u0000defg' },
    { field: 'password', value: '\uD800'.repeat(8) },
  ])('rejects invalid $field content',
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
    'username',
    'email',
    'confirmPassword',
    'role',
    'isAdmin',
    'userId',
    'passwordHash',
  ])('rejects unexpected property %s', async field => {
    const { errors } = await inspect({
      ...VALID_REQUEST,
      [field]: true,
    });

    expect(errors.some(e => e.property === field))
      .toBe(true);
  });

  it('does not expose submitted credentials in errors',
    async () => {
      const identifier = 'Invalid Probe Identifier';
      const password = 'Probe7!';

      const { errors } = await inspect({
        identifier,
        password,
      });

      expect(errors).toHaveLength(2);

      for (const error of errors) {
        expect(error).not.toHaveProperty('target');
        expect(error).not.toHaveProperty('value');
      }

      const serialized = JSON.stringify(errors);

      expect(serialized).not.toContain(identifier);
      expect(serialized).not.toContain(password);
    },
  );
});
