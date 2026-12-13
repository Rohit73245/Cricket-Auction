import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  REGISTRATION_VALIDATION_LIMITS,
  isValidRegistrationFullName,
  isValidRegistrationUsername,
  isValidRegistrationEmail,
  isValidRegistrationPassword,
  registrationPasswordsMatch,
  validateRegistration,
} from './registration-validation.policy';

import type {
  RegisterRequest,
} from '../models/auth.models';

function validRequest(): RegisterRequest {
  return {
    fullName: 'Cricket Fan',
    username: 'Cricket_Fan',
    email: 'fan@example.com',
    password: ' Secure123 ',
    confirmPassword: ' Secure123 ',
  };
}

describe('registration validation policy', () => {
  describe('validation limits', () => {
    it('preserves the approved limits', () => {
      expect(REGISTRATION_VALIDATION_LIMITS).toEqual({
        fullNameMinLength: 2,
        fullNameMaxLength: 100,
        usernameMinLength: 3,
        usernameMaxLength: 20,
        emailMaxLength: 254,
        passwordMinLength: 8,
        passwordMaxLength: 128,
      });
    });

    it('freezes the limits', () => {
      expect(
        Object.isFrozen(REGISTRATION_VALIDATION_LIMITS),
      ).toBe(true);
    });
  });

  describe('full name validation', () => {
    it.each([
      'AB',
      'Rohit Bhosale',
      '  Cricket Fan  ',
      'José Silva',
      'रोहित भोसले',
      '李明',
      'محمد علي',
      'A'.repeat(100),
      '😀'.repeat(100),
      'Anne-Marie',
      "O'Connor",
    ])('accepts valid full name: %s', value => {
      expect(
        isValidRegistrationFullName(value),
      ).toBe(true);
    });

    it.each([
      '',
      ' ',
      'A',
      ' A ',
      'A'.repeat(101),
      '😀'.repeat(101),
      '😀',
      'Name\nSurname',
      'Name\tSurname',
      'Name\rSurname',
      'Name\u0000',
      'Name\u007f',
      'Name\u0085',
      '\uD800Name',
      'Name\uDFFF',
      null,
      undefined,
      123,
      {},
      [],
    ])('rejects invalid full name: %s', value => {
      expect(
        isValidRegistrationFullName(value),
      ).toBe(false);
    });
  });

  describe('username validation', () => {
    it.each([
      'abc',
      'ABC',
      '123',
      'Rohit_Bhosale',
      'cricket.fan',
      'cricket-fan',
      'sss',
      'sports_fan',
      'a'.repeat(20),
      'A_1',
      'a.b',
      'a-b',
    ])('accepts valid username: %s', value => {
      expect(
        isValidRegistrationUsername(value),
      ).toBe(true);
    });

    it.each([
      '',
      'ab',
      'a'.repeat(21),
      ' user',
      'user ',
      'user name',
      'user\n',
      'user\r',
      'user\t',
      'user@name',
      'user/name',
      'user\\name',
      'user+name',
      'user:name',
      'user😀',
      'रोहित',
      'café',
      'user\u0000',
      null,
      undefined,
      123,
      {},
      [],
    ])('rejects invalid username: %s', value => {
      expect(
        isValidRegistrationUsername(value),
      ).toBe(false);
    });
  });

  describe('email screening', () => {
    it.each([
      'fan@example.com',
      'FAN@EXAMPLE.COM',
      ' fan@example.com ',
      'first.last@example.com',
      'fan+auction@example.com',
      'fan_name@example.co.in',
      'fan@sub.example.com',
      'fan@example-domain.com',
      'a'.repeat(64) + '@example.com',
      'fan@xn--bcher-kva.de',
      'fan@example.technology',
    ])('accepts supported email: %s', value => {
      expect(
        isValidRegistrationEmail(value),
      ).toBe(true);
    });

    it.each([
      '',
      ' ',
      'fan',
      'fan@',
      '@example.com',
      'fan@@example.com',
      'fan@example',
      'fan@example.c',
      'fan@example.123',
      'fan@example..com',
      'fan@.example.com',
      'fan@example.com.',
      'fan@-example.com',
      'fan@example-.com',
      'fan@exam_ple.com',
      'fan@127.0.0.1',
      'fan@[127.0.0.1]',
      '.fan@example.com',
      'fan.@example.com',
      'first..last@example.com',
      'fan name@example.com',
      '"fan"@example.com',
      'fan@example.com\n',
      'fan@example.com\t',
      'fan@example.com\u0000',
      'fán@example.com',
      'fan@éxample.com',
      'a'.repeat(65) + '@example.com',
      'fan@' + 'a'.repeat(64) + '.com',
      'fan@' + 'a'.repeat(250) + '.com',
      'fan\uD800@example.com',
      null,
      undefined,
      123,
      {},
      [],
    ])('rejects invalid email: %s', value => {
      expect(
        isValidRegistrationEmail(value),
      ).toBe(false);
    });

    it('accepts an email of exactly 254 characters', () => {
      const email =
        'a'.repeat(64) + '@' +
        'b'.repeat(63) + '.' +
        'c'.repeat(63) + '.' +
        'd'.repeat(61);

      expect(email.length).toBe(254);
      expect(isValidRegistrationEmail(email)).toBe(true);
    });

    it('rejects an email of exactly 255 characters', () => {
      const email =
        'a'.repeat(64) + '@' +
        'b'.repeat(63) + '.' +
        'c'.repeat(63) + '.' +
        'd'.repeat(62);

      expect(email.length).toBe(255);
      expect(isValidRegistrationEmail(email)).toBe(false);
    });
  });

  describe('password validation', () => {
    it.each([
      'abcdefgh',
      '12345678',
      'Password123',
      ' password ',
      '       a',
      'a       ',
      'a'.repeat(128),
      '😀'.repeat(8),
      '😀'.repeat(128),
      'é'.repeat(8),
      'अ'.repeat(8),
      'Pass!@#$%',
      'a b c d e',
    ])('accepts valid password case', value => {
      expect(
        isValidRegistrationPassword(value),
      ).toBe(true);
    });

    it.each([
      '',
      'abcdefg',
      'a'.repeat(129),
      '😀'.repeat(7),
      '😀'.repeat(129),
      ' '.repeat(8),
      '\u00a0'.repeat(8),
      'password\n',
      'password\r',
      'password\t',
      'password\u0000',
      'password\u007f',
      'password\u0085',
      'password\uD800',
      'password\uDFFF',
      null,
      undefined,
      12345678,
      {},
      [],
    ])('rejects invalid password case', value => {
      expect(
        isValidRegistrationPassword(value),
      ).toBe(false);
    });
  });

  describe('exact password confirmation', () => {
    it.each([
      'Password123',
      ' Password123 ',
      '😀'.repeat(8),
      'é'.repeat(8),
    ])('accepts exact valid confirmation', password => {
      expect(
        registrationPasswordsMatch(password, password),
      ).toBe(true);
    });

    it.each([
      ['Password123', 'password123'],
      [' Password123', 'Password123'],
      ['Password123 ', 'Password123'],
      ['Password123', 'Password123 '],
      ['Password123', 'Password124'],
      ['é'.repeat(8), 'e\u0301'.repeat(8)],
      ['short', 'short'],
      ['', ''],
      [' '.repeat(8), ' '.repeat(8)],
      ['Password123', null],
      ['Password123', undefined],
      [null, null],
      [12345678, 12345678],
    ])('rejects nonmatching or invalid confirmation',
      (password, confirmation) => {
        expect(
          registrationPasswordsMatch(
            password,
            confirmation,
          ),
        ).toBe(false);
      },
    );
  });

  describe('complete registration validation', () => {
    it('accepts a valid registration request', () => {
      expect(
        validateRegistration(validRequest()),
      ).toEqual({});
    });

    it('returns frozen validation errors', () => {
      expect(
        Object.isFrozen(
          validateRegistration(validRequest()),
        ),
      ).toBe(true);
    });

    it('reports invalid full name independently', () => {
      const errors = validateRegistration({
        ...validRequest(),
        fullName: 'A',
      });

      expect(Object.keys(errors)).toEqual(['fullName']);
    });

    it('reports invalid username independently', () => {
      const errors = validateRegistration({
        ...validRequest(),
        username: 'bad user',
      });

      expect(Object.keys(errors)).toEqual(['username']);
    });

    it('reports invalid email independently', () => {
      const errors = validateRegistration({
        ...validRequest(),
        email: 'invalid',
      });

      expect(Object.keys(errors)).toEqual(['email']);
    });

    it('reports invalid password and confirmation', () => {
      const errors = validateRegistration({
        ...validRequest(),
        password: 'short',
        confirmPassword: 'short',
      });

      expect(Object.keys(errors)).toEqual([
        'password',
        'confirmPassword',
      ]);
    });

    it('reports confirmation mismatch independently', () => {
      const errors = validateRegistration({
        ...validRequest(),
        confirmPassword: 'Different123',
      });

      expect(Object.keys(errors)).toEqual([
        'confirmPassword',
      ]);
    });

    it('reports all invalid fields', () => {
      const errors = validateRegistration({
        fullName: '',
        username: '',
        email: '',
        password: '',
        confirmPassword: '',
      });

      expect(Object.keys(errors)).toEqual([
        'fullName',
        'username',
        'email',
        'password',
        'confirmPassword',
      ]);
    });

    it('does not modify the submitted request', () => {
      const request = Object.freeze({
        fullName: '  Cricket Fan  ',
        username: 'Cricket_Fan',
        email: ' FAN@EXAMPLE.COM ',
        password: ' Secure123 ',
        confirmPassword: ' Secure123 ',
      });

      const original = { ...request };

      expect(validateRegistration(request)).toEqual({});
      expect(request).toEqual(original);
    });

    it('does not normalize Unicode passwords', () => {
      const password = 'e\u0301'.repeat(8);

      const request = Object.freeze({
        ...validRequest(),
        password,
        confirmPassword: password,
      });

      expect(validateRegistration(request)).toEqual({});
      expect(request.password).toBe(password);
      expect(request.password).not.toBe(
        password.normalize('NFC'),
      );
    });

    it('does not reuse validation errors across calls', () => {
      const invalid = validateRegistration({
        ...validRequest(),
        username: '',
      });

      const valid = validateRegistration(validRequest());

      expect(invalid.username).toBeDefined();
      expect(valid).toEqual({});
      expect(invalid).not.toBe(valid);
    });
  });
});
