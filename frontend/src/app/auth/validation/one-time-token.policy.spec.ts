import { describe, expect, it } from 'vitest';

import {
  isCanonicalOneTimeToken,
  parseOneTimeTokenFragment,
} from './one-time-token.policy';

const TOKEN = 'A'.repeat(43);

describe('isCanonicalOneTimeToken', () => {
  it('accepts a canonical token', () => {
    expect(isCanonicalOneTimeToken(TOKEN)).toBe(true);
  });

  it.each(
    [...'AEIMQUYcgkosw048'],
  )('accepts canonical final character %s', last => {
    expect(
      isCanonicalOneTimeToken('A'.repeat(42) + last),
    ).toBe(true);
  });

  it.each(
    [...'BCDFGHJKLNOPRSTVWXZabdefhijlmnpqrtuvxyz1235679_-'],
  )('rejects noncanonical final character %s', last => {
    expect(
      isCanonicalOneTimeToken('A'.repeat(42) + last),
    ).toBe(false);
  });

  it.each([
    null,
    undefined,
    true,
    false,
    123,
    {},
    [],
    '',
    'A'.repeat(42),
    'A'.repeat(44),
    TOKEN + '=',
    TOKEN + '\n',
    TOKEN + '\r',
    ' ' + TOKEN,
    TOKEN + ' ',
    '+' + TOKEN.slice(1),
    '/' + TOKEN.slice(1),
    '%' + TOKEN.slice(1),
    'é' + TOKEN.slice(1),
  ])('rejects malformed token %#', value => {
    expect(isCanonicalOneTimeToken(value)).toBe(false);
  });

  it('accepts URL-safe alphabet characters', () => {
    expect(
      isCanonicalOneTimeToken('-_' + TOKEN.slice(2)),
    ).toBe(true);
  });
});

describe('parseOneTimeTokenFragment', () => {
  it('extracts the canonical token', () => {
    expect(
      parseOneTimeTokenFragment('#token=' + TOKEN),
    ).toBe(TOKEN);
  });

  it.each([
    null,
    undefined,
    {},
    [],
    123,
    '',
    '#',
    '#token=',
    TOKEN,
    'token=' + TOKEN,
    '?token=' + TOKEN,
    '#Token=' + TOKEN,
    '#TOKEN=' + TOKEN,
    '#token=' + TOKEN + '&token=' + TOKEN,
    '#token=' + TOKEN + '&extra=1',
    '#extra=1&token=' + TOKEN,
    '#token=' + TOKEN + '#',
    '#token=' + TOKEN + '\n',
    '#token=' + TOKEN + ' ',
    '#%74oken=' + TOKEN,
    '#token=%41' + TOKEN.slice(1),
    '#token=' + 'A'.repeat(42) + 'B',
  ])('rejects malformed fragment %#', value => {
    expect(
      parseOneTimeTokenFragment(value),
    ).toBeNull();
  });
});
