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
  UsernameAvailabilityDto,
} from '../dto/username-availability.dto.js';

describe('Username availability request validation', () => {
  const pipe = new AuthBodyValidationPipe(
    'USERNAME_AVAILABILITY',
  );

  it.each([
    'abc',
    'ABC',
    'Player_01',
    'Team.Owner',
    'Cricket-Fan',
    'ValidUser',
    'sss',
    'sports_fan',
    'sachin123',
    'RohitSharma',
    'Suresh.Raina',
    'a'.repeat(20),
  ])('accepts valid username %s', async username => {
    const result = await pipe.transform({ username });

    expect(result).toBeInstanceOf(
      UsernameAvailabilityDto,
    );

    expect(result).toEqual({ username });
  });

  const invalid: unknown[] = [
    undefined,
    null,
    [],
    true,
    'ValidUser',
    {},
    { username: null },
    { username: undefined },
    { username: 123 },
    { username: true },
    { username: [] },
    { username: {} },
    { username: '' },
    { username: 'ab' },
    { username: 'a'.repeat(21) },
    { username: ' abc' },
    { username: 'abc ' },
    { username: 'a bc' },
    { username: 'abc\n' },
    { username: 'abc\r' },
    { username: 'abc\t' },
    { username: 'abc\u0000' },
    { username: 'abc\u200b' },
    { username: 'abc\u2028' },
    { username: 'abc\u2029' },
    { username: 'user@example.com' },
    { username: 'नाम' },
    { username: 'abc🏏' },
    { username: 'ValidUser', email: 'test@example.com' },
    { username: 'ValidUser', password: 'secret' },
    { username: 'ValidUser', available: true },
    { Username: 'ValidUser' },
    Object.create({ username: 'InheritedUser' }),
    Object.defineProperty({}, 'username', {
      get() {
        throw new Error('Getter must not execute');
      },
      enumerable: true,
    }),
    Object.defineProperty({}, 'username', {
      value: 'HiddenUser',
      enumerable: false,
    }),
    {
      username: 'ValidUser',
      [Symbol('extra')]: true,
    },
  ];

  it.each(invalid.map(value => ({ value })))(
    'rejects malformed request',
    async ({ value }) => {
      await expect(
        pipe.transform(value),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );

  it('accepts a safe null-prototype body', async () => {
    const body = Object.assign(
      Object.create(null),
      { username: 'ValidUser' },
    );

    await expect(
      pipe.transform(body),
    ).resolves.toEqual({
      username: 'ValidUser',
    });
  });
});
