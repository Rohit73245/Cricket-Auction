import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  PrismaService,
} from '../../prisma.service.js';

import type {
  RegisterDto,
} from '../dto/register.dto.js';

import type {
  PasswordHashService,
} from '../password/password-hash.service.js';

import {
  isSupportedPasswordHash,
} from '../password/password-hash.policy.js';

import {
  OWN_ACCOUNT_SELECT,
} from './account-selection.policy.js';

import {
  AccountCreationService,
} from './account-creation.service.js';

const ID = 'abcdef12-1234-4234-8234-123456789012';

const PASSWORD = ' SyntheticPassword45 ';

// Synthetic canonical-format hash for mocked unit tests.
// This is not an actual password-derived credential.
const HASH = [
  '',
  'argon2id',
  'v=19',
  'm=65536,t=3,p=1',
  Buffer.alloc(16, 1)
    .toString('base64')
    .replace(/=+$/, ''),
  Buffer.alloc(32, 2)
    .toString('base64')
    .replace(/=+$/, ''),
].join('$');

const INPUT: RegisterDto = {
  fullName: '  Synthetic Account  ',
  username: 'SyntheticUser',
  email: ' USER@Example.com ',
  password: PASSWORD,
  confirmPassword: PASSWORD,
};

const ACCOUNT = {
  id: ID,
  fullName: 'Synthetic Account',
  username: 'SyntheticUser',
  usernameNormalized: 'syntheticuser',
  email: 'user@example.com',
  passwordHash: HASH,
  emailVerifiedAt: null,
  createdAt: new Date('2026-12-01T10:00:00.000Z'),
  updatedAt: new Date('2026-12-01T10:00:00.000Z'),
};

function prismaError(
  code: string,
  meta?: Record<string, unknown>,
) {
  return new Prisma.PrismaClientKnownRequestError(
    'SYNTHETIC_PRIVATE_DATABASE_ERROR',
    {
      code,
      clientVersion: '7.10.1',
      meta,
    },
  );
}

describe('AccountCreationService', () => {
  const create = vi.fn();
  const hashPassword = vi.fn();

  let service: AccountCreationService;

  beforeEach(() => {
    create.mockReset();
    hashPassword.mockReset();

    create.mockResolvedValue(ACCOUNT);
    hashPassword.mockResolvedValue(HASH);

    service = new AccountCreationService(
      {
        user: { create },
      } as unknown as PrismaService,
      {
        hashPassword,
      } as unknown as PasswordHashService,
    );
  });

  describe('Successful account creation', () => {
    it('uses a supported synthetic hash format', () => {
      expect(isSupportedPasswordHash(HASH)).toBe(true);
    });

    it('normalizes and stores only approved fields', async () => {
      await service.createPasswordAccount(INPUT);

      expect(create).toHaveBeenCalledExactlyOnceWith({
        data: {
          fullName: 'Synthetic Account',
          username: 'SyntheticUser',
          usernameNormalized: 'syntheticuser',
          email: 'user@example.com',
          passwordHash: HASH,
          emailVerifiedAt: null,
        },
        select: OWN_ACCOUNT_SELECT,
      });
    });

    it('preserves the exact password during hashing', async () => {
      await service.createPasswordAccount(INPUT);

      expect(hashPassword)
        .toHaveBeenCalledExactlyOnceWith(PASSWORD);
    });

    it('returns only the safe own-account response', async () => {
      expect(
        await service.createPasswordAccount(INPUT),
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

    it('does not expose the password or password hash', async () => {
      const result =
        await service.createPasswordAccount(INPUT);

      const serialized = JSON.stringify(result);

      expect(serialized).not.toContain(PASSWORD);
      expect(serialized).not.toContain(HASH);
      expect(result).not.toHaveProperty('passwordHash');
      expect(result).not.toHaveProperty('confirmPassword');
      expect(result).not.toHaveProperty('usernameNormalized');
    });

    it('never passes plaintext credentials to Prisma', async () => {
      await service.createPasswordAccount(INPUT);

      const args = create.mock.calls[0][0];

      expect(args.data).not.toHaveProperty('password');
      expect(args.data).not.toHaveProperty('confirmPassword');

      expect(JSON.stringify(args))
        .not.toContain(PASSWORD);
    });

    it('ignores unexpected internal input properties', async () => {
      const input = {
        ...INPUT,
        id: 'UNTRUSTED_ID',
        usernameNormalized: 'wrong',
        passwordHash: 'UNTRUSTED_HASH',
        emailVerifiedAt: new Date(),
        role: 'ADMIN',
        isAdmin: true,
        sessions: { create: {} },
        identities: { create: {} },
        authTokens: { create: {} },
      };

      await service.createPasswordAccount(input);

      const data = create.mock.calls[0][0].data;

      expect(Object.keys(data).sort()).toEqual([
        'email',
        'emailVerifiedAt',
        'fullName',
        'passwordHash',
        'username',
        'usernameNormalized',
      ]);

      expect(data.passwordHash).toBe(HASH);
      expect(data.emailVerifiedAt).toBeNull();
      expect(data.usernameNormalized).toBe('syntheticuser');
    });

    it('does not mutate registration input', async () => {
      const input = Object.freeze({ ...INPUT });

      await service.createPasswordAccount(input);

      expect(input).toEqual(INPUT);
    });

    it('finishes hashing before database creation', async () => {
      let finish!: (value: string) => void;

      hashPassword.mockImplementation(
        () => new Promise<string>(resolve => {
          finish = resolve;
        }),
      );

      const pending =
        service.createPasswordAccount(INPUT);

      expect(create).not.toHaveBeenCalled();

      finish(HASH);

      await pending;

      expect(create).toHaveBeenCalledTimes(1);
    });

    it('snapshots input before awaiting password hashing', async () => {
      let finish!: (value: string) => void;

      hashPassword.mockImplementation(
        () => new Promise<string>(resolve => {
          finish = resolve;
        }),
      );

      const input = { ...INPUT };

      const pending =
        service.createPasswordAccount(input);

      input.username = 'ChangedUsername';
      input.email = 'changed@example.com';
      input.password = 'ChangedPassword';

      finish(HASH);

      await pending;

      expect(create.mock.calls[0][0].data.username)
        .toBe('SyntheticUser');

      expect(create.mock.calls[0][0].data.email)
        .toBe('user@example.com');

      expect(hashPassword)
        .toHaveBeenCalledExactlyOnceWith(PASSWORD);
    });

    it('supports Unicode names and exact Unicode passwords', async () => {
      const password = ' सुरक्षित🔐Password ';

      await service.createPasswordAccount({
        ...INPUT,
        fullName: '  रोहित भोसले  ',
        password,
        confirmPassword: password,
      });

      expect(hashPassword)
        .toHaveBeenCalledExactlyOnceWith(password);

      expect(create.mock.calls[0][0].data.fullName)
        .toBe('रोहित भोसले');
    });
  });

  describe('Invalid registration inputs', () => {
    it.each([
      undefined,
      null,
      true,
      123,
      '',
      [],
      {},
    ])('rejects invalid registration object %j', async input => {
      await expect(
        service.createPasswordAccount(
          input as RegisterDto,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(hashPassword).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    });

    it.each([
      ['fullName', ''],
      ['fullName', 'A'],
      ['fullName', 'a'.repeat(101)],
      ['fullName', 'Name\nInvalid'],
      ['fullName', null],
      ['username', 'ab'],
      ['username', 'a'.repeat(21)],
      ['username', ' user '],
      ['username', 'user@name'],
      ['username', 'नाम'],
      ['username', null],
      ['email', 'invalid'],
      ['email', 'user@example'],
      ['email', 'user@example.com\n'],
      ['email', null],
      ['password', 'short'],
      ['password', 'a'.repeat(129)],
      ['password', ' '.repeat(8)],
      ['password', 'Password\n45'],
      ['password', null],
      ['confirmPassword', 'DifferentPassword'],
      ['confirmPassword', PASSWORD.trim()],
      ['confirmPassword', null],
    ])('rejects invalid field %s', async (field, value) => {
      const input = {
        ...INPUT,
        [field as string]: value,
      } as RegisterDto;

      await expect(
        service.createPasswordAccount(input),
      ).rejects.toMatchObject({
        message: 'Invalid authentication request.',
      });

      expect(hashPassword).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    });
  });

  describe('Password hashing failure protection', () => {
    it('sanitizes unexpected hashing errors', async () => {
      hashPassword.mockRejectedValue(
        new Error('SYNTHETIC_PRIVATE_HASHING_ERROR'),
      );

      await expect(
        service.createPasswordAccount(INPUT),
      ).rejects.toMatchObject({
        message:
          'Authentication temporarily unavailable. Please try again.',
      });

      expect(create).not.toHaveBeenCalled();
    });

    it('preserves service-unavailable behavior', async () => {
      hashPassword.mockRejectedValue(
        new ServiceUnavailableException('Private detail'),
      );

      await expect(
        service.createPasswordAccount(INPUT),
      ).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );

      expect(create).not.toHaveBeenCalled();
    });

    it.each([
      null,
      undefined,
      '',
      'plaintext',
      '$argon2id$invalid',
    ])('rejects unsupported hash output %j', async value => {
      hashPassword.mockResolvedValue(value);

      await expect(
        service.createPasswordAccount(INPUT),
      ).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );

      expect(create).not.toHaveBeenCalled();
    });
  });

  describe('Duplicate account handling', () => {
    it.each([
      { target: ['usernameNormalized'] },
      { target: ['email'] },
      { target: 'User_usernameNormalized_key' },
      { target: 'User_email_key' },
      undefined,
    ])('sanitizes Prisma P2002 conflict %j', async meta => {
      create.mockRejectedValue(
        prismaError('P2002', meta),
      );

      let caught: unknown;

      try {
        await service.createPasswordAccount(INPUT);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(ConflictException);

      const error = caught as ConflictException;

      expect(error.getStatus()).toBe(409);

      expect(error.message).toBe(
        'Unable to create account with the supplied details.',
      );

      expect(JSON.stringify(error.getResponse()))
        .not.toContain('SYNTHETIC_PRIVATE_DATABASE_ERROR');

      expect(error.cause).toBeUndefined();
      expect(create).toHaveBeenCalledTimes(1);
    });

    it('handles a simulated concurrent duplicate conflict', async () => {
      create
        .mockResolvedValueOnce(ACCOUNT)
        .mockRejectedValueOnce(
          prismaError('P2002', {
            target: ['usernameNormalized'],
          }),
        );

      const results = await Promise.allSettled([
        service.createPasswordAccount(INPUT),
        service.createPasswordAccount({
          ...INPUT,
          username: 'SYNTHETICUSER',
        }),
      ]);

      expect(results.filter(
        result => result.status === 'fulfilled',
      )).toHaveLength(1);

      const rejected = results.find(
        result => result.status === 'rejected',
      );

      expect(rejected?.reason)
        .toBeInstanceOf(ConflictException);

      expect(create).toHaveBeenCalledTimes(2);

      for (const [args] of create.mock.calls) {
        expect(args.data.usernameNormalized)
          .toBe('syntheticuser');
      }
    });
  });

  describe('Database failure protection', () => {
    it.each([
      'P1001',
      'P2000',
      'P2003',
      'P2004',
      'P2024',
      'P2025',
      'P2034',
    ])('sanitizes non-duplicate Prisma error %s', async code => {
      create.mockRejectedValue(prismaError(code));

      await expect(
        service.createPasswordAccount(INPUT),
      ).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );

      expect(create).toHaveBeenCalledTimes(1);
    });

    it('does not trust a plain object claiming P2002', async () => {
      create.mockRejectedValue({
        code: 'P2002',
        message: 'SYNTHETIC_PRIVATE_ERROR',
      });

      await expect(
        service.createPasswordAccount(INPUT),
      ).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('does not expose unexpected database errors', async () => {
      create.mockRejectedValue(
        new Error('SYNTHETIC_PRIVATE_DATABASE_ERROR'),
      );

      let caught: unknown;

      try {
        await service.createPasswordAccount(INPUT);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(
        ServiceUnavailableException,
      );

      const error =
        caught as ServiceUnavailableException;

      expect(error.getStatus()).toBe(503);

      expect(JSON.stringify(error.getResponse()))
        .not.toContain('SYNTHETIC_PRIVATE_DATABASE_ERROR');

      expect(error.cause).toBeUndefined();
    });

    it('sanitizes unexpected response mapping failures', async () => {
      create.mockResolvedValue({
        ...ACCOUNT,
        createdAt: new Date(NaN),
      });

      await expect(
        service.createPasswordAccount(INPUT),
      ).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('allows later operations after a database failure', async () => {
      create
        .mockRejectedValueOnce(
          new Error('Synthetic temporary failure'),
        )
        .mockResolvedValueOnce(ACCOUNT);

      await expect(
        service.createPasswordAccount(INPUT),
      ).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );

      await expect(
        service.createPasswordAccount(INPUT),
      ).resolves.toMatchObject({
        id: ID,
        emailVerified: false,
      });
    });
  });
});
