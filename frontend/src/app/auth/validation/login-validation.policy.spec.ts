import {
  describe,
  expect,
  it,
} from 'vitest';

import type {
  AuthWorkflowFailureKind,
} from '../services/auth-workflow.service';

import {
  isValidLoginIdentifier,
  isValidLoginPassword,
  validateLogin,
  loginFailureMessage,
} from './login-validation.policy';

describe('Login validation policy', () => {
  describe('identifier screening', () => {
    it.each([
      'abc',
      'Rohit73245',
      'ABC',
      'a_b',
      'a.b',
      'a-b',
      '123',
      'a'.repeat(20),
      '  Rohit73245  ',
      'person@example.com',
      'Person@Example.COM',
      '  person@example.com  ',
      'person+tag@example.com',
      'person.name@example.co.in',
      'person@sub.example.com',
    ])('accepts valid identifier %j', value => {
      expect(isValidLoginIdentifier(value)).toBe(true);
    });

    it.each([
      '',
      ' ',
      '   ',
      'ab',
      'a'.repeat(21),
      'user name',
      'user/name',
      'user\\name',
      'user:name',
      'user#name',
      'user$name',
      'user!name',
      'नाम',
      'user😀',
      'abc\n',
      '\tabc',
      'abc\r',
      'abc\u0000',
      'abc\u007f',
      'abc\u0085',
      'abc\uD800',
      'abc\uDC00',
      '@example.com',
      'person@',
      'person@@example.com',
      'person@example',
      'person@-example.com',
      'person@example-.com',
      'person@example..com',
      '.person@example.com',
      'person.@example.com',
      'per..son@example.com',
      '"person"@example.com',
      'person name@example.com',
      'person@127.0.0.1',
      'person@[127.0.0.1]',
      'person@éxample.com',
      `${'a'.repeat(65)}@example.com`,
      `${'a'.repeat(64)}@${'b'.repeat(64)}.com`,
    ])('rejects invalid identifier %j', value => {
      expect(isValidLoginIdentifier(value)).toBe(false);
    });

    it.each([
      null,
      undefined,
      123,
      true,
      {},
      [],
      ['validUser'],
      new String('validUser'),
    ])('rejects non-string identifier %j', value => {
      expect(isValidLoginIdentifier(value)).toBe(false);
    });
  });

  describe('password screening', () => {
    it.each([
      'abcdefgh',
      '12345678',
      'aaaaaaaa',
      'ABCDEFGH',
      'password123',
      ' password ',
      '        a',
      'a        ',
      'a'.repeat(128),
      '😀'.repeat(8),
      '😀'.repeat(128),
      'नमस्ते12345',
    ])('accepts existing password format %j', value => {
      expect(isValidLoginPassword(value)).toBe(true);
    });

    it.each([
      '',
      'a',
      '1234567',
      'a'.repeat(129),
      ' '.repeat(8),
      '\u00a0'.repeat(8),
      '😀'.repeat(7),
      '😀'.repeat(129),
      'password\n',
      'password\r',
      'password\t',
      'password\u0000',
      'password\u007f',
      'password\u0085',
      'password\uD800',
      'password\uDC00',
    ])('rejects invalid password format %j', value => {
      expect(isValidLoginPassword(value)).toBe(false);
    });

    it.each([
      null,
      undefined,
      12345678,
      true,
      {},
      [],
      ['password123'],
      new String('password123'),
    ])('rejects non-string password %j', value => {
      expect(isValidLoginPassword(value)).toBe(false);
    });
  });

  describe('form validation', () => {
    it('accepts valid username credentials', () => {
      expect(validateLogin({
        identifier: 'validUser',
        password: 'password123',
      })).toEqual({});
    });

    it('accepts valid email credentials', () => {
      expect(validateLogin({
        identifier: 'person@example.com',
        password: 'password123',
      })).toEqual({});
    });

    it('returns required errors for empty fields', () => {
      expect(validateLogin({
        identifier: '',
        password: '',
      })).toEqual({
        identifier: 'Enter your username or email address.',
        password: 'Enter your password.',
      });
    });

    it('returns required error for whitespace identifier', () => {
      expect(validateLogin({
        identifier: '   ',
        password: 'password123',
      })).toEqual({
        identifier: 'Enter your username or email address.',
      });
    });

    it('returns only identifier error when appropriate', () => {
      expect(validateLogin({
        identifier: 'ab',
        password: 'password123',
      })).toEqual({
        identifier: 'Enter a valid username or email address.',
      });
    });

    it('returns only password error when appropriate', () => {
      expect(validateLogin({
        identifier: 'validUser',
        password: 'short',
      })).toEqual({
        password: 'Enter a valid password.',
      });
    });

    it('rejects whitespace-only password', () => {
      expect(validateLogin({
        identifier: 'validUser',
        password: '        ',
      })).toEqual({
        password: 'Enter a valid password.',
      });
    });

    it('does not mutate identifier or password', () => {
      const request = Object.freeze({
        identifier: '  ValidUser  ',
        password: ' password123 ',
      });

      expect(validateLogin(request)).toEqual({});

      expect(request.identifier).toBe('  ValidUser  ');
      expect(request.password).toBe(' password123 ');
    });

    it('returns immutable successful validation', () => {
      expect(Object.isFrozen(validateLogin({
        identifier: 'validUser',
        password: 'password123',
      }))).toBe(true);
    });

    it('returns immutable validation errors', () => {
      expect(Object.isFrozen(validateLogin({
        identifier: '',
        password: '',
      }))).toBe(true);
    });
  });

  describe('safe failure messages', () => {
    const expectedMessages = {
      BUSY:
        'Another account operation is in progress.',

      ALREADY_AUTHENTICATED:
        'You are already signed in.',

      NOT_INITIALIZED:
        'Please wait for account initialization.',

      INVALID_REQUEST:
        'Please check your login details.',

      INVALID_CREDENTIALS:
        'Incorrect username, email or password.',

      FORBIDDEN:
        'Unable to sign in. Please try again later.',

      CONFLICT:
        'Unable to sign in right now. Please try again.',

      RATE_LIMITED:
        'Too many attempts. Please try again later.',

      INVALID_RESPONSE:
        'Unable to confirm sign-in. Please try again later.',

      SUPERSEDED:
        'Account state changed. Please try again.',

      SESSION_CLEANUP_UNCONFIRMED:
        'Sign-in failed and session cleanup could not be confirmed. Reload the page before trying again.',

      UNAVAILABLE:
        'Unable to sign in right now. Please try again later.',
    } satisfies Record<AuthWorkflowFailureKind, string>;

    it.each(Object.entries(expectedMessages))(
      'maps %s to a trusted message',
      (kind, expected) => {
        expect(loginFailureMessage(kind)).toBe(expected);
      },
    );

    it.each([
      null,
      undefined,
      '',
      401,
      429,
      {},
      [],
      '__proto__',
      'constructor',
      'toString',
      'hasOwnProperty',
      'UNKNOWN_FAILURE',
      '<script>alert(1)</script>',
      'Database connection password exposed',
      { message: 'Private backend exception' },
      new Error('Private backend exception'),
    ])('uses safe fallback for %j', value => {
      expect(loginFailureMessage(value)).toBe(
        expectedMessages.UNAVAILABLE,
      );
    });

    it('does not report account lookup failure as bad password', () => {
      expect(loginFailureMessage('INVALID_RESPONSE'))
        .not.toBe(
          loginFailureMessage('INVALID_CREDENTIALS'),
        );
    });

    it('does not report uncertain cleanup as bad password', () => {
      expect(loginFailureMessage(
        'SESSION_CLEANUP_UNCONFIRMED',
      )).not.toBe(
        loginFailureMessage('INVALID_CREDENTIALS'),
      );
    });

    it('does not distinguish nonexistent account from wrong password', () => {
      const message =
        loginFailureMessage('INVALID_CREDENTIALS');

      expect(message).not.toMatch(
        /not found|does not exist|not registered/i,
      );
    });
  });
});
