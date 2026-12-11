import 'reflect-metadata';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import type { PrismaService } from '../../prisma.service.js';

import {
  GoogleIdentityResolutionService,
} from './google-identity-resolution.service.js';

const SUBJECT = 'google-subject-123456789';
const EMAIL = 'player@example.com';

const USER_ID = '12345678-1234-4234-8234-123456789abc';
const OTHER_ID = '87654321-4321-4321-8321-abcdef123456';

describe('GoogleIdentityResolutionService', () => {
  const findIdentity = vi.fn();
  const findAccount = vi.fn();

  const prisma = {
    authIdentity: {
      findUnique: findIdentity,
    },
    user: {
      findUnique: findAccount,
    },
  };

  let service: GoogleIdentityResolutionService;

  beforeEach(() => {
    vi.resetAllMocks();

    findIdentity.mockResolvedValue(null);
    findAccount.mockResolvedValue(null);

    service = new GoogleIdentityResolutionService(
      prisma as unknown as PrismaService,
    );
  });

  describe('existing Google identity', () => {
    it('resolves the account using the Google subject', async () => {
      findIdentity.mockResolvedValue({ userId: USER_ID });

      await expect(
        service.resolve(SUBJECT, EMAIL),
      ).resolves.toEqual({
        status: 'EXISTING_IDENTITY',
        userId: USER_ID,
      });
    });

    it('uses the exact composite provider and subject key', async () => {
      findIdentity.mockResolvedValue({ userId: USER_ID });

      await service.resolve(SUBJECT, EMAIL);

      expect(findIdentity).toHaveBeenCalledExactlyOnceWith({
        where: {
          provider_providerUserId: {
            provider: 'GOOGLE',
            providerUserId: SUBJECT,
          },
        },
        select: {
          userId: true,
        },
      });
    });

    it('does not look up email for an existing identity', async () => {
      findIdentity.mockResolvedValue({ userId: USER_ID });

      await service.resolve(SUBJECT, EMAIL);

      expect(findAccount).not.toHaveBeenCalled();
    });

    it('preserves identity when Google email changes', async () => {
      findIdentity.mockResolvedValue({ userId: USER_ID });

      await expect(
        service.resolve(SUBJECT, 'changed@example.com'),
      ).resolves.toEqual({
        status: 'EXISTING_IDENTITY',
        userId: USER_ID,
      });

      expect(findAccount).not.toHaveBeenCalled();
    });

    it('does not switch identity to another email owner', async () => {
      findIdentity.mockResolvedValue({ userId: USER_ID });
      findAccount.mockResolvedValue({ id: OTHER_ID });

      const result = await service.resolve(SUBJECT, EMAIL);

      expect(result).toEqual({
        status: 'EXISTING_IDENTITY',
        userId: USER_ID,
      });

      expect(findAccount).not.toHaveBeenCalled();
    });

    it('normalizes the linked UUID', async () => {
      findIdentity.mockResolvedValue({
        userId: USER_ID.toUpperCase(),
      });

      await expect(
        service.resolve(SUBJECT, EMAIL),
      ).resolves.toEqual({
        status: 'EXISTING_IDENTITY',
        userId: USER_ID,
      });
    });

    it('returns a frozen minimal result', async () => {
      findIdentity.mockResolvedValue({
        userId: USER_ID,
        passwordHash: 'private-hash',
        providerUserId: SUBJECT,
        email: EMAIL,
      });

      const result = await service.resolve(SUBJECT, EMAIL);

      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.keys(result).sort()).toEqual([
        'status',
        'userId',
      ]);
    });
  });

  describe('new Google identity', () => {
    it('requires registration when no matching account exists', async () => {
      await expect(
        service.resolve(SUBJECT, EMAIL),
      ).resolves.toEqual({
        status: 'REGISTRATION_REQUIRED',
      });
    });

    it('normalizes email before checking for conflicts', async () => {
      await service.resolve(SUBJECT, ' PLAYER@EXAMPLE.COM ');

      expect(findAccount).toHaveBeenCalledExactlyOnceWith({
        where: { email: EMAIL },
        select: { id: true },
      });
    });

    it('blocks automatic linking to an existing email', async () => {
      findAccount.mockResolvedValue({ id: USER_ID });

      await expect(
        service.resolve(SUBJECT, EMAIL),
      ).resolves.toEqual({
        status: 'EMAIL_CONFLICT',
      });
    });

    it('does not expose the conflicting account identifier', async () => {
      findAccount.mockResolvedValue({
        id: USER_ID,
        email: EMAIL,
        passwordHash: 'private-hash',
      });

      const result = await service.resolve(SUBJECT, EMAIL);

      expect(Object.keys(result)).toEqual(['status']);
      expect(JSON.stringify(result)).not.toContain(USER_ID);
      expect(Object.isFrozen(result)).toBe(true);
    });

    it('returns a frozen registration outcome', async () => {
      const result = await service.resolve(SUBJECT, EMAIL);

      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.keys(result)).toEqual(['status']);
    });

    it('checks identity before checking email', async () => {
      await service.resolve(SUBJECT, EMAIL);

      expect(
        findIdentity.mock.invocationCallOrder[0],
      ).toBeLessThan(
        findAccount.mock.invocationCallOrder[0],
      );
    });

    it('does not cache previous resolution results', async () => {
      await expect(
        service.resolve(SUBJECT, EMAIL),
      ).resolves.toEqual({
        status: 'REGISTRATION_REQUIRED',
      });

      findIdentity.mockResolvedValue({ userId: USER_ID });

      await expect(
        service.resolve(SUBJECT, EMAIL),
      ).resolves.toEqual({
        status: 'EXISTING_IDENTITY',
        userId: USER_ID,
      });

      expect(findIdentity).toHaveBeenCalledTimes(2);
      expect(findAccount).toHaveBeenCalledTimes(1);
    });

    it('keeps the Google subject case-sensitive', async () => {
      await service.resolve('Google-Subject', EMAIL);

      expect(findIdentity).toHaveBeenCalledWith({
        where: {
          provider_providerUserId: {
            provider: 'GOOGLE',
            providerUserId: 'Google-Subject',
          },
        },
        select: { userId: true },
      });
    });
  });

  describe('invalid input', () => {
    it.each([
      null,
      undefined,
      123,
      {},
      [],
      '',
      ' ',
      ' subject',
      'subject ',
      'subject\n',
      'subject\t',
      'subject\u0000',
      'subject\u00e9',
      'a'.repeat(256),
    ])('rejects invalid subject %# before database access', async (subject) => {
      await expect(
        service.resolve(subject, EMAIL),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(findIdentity).not.toHaveBeenCalled();
      expect(findAccount).not.toHaveBeenCalled();
    });

    it.each([
      null,
      undefined,
      123,
      {},
      [],
      '',
      'not-an-email',
      'player@',
      '@example.com',
      'player@example.com\n',
      'player\u0000@example.com',
    ])('rejects invalid email %# before database access', async (email) => {
      await expect(
        service.resolve(SUBJECT, email),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(findIdentity).not.toHaveBeenCalled();
      expect(findAccount).not.toHaveBeenCalled();
    });

    it('accepts a subject at the maximum supported length', async () => {
      await expect(
        service.resolve('a'.repeat(255), EMAIL),
      ).resolves.toEqual({
        status: 'REGISTRATION_REQUIRED',
      });
    });
  });

  describe('database failure handling', () => {
    it('sanitizes identity lookup errors', async () => {
      findIdentity.mockRejectedValue(
        new Error('private database connection diagnostic'),
      );

      await expect(
        service.resolve(SUBJECT, EMAIL),
      ).rejects.toThrow(
        'Authentication temporarily unavailable. Please try again.',
      );

      expect(findAccount).not.toHaveBeenCalled();
    });

    it('sanitizes email lookup errors', async () => {
      findAccount.mockRejectedValue(
        new Error('private account diagnostic'),
      );

      await expect(
        service.resolve(SUBJECT, EMAIL),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it.each([
      {},
      { userId: null },
      { userId: '' },
      { userId: 123 },
      { userId: 'invalid-uuid' },
      undefined,
    ])('rejects malformed identity result %#', async (identity) => {
      findIdentity.mockResolvedValue(identity);

      await expect(
        service.resolve(SUBJECT, EMAIL),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(findAccount).not.toHaveBeenCalled();
    });

    it.each([
      {},
      { id: null },
      { id: '' },
      { id: 123 },
      { id: 'invalid-uuid' },
      undefined,
    ])('rejects malformed account result %#', async (account) => {
      findAccount.mockResolvedValue(account);

      await expect(
        service.resolve(SUBJECT, EMAIL),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('does not retry failed identity lookups', async () => {
      findIdentity.mockRejectedValue(new Error('failure'));

      await expect(
        service.resolve(SUBJECT, EMAIL),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(findIdentity).toHaveBeenCalledTimes(1);
    });

    it('recovers on a subsequent independent request', async () => {
      findIdentity.mockRejectedValueOnce(new Error('failure'));

      await expect(
        service.resolve(SUBJECT, EMAIL),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      await expect(
        service.resolve(SUBJECT, EMAIL),
      ).resolves.toEqual({
        status: 'REGISTRATION_REQUIRED',
      });
    });
  });

  describe('concurrent requests', () => {
    it('resolves concurrent requests independently', async () => {
      findIdentity.mockResolvedValue({ userId: USER_ID });

      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          service.resolve(SUBJECT, EMAIL),
        ),
      );

      expect(results).toEqual(
        Array.from({ length: 10 }, () => ({
          status: 'EXISTING_IDENTITY',
          userId: USER_ID,
        })),
      );

      expect(findIdentity).toHaveBeenCalledTimes(10);
      expect(findAccount).not.toHaveBeenCalled();
    });

    it('does not mix different Google subjects', async () => {
      findIdentity
        .mockResolvedValueOnce({ userId: USER_ID })
        .mockResolvedValueOnce({ userId: OTHER_ID });

      const results = await Promise.all([
        service.resolve('subject-one', EMAIL),
        service.resolve('subject-two', EMAIL),
      ]);

      expect(results).toEqual([
        {
          status: 'EXISTING_IDENTITY',
          userId: USER_ID,
        },
        {
          status: 'EXISTING_IDENTITY',
          userId: OTHER_ID,
        },
      ]);
    });

    it('keeps failed and successful requests independent', async () => {
      findIdentity
        .mockRejectedValueOnce(new Error('failure'))
        .mockResolvedValueOnce({ userId: USER_ID });

      const results = await Promise.allSettled([
        service.resolve('subject-one', EMAIL),
        service.resolve('subject-two', EMAIL),
      ]);

      expect(results[0].status).toBe('rejected');

      expect(results[1]).toEqual({
        status: 'fulfilled',
        value: {
          status: 'EXISTING_IDENTITY',
          userId: USER_ID,
        },
      });
    });
  });
});
