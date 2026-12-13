import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  PrismaService,
} from '../../prisma.service.js';

import {
  UsernameAvailabilityService,
} from './username-availability.service.js';

describe('UsernameAvailabilityService', () => {
  const findUnique = vi.fn();

  const prisma = {
    user: { findUnique },
  } as unknown as PrismaService;

  let service: UsernameAvailabilityService;

  beforeEach(() => {
    findUnique.mockReset();
    service = new UsernameAvailabilityService(prisma);
  });

  it.each([
    ['Rohit73245', 'rohit73245'],
    ['ABC', 'abc'],
    ['Player_01', 'player_01'],
    ['Team.Owner', 'team.owner'],
    ['Cricket-Fan', 'cricket-fan'],
    ['A'.repeat(20), 'a'.repeat(20)],
  ])(
    'normalizes %s before lookup',
    async (username, normalized) => {
      findUnique.mockResolvedValue(null);

      await expect(
        service.check(username),
      ).resolves.toEqual({ available: true });

      expect(findUnique).toHaveBeenCalledExactlyOnceWith({
        where: {
          usernameNormalized: normalized,
        },
        select: {
          id: true,
        },
      });
    },
  );

  it('returns false for an occupied username', async () => {
    findUnique.mockResolvedValue({
      id: 'internal-user-id',
    });

    await expect(
      service.check('ExistingUser'),
    ).resolves.toEqual({ available: false });
  });

  it('never returns internal account information', async () => {
    findUnique.mockResolvedValue({
      id: 'internal-id',
      email: 'private@example.com',
      passwordHash: 'private-hash',
    });

    const result = await service.check('ExistingUser');

    expect(Object.keys(result)).toEqual(['available']);
    expect(result.available).toBe(false);
    expect(Object.isFrozen(result)).toBe(true);
  });

  const invalid: unknown[] = [
    undefined,
    null,
    true,
    false,
    123,
    {},
    [],
    '',
    'a',
    'ab',
    'a'.repeat(21),
    ' abc',
    'abc ',
    'a bc',
    'abc\n',
    'abc\r',
    'abc\t',
    'abc\u0000',
    'abc\u200b',
    'abc\u2028',
    'abc\u2029',
    'user@example.com',
    'user/name',
    'user\\name',
    'user+name',
    'नाम',
    'éabc',
    'abc🏏',
  ];

  it.each(invalid.map(value => ({ value })))(
    'rejects invalid username: $value',
    async ({ value }) => {
      await expect(
        service.check(value),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(findUnique).not.toHaveBeenCalled();
    },
  );

  it('maps database failures to a safe 503', async () => {
    findUnique.mockRejectedValue(
      new Error('private database connection details'),
    );

    await expect(
      service.check('ValidUser'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    await expect(
      service.check('ValidUser'),
    ).rejects.toThrow(
      'Authentication temporarily unavailable. Please try again.',
    );
  });

  it('does not cache availability results', async () => {
    findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'new-account' });

    await expect(
      service.check('SameUser'),
    ).resolves.toEqual({ available: true });

    await expect(
      service.check('SameUser'),
    ).resolves.toEqual({ available: false });

    expect(findUnique).toHaveBeenCalledTimes(2);
  });
});
