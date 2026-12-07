import { describe, expect, it } from 'vitest';

import {
  ACCOUNT_VALIDATION_POLICY,
  normalizeFullName,
  isValidUsername,
  normalizeUsername,
  normalizeEmail,
  isValidPassword,
  passwordsMatch,
} from './account-validation.policy.js';

describe('Account validation policy', () => {
  it('keeps the policy immutable', () => {
    expect(Object.isFrozen(ACCOUNT_VALIDATION_POLICY))
      .toBe(true);
  });

  describe('Full name', () => {
    it.each([
      ['Rohit Bhosale', 'Rohit Bhosale'],
      ['  Rohit Bhosale  ', 'Rohit Bhosale'],
      ['रोहित भोसले', 'रोहित भोसले'],
      ['李明', '李明'],
      ['AB', 'AB'],
      ['A'.repeat(100), 'A'.repeat(100)],
      ['🏏'.repeat(100), '🏏'.repeat(100)],
      ['Jean-Pierre', 'Jean-Pierre'],
      ["O'Connor", "O'Connor"],
      ['Rohit  Bhosale', 'Rohit  Bhosale'],
    ])('normalizes valid name %s', (input, expected) => {
      expect(normalizeFullName(input)).toBe(expected);
    });

    it.each([
      '',
      ' ',
      'A',
      'A'.repeat(101),
      '🏏'.repeat(101),
      'Rohit\nBhosale',
      'Rohit\tBhosale',
      'Rohit\u0000Bhosale',
      'Rohit\u007FBhosale',
      '\uD800Rohit',
      null,
      undefined,
      123,
      true,
      [],
      {},
    ].map(input => [input]))('rejects invalid name %j', (input) => {
      expect(normalizeFullName(input)).toBeNull();
    });
  });

  describe('Username', () => {
    it.each([
      ['Rohit_45', 'rohit_45'],
      ['ABC', 'abc'],
      ['rohit.bhosale', 'rohit.bhosale'],
      ['rohit-45', 'rohit-45'],
      ['A'.repeat(20), 'a'.repeat(20)],
      ['123', '123'],
      ['...', '...'],
      ['___', '___'],
      ['---', '---'],
    ])('accepts valid username %s', (input, expected) => {
      expect(isValidUsername(input)).toBe(true);
      expect(normalizeUsername(input)).toBe(expected);
    });

    it.each([
      '',
      'ab',
      'a'.repeat(21),
      ' rohit',
      'rohit ',
      'rohit 45',
      'rohit\n',
      'rohit\r',
      'rohit\r\n',
      'rohit\u2028',
      'rohit\u0000',
      'rohit@45',
      'रोहित',
      '🏏🏏🏏',
      null,
      undefined,
      123,
      true,
      [],
      {},
    ].map(input => [input]))('rejects invalid username %j', (input) => {
      expect(isValidUsername(input)).toBe(false);
      expect(normalizeUsername(input)).toBeNull();
    });
  });

  describe('Email', () => {
    it.each([
      ['rohit@example.com', 'rohit@example.com'],
      ['ROHIT@EXAMPLE.COM', 'rohit@example.com'],
      ['  rohit@example.com  ', 'rohit@example.com'],
      ['Rohit+Auction@example.com',
        'rohit+auction@example.com'],
      ['rohit.name@example.com',
        'rohit.name@example.com'],
      ['rohit@sub.example.com',
        'rohit@sub.example.com'],
      ['rohit@xn--bcher-kva.de',
        'rohit@xn--bcher-kva.de'],
    ])('normalizes valid email %s', (input, expected) => {
      expect(normalizeEmail(input)).toBe(expected);
    });

    it.each([
      '',
      ' ',
      'rohit',
      'rohit@example',
      'rohit@localhost',
      'rohit@@example.com',
      'rohit @example.com',
      'rohit@ example.com',
      'rohit@example.com\n',
      'rohit@example.com\r',
      'rohit\t@example.com',
      'rohit\u0000@example.com',
      'Rohit <rohit@example.com>',
      'rohit@[127.0.0.1]',
      '"rohit name"@example.com',
      '"rohit"@example.com',
      'रोहित@example.com',
      'rohit@उदाहरण.com',
      'rohit@bücher.de',
      '\uD800@example.com',
      `${'a'.repeat(65)}@example.com`,
      `${'a'.repeat(255)}@example.com`,
      null,
      undefined,
      123,
      true,
      [],
      {},
    ].map(input => [input]))('rejects invalid email %j', (input) => {
      expect(normalizeEmail(input)).toBeNull();
    });

    it('accepts a valid 254-character email', () => {
      const email =
        `${'a'.repeat(64)}@` +
        `${'b'.repeat(63)}.` +
        `${'c'.repeat(63)}.` +
        `${'d'.repeat(57)}.com`;

      expect(email.length).toBe(254);
      expect(normalizeEmail(email)).toBe(email);
    });

    it('rejects an otherwise valid 255-character email', () => {
      const email =
        `${'a'.repeat(64)}@` +
        `${'b'.repeat(63)}.` +
        `${'c'.repeat(63)}.` +
        `${'d'.repeat(58)}.com`;

      expect(email.length).toBe(255);
      expect(normalizeEmail(email)).toBeNull();
    });
  });

  describe('Password', () => {
    it.each([
      'abcdefgh',
      '12345678',
      'a'.repeat(128),
      '🏏'.repeat(8),
      '🏏'.repeat(128),
      '  Synthetic123  ',
      'abc defg',
      '       a',
      'रोहितभोसले',
      'e\u0301'.repeat(4),
      '!@#$%^&*',
    ])('accepts valid synthetic password %j', (input) => {
      expect(isValidPassword(input)).toBe(true);
    });

    it.each([
      '',
      'abcdefg',
      'a'.repeat(129),
      '🏏'.repeat(7),
      '🏏'.repeat(129),
      ' '.repeat(8),
      '\u00A0'.repeat(8),
      'abc\u0000defg',
      'abc\ndefg',
      'abc\rdefg',
      'abc\tdefg',
      'abc\u007Fdefg',
      'abc\u0085defg',
      '\uD800'.repeat(8),
      '\uDC00'.repeat(8),
      'abcdefg\uD800',
      null,
      undefined,
      12345678,
      true,
      [],
      {},
    ].map(input => [input]))('rejects invalid synthetic password %j', (input) => {
      expect(isValidPassword(input)).toBe(false);
    });
  });


  describe('Unicode compatibility', () => {
    it('accepts valid supplementary Unicode in names', () => {
      expect(normalizeFullName('A\uD800\uDC00'))
        .toBe('A\uD800\uDC00');
    });

    it('rejects a lone high surrogate in names', () => {
      expect(normalizeFullName('Name\uD800'))
        .toBeNull();
    });

    it('rejects a lone low surrogate in names', () => {
      expect(normalizeFullName('Name\uDC00'))
        .toBeNull();
    });

    it('accepts valid surrogate pairs in passwords', () => {
      expect(isValidPassword('abcdefg\uD800\uDC00'))
        .toBe(true);
    });

    it('rejects reversed surrogate pairs in passwords', () => {
      expect(isValidPassword('abcdefgh\uDC00\uD800'))
        .toBe(false);
    });

    it('rejects separated surrogate pairs in passwords', () => {
      expect(isValidPassword('abcdefgh\uD800a\uDC00'))
        .toBe(false);
    });

    it('rejects malformed Unicode after a valid pair', () => {
      expect(isValidPassword('abcdefgh\uD800\uDC00\uD800'))
        .toBe(false);
    });

    it('rejects malformed Unicode before a valid pair', () => {
      expect(isValidPassword('abcdefgh\uDC00\uD800\uDC00'))
        .toBe(false);
    });
  });

  describe('Password confirmation', () => {
    it.each([
      ['Synthetic123', 'Synthetic123', true],
      ['  Synthetic123  ', '  Synthetic123  ', true],
      ['🏏'.repeat(8), '🏏'.repeat(8), true],
      ['Synthetic123', 'synthetic123', false],
      ['Synthetic123', 'Synthetic123 ', false],
      [' Synthetic123', 'Synthetic123', false],
      ['caf\u00E91234', 'cafe\u03011234', false],
      ['short', 'short', false],
      [' '.repeat(8), ' '.repeat(8), false],
      [null, null, false],
      [12345678, 12345678, false],
      ['Synthetic123', null, false],
      ['Synthetic123', ['Synthetic123'], false],
    ])('checks exact confirmation', (password, confirmation, expected) => {
      expect(passwordsMatch(password, confirmation))
        .toBe(expected);
    });
  });
});
