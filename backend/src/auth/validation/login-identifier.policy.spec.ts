import { describe, expect, it } from 'vitest';

import {
  normalizeLoginIdentifier,
} from './login-identifier.policy.js';

describe('Login identifier policy', () => {
  it.each([
    ['Rohit_45', 'rohit_45'],
    ['ABC', 'abc'],
    ['  Rohit_45  ', 'rohit_45'],
    ['rohit.bhosale', 'rohit.bhosale'],
    ['rohit-45', 'rohit-45'],
    ['123', '123'],
    ['A'.repeat(20), 'a'.repeat(20)],
    ['...', '...'],
    ['___', '___'],
    ['---', '---'],
  ])('normalizes username %s', (input, expected) => {
    expect(normalizeLoginIdentifier(input)).toEqual({
      type: 'USERNAME',
      value: expected,
    });
  });

  it.each([
    ['rohit@example.com', 'rohit@example.com'],
    ['ROHIT@EXAMPLE.COM', 'rohit@example.com'],
    ['  Rohit@example.com  ', 'rohit@example.com'],
    ['Rohit+Auction@example.com',
      'rohit+auction@example.com'],
    ['rohit@xn--bcher-kva.de',
      'rohit@xn--bcher-kva.de'],
    ['rohit.name@example.com',
      'rohit.name@example.com'],
  ])('normalizes email %s', (input, expected) => {
    expect(normalizeLoginIdentifier(input)).toEqual({
      type: 'EMAIL',
      value: expected,
    });
  });

  it.each([
    '',
    ' ',
    'ab',
    'a'.repeat(21),
    'rohit 45',
    'रोहित',
    '🏏🏏🏏',
    'rohit\n',
    '\trohit',
    'rohit\u0000',
    'rohit\u007F',
    '\uD800rohit',
    'rohit@',
    'rohit@example',
    'rohit@@example.com',
    'rohit @example.com',
    'rohit@example.com\n',
    '"rohit"@example.com',
    'रोहित@example.com',
    'rohit@bücher.de',
    'rohit@[127.0.0.1]',
    null,
    undefined,
    12345678,
    true,
    [],
    {},
  ].map(input => [input]))(
    'rejects invalid identifier %j',
    input => {
      expect(normalizeLoginIdentifier(input)).toBeNull();
    },
  );

  it('returns an immutable normalized identifier', () => {
    const result = normalizeLoginIdentifier('Rohit_45');

    expect(result).not.toBeNull();
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('does not remove email aliases', () => {
    expect(
      normalizeLoginIdentifier('rohit+auction@example.com'),
    ).not.toEqual(
      normalizeLoginIdentifier('rohit@example.com'),
    );
  });

  it('does not remove email dots', () => {
    expect(
      normalizeLoginIdentifier('rohit.name@example.com'),
    ).not.toEqual(
      normalizeLoginIdentifier('rohitname@example.com'),
    );
  });
});
