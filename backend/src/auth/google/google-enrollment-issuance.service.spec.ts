import 'reflect-metadata';

import {
  afterEach,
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

import type {
  VerifiedGoogleIdentity,
} from './google-credential.policy.js';

import {
  GoogleEnrollmentSecretService,
} from './google-enrollment-secret.service.js';

import {
  GoogleEnrollmentIssuanceService,
} from './google-enrollment-issuance.service.js';

const NOW = Date.parse('2026-12-11T10:00:00.000Z');

const IDENTITY: VerifiedGoogleIdentity = Object.freeze({
  subject: 'google-subject-123456789',
  email: 'player@example.com',
  emailOwnership: 'LOCAL_VERIFICATION_REQUIRED',
  fullName: null,
});

const UNAVAILABLE =
  'Google authentication is temporarily unavailable.';

function fixture() {
  const secrets = new GoogleEnrollmentSecretService();

  const generated = secrets.generate();

  const generate = vi.spyOn(secrets, 'generate')
    .mockReturnValue(generated);

  const executeRaw = vi.fn().mockResolvedValue(0);

  const queryRaw = vi.fn()
    .mockResolvedValueOnce([{ now: new Date(NOW) }])
    .mockResolvedValueOnce([{ now: new Date(NOW + 100) }]);

  const create = vi.fn().mockResolvedValue({
    createdAt: new Date(NOW),
    expiresAt: new Date(NOW + 300000),
  });

  const tx = {
    $executeRaw: executeRaw,
    $queryRaw: queryRaw,
    authGoogleEnrollment: { create },
  };

  const transaction = vi.fn(
    async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  const service = new GoogleEnrollmentIssuanceService(
    prisma,
    secrets,
  );

  return {
    service,
    secrets,
    generated,
    generate,
    executeRaw,
    queryRaw,
    create,
    transaction,
    tx,
  };
}

describe('GoogleEnrollmentIssuanceService', () => {

  describe('verified Google full-name persistence', () => {
    it.each([
      'Cricket Player',
      'Rohit Bhosale',
      'José Álvarez',
      'रोहित भोसले',
      '李小龍',
      '界'.repeat(100),
      '😀'.repeat(100),
    ])('persists canonical verified name %s', async (fullName) => {
      const f = fixture();

      const result = await f.service.issue({
        ...IDENTITY,
        fullName,
      });

      expect(f.create).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          data: expect.objectContaining({ fullName }),
        }),
      );

      expect(result.fullName).toBe(fullName);
    });

    it('persists null when Google provides no valid name', async () => {
      const f = fixture();

      await f.service.issue({
        ...IDENTITY,
        fullName: null,
      });

      expect(f.create).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          data: expect.objectContaining({ fullName: null }),
        }),
      );
    });

    it.each([
      undefined,
      '',
      ' ',
      'A',
      ' Leading Space',
      'Trailing Space ',
      'A\nB',
      'A\tB',
      'A\u0000B',
      '\uD800A',
      'A'.repeat(101),
      '界'.repeat(101),
      123,
      true,
      {},
      [],
    ])('rejects invalid internal name %#', async (fullName) => {
      const f = fixture();

      await expect(
        f.service.issue({
          ...IDENTITY,
          fullName,
        } as VerifiedGoogleIdentity),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(f.generate).not.toHaveBeenCalled();
      expect(f.transaction).not.toHaveBeenCalled();
      expect(f.create).not.toHaveBeenCalled();
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('successful issuance', () => {
    it('returns the generated enrollment credentials', async () => {
      const f = fixture();

      const result = await f.service.issue(IDENTITY);

      expect(result.token).toBe(f.generated.token);
      expect(result.browserBinding)
        .toBe(f.generated.browserBinding);

      expect(result.expiresAt)
        .toBe(new Date(NOW + 300000).toISOString());
    });

    it('returns only the intended frozen fields', async () => {
      const f = fixture();

      const result = await f.service.issue(IDENTITY);

      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result.timing)).toBe(true);

      expect(Object.keys(result).sort()).toEqual([
        'browserBinding',
        'expiresAt',
        'fullName',
        'timing',
        'token',
      ]);
    });

    it('persists hashes and verified identity metadata only', async () => {
      const f = fixture();

      await f.service.issue(IDENTITY);

      expect(f.create).toHaveBeenCalledExactlyOnceWith({
        data: {
          tokenHash: f.generated.tokenHash,
          browserBindingHash: f.generated.browserBindingHash,
          subject: IDENTITY.subject,
          email: IDENTITY.email,
          emailOwnership: IDENTITY.emailOwnership,
          fullName: IDENTITY.fullName,
          createdAt: new Date(NOW),
          expiresAt: new Date(NOW + 300000),
          consumedAt: null,
        },
        select: {
          createdAt: true,
          expiresAt: true,
        },
      });

      const persisted = JSON.stringify(f.create.mock.calls);

      expect(persisted).not.toContain(f.generated.token);
      expect(persisted).not.toContain(f.generated.browserBinding);
    });

    it.each([
      'GOOGLE_AUTHORITATIVE',
      'LOCAL_VERIFICATION_REQUIRED',
    ] as const)('preserves verified ownership %s', async (emailOwnership) => {
      const f = fixture();

      await f.service.issue({
        ...IDENTITY,
        emailOwnership,
      });

      expect(f.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ emailOwnership }),
        }),
      );
    });

    it('uses a bounded ReadCommitted transaction', async () => {
      const f = fixture();

      await f.service.issue(IDENTITY);

      expect(f.transaction).toHaveBeenCalledExactlyOnceWith(
        expect.any(Function),
        {
          isolationLevel: 'ReadCommitted',
          maxWait: 5000,
          timeout: 10000,
        },
      );
    });

    it('sets lock and statement timeouts before persistence', async () => {
      const f = fixture();

      await f.service.issue(IDENTITY);

      expect(f.executeRaw).toHaveBeenCalledTimes(2);

      const statements = f.executeRaw.mock.calls.map(
        (call) => String(call[0]).replace(/\s+/g, ' ').trim(),
      );

      expect(statements).toEqual([
        "SET LOCAL lock_timeout = '3s'",
        "SET LOCAL statement_timeout = '5s'",
      ]);

      expect(f.executeRaw.mock.invocationCallOrder[1])
        .toBeLessThan(f.create.mock.invocationCallOrder[0]);
    });

    it('reads authoritative database time before and after insertion', async () => {
      const f = fixture();

      await f.service.issue(IDENTITY);

      expect(f.queryRaw).toHaveBeenCalledTimes(2);

      for (const call of f.queryRaw.mock.calls) {
        expect(String(call[0])).toContain('clock_timestamp()');
        expect(String(call[0])).toContain("AT TIME ZONE 'UTC'");
      }

      expect(f.queryRaw.mock.invocationCallOrder[0])
        .toBeLessThan(f.create.mock.invocationCallOrder[0]);

      expect(f.create.mock.invocationCallOrder[0])
        .toBeLessThan(f.queryRaw.mock.invocationCallOrder[1]);
    });

    it('calculates remaining lifetime using database time', async () => {
      const f = fixture();

      const result = await f.service.issue(IDENTITY);

      expect(result.timing.remainingMs).toBe(299900);
      expect(Number.isFinite(result.timing.observedAtMs))
        .toBe(true);
    });

    it.each([
      NOW - 86400000,
      NOW + 86400000,
      NaN,
    ])('ignores application wall-clock skew %#', async (wallClock) => {
      const f = fixture();

      vi.spyOn(Date, 'now').mockReturnValue(wallClock);

      const result = await f.service.issue(IDENTITY);

      expect(result.expiresAt)
        .toBe(new Date(NOW + 300000).toISOString());

      expect(result.timing.remainingMs).toBe(299900);
    });

    it('does not resolve before transaction completion', async () => {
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

      const pending = f.service.issue(IDENTITY).then((result) => {
        resolved = true;
        return result;
      });

      await vi.waitFor(() => {
        expect(f.queryRaw).toHaveBeenCalledTimes(2);
      });

      expect(resolved).toBe(false);

      release();

      await pending;

      expect(resolved).toBe(true);
    });
  });

  describe('identity validation', () => {
    const invalidIdentities: unknown[] = [
      undefined,
      null,
      false,
      123,
      '',
      [],
      {},
      { ...IDENTITY, subject: '' },
      { ...IDENTITY, subject: null },
      { ...IDENTITY, subject: ' subject' },
      { ...IDENTITY, subject: 'a'.repeat(256) },
      { ...IDENTITY, email: null },
      { ...IDENTITY, email: 'invalid-email' },
      { ...IDENTITY, email: 'PLAYER@EXAMPLE.COM' },
      { ...IDENTITY, email: ' player@example.com ' },
      { ...IDENTITY, emailOwnership: undefined },
      { ...IDENTITY, emailOwnership: null },
      { ...IDENTITY, emailOwnership: true },
      { ...IDENTITY, emailOwnership: 'UNKNOWN' },
    ];

    it.each(invalidIdentities.map((value) => [value]))(
      'rejects invalid identity %# before database access',
      async (value) => {
        const f = fixture();

        await expect(
          f.service.issue(value as VerifiedGoogleIdentity),
        ).rejects.toBeInstanceOf(UnauthorizedException);

        expect(f.generate).not.toHaveBeenCalled();
        expect(f.transaction).not.toHaveBeenCalled();
      },
    );
  });

  describe('secret validation', () => {
    const invalidSecrets = [
      { token: '' },
      { token: null },
      { browserBinding: '' },
      { browserBinding: null },
      { tokenHash: '' },
      { tokenHash: 'A'.repeat(64) },
      { tokenHash: '0'.repeat(64) },
      { browserBindingHash: '' },
      { browserBindingHash: 'A'.repeat(64) },
      { browserBindingHash: '0'.repeat(64) },
    ];

    it.each(invalidSecrets)(
      'rejects invalid generated secrets %#',
      async (override) => {
        const f = fixture();

        f.generate.mockReturnValueOnce({
          ...f.generated,
          ...override,
        } as typeof f.generated);

        await expect(
          f.service.issue(IDENTITY),
        ).rejects.toThrow(UNAVAILABLE);

        expect(f.transaction).not.toHaveBeenCalled();
      },
    );

    it('rejects identical raw credentials', async () => {
      const f = fixture();

      f.generate.mockReturnValueOnce({
        ...f.generated,
        browserBinding: f.generated.token,
      });

      await expect(
        f.service.issue(IDENTITY),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(f.transaction).not.toHaveBeenCalled();
    });

    it('rejects identical credential hashes', async () => {
      const f = fixture();

      f.generate.mockReturnValueOnce({
        ...f.generated,
        browserBindingHash: f.generated.tokenHash,
      });

      await expect(
        f.service.issue(IDENTITY),
      ).rejects.toThrow(UNAVAILABLE);

      expect(f.transaction).not.toHaveBeenCalled();
    });

    it('sanitizes secret generation failures', async () => {
      const f = fixture();

      f.generate.mockImplementationOnce(() => {
        throw new Error('private secret generation error');
      });

      await expect(
        f.service.issue(IDENTITY),
      ).rejects.toThrow(UNAVAILABLE);

      expect(f.transaction).not.toHaveBeenCalled();
    });
  });

  describe('database clock validation', () => {
    const invalidClocks: unknown[] = [
      [],
      null,
      undefined,
      [{}],
      [{ now: null }],
      [{ now: '2026-12-11' }],
      [{ now: new Date(NaN) }],
      [{ now: new Date(0) }],
      [{ now: new Date(-1) }],
      [{ now: new Date(NOW) }, { now: new Date(NOW) }],
    ];

    it.each(invalidClocks.map((value) => [value]))(
      'rejects invalid initial database clock %#',
      async (value) => {
        const f = fixture();

        f.queryRaw.mockReset().mockResolvedValueOnce(value);

        await expect(
          f.service.issue(IDENTITY),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);

        expect(f.create).not.toHaveBeenCalled();
      },
    );

    it.each([
      NOW - 1,
      NOW + 300000,
      NOW + 300001,
    ])('rejects invalid confirmation time %#', async (time) => {
      const f = fixture();

      f.queryRaw.mockReset()
        .mockResolvedValueOnce([{ now: new Date(NOW) }])
        .mockResolvedValueOnce([{ now: new Date(time) }]);

      await expect(
        f.service.issue(IDENTITY),
      ).rejects.toThrow(UNAVAILABLE);
    });

    it('rejects malformed confirmation rows', async () => {
      const f = fixture();

      f.queryRaw.mockReset()
        .mockResolvedValueOnce([{ now: new Date(NOW) }])
        .mockResolvedValueOnce([]);

      await expect(
        f.service.issue(IDENTITY),
      ).rejects.toThrow(UNAVAILABLE);
    });

    it('rejects expiry overflow before persistence', async () => {
      const f = fixture();

      f.queryRaw.mockReset().mockResolvedValueOnce([
        { now: new Date(8640000000000000) },
      ]);

      await expect(
        f.service.issue(IDENTITY),
      ).rejects.toThrow(UNAVAILABLE);

      expect(f.create).not.toHaveBeenCalled();
    });
  });

  describe('persistence validation', () => {
    const invalidRows: unknown[] = [
      null,
      undefined,
      {},
      {
        createdAt: new Date(NOW + 1),
        expiresAt: new Date(NOW + 300000),
      },
      {
        createdAt: new Date(NOW),
        expiresAt: new Date(NOW + 300001),
      },
      {
        createdAt: new Date(NOW),
        expiresAt: new Date(NaN),
      },
      {
        createdAt: new Date(NaN),
        expiresAt: new Date(NOW + 300000),
      },
    ];

    it.each(invalidRows.map((value) => [value]))(
      'rejects unexpected persistence result %#',
      async (value) => {
        const f = fixture();

        f.create.mockResolvedValueOnce(value);

        await expect(
          f.service.issue(IDENTITY),
        ).rejects.toThrow(UNAVAILABLE);

        expect(f.queryRaw).toHaveBeenCalledTimes(1);
      },
    );
  });

  describe('transaction failure handling', () => {
    it('sanitizes transaction startup failures', async () => {
      const f = fixture();

      f.transaction.mockRejectedValueOnce(
        new Error('private connection details'),
      );

      await expect(
        f.service.issue(IDENTITY),
      ).rejects.toThrow(UNAVAILABLE);

      expect(f.create).not.toHaveBeenCalled();
    });

    it('sanitizes lock timeout configuration failures', async () => {
      const f = fixture();

      f.executeRaw.mockRejectedValueOnce(
        new Error('private lock failure'),
      );

      await expect(
        f.service.issue(IDENTITY),
      ).rejects.toThrow(UNAVAILABLE);

      expect(f.create).not.toHaveBeenCalled();
    });

    it('sanitizes statement timeout configuration failures', async () => {
      const f = fixture();

      f.executeRaw
        .mockResolvedValueOnce(0)
        .mockRejectedValueOnce(new Error('private failure'));

      await expect(
        f.service.issue(IDENTITY),
      ).rejects.toThrow(UNAVAILABLE);

      expect(f.create).not.toHaveBeenCalled();
    });

    it('sanitizes database clock query failures', async () => {
      const f = fixture();

      f.queryRaw.mockReset().mockRejectedValueOnce(
        new Error('private clock query failure'),
      );

      await expect(
        f.service.issue(IDENTITY),
      ).rejects.toThrow(UNAVAILABLE);

      expect(f.create).not.toHaveBeenCalled();
    });

    it('sanitizes persistence failures without retrying', async () => {
      const f = fixture();

      f.create.mockRejectedValueOnce(
        new Error('private uniqueness failure'),
      );

      await expect(
        f.service.issue(IDENTITY),
      ).rejects.toThrow(UNAVAILABLE);

      expect(f.create).toHaveBeenCalledTimes(1);
      expect(f.transaction).toHaveBeenCalledTimes(1);
    });

    it('sanitizes final clock query failures', async () => {
      const f = fixture();

      f.queryRaw.mockReset()
        .mockResolvedValueOnce([{ now: new Date(NOW) }])
        .mockRejectedValueOnce(new Error('private clock failure'));

      await expect(
        f.service.issue(IDENTITY),
      ).rejects.toThrow(UNAVAILABLE);
    });

    it('does not return credentials when commit fails', async () => {
      const f = fixture();

      f.transaction.mockImplementationOnce(async (callback) => {
        await callback(f.tx);
        throw new Error('private commit failure');
      });

      await expect(
        f.service.issue(IDENTITY),
      ).rejects.toThrow(UNAVAILABLE);

      expect(f.create).toHaveBeenCalledTimes(1);
    });

    it('rejects a malformed transaction result', async () => {
      const f = fixture();

      f.transaction.mockResolvedValueOnce(null);

      await expect(
        f.service.issue(IDENTITY),
      ).rejects.toThrow(UNAVAILABLE);
    });

    it('rejects enrollment exhausted before transaction return', async () => {
      const f = fixture();

      vi.spyOn(performance, 'now')
        .mockReturnValueOnce(1000)
        .mockReturnValue(301000);

      await expect(
        f.service.issue(IDENTITY),
      ).rejects.toThrow(UNAVAILABLE);
    });

    it('rejects an invalid monotonic clock', async () => {
      const f = fixture();

      vi.spyOn(performance, 'now').mockReturnValue(NaN);

      await expect(
        f.service.issue(IDENTITY),
      ).rejects.toThrow(UNAVAILABLE);
    });
  });
});
