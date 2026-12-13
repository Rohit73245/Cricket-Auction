import 'reflect-metadata';

import {
  Test,
  type TestingModule,
} from '@nestjs/testing';

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';

import { randomBytes, randomUUID } from 'node:crypto';

import { PrismaService } from '../src/prisma.service.js';

import {
  AUTH_CONFIG,
} from '../src/config/auth-config.module.js';

import {
  parseAuthConfig,
} from '../src/config/auth.config.js';

import {
  AccountModule,
} from '../src/auth/account/account.module.js';

import {
  AccountCreationService,
} from '../src/auth/account/account-creation.service.js';

import {
  AccountLookupService,
} from '../src/auth/account/account-lookup.service.js';

import {
  UsernameAvailabilityService,
} from '../src/auth/account/username-availability.service.js';

import {
  AccountUpdateService,
} from '../src/auth/account/account-update.service.js';

import {
  PasswordHashService,
} from '../src/auth/password/password-hash.service.js';

import {
  isSupportedPasswordHash,
} from '../src/auth/password/password-hash.policy.js';

const expectedDatabase =
  process.env['ACCOUNT_TEST_DATABASE'];

const databaseUrl = process.env['DATABASE_URL'];

const password = ' SyntheticIntegrationPassword123! ';

let module: TestingModule | undefined;

let prisma: PrismaService;

let creation: AccountCreationService;

let lookup: AccountLookupService;
let availability: UsernameAvailabilityService;

let update: AccountUpdateService;

let passwords: PasswordHashService;

let databaseVerified = false;

function requireVerifiedDatabase(): void {
  if (!databaseVerified) {
    throw new Error('Isolated database not verified');
  }
}

function registration(
  username = `Test_${randomBytes(5).toString('hex')}`,
  email = `${randomUUID()}@example.com`,
) {
  return {
    fullName: ' Synthetic Account ',
    username,
    email,
    password,
    confirmPassword: password,
  };
}

async function createAccount(
  input = registration(),
) {
  requireVerifiedDatabase();

  return creation.createPasswordAccount(input);
}

describe('Actual PostgreSQL account integration', () => {
  beforeAll(async () => {
    if (
      !expectedDatabase ||
      !/^cricket_account_test_[0-9a-f]{16}$/.test(
        expectedDatabase,
      ) ||
      !databaseUrl
    ) {
      throw new Error('Missing isolated database configuration');
    }

    const url = new URL(databaseUrl);

    if (
      url.protocol !== 'postgresql:' ||
      url.hostname !== 'localhost' ||
      url.port !== '5432' ||
      url.pathname !== `/${expectedDatabase}` ||
      url.searchParams.get('schema') !== 'public'
    ) {
      throw new Error('Unsafe test database connection');
    }

    const config = parseAuthConfig({
      NODE_ENV: 'test',
      FRONTEND_URL: 'http://localhost:4200',
      AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
      AUTH_COOKIE_SECURE: 'false',
    });

    module = await Test.createTestingModule({
      imports: [AccountModule],
    })
      .overrideProvider(AUTH_CONFIG)
      .useValue(config)
      .compile();

    prisma = module.get(PrismaService);

    await module.init();

    const identity = await prisma.$queryRaw<
      Array<{ database: string; schema: string }>
    >`
      SELECT
        current_database() AS database,
        current_schema() AS schema
    `;

    expect(identity).toEqual([
      {
        database: expectedDatabase,
        schema: 'public',
      },
    ]);

    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.authSession.count()).toBe(0);
    expect(await prisma.authIdentity.count()).toBe(0);
    expect(await prisma.authToken.count()).toBe(0);

    databaseVerified = true;

    creation = module.get(AccountCreationService);
    lookup = module.get(AccountLookupService);
    availability = module.get(UsernameAvailabilityService);
    update = module.get(AccountUpdateService);
    passwords = module.get(PasswordHashService);

    console.log(
      `PASS: Actual Prisma connection verified: ${expectedDatabase}`,
    );
  }, 15000);

  afterAll(async () => {
    databaseVerified = false;

    await module?.close();
  }, 15000);

  it('connects Prisma to the intended test database', () => {
    expect(databaseVerified).toBe(true);
  });

  it('persists normalized account information', async () => {
    const input = registration(
      'SyntheticUser',
      ' SYNTHETIC@EXAMPLE.COM ',
    );

    const result = await createAccount(input);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: result.id },
    });

    expect(stored.fullName).toBe('Synthetic Account');
    expect(stored.username).toBe('SyntheticUser');
    expect(stored.usernameNormalized).toBe('syntheticuser');
    expect(stored.email).toBe('synthetic@example.com');
    expect(stored.emailVerifiedAt).toBeNull();

    expect(result).not.toHaveProperty('passwordHash');
    expect(result).not.toHaveProperty('password');
    expect(result).not.toHaveProperty('confirmPassword');
    expect(result).not.toHaveProperty('usernameNormalized');
    expect(result.emailVerified).toBe(false);
  });

  it('stores a supported Argon2id hash, not plaintext', async () => {
    const account = await createAccount();

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: account.id },
    });

    expect(stored.passwordHash).not.toBe(password);
    expect(
      isSupportedPasswordHash(stored.passwordHash),
    ).toBe(true);

    await expect(
      passwords.verifyPassword(
        password,
        stored.passwordHash,
      ),
    ).resolves.toBe(true);

    await expect(
      passwords.verifyPassword(
        'IncorrectPassword123!',
        stored.passwordHash,
      ),
    ).resolves.toBe(false);

    await expect(
      passwords.verifyPassword(
        password.trim(),
        stored.passwordHash,
      ),
    ).resolves.toBe(false);
  });

  it('generates different hashes for identical passwords', async () => {
    const first = await createAccount();
    const second = await createAccount();

    const records = await prisma.user.findMany({
      where: {
        id: { in: [first.id, second.id] },
      },
      select: { passwordHash: true },
    });

    expect(records).toHaveLength(2);

    expect(records[0].passwordHash).not.toBe(
      records[1].passwordHash,
    );
  });

  it('looks up an account by normalized username', async () => {
    const account = await createAccount();

    const result = await lookup.findForAuthentication(
      ` ${account.username.toUpperCase()} `,
    );

    expect(result?.id).toBe(account.id);
    expect(
      isSupportedPasswordHash(result?.passwordHash),
    ).toBe(true);
  });

  it('looks up an account by normalized email', async () => {
    const account = await createAccount();

    const result = await lookup.findForAuthentication(
      ` ${account.email.toUpperCase()} `,
    );

    expect(result?.id).toBe(account.id);
  });

  it('returns null for an unknown account', async () => {
    requireVerifiedDatabase();

    await expect(
      lookup.findForAuthentication(
        `${randomUUID()}@example.com`,
      ),
    ).resolves.toBeNull();
  });

  it('returns safe private account information by UUID', async () => {
    const account = await createAccount();

    const result = await lookup.findOwnAccountById(
      account.id.toUpperCase(),
    );

    expect(result?.id).toBe(account.id);
    expect(result?.email).toBe(account.email);
    expect(result).not.toHaveProperty('passwordHash');
    expect(result).not.toHaveProperty('usernameNormalized');
  });

  it('returns only minimal participant identity', async () => {
    const account = await createAccount();

    await expect(
      lookup.findParticipantIdentityById(account.id),
    ).resolves.toEqual({
      id: account.id,
      username: account.username,
    });
  });

  it('rejects case-insensitive duplicate usernames', async () => {
    const input = registration();

    await createAccount(input);

    const before = await prisma.user.count();

    await expect(
      createAccount(
        registration(input.username.toUpperCase()),
      ),
    ).rejects.toMatchObject({ status: 409 });

    expect(await prisma.user.count()).toBe(before);
  });

  it('rejects normalized duplicate emails', async () => {
    const input = registration();

    await createAccount(input);

    const before = await prisma.user.count();

    await expect(
      createAccount(
        registration(
          undefined,
          ` ${input.email.toUpperCase()} `,
        ),
      ),
    ).rejects.toMatchObject({ status: 409 });

    expect(await prisma.user.count()).toBe(before);
  });

  it('allows only one concurrent registration for a username', async () => {
    const input = registration();

    const before = await prisma.user.count();

    const results = await Promise.allSettled([
      createAccount(input),
      createAccount(
        registration(input.username.toUpperCase()),
      ),
    ]);

    const successes = results.filter(
      result => result.status === 'fulfilled',
    );

    const failures = results.filter(
      result => result.status === 'rejected',
    );

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);

    expect(failures[0].reason).toMatchObject({
      status: 409,
    });

    expect(await prisma.user.count()).toBe(before + 1);
  });

  it('allows only one concurrent registration for an email', async () => {
    const input = registration();

    const before = await prisma.user.count();

    const results = await Promise.allSettled([
      createAccount(input),
      createAccount(
        registration(
          undefined,
          input.email.toUpperCase(),
        ),
      ),
    ]);

    const successes = results.filter(
      result => result.status === 'fulfilled',
    );

    const failures = results.filter(
      result => result.status === 'rejected',
    );

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);

    expect(failures[0].reason).toMatchObject({
      status: 409,
    });

    expect(await prisma.user.count()).toBe(before + 1);
  });

  it('allows concurrent independent registrations', async () => {
    requireVerifiedDatabase();

    const before = await prisma.user.count();

    const accounts = await Promise.all([
      createAccount(),
      createAccount(),
      createAccount(),
      createAccount(),
    ]);

    expect(new Set(
      accounts.map(account => account.id),
    ).size).toBe(4);

    expect(await prisma.user.count()).toBe(before + 4);
  });

  it('rejects invalid registration without creating records', async () => {
    requireVerifiedDatabase();

    const before = await prisma.user.count();

    await expect(
      createAccount({
        ...registration(),
        confirmPassword: 'DifferentPassword123!',
      }),
    ).rejects.toMatchObject({ status: 400 });

    expect(await prisma.user.count()).toBe(before);
  });

  it('persists full-name changes without altering credentials', async () => {
    const account = await createAccount();

    const before = await prisma.user.findUniqueOrThrow({
      where: { id: account.id },
    });

    const result = await update.updateFullName(
      account.id.toUpperCase(),
      ' Updated Synthetic Account ',
    );

    const after = await prisma.user.findUniqueOrThrow({
      where: { id: account.id },
    });

    expect(result?.fullName).toBe(
      'Updated Synthetic Account',
    );

    expect(after.fullName).toBe(
      'Updated Synthetic Account',
    );

    expect(after.username).toBe(before.username);
    expect(after.usernameNormalized).toBe(
      before.usernameNormalized,
    );
    expect(after.email).toBe(before.email);
    expect(after.passwordHash).toBe(before.passwordHash);
    expect(after.emailVerifiedAt).toEqual(
      before.emailVerifiedAt,
    );
    expect(after.createdAt).toEqual(before.createdAt);
    expect(result).not.toHaveProperty('passwordHash');
  });

  it('rejects invalid full-name changes without persistence', async () => {
    const account = await createAccount();

    await expect(
      update.updateFullName(account.id, ' '),
    ).rejects.toMatchObject({ status: 400 });

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: account.id },
    });

    expect(stored.fullName).toBe(account.fullName);
  });

  it('returns null when updating a missing account', async () => {
    requireVerifiedDatabase();

    await expect(
      update.updateFullName(
        randomUUID(),
        'Valid Synthetic Name',
      ),
    ).resolves.toBeNull();
  });

  it('supports lookup of accounts without password hashes', async () => {
    requireVerifiedDatabase();

    const input = registration();

    const stored = await prisma.user.create({
      data: {
        fullName: 'Synthetic Passwordless Account',
        username: input.username,
        usernameNormalized: input.username.toLowerCase(),
        email: input.email,
        passwordHash: null,
      },
    });

    const result = await lookup.findForAuthentication(
      input.email,
    );

    expect(result?.id).toBe(stored.id);
    expect(result?.passwordHash).toBeNull();

    await expect(
      passwords.verifyPassword(password, null),
    ).resolves.toBe(false);
  });

  it('enforces normalized username constraints in PostgreSQL', async () => {
    requireVerifiedDatabase();

    const input = registration();

    const before = await prisma.user.count();

    await expect(
      prisma.user.create({
        data: {
          fullName: 'Synthetic Constraint Test',
          username: input.username,
          usernameNormalized: 'incorrect-normalization',
          email: input.email,
        },
      }),
    ).rejects.toThrow();

    expect(await prisma.user.count()).toBe(before);
  });

  it('enforces username format constraints in PostgreSQL', async () => {
    requireVerifiedDatabase();

    const input = registration();

    const before = await prisma.user.count();

    await expect(
      prisma.user.create({
        data: {
          fullName: 'Synthetic Constraint Test',
          username: 'invalid username',
          usernameNormalized: 'invalid username',
          email: input.email,
        },
      }),
    ).rejects.toThrow();

    expect(await prisma.user.count()).toBe(before);
  });

  it('enforces normalized email constraints in PostgreSQL', async () => {
    requireVerifiedDatabase();

    const input = registration();

    const before = await prisma.user.count();

    await expect(
      prisma.user.create({
        data: {
          fullName: 'Synthetic Constraint Test',
          username: input.username,
          usernameNormalized: input.username.toLowerCase(),
          email: input.email.toUpperCase(),
        },
      }),
    ).rejects.toThrow();

    expect(await prisma.user.count()).toBe(before);
  });

  it('does not create sessions, identities or tokens implicitly', async () => {
    requireVerifiedDatabase();

    expect(await prisma.user.count()).toBeGreaterThan(0);
    expect(await prisma.authSession.count()).toBe(0);
    expect(await prisma.authIdentity.count()).toBe(0);
    expect(await prisma.authToken.count()).toBe(0);
  });

  describe('Actual PostgreSQL username availability', () => {
    function uniqueUsername(): string {
      return `Avail_${randomBytes(5).toString('hex')}`;
    }

    it('reports an unused username as available', async () => {
      requireVerifiedDatabase();

      const username = uniqueUsername();

      await expect(
        availability.check(username),
      ).resolves.toEqual({ available: true });
    });

    it('reports a registered username as unavailable', async () => {
      requireVerifiedDatabase();

      const username = uniqueUsername();

      await createAccount(registration(username));

      await expect(
        availability.check(username),
      ).resolves.toEqual({ available: false });
    });

    it('checks occupied usernames case-insensitively', async () => {
      requireVerifiedDatabase();

      const username = uniqueUsername();

      await createAccount(registration(username));

      for (const candidate of [
        username,
        username.toLowerCase(),
        username.toUpperCase(),
      ]) {
        await expect(
          availability.check(candidate),
        ).resolves.toEqual({ available: false });
      }
    });

    it('reflects account creation without cached availability', async () => {
      requireVerifiedDatabase();

      const username = uniqueUsername();

      await expect(
        availability.check(username),
      ).resolves.toEqual({ available: true });

      await createAccount(registration(username));

      await expect(
        availability.check(username),
      ).resolves.toEqual({ available: false });
    });

    it('does not reserve an available username', async () => {
      requireVerifiedDatabase();

      const username = uniqueUsername();

      for (let index = 0; index < 3; index++) {
        await expect(
          availability.check(username),
        ).resolves.toEqual({ available: true });
      }

      const account = await createAccount(
        registration(username),
      );

      expect(account.username).toBe(username);
    });

    it('returns consistent results for concurrent lookups', async () => {
      requireVerifiedDatabase();

      const occupied = uniqueUsername();
      const unused = uniqueUsername();

      await createAccount(registration(occupied));

      const results = await Promise.all(
        Array.from({ length: 12 }, (_, index) =>
          availability.check(
            index % 2 === 0 ? occupied : unused,
          ),
        ),
      );

      expect(results).toEqual(
        Array.from({ length: 12 }, (_, index) => ({
          available: index % 2 !== 0,
        })),
      );
    });

    it('does not modify account or authentication records', async () => {
      requireVerifiedDatabase();

      const username = uniqueUsername();

      const account = await createAccount(
        registration(username),
      );

      const before = await prisma.user.findUniqueOrThrow({
        where: { id: account.id },
      });

      const countsBefore = await Promise.all([
        prisma.user.count(),
        prisma.authSession.count(),
        prisma.authIdentity.count(),
        prisma.authToken.count(),
      ]);

      await availability.check(username);
      await availability.check(uniqueUsername());

      const after = await prisma.user.findUniqueOrThrow({
        where: { id: account.id },
      });

      const countsAfter = await Promise.all([
        prisma.user.count(),
        prisma.authSession.count(),
        prisma.authIdentity.count(),
        prisma.authToken.count(),
      ]);

      expect(after).toEqual(before);
      expect(countsAfter).toEqual(countsBefore);
    });
  });
});
