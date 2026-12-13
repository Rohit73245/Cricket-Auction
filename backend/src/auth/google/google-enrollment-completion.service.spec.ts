import 'reflect-metadata';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  PrismaService,
} from '../../prisma.service.js';

import {
  OWN_ACCOUNT_SELECT,
} from '../account/account-selection.policy.js';

import {
  GoogleEnrollmentSecretService,
} from './google-enrollment-secret.service.js';

import {
  GoogleEnrollmentCompletionService,
} from './google-enrollment-completion.service.js';

const NOW = Date.parse('2026-12-11T10:00:00.000Z');

const ENROLLMENT_ID =
  '11111111-1111-4111-8111-111111111111';

const USER_ID =
  '22222222-2222-4222-8222-222222222222';

const IDENTITY_ID =
  '33333333-3333-4333-8333-333333333333';

const SUBJECT = 'verified-google-subject-123';

const EMAIL = 'player@example.com';

const FULL_NAME = 'Cricket Player';

const USERNAME = 'Cricket.Player';

const UNAVAILABLE =
  'Google authentication is temporarily unavailable.';

const INVALID_ENROLLMENT =
  'Invalid or expired Google enrollment.';

const CONFLICT =
  'Unable to create account with the supplied details.';

type Ownership =
  | 'GOOGLE_AUTHORITATIVE'
  | 'LOCAL_VERIFICATION_REQUIRED';

function fixture(
  emailOwnership: Ownership =
    'LOCAL_VERIFICATION_REQUIRED',
) {
  const secrets = new GoogleEnrollmentSecretService();

  const generated = secrets.generate();

  const hashToken = vi.spyOn(secrets, 'hashToken');

  const hashBrowserBinding =
    vi.spyOn(secrets, 'hashBrowserBinding');

  const enrollment = {
    id: ENROLLMENT_ID,
    subject: SUBJECT,
    email: EMAIL,
    emailOwnership,
    fullName: null as string | null,
    createdAt: new Date(NOW - 1000),
    expiresAt: new Date(NOW + 299000),
  };

  const account = {
    id: USER_ID,
    fullName: FULL_NAME,
    username: USERNAME,
    email: EMAIL,
    emailVerifiedAt:
      emailOwnership === 'GOOGLE_AUTHORITATIVE'
        ? new Date(NOW)
        : null,
    createdAt: new Date(NOW),
    updatedAt: new Date(NOW),
  };

  const identity = {
    id: IDENTITY_ID,
    userId: USER_ID,
    provider: 'GOOGLE',
    providerUserId: SUBJECT,
  };

  const executeRaw = vi.fn()
    .mockResolvedValueOnce(0)
    .mockResolvedValueOnce(0)
    .mockResolvedValueOnce(1);

  const queryRaw = vi.fn()
    .mockResolvedValueOnce([enrollment])
    .mockResolvedValueOnce([{ now: new Date(NOW) }]);

  const createUser = vi.fn().mockResolvedValue(account);

  const createIdentity = vi.fn()
    .mockResolvedValue(identity);

  const tx = {
    $executeRaw: executeRaw,
    $queryRaw: queryRaw,
    user: { create: createUser },
    authIdentity: { create: createIdentity },
  };

  const transaction = vi.fn(
    async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  const service = new GoogleEnrollmentCompletionService(
    prisma,
    secrets,
  );

  function complete() {
    return service.complete(
      generated.token,
      generated.browserBinding,
      FULL_NAME,
      USERNAME,
    );
  }

  return {
    service,
    generated,
    enrollment,
    account,
    identity,
    executeRaw,
    queryRaw,
    createUser,
    createIdentity,
    transaction,
    hashToken,
    hashBrowserBinding,
    tx,
    complete,
  };
}

function uniqueConflict(target: string) {
  return new Prisma.PrismaClientKnownRequestError(
    'Private uniqueness constraint: ' + target,
    {
      code: 'P2002',
      clientVersion: '7.10.1',
      meta: { target: [target] },
    },
  );
}

describe('GoogleEnrollmentCompletionService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('successful completion', () => {
    it('returns the minimal frozen own-account response', async () => {
      const f = fixture();

      const result = await f.complete();

      expect(result).toEqual({
        id: USER_ID,
        fullName: FULL_NAME,
        username: USERNAME,
        email: EMAIL,
        emailVerified: false,
        createdAt: new Date(NOW).toISOString(),
        updatedAt: new Date(NOW).toISOString(),
      });

      expect(Object.isFrozen(result)).toBe(true);

      expect(Object.keys(result).sort()).toEqual([
        'createdAt',
        'email',
        'emailVerified',
        'fullName',
        'id',
        'updatedAt',
        'username',
      ]);
    });

    it.each([
      'GOOGLE_AUTHORITATIVE',
      'LOCAL_VERIFICATION_REQUIRED',
    ] as const)('applies email ownership %s', async (ownership) => {
      const f = fixture(ownership);

      const result = await f.complete();

      const verified = ownership === 'GOOGLE_AUTHORITATIVE';

      expect(result.emailVerified).toBe(verified);

      expect(f.createUser).toHaveBeenCalledExactlyOnceWith({
        data: {
          fullName: FULL_NAME,
          username: USERNAME,
          usernameNormalized: USERNAME.toLowerCase(),
          email: EMAIL,
          passwordHash: null,
          emailVerifiedAt: verified ? new Date(NOW) : null,
        },
        select: OWN_ACCOUNT_SELECT,
      });
    });

    it('creates only the verified Google identity', async () => {
      const f = fixture();

      await f.complete();

      expect(f.createIdentity).toHaveBeenCalledExactlyOnceWith({
        data: {
          userId: USER_ID,
          provider: 'GOOGLE',
          providerUserId: SUBJECT,
        },
        select: {
          id: true,
          userId: true,
          provider: true,
          providerUserId: true,
        },
      });
    });

    it('normalizes the supplied full name', async () => {
      const f = fixture();

      await f.service.complete(
        f.generated.token,
        f.generated.browserBinding,
        '  Cricket Player  ',
        USERNAME,
      );

      expect(f.createUser).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            fullName: FULL_NAME,
          }),
        }),
      );
    });

    it('uses a single bounded ReadCommitted transaction', async () => {
      const f = fixture();

      await f.complete();

      expect(f.transaction).toHaveBeenCalledExactlyOnceWith(
        expect.any(Function),
        {
          isolationLevel: 'ReadCommitted',
          maxWait: 5000,
          timeout: 10000,
        },
      );
    });

    it('sets transaction timeouts before locking', async () => {
      const f = fixture();

      await f.complete();

      const statements = f.executeRaw.mock.calls.map(
        (call) => String(call[0]).replace(/\s+/g, ' ').trim(),
      );

      expect(statements[0]).toBe(
        "SET LOCAL lock_timeout = '3s'",
      );

      expect(statements[1]).toBe(
        "SET LOCAL statement_timeout = '5s'",
      );

      expect(f.executeRaw.mock.invocationCallOrder[1])
        .toBeLessThan(f.queryRaw.mock.invocationCallOrder[0]);
    });

    it('locks only the matching unused browser-bound enrollment', async () => {
      const f = fixture();

      await f.complete();

      const call = f.queryRaw.mock.calls[0];

      const sql = String(call[0]);

      expect(sql).toContain('FROM "AuthGoogleEnrollment"');
      expect(sql).toContain('"tokenHash"');
      expect(sql).toContain('"browserBindingHash"');
      expect(sql).toContain('"consumedAt" IS NULL');
      expect(sql).toContain('FOR UPDATE');

      expect(call.slice(1)).toEqual([
        f.generated.tokenHash,
        f.generated.browserBindingHash,
      ]);

      expect(f.hashToken)
        .toHaveBeenCalledExactlyOnceWith(f.generated.token);

      expect(f.hashBrowserBinding)
        .toHaveBeenCalledExactlyOnceWith(
          f.generated.browserBinding,
        );
    });

    it('never passes raw enrollment credentials to Prisma', async () => {
      const f = fixture();

      await f.complete();

      const serialized = JSON.stringify([
        f.queryRaw.mock.calls,
        f.executeRaw.mock.calls,
        f.createUser.mock.calls,
        f.createIdentity.mock.calls,
      ]);

      expect(serialized).not.toContain(f.generated.token);

      expect(serialized)
        .not.toContain(f.generated.browserBinding);
    });

    it('locks, checks time, creates account and identity, then consumes', async () => {
      const f = fixture();

      await f.complete();

      const order = [
        f.queryRaw.mock.invocationCallOrder[0],
        f.queryRaw.mock.invocationCallOrder[1],
        f.createUser.mock.invocationCallOrder[0],
        f.createIdentity.mock.invocationCallOrder[0],
        f.executeRaw.mock.invocationCallOrder[2],
      ];

      expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    it('rechecks expiry and both hashes in the final update', async () => {
      const f = fixture();

      await f.complete();

      const call = f.executeRaw.mock.calls[2];

      const sql = String(call[0]).replace(/\s+/g, ' ');

      expect(sql).toContain('clock_timestamp()');
      expect(sql).toContain('AS MATERIALIZED');
      expect(sql).toContain('UPDATE "AuthGoogleEnrollment"');
      expect(sql).toContain('enrollment."consumedAt" IS NULL');
      expect(sql).toContain('enrollment."createdAt" <=');
      expect(sql).toContain('enrollment."expiresAt" >');
      expect(sql).toContain('enrollment_time."now" >=');

      expect(call.slice(1)).toEqual([
        ENROLLMENT_ID,
        f.generated.tokenHash,
        f.generated.browserBindingHash,
        new Date(NOW),
      ]);
    });

    it.each([
      NOW - 86400000,
      NOW + 86400000,
      NaN,
    ])('ignores application wall-clock skew %#', async (time) => {
      const f = fixture('GOOGLE_AUTHORITATIVE');

      vi.spyOn(Date, 'now').mockReturnValue(time);

      await f.complete();

      expect(f.createUser).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            emailVerifiedAt: new Date(NOW),
          }),
        }),
      );
    });

    it('returns the account only after transaction completion', async () => {
      const f = fixture();

      let release!: () => void;

      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });

      f.transaction.mockImplementationOnce(async (callback) => {
        const result = await callback(f.tx);
        await gate;
        return result;
      });

      let resolved = false;

      const pending = f.complete().then((result) => {
        resolved = true;
        return result;
      });

      try {
        await vi.waitFor(() => {
          expect(f.executeRaw).toHaveBeenCalledTimes(3);
        });

        expect(resolved).toBe(false);
      } finally {
        release();
      }

      await pending;

      expect(resolved).toBe(true);
    });
  });


  describe('verified Google enrollment name security', () => {
    const ignoredClientNames: unknown[] = [
      undefined,
      null,
      '',
      ' ',
      'Different Client Name',
      'A',
      123,
      {},
      'a'.repeat(101),
      'Invalid\nName',
      '\uD800',
    ];

    it.each(ignoredClientNames.map((value) => [value]))(
      'preserves verified name regardless of client name %#',
      async (value) => {
        const f = fixture();

        f.enrollment.fullName = 'Verified Google Player';
        f.account.fullName = 'Verified Google Player';

        const result = await f.service.complete(
          f.generated.token,
          f.generated.browserBinding,
          value,
          USERNAME,
        );

        expect(result.fullName).toBe('Verified Google Player');

        expect(f.createUser).toHaveBeenCalledExactlyOnceWith({
          data: {
            fullName: 'Verified Google Player',
            username: USERNAME,
            usernameNormalized: USERNAME.toLowerCase(),
            email: EMAIL,
            passwordHash: null,
            emailVerifiedAt: null,
          },
          select: OWN_ACCOUNT_SELECT,
        });

        expect(f.createIdentity).toHaveBeenCalledTimes(1);
        expect(f.executeRaw).toHaveBeenCalledTimes(3);
        expect(f.transaction).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      'AB',
      'a'.repeat(100),
      '😀'.repeat(100),
      'रोहित भोसले',
    ])('accepts valid canonical stored name %#', async (name) => {
      const f = fixture('GOOGLE_AUTHORITATIVE');

      f.enrollment.fullName = name;
      f.account.fullName = name;

      const result = await f.service.complete(
        f.generated.token,
        f.generated.browserBinding,
        undefined,
        USERNAME,
      );

      expect(result.fullName).toBe(name);
      expect(result.emailVerified).toBe(true);

      expect(f.createUser).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            fullName: name,
            emailVerifiedAt: new Date(NOW),
          }),
        }),
      );
    });

    const malformedStoredNames: unknown[] = [
      undefined,
      123,
      '',
      'A',
      'a'.repeat(101),
      ' Padded Name ',
      'Invalid\nName',
      '\uD800',
    ];

    it.each(malformedStoredNames.map((value) => [value]))(
      'rejects malformed stored name without using fallback %#',
      async (value) => {
        const f = fixture();

        f.queryRaw.mockReset().mockResolvedValueOnce([
          { ...f.enrollment, fullName: value },
        ]);

        await expect(f.complete()).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );

        expect(f.createUser).not.toHaveBeenCalled();
        expect(f.createIdentity).not.toHaveBeenCalled();
        expect(f.executeRaw).toHaveBeenCalledTimes(2);
      },
    );

    it('uses normalized fallback only for a null stored name', async () => {
      const f = fixture();

      f.enrollment.fullName = null;
      f.account.fullName = 'Fallback Player';

      const result = await f.service.complete(
        f.generated.token,
        f.generated.browserBinding,
        '  Fallback Player  ',
        USERNAME,
      );

      expect(result.fullName).toBe('Fallback Player');

      expect(f.createUser).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            fullName: 'Fallback Player',
          }),
        }),
      );
    });

    it('rejects expired enrollment before using a verified name', async () => {
      const f = fixture();

      f.enrollment.fullName = 'Verified Google Player';
      f.enrollment.expiresAt = new Date(NOW);

      await expect(f.complete()).rejects.toBeInstanceOf(
        UnauthorizedException,
      );

      expect(f.createUser).not.toHaveBeenCalled();
      expect(f.createIdentity).not.toHaveBeenCalled();
      expect(f.executeRaw).toHaveBeenCalledTimes(2);
    });

    it('rejects missing or incorrectly bound enrollment before name selection', async () => {
      const f = fixture();

      f.queryRaw.mockReset().mockResolvedValueOnce([]);

      await expect(
        f.service.complete(
          f.generated.token,
          f.generated.browserBinding,
          undefined,
          USERNAME,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(f.createUser).not.toHaveBeenCalled();
      expect(f.createIdentity).not.toHaveBeenCalled();
      expect(f.executeRaw).toHaveBeenCalledTimes(2);
    });

    it('rejects account response inconsistent with the verified name', async () => {
      const f = fixture();

      f.enrollment.fullName = 'Verified Google Player';

      await expect(f.complete()).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );

      expect(f.createUser).toHaveBeenCalledTimes(1);
      expect(f.createIdentity).not.toHaveBeenCalled();
      expect(f.executeRaw).toHaveBeenCalledTimes(2);
    });

    it('does not classify unrelated infrastructure BadRequestException as invalid fallback', async () => {
      const f = fixture();

      f.createUser.mockRejectedValueOnce(
        new BadRequestException('Private infrastructure error'),
      );

      await expect(f.complete()).rejects.toMatchObject({
        message: UNAVAILABLE,
        status: 503,
      });

      expect(f.createIdentity).not.toHaveBeenCalled();
      expect(f.executeRaw).toHaveBeenCalledTimes(2);
    });
  });

  describe('request validation', () => {
    const invalidSecrets: unknown[] = [
      undefined,
      null,
      false,
      123,
      {},
      [],
      '',
      'a',
      'a'.repeat(42),
      'a'.repeat(44),
      '!'.repeat(43),
      ' '.repeat(43),
    ];

    it.each(invalidSecrets.map((value) => [value]))(
      'rejects invalid enrollment token %#',
      async (value) => {
        const f = fixture();

        await expect(
          f.service.complete(
            value,
            f.generated.browserBinding,
            FULL_NAME,
            USERNAME,
          ),
        ).rejects.toBeInstanceOf(UnauthorizedException);

        expect(f.transaction).not.toHaveBeenCalled();
        expect(f.hashToken).not.toHaveBeenCalled();
      },
    );

    it.each(invalidSecrets.map((value) => [value]))(
      'rejects invalid browser binding %#',
      async (value) => {
        const f = fixture();

        await expect(
          f.service.complete(
            f.generated.token,
            value,
            FULL_NAME,
            USERNAME,
          ),
        ).rejects.toThrow(INVALID_ENROLLMENT);

        expect(f.transaction).not.toHaveBeenCalled();
      },
    );

    it('rejects identical token and binding', async () => {
      const f = fixture();

      await expect(
        f.service.complete(
          f.generated.token,
          f.generated.token,
          FULL_NAME,
          USERNAME,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(f.transaction).not.toHaveBeenCalled();
    });

    const invalidNames: unknown[] = [
      undefined,
      null,
      123,
      {},
      '',
      ' ',
      'A',
      'a'.repeat(101),
      'Invalid\nName',
      '\uD800',
    ];

    it.each(invalidNames.map((value) => [value]))(
      'rejects invalid fallback full name without mutations %#',
      async (value) => {
        const f = fixture();

        await expect(
          f.service.complete(
            f.generated.token,
            f.generated.browserBinding,
            value,
            USERNAME,
          ),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(f.transaction).toHaveBeenCalledTimes(1);
        expect(f.queryRaw).toHaveBeenCalledTimes(2);
        expect(f.createUser).not.toHaveBeenCalled();
        expect(f.createIdentity).not.toHaveBeenCalled();
        expect(f.executeRaw).toHaveBeenCalledTimes(2);

        const statements = f.executeRaw.mock.calls.map(
          (call) => String(call[0]).replace(/\s+/g, ' ').trim(),
        );

        expect(statements).toEqual([
          "SET LOCAL lock_timeout = '3s'",
          "SET LOCAL statement_timeout = '5s'",
        ]);
      },
    );

    const invalidUsernames: unknown[] = [
      undefined,
      null,
      123,
      {},
      '',
      'ab',
      'a'.repeat(21),
      'user name',
      ' user',
      'user ',
      'user@name',
      'user/name',
      'नाम',
    ];

    it.each(invalidUsernames.map((value) => [value]))(
      'rejects invalid username %#',
      async (value) => {
        const f = fixture();

        await expect(
          f.service.complete(
            f.generated.token,
            f.generated.browserBinding,
            FULL_NAME,
            value,
          ),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(f.transaction).not.toHaveBeenCalled();
      },
    );
  });

  describe('hash validation', () => {
    it.each([
      '',
      'A'.repeat(64),
      '0'.repeat(63),
      '0'.repeat(65),
      'z'.repeat(64),
    ])('rejects malformed token hash %#', async (hash) => {
      const f = fixture();

      f.hashToken.mockReturnValueOnce(hash);

      await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

      expect(f.transaction).not.toHaveBeenCalled();
    });

    it.each([
      '',
      'A'.repeat(64),
      '0'.repeat(63),
      '0'.repeat(65),
      'z'.repeat(64),
    ])('rejects malformed binding hash %#', async (hash) => {
      const f = fixture();

      f.hashBrowserBinding.mockReturnValueOnce(hash);

      await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

      expect(f.transaction).not.toHaveBeenCalled();
    });

    it('rejects identical credential hashes', async () => {
      const f = fixture();

      f.hashBrowserBinding.mockReturnValueOnce(
        f.generated.tokenHash,
      );

      await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

      expect(f.transaction).not.toHaveBeenCalled();
    });

    it('sanitizes hash generation failures', async () => {
      const f = fixture();

      f.hashToken.mockImplementationOnce(() => {
        throw new Error('Private token information');
      });

      await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

      expect(f.transaction).not.toHaveBeenCalled();
    });
  });

  describe('enrollment record validation', () => {
    it('rejects unknown, consumed or incorrectly bound enrollment', async () => {
      const f = fixture();

      f.queryRaw.mockReset().mockResolvedValueOnce([]);

      await expect(f.complete())
        .rejects.toThrow(INVALID_ENROLLMENT);

      expect(f.createUser).not.toHaveBeenCalled();
      expect(f.createIdentity).not.toHaveBeenCalled();
      expect(f.executeRaw).toHaveBeenCalledTimes(2);
    });

    it.each([
      null,
      undefined,
      {},
      'invalid',
    ])('rejects malformed query result %#', async (value) => {
      const f = fixture();

      f.queryRaw.mockReset().mockResolvedValueOnce(value);

      await expect(f.complete())
        .rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(f.createUser).not.toHaveBeenCalled();
    });

    it('rejects multiple matching enrollment records', async () => {
      const f = fixture();

      f.queryRaw.mockReset().mockResolvedValueOnce([
        f.enrollment,
        f.enrollment,
      ]);

      await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

      expect(f.createUser).not.toHaveBeenCalled();
    });

    const invalidRecords = [
      { id: '' },
      { id: 'invalid-id' },
      { subject: '' },
      { subject: null },
      { subject: 'a'.repeat(256) },
      { subject: 'invalid subject' },
      { email: null },
      { email: 'invalid-email' },
      { email: 'PLAYER@EXAMPLE.COM' },
      { email: ' player@example.com ' },
      { emailOwnership: null },
      { emailOwnership: 'UNKNOWN' },
      { createdAt: null },
      { createdAt: new Date(NaN) },
      { expiresAt: null },
      { expiresAt: new Date(NaN) },
      { expiresAt: new Date(NOW - 1000) },
      { expiresAt: new Date(NOW - 1001) },
      { expiresAt: new Date(NOW + 299001) },
    ];

    it.each(invalidRecords)(
      'rejects invalid stored enrollment metadata %#',
      async (override) => {
        const f = fixture();

        f.queryRaw.mockReset().mockResolvedValueOnce([
          { ...f.enrollment, ...override },
        ]);

        await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

        expect(f.createUser).not.toHaveBeenCalled();
        expect(f.createIdentity).not.toHaveBeenCalled();
      },
    );
  });

  describe('authoritative expiry validation', () => {
    const invalidClocks: unknown[] = [
      null,
      undefined,
      [],
      {},
      [{}],
      [{ now: null }],
      [{ now: '2026-12-11' }],
      [{ now: new Date(NaN) }],
      [{ now: new Date(0) }],
      [{ now: new Date(-1) }],
      [{ now: new Date(NOW) }, { now: new Date(NOW) }],
    ];

    it.each(invalidClocks.map((value) => [value]))(
      'rejects invalid database clock %#',
      async (value) => {
        const f = fixture();

        f.queryRaw.mockReset()
          .mockResolvedValueOnce([f.enrollment])
          .mockResolvedValueOnce(value);

        await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

        expect(f.createUser).not.toHaveBeenCalled();
      },
    );

    it.each([
      NOW - 1001,
      NOW + 299000,
      NOW + 299001,
    ])('rejects future-created or expired enrollment %#', async (time) => {
      const f = fixture();

      f.queryRaw.mockReset()
        .mockResolvedValueOnce([f.enrollment])
        .mockResolvedValueOnce([{ now: new Date(time) }]);

      await expect(f.complete())
        .rejects.toThrow(INVALID_ENROLLMENT);

      expect(f.createUser).not.toHaveBeenCalled();
    });

    it('accepts the exact creation-time boundary', async () => {
      const f = fixture();

      f.queryRaw.mockReset()
        .mockResolvedValueOnce([f.enrollment])
        .mockResolvedValueOnce([
          { now: f.enrollment.createdAt },
        ]);

      await expect(f.complete()).resolves.toMatchObject({
        id: USER_ID,
      });
    });

    it('rejects final expiry by throwing inside the transaction', async () => {
      const f = fixture();

      f.executeRaw.mockReset()
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0);

      let callbackRejected = false;

      f.transaction.mockImplementationOnce(async (callback) => {
        try {
          return await callback(f.tx);
        } catch (error) {
          callbackRejected = true;
          throw error;
        }
      });

      await expect(f.complete())
        .rejects.toThrow(INVALID_ENROLLMENT);

      expect(callbackRejected).toBe(true);
      expect(f.createUser).toHaveBeenCalledTimes(1);
      expect(f.createIdentity).toHaveBeenCalledTimes(1);
    });

    it.each([2, -1, null, undefined, '1', NaN])(
      'rejects invalid final update count %#',
      async (count) => {
        const f = fixture();

        f.executeRaw.mockReset()
          .mockResolvedValueOnce(0)
          .mockResolvedValueOnce(0)
          .mockResolvedValueOnce(count);

        await expect(f.complete()).rejects.toThrow(UNAVAILABLE);
      },
    );
  });

  describe('account persistence validation', () => {
    const invalidAccounts = [
      { id: 'invalid-id' },
      { fullName: 'Different Name' },
      { username: 'DifferentUsername' },
      { email: 'different@example.com' },
      { createdAt: new Date(NaN) },
      { updatedAt: new Date(NaN) },
      { emailVerifiedAt: new Date(NOW) },
      { emailVerifiedAt: undefined },
    ];

    it.each(invalidAccounts)(
      'rejects unexpected created account metadata %#',
      async (override) => {
        const f = fixture();

        f.createUser.mockResolvedValueOnce({
          ...f.account,
          ...override,
        });

        await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

        expect(f.createIdentity).not.toHaveBeenCalled();
        expect(f.executeRaw).toHaveBeenCalledTimes(2);
      },
    );

    it.each([null, undefined, {}])(
      'rejects missing account record %#',
      async (value) => {
        const f = fixture();

        f.createUser.mockResolvedValueOnce(value);

        await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

        expect(f.createIdentity).not.toHaveBeenCalled();
      },
    );

    it.each([
      null,
      undefined,
      new Date(NaN),
      new Date(NOW + 1),
    ])('rejects incorrect verified timestamp %#', async (value) => {
      const f = fixture('GOOGLE_AUTHORITATIVE');

      f.createUser.mockResolvedValueOnce({
        ...f.account,
        emailVerifiedAt: value,
      });

      await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

      expect(f.createIdentity).not.toHaveBeenCalled();
    });
  });

  describe('identity persistence validation', () => {
    const invalidIdentities = [
      { id: 'invalid-id' },
      { userId: IDENTITY_ID },
      { provider: 'OTHER' },
      { providerUserId: 'different-subject' },
    ];

    it.each(invalidIdentities)(
      'rejects unexpected created identity metadata %#',
      async (override) => {
        const f = fixture();

        f.createIdentity.mockResolvedValueOnce({
          ...f.identity,
          ...override,
        });

        await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

        expect(f.executeRaw).toHaveBeenCalledTimes(2);
      },
    );

    it.each([null, undefined, {}])(
      'rejects missing identity record %#',
      async (value) => {
        const f = fixture();

        f.createIdentity.mockResolvedValueOnce(value);

        await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

        expect(f.executeRaw).toHaveBeenCalledTimes(2);
      },
    );
  });

  describe('uniqueness conflicts', () => {
    it.each([
      'email',
      'usernameNormalized',
    ])('maps account uniqueness conflict %s to generic 409', async (target) => {
      const f = fixture();

      f.createUser.mockRejectedValueOnce(
        uniqueConflict(target),
      );

      await expect(f.complete()).rejects.toMatchObject({
        message: CONFLICT,
        status: 409,
      });

      expect(f.createIdentity).not.toHaveBeenCalled();
      expect(f.executeRaw).toHaveBeenCalledTimes(2);
      expect(f.transaction).toHaveBeenCalledTimes(1);
    });

    it('rejects duplicate Google subject without linking accounts', async () => {
      const f = fixture();

      f.createIdentity.mockRejectedValueOnce(
        uniqueConflict('provider_providerUserId'),
      );

      await expect(f.complete())
        .rejects.toBeInstanceOf(ConflictException);

      expect(f.createUser).toHaveBeenCalledTimes(1);
      expect(f.executeRaw).toHaveBeenCalledTimes(2);
    });

    it('propagates uniqueness failure out of the transaction callback', async () => {
      const f = fixture();

      const error = uniqueConflict('provider_providerUserId');

      f.createIdentity.mockRejectedValueOnce(error);

      let callbackError: unknown;

      f.transaction.mockImplementationOnce(async (callback) => {
        try {
          return await callback(f.tx);
        } catch (caught) {
          callbackError = caught;
          throw caught;
        }
      });

      await expect(f.complete()).rejects.toThrow(CONFLICT);

      expect(callbackError).toBe(error);
    });

    it('does not treat a fabricated P2002 object as a Prisma error', async () => {
      const f = fixture();

      f.createUser.mockRejectedValueOnce({
        code: 'P2002',
        message: 'Private fabricated error',
      });

      await expect(f.complete())
        .rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('sanitizes unrelated Prisma errors', async () => {
      const f = fixture();

      f.createUser.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError(
          'Private foreign key information',
          {
            code: 'P2003',
            clientVersion: '7.10.1',
          },
        ),
      );

      await expect(f.complete()).rejects.toThrow(UNAVAILABLE);
    });
  });

  describe('transaction failure handling', () => {
    it('sanitizes transaction startup failure', async () => {
      const f = fixture();

      f.transaction.mockRejectedValueOnce(
        new Error('Private connection details'),
      );

      await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

      expect(f.createUser).not.toHaveBeenCalled();
    });

    it('sanitizes lock timeout configuration failure', async () => {
      const f = fixture();

      f.executeRaw.mockReset().mockRejectedValueOnce(
        new Error('Private lock failure'),
      );

      await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

      expect(f.queryRaw).not.toHaveBeenCalled();
    });

    it('sanitizes statement timeout configuration failure', async () => {
      const f = fixture();

      f.executeRaw.mockReset()
        .mockResolvedValueOnce(0)
        .mockRejectedValueOnce(new Error('Private SQL error'));

      await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

      expect(f.queryRaw).not.toHaveBeenCalled();
    });

    it('sanitizes enrollment locking failure', async () => {
      const f = fixture();

      f.queryRaw.mockReset().mockRejectedValueOnce(
        new Error('Private enrollment lock error'),
      );

      await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

      expect(f.createUser).not.toHaveBeenCalled();
    });

    it('sanitizes database clock query failure', async () => {
      const f = fixture();

      f.queryRaw.mockReset()
        .mockResolvedValueOnce([f.enrollment])
        .mockRejectedValueOnce(new Error('Private clock error'));

      await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

      expect(f.createUser).not.toHaveBeenCalled();
    });

    it('sanitizes account insertion failure', async () => {
      const f = fixture();

      f.createUser.mockRejectedValueOnce(
        new Error('Private account information'),
      );

      await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

      expect(f.createIdentity).not.toHaveBeenCalled();
    });

    it('sanitizes identity insertion failure', async () => {
      const f = fixture();

      f.createIdentity.mockRejectedValueOnce(
        new Error('Private identity information'),
      );

      await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

      expect(f.executeRaw).toHaveBeenCalledTimes(2);
    });

    it('sanitizes final enrollment update failure', async () => {
      const f = fixture();

      f.executeRaw.mockReset()
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0)
        .mockRejectedValueOnce(new Error('Private update error'));

      await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

      expect(f.transaction).toHaveBeenCalledTimes(1);
    });

    it('does not return account details when commit fails', async () => {
      const f = fixture();

      f.transaction.mockImplementationOnce(async (callback) => {
        await callback(f.tx);
        throw new Error('Private commit error');
      });

      await expect(f.complete()).rejects.toThrow(UNAVAILABLE);

      expect(f.createUser).toHaveBeenCalledTimes(1);
      expect(f.createIdentity).toHaveBeenCalledTimes(1);
      expect(f.executeRaw).toHaveBeenCalledTimes(3);
    });

    it.each([
      null,
      undefined,
      {},
      { status: 'UNKNOWN' },
      { status: 'COMPLETED' },
      { status: 'COMPLETED', account: null },
      { status: 'COMPLETED', account: { id: 'invalid' } },
    ])('rejects malformed transaction result %#', async (value) => {
      const f = fixture();

      f.transaction.mockResolvedValueOnce(value);

      await expect(f.complete()).rejects.toThrow(UNAVAILABLE);
    });
  });

  describe('trusted authentication completion result', () => {
    function trusted(f: ReturnType<typeof fixture>) {
      return f.service.completeForAuthentication(
        f.generated.token,
        f.generated.browserBinding,
        FULL_NAME,
        USERNAME,
      );
    }

    it.each([
      'GOOGLE_AUTHORITATIVE',
      'LOCAL_VERIFICATION_REQUIRED',
    ] as const)('returns trusted identity for %s', async (ownership) => {
      const f = fixture(ownership);
      const result = await trusted(f);

      expect(result).toEqual({
        account: {
          id: USER_ID,
          fullName: FULL_NAME,
          username: USERNAME,
          email: EMAIL,
          emailVerified: ownership === 'GOOGLE_AUTHORITATIVE',
          createdAt: new Date(NOW).toISOString(),
          updatedAt: new Date(NOW).toISOString(),
        },
        verifiedGoogleSubject: SUBJECT,
      });

      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result.account)).toBe(true);
      expect(Object.keys(result).sort()).toEqual([
        'account',
        'verifiedGoogleSubject',
      ]);
    });

    it('uses the subject from the locked enrollment record', async () => {
      const f = fixture();
      const storedSubject = 'another-server-verified-subject';

      f.enrollment.subject = storedSubject;
      f.identity.providerUserId = storedSubject;

      const result = await trusted(f);

      expect(result.verifiedGoogleSubject).toBe(storedSubject);
      expect(f.createIdentity).toHaveBeenCalledExactlyOnceWith({
        data: {
          userId: USER_ID,
          provider: 'GOOGLE',
          providerUserId: storedSubject,
        },
        select: {
          id: true,
          userId: true,
          provider: true,
          providerUserId: true,
        },
      });
    });

    it('excludes enrollment credentials from the trusted result', async () => {
      const f = fixture();
      const result = await trusted(f);
      const serialized = JSON.stringify(result);

      for (const secret of [
        f.generated.token,
        f.generated.browserBinding,
        f.generated.tokenHash,
        f.generated.browserBindingHash,
        ENROLLMENT_ID,
        IDENTITY_ID,
      ]) {
        expect(serialized).not.toContain(secret);
      }
    });

    it('keeps the legacy account response free of identity metadata', async () => {
      const f = fixture();
      const result = await f.complete();

      expect(result).not.toHaveProperty('verifiedGoogleSubject');
      expect(result).not.toHaveProperty('providerUserId');
      expect(result).not.toHaveProperty('account');
      expect(JSON.stringify(result)).not.toContain(SUBJECT);
      expect(Object.keys(result)).toHaveLength(7);
    });

    it('withholds trusted identity until transaction completion', async () => {
      const f = fixture();

      let release!: () => void;
      let callbackFinished = false;

      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });

      f.transaction.mockImplementationOnce(async (callback) => {
        const result = await callback(f.tx);
        callbackFinished = true;
        await gate;
        return result;
      });

      let resolved = false;

      const pending = trusted(f).then((result) => {
        resolved = true;
        return result;
      });

      try {
        await vi.waitFor(() => {
          expect(callbackFinished).toBe(true);
        });

        expect(resolved).toBe(false);
      } finally {
        release();
        await pending;
      }

      expect(resolved).toBe(true);
      expect(await pending).toMatchObject({
        verifiedGoogleSubject: SUBJECT,
      });
    });

    it('withholds trusted identity when commit fails', async () => {
      const f = fixture();

      f.transaction.mockImplementationOnce(async (callback) => {
        await callback(f.tx);
        throw new Error('Private commit failure: ' + SUBJECT);
      });

      await expect(trusted(f)).rejects.toMatchObject({
        message: UNAVAILABLE,
        status: 503,
      });

      expect(f.createIdentity).toHaveBeenCalledTimes(1);
      expect(f.executeRaw).toHaveBeenCalledTimes(3);
    });

    it('withholds trusted identity when final consumption fails', async () => {
      const f = fixture();

      f.executeRaw.mockReset()
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0);

      await expect(trusted(f)).rejects.toMatchObject({
        message: INVALID_ENROLLMENT,
        status: 401,
      });

      expect(f.createIdentity).toHaveBeenCalledTimes(1);
    });

    it('rejects an identity inconsistent with the enrollment', async () => {
      const f = fixture();

      f.createIdentity.mockResolvedValueOnce({
        ...f.identity,
        providerUserId: 'different-subject',
      });

      await expect(trusted(f)).rejects.toThrow(UNAVAILABLE);
      expect(f.executeRaw).toHaveBeenCalledTimes(2);
    });

    it('rejects an already consumed or missing enrollment', async () => {
      const f = fixture();

      f.queryRaw.mockReset().mockResolvedValueOnce([]);

      await expect(trusted(f)).rejects.toThrow(INVALID_ENROLLMENT);
      expect(f.createUser).not.toHaveBeenCalled();
      expect(f.createIdentity).not.toHaveBeenCalled();
    });

    it.each([
      { subject: undefined },
      { subject: null },
      { subject: '' },
      { subject: 'invalid subject' },
    ])('rejects malformed committed subject %#', async ({ subject }) => {
      const f = fixture();

      f.transaction.mockResolvedValueOnce({
        status: 'COMPLETED',
        account: { id: USER_ID },
        verifiedGoogleSubject: subject,
      });

      await expect(trusted(f)).rejects.toMatchObject({
        message: UNAVAILABLE,
        status: 503,
      });
    });
  });
});
