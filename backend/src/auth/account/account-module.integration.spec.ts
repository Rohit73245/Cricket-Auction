import 'reflect-metadata';

import { Injectable, Module } from '@nestjs/common';

import {
  Test,
  type TestingModule,
} from '@nestjs/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { randomBytes } from 'node:crypto';

import { PrismaService } from '../../prisma.service.js';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import {
  parseAuthConfig,
} from '../../config/auth.config.js';

import { AuthModule } from '../auth.module.js';

import {
  PasswordHashService,
} from '../password/password-hash.service.js';

import {
  isSupportedPasswordHash,
} from '../password/password-hash.policy.js';

import { AccountModule } from './account.module.js';

import {
  AccountLookupService,
} from './account-lookup.service.js';

import {
  AccountCreationService,
} from './account-creation.service.js';

import {
  AccountUpdateService,
} from './account-update.service.js';

import {
  AUTHENTICATION_ACCOUNT_SELECT,
  OWN_ACCOUNT_SELECT,
  PARTICIPANT_IDENTITY_SELECT,
} from './account-selection.policy.js';

const config = parseAuthConfig({
  NODE_ENV: 'test',
  FRONTEND_URL: 'http://localhost:4200',
  AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
  AUTH_COOKIE_SECURE: 'false',
});

const id = '12345678-1234-4234-8234-123456789abc';

const password = ' SyntheticAccountPassword123! ';

const account = {
  id,
  fullName: 'Synthetic Account',
  username: 'SyntheticUser',
  email: 'synthetic@example.com',
  emailVerifiedAt: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};

@Injectable()
class AccountConsumer {
  constructor(
    readonly lookup: AccountLookupService,
    readonly creation: AccountCreationService,
    readonly update: AccountUpdateService,
    readonly passwords: PasswordHashService,
  ) {}
}

@Module({
  imports: [
    AccountModule,
    AuthModule,
  ],
  providers: [AccountConsumer],
})
class ConsumerModule {}

describe('Account module integration', () => {
  let module: TestingModule | undefined;

  const prisma = {
    user: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
  };

  beforeEach(async () => {
    vi.resetAllMocks();

    module = await Test.createTestingModule({
      imports: [ConsumerModule],
    })
      .overrideProvider(AUTH_CONFIG)
      .useValue(config)
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();

    await module.init();
  });

  afterEach(async () => {
    try {
      await module?.close();
    } finally {
      module = undefined;
      vi.restoreAllMocks();
    }
  });

  function context(): TestingModule {
    if (!module) {
      throw new Error('Missing testing module');
    }

    return module;
  }

  it('registers the account lookup service', () => {
    expect(
      context().get(AccountLookupService),
    ).toBeInstanceOf(AccountLookupService);
  });

  it('registers the account creation service', () => {
    expect(
      context().get(AccountCreationService),
    ).toBeInstanceOf(AccountCreationService);
  });

  it('registers the account update service', () => {
    expect(
      context().get(AccountUpdateService),
    ).toBeInstanceOf(AccountUpdateService);
  });

  it('exports shared account services to consumers', () => {
    const consumer = context().get(AccountConsumer);

    expect(consumer.lookup).toBe(
      context().get(AccountLookupService),
    );

    expect(consumer.creation).toBe(
      context().get(AccountCreationService),
    );

    expect(consumer.update).toBe(
      context().get(AccountUpdateService),
    );
  });

  it('uses the explicitly overridden Prisma provider', () => {
    expect(context().get(PrismaService)).toBe(prisma);
  });

  it('reuses the shared password service', () => {
    expect(
      context().get(AccountConsumer).passwords,
    ).toBe(context().get(PasswordHashService));
  });

  it('normalizes authentication lookup', async () => {
    prisma.user.findUnique.mockResolvedValue(null);

    const service = context().get(AccountLookupService);

    await expect(
      service.findForAuthentication(' SYNTHETICUSER '),
    ).resolves.toBeNull();

    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: {
        usernameNormalized: 'syntheticuser',
      },
      select: AUTHENTICATION_ACCOUNT_SELECT,
    });
  });

  it('returns only participant identity fields', async () => {
    prisma.user.findUnique.mockResolvedValue(account);

    const service = context().get(AccountLookupService);

    await expect(
      service.findParticipantIdentityById(id),
    ).resolves.toEqual({
      id,
      username: account.username,
    });

    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id },
      select: PARTICIPANT_IDENTITY_SELECT,
    });
  });

  it('maps private account information safely', async () => {
    prisma.user.findUnique.mockResolvedValue({
      ...account,
      passwordHash: 'must-not-be-returned',
    });

    const service = context().get(AccountLookupService);

    const result = await service.findOwnAccountById(id);

    expect(result).not.toBeNull();
    expect(result).not.toHaveProperty('passwordHash');
    expect(result).not.toHaveProperty('usernameNormalized');
    expect(result?.emailVerified).toBe(false);

    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id },
      select: OWN_ACCOUNT_SELECT,
    });
  });

  it('creates an account using native password hashing', async () => {
    prisma.user.create.mockResolvedValue(account);

    const consumer = context().get(AccountConsumer);

    const hashSpy = vi.spyOn(
      consumer.passwords,
      'hashPassword',
    );

    const result = await consumer.creation.createPasswordAccount({
      fullName: ' Synthetic Account ',
      username: 'SyntheticUser',
      email: ' SYNTHETIC@EXAMPLE.COM ',
      password,
      confirmPassword: password,
    });

    expect(hashSpy).toHaveBeenCalledOnce();
    expect(hashSpy).toHaveBeenCalledWith(password);

    expect(prisma.user.create).toHaveBeenCalledOnce();

    const request = prisma.user.create.mock.calls[0][0];

    expect(request.select).toEqual(OWN_ACCOUNT_SELECT);

    expect(request.data).toEqual({
      fullName: 'Synthetic Account',
      username: 'SyntheticUser',
      usernameNormalized: 'syntheticuser',
      email: 'synthetic@example.com',
      passwordHash: expect.any(String),
      emailVerifiedAt: null,
    });

    expect(
      isSupportedPasswordHash(request.data.passwordHash),
    ).toBe(true);

    await expect(
      consumer.passwords.verifyPassword(
        password,
        request.data.passwordHash,
      ),
    ).resolves.toBe(true);

    expect(result).not.toHaveProperty('passwordHash');
    expect(result).not.toHaveProperty('password');
    expect(result).not.toHaveProperty('confirmPassword');
  }, 15000);

  it('updates only the permitted full-name field', async () => {
    prisma.user.update.mockResolvedValue({
      ...account,
      fullName: 'Updated Account',
    });

    const service = context().get(AccountUpdateService);

    const result = await service.updateFullName(
      id.toUpperCase(),
      ' Updated Account ',
    );

    expect(result?.fullName).toBe('Updated Account');

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id },
      data: {
        fullName: 'Updated Account',
      },
      select: OWN_ACCOUNT_SELECT,
    });
  });

  it('rejects invalid IDs without database operations', async () => {
    const consumer = context().get(AccountConsumer);

    await expect(
      consumer.lookup.findOwnAccountById('invalid'),
    ).resolves.toBeNull();

    await expect(
      consumer.lookup.findParticipantIdentityById('invalid'),
    ).resolves.toBeNull();

    await expect(
      consumer.update.updateFullName(
        'invalid',
        'Valid Name',
      ),
    ).rejects.toMatchObject({
      status: 400,
    });

    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});
