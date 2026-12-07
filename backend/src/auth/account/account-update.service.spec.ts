import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  PrismaService,
} from '../../prisma.service.js';

import {
  OWN_ACCOUNT_SELECT,
} from './account-selection.policy.js';

import {
  AccountUpdateService,
} from './account-update.service.js';

const ID = 'abcdef12-1234-4234-8234-123456789012';

const ACCOUNT = {
  id: ID,
  fullName: 'Updated Name',
  username: 'SyntheticUser',
  usernameNormalized: 'syntheticuser',
  email: 'synthetic@example.com',
  passwordHash: 'SYNTHETIC_PRIVATE_HASH',
  emailVerifiedAt: null,
  createdAt: new Date('2026-12-01T10:00:00.000Z'),
  updatedAt: new Date('2026-12-06T10:00:00.000Z'),
};

function prismaError(code: string) {
  return new Prisma.PrismaClientKnownRequestError(
    'SYNTHETIC_PRIVATE_DATABASE_ERROR',
    {
      code,
      clientVersion: '7.10.1',
      meta: {
        privateDetail: 'SYNTHETIC_PRIVATE_DETAIL',
      },
    },
  );
}

describe('AccountUpdateService', () => {
  const update = vi.fn();

  let service: AccountUpdateService;

  beforeEach(() => {
    update.mockReset();
    update.mockResolvedValue(ACCOUNT);

    service = new AccountUpdateService({
      user: { update },
    } as unknown as PrismaService);
  });

  describe('Safe profile updates', () => {
    it('updates only the approved full-name field', async () => {
      await service.updateFullName(ID, '  Updated Name  ');

      expect(update).toHaveBeenCalledExactlyOnceWith({
        where: { id: ID },
        data: { fullName: 'Updated Name' },
        select: OWN_ACCOUNT_SELECT,
      });
    });

    it('returns only safe account information', async () => {
      expect(
        await service.updateFullName(ID, 'Updated Name'),
      ).toEqual({
        id: ID,
        fullName: ACCOUNT.fullName,
        username: ACCOUNT.username,
        email: ACCOUNT.email,
        emailVerified: false,
        createdAt: ACCOUNT.createdAt.toISOString(),
        updatedAt: ACCOUNT.updatedAt.toISOString(),
      });
    });

    it('never returns the password hash', async () => {
      const result = await service.updateFullName(
        ID,
        'Updated Name',
      );

      expect(result).not.toHaveProperty('passwordHash');
      expect(result).not.toHaveProperty('usernameNormalized');

      expect(JSON.stringify(result))
        .not.toContain(ACCOUNT.passwordHash);
    });

    it('returns an immutable response', async () => {
      const result = await service.updateFullName(
        ID,
        'Updated Name',
      );

      expect(Object.isFrozen(result)).toBe(true);
    });

    it('normalizes uppercase account IDs', async () => {
      await service.updateFullName(
        ID.toUpperCase(),
        'Updated Name',
      );

      expect(update.mock.calls[0][0].where.id)
        .toBe(ID);
    });

    it.each([
      ['  Updated Name  ', 'Updated Name'],
      ['  रोहित भोसले  ', 'रोहित भोसले'],
      ['José García', 'José García'],
      ['Name  With  Spaces', 'Name  With  Spaces'],
      ['AB', 'AB'],
      ['a'.repeat(100), 'a'.repeat(100)],
      ['Player 🏏', 'Player 🏏'],
    ])('normalizes valid full name %s', async (input, expected) => {
      await service.updateFullName(ID, input);

      expect(update.mock.calls[0][0].data)
        .toEqual({ fullName: expected });
    });

    it('preserves verified email status in the response', async () => {
      update.mockResolvedValue({
        ...ACCOUNT,
        emailVerifiedAt: new Date(),
      });

      const result = await service.updateFullName(
        ID,
        'Updated Name',
      );

      expect(result?.emailVerified).toBe(true);

      expect(update.mock.calls[0][0].data)
        .not.toHaveProperty('emailVerifiedAt');
    });

    it('does not accept a generic account update object', async () => {
      await expect(
        service.updateFullName(ID, {
          fullName: 'Updated Name',
          email: 'changed@example.com',
          passwordHash: 'UNTRUSTED_HASH',
          emailVerifiedAt: new Date(),
          role: 'ADMIN',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(update).not.toHaveBeenCalled();
    });
  });

  describe('Invalid account IDs', () => {
    it.each([
      undefined,
      null,
      123,
      true,
      {},
      [],
      '',
      'invalid-id',
      ` ${ID}`,
      `${ID} `,
      `${ID}\n`,
      '00000000-0000-0000-0000-000000000000',
      'abcdef12-1234-1234-8234-123456789012',
      'abcdef12-1234-4234-7234-123456789012',
      'zzzzzzzz-1234-4234-8234-123456789012',
    ])('rejects invalid account ID %j', async input => {
      await expect(
        service.updateFullName(input, 'Updated Name'),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(update).not.toHaveBeenCalled();
    });
  });

  describe('Invalid full names', () => {
    it.each([
      undefined,
      null,
      123,
      true,
      {},
      [],
      '',
      ' ',
      'A',
      'a'.repeat(101),
      'Name\nInvalid',
      'Name\tInvalid',
      'Name\0Invalid',
      '\uD800',
      '\uDC00',
    ])('rejects invalid full name %j', async input => {
      await expect(
        service.updateFullName(ID, input),
      ).rejects.toMatchObject({
        message: 'Invalid authentication request.',
      });

      expect(update).not.toHaveBeenCalled();
    });
  });

  describe('Missing accounts', () => {
    it('returns null for genuine Prisma P2025', async () => {
      update.mockRejectedValue(prismaError('P2025'));

      expect(
        await service.updateFullName(ID, 'Updated Name'),
      ).toBeNull();

      expect(update).toHaveBeenCalledTimes(1);
    });

    it('does not trust a plain object claiming P2025', async () => {
      update.mockRejectedValue({
        code: 'P2025',
        message: 'Synthetic error',
      });

      await expect(
        service.updateFullName(ID, 'Updated Name'),
      ).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });
  });

  describe('Database error protection', () => {
    it.each([
      'P1001',
      'P2000',
      'P2002',
      'P2003',
      'P2004',
      'P2024',
      'P2034',
    ])('sanitizes Prisma error %s', async code => {
      update.mockRejectedValue(prismaError(code));

      await expect(
        service.updateFullName(ID, 'Updated Name'),
      ).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );

      expect(update).toHaveBeenCalledTimes(1);
    });

    it('does not expose private database error details', async () => {
      update.mockRejectedValue(
        new Error('SYNTHETIC_PRIVATE_DATABASE_ERROR'),
      );

      let caught: unknown;

      try {
        await service.updateFullName(ID, 'Updated Name');
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(
        ServiceUnavailableException,
      );

      const error =
        caught as ServiceUnavailableException;

      expect(error.getStatus()).toBe(503);

      expect(error.message).toBe(
        'Authentication temporarily unavailable. Please try again.',
      );

      expect(JSON.stringify(error.getResponse()))
        .not.toContain('SYNTHETIC_PRIVATE_DATABASE_ERROR');

      expect(error.cause).toBeUndefined();
    });

    it('sanitizes unexpected response mapping failures', async () => {
      update.mockResolvedValue({
        ...ACCOUNT,
        updatedAt: new Date(NaN),
      });

      await expect(
        service.updateFullName(ID, 'Updated Name'),
      ).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('allows later operations after temporary failure', async () => {
      update
        .mockRejectedValueOnce(
          new Error('Synthetic temporary failure'),
        )
        .mockResolvedValueOnce(ACCOUNT);

      await expect(
        service.updateFullName(ID, 'Updated Name'),
      ).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );

      await expect(
        service.updateFullName(ID, 'Updated Name'),
      ).resolves.toMatchObject({
        id: ID,
        fullName: 'Updated Name',
      });
    });
  });
});
