import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ServiceUnavailableException,
} from '@nestjs/common';

import type {
  PrismaService,
} from '../../prisma.service.js';

import {
  AccountLookupService,
} from './account-lookup.service.js';

import {
  AUTHENTICATION_ACCOUNT_SELECT,
  OWN_ACCOUNT_SELECT,
  PARTICIPANT_IDENTITY_SELECT,
} from './account-selection.policy.js';

const ID = 'abcdef12-1234-4234-8234-123456789012';

const ACCOUNT = {
  id: ID,
  fullName: 'Synthetic Account',
  username: 'SyntheticUser',
  usernameNormalized: 'syntheticuser',
  email: 'synthetic@example.com',
  passwordHash: 'SYNTHETIC_INTERNAL_HASH',
  emailVerifiedAt: null,
  createdAt: new Date('2026-12-01T10:00:00.000Z'),
  updatedAt: new Date('2026-12-02T10:00:00.000Z'),
};

describe('AccountLookupService', () => {
  const findUnique = vi.fn();

  let service: AccountLookupService;

  beforeEach(() => {
    findUnique.mockReset();

    service = new AccountLookupService({
      user: { findUnique },
    } as unknown as PrismaService);
  });

  describe('Authentication lookup', () => {
    it.each([
      ['SyntheticUser', 'syntheticuser'],
      ['SYNTHETICUSER', 'syntheticuser'],
      [' syntheticuser ', 'syntheticuser'],
      ['User_45', 'user_45'],
      ['User.Name', 'user.name'],
      ['User-Name', 'user-name'],
    ])('normalizes username %s', async (input, expected) => {
      findUnique.mockResolvedValue(null);

      expect(
        await service.findForAuthentication(input),
      ).toBeNull();

      expect(findUnique).toHaveBeenCalledExactlyOnceWith({
        where: { usernameNormalized: expected },
        select: AUTHENTICATION_ACCOUNT_SELECT,
      });
    });

    it.each([
      ['User@Example.com', 'user@example.com'],
      [' USER@EXAMPLE.COM ', 'user@example.com'],
      ['user+tag@example.com', 'user+tag@example.com'],
      ['user.name@example.com', 'user.name@example.com'],
    ])('normalizes email %s', async (input, expected) => {
      findUnique.mockResolvedValue(null);

      await service.findForAuthentication(input);

      expect(findUnique).toHaveBeenCalledExactlyOnceWith({
        where: { email: expected },
        select: AUTHENTICATION_ACCOUNT_SELECT,
      });
    });

    it.each([
      undefined,
      null,
      123,
      true,
      {},
      [],
      '',
      ' ',
      'ab',
      'a'.repeat(21),
      'invalid username',
      'user@',
      '@example.com',
      'user@example',
      'user\nname',
      'user\0name',
      'user@example.com\n',
      'नाम',
      '\uD800',
    ])('does not query invalid identifier %j', async input => {
      expect(
        await service.findForAuthentication(input),
      ).toBeNull();

      expect(findUnique).not.toHaveBeenCalled();
    });

    it('returns the selected internal authentication record', async () => {
      const record = {
        id: ID,
        passwordHash: ACCOUNT.passwordHash,
        emailVerifiedAt: null,
      };

      findUnique.mockResolvedValue(record);

      expect(
        await service.findForAuthentication('SyntheticUser'),
      ).toEqual(record);
    });

    it('supports accounts without local passwords', async () => {
      const record = {
        id: ID,
        passwordHash: null,
        emailVerifiedAt: new Date(),
      };

      findUnique.mockResolvedValue(record);

      expect(
        await service.findForAuthentication(ACCOUNT.email),
      ).toEqual(record);
    });

    it('returns null for an unknown account', async () => {
      findUnique.mockResolvedValue(null);

      expect(
        await service.findForAuthentication('UnknownUser'),
      ).toBeNull();
    });
  });

  describe('Own-account lookup', () => {
    it('queries only approved own-account fields', async () => {
      findUnique.mockResolvedValue(ACCOUNT);

      const result =
        await service.findOwnAccountById(ID);

      expect(findUnique).toHaveBeenCalledExactlyOnceWith({
        where: { id: ID },
        select: OWN_ACCOUNT_SELECT,
      });

      expect(result).toEqual({
        id: ID,
        fullName: ACCOUNT.fullName,
        username: ACCOUNT.username,
        email: ACCOUNT.email,
        emailVerified: false,
        createdAt: ACCOUNT.createdAt.toISOString(),
        updatedAt: ACCOUNT.updatedAt.toISOString(),
      });
    });

    it('never returns a password hash', async () => {
      findUnique.mockResolvedValue(ACCOUNT);

      const result =
        await service.findOwnAccountById(ID);

      expect(result).not.toHaveProperty('passwordHash');

      expect(JSON.stringify(result))
        .not.toContain(ACCOUNT.passwordHash);
    });

    it('normalizes uppercase UUIDs', async () => {
      findUnique.mockResolvedValue(null);

      await service.findOwnAccountById(ID.toUpperCase());

      expect(findUnique).toHaveBeenCalledExactlyOnceWith({
        where: { id: ID },
        select: OWN_ACCOUNT_SELECT,
      });
    });

    it('returns null when the account does not exist', async () => {
      findUnique.mockResolvedValue(null);

      expect(
        await service.findOwnAccountById(ID),
      ).toBeNull();
    });
  });

  describe('Participant identity lookup', () => {
    it('returns only minimal participant identity', async () => {
      findUnique.mockResolvedValue(ACCOUNT);

      expect(
        await service.findParticipantIdentityById(ID),
      ).toEqual({
        id: ID,
        username: ACCOUNT.username,
      });

      expect(findUnique).toHaveBeenCalledExactlyOnceWith({
        where: { id: ID },
        select: PARTICIPANT_IDENTITY_SELECT,
      });
    });

    it('does not expose private account information', async () => {
      findUnique.mockResolvedValue(ACCOUNT);

      const result = JSON.stringify(
        await service.findParticipantIdentityById(ID),
      );

      expect(result).not.toContain(ACCOUNT.email);
      expect(result).not.toContain(ACCOUNT.fullName);
      expect(result).not.toContain(ACCOUNT.passwordHash);
    });

    it('normalizes uppercase UUIDs', async () => {
      findUnique.mockResolvedValue(null);

      await service.findParticipantIdentityById(
        ID.toUpperCase(),
      );

      expect(findUnique).toHaveBeenCalledExactlyOnceWith({
        where: { id: ID },
        select: PARTICIPANT_IDENTITY_SELECT,
      });
    });

    it('returns null for an unknown participant', async () => {
      findUnique.mockResolvedValue(null);

      expect(
        await service.findParticipantIdentityById(ID),
      ).toBeNull();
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
    ])('rejects invalid ID %j without querying', async input => {
      expect(
        await service.findOwnAccountById(input),
      ).toBeNull();

      expect(
        await service.findParticipantIdentityById(input),
      ).toBeNull();

      expect(findUnique).not.toHaveBeenCalled();
    });
  });

  describe('Database failure protection', () => {
    it.each([
      'findForAuthentication',
      'findOwnAccountById',
      'findParticipantIdentityById',
    ] as const)('sanitizes errors from %s', async method => {
      const sensitive =
        'SYNTHETIC_DATABASE_ERROR_WITH_PRIVATE_DATA';

      findUnique.mockRejectedValue(
        new Error(sensitive),
      );

      const input =
        method === 'findForAuthentication'
          ? ACCOUNT.email
          : ID;

      let caught: unknown;

      try {
        await service[method](input);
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
        .not.toContain(sensitive);

      expect(error.cause).toBeUndefined();
    });

    it('does not treat database failure as account absence', async () => {
      findUnique.mockRejectedValue(
        new Error('Synthetic connection failure'),
      );

      await expect(
        service.findForAuthentication(ACCOUNT.email),
      ).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('sanitizes unexpected response mapping failures', async () => {
      findUnique.mockResolvedValue({
        ...ACCOUNT,
        createdAt: new Date(NaN),
      });

      await expect(
        service.findOwnAccountById(ID),
      ).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });
  });
});
