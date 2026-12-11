import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  resetPasswordLocked,
} from './password-reset-mutation.policy.js';

const USER_ID = '12345678-1234-4234-8234-123456789abc';
const OTHER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TOKEN_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const TOKEN_HASH = 'a'.repeat(64);
const OLD_HASH = 'synthetic-old-password-hash';
const NEW_HASH = 'synthetic-new-password-hash';

const NOW = new Date('2026-12-10T12:00:00.000Z');

describe('resetPasswordLocked', () => {
  function fixture() {
    const token = {
      id: TOKEN_ID,
      userId: USER_ID,
      purpose: 'PASSWORD_RESET',
      createdAt: new Date(NOW.getTime() - 60000),
      expiresAt: new Date(NOW.getTime() + 840000),
      usedAt: null,
    };

    const account = {
      id: USER_ID,
      passwordHash: OLD_HASH,
    };

    const tx = {
      authToken: {
        findUnique: vi.fn().mockResolvedValue(token),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      user: {
        findUnique: vi.fn().mockResolvedValue(account),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      authSession: {
        updateMany: vi.fn().mockResolvedValue({ count: 3 }),
      },
    };

    const client = tx as unknown as Prisma.TransactionClient;

    const reset = () => resetPasswordLocked(
      client,
      USER_ID,
      TOKEN_HASH,
      NEW_HASH,
    );

    function expectNoWrites() {
      expect(tx.authToken.updateMany).not.toHaveBeenCalled();
      expect(tx.user.updateMany).not.toHaveBeenCalled();
      expect(tx.authSession.updateMany).not.toHaveBeenCalled();
    }

    return {
      tx,
      client,
      token,
      account,
      reset,
      expectNoWrites,
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('consumes the token and replaces the password', async () => {
    const f = fixture();

    const result = await f.reset();

    expect(result).toEqual({ kind: 'RESET' });
    expect(Object.isFrozen(result)).toBe(true);

    expect(f.tx.authToken.updateMany)
      .toHaveBeenNthCalledWith(1, {
        where: {
          id: TOKEN_ID,
          userId: USER_ID,
          tokenHash: TOKEN_HASH,
          purpose: 'PASSWORD_RESET',
          usedAt: null,
          createdAt: { lte: NOW },
          expiresAt: { gt: NOW },
        },
        data: { usedAt: NOW },
      });

    expect(f.tx.user.updateMany)
      .toHaveBeenCalledExactlyOnceWith({
        where: {
          id: USER_ID,
          passwordHash: OLD_HASH,
        },
        data: {
          passwordHash: NEW_HASH,
        },
      });
  });

  it('invalidates only sibling password reset tokens', async () => {
    const f = fixture();

    await f.reset();

    expect(f.tx.authToken.updateMany)
      .toHaveBeenNthCalledWith(2, {
        where: {
          userId: USER_ID,
          purpose: 'PASSWORD_RESET',
          usedAt: null,
        },
        data: { usedAt: NOW },
      });
  });

  it('revokes only nonrevoked sessions of the target account', async () => {
    const f = fixture();

    await f.reset();

    expect(f.tx.authSession.updateMany)
      .toHaveBeenCalledExactlyOnceWith({
        where: {
          userId: USER_ID,
          revokedAt: null,
        },
        data: {
          revokedAt: NOW,
          updatedAt: NOW,
        },
      });
  });

  it('performs mutations in the required order', async () => {
    const f = fixture();

    await f.reset();

    const consume =
      f.tx.authToken.updateMany.mock.invocationCallOrder[0];

    const password =
      f.tx.user.updateMany.mock.invocationCallOrder[0];

    const siblings =
      f.tx.authToken.updateMany.mock.invocationCallOrder[1];

    const revoke =
      f.tx.authSession.updateMany.mock.invocationCallOrder[0];

    expect(consume).toBeLessThan(password);
    expect(password).toBeLessThan(siblings);
    expect(siblings).toBeLessThan(revoke);
  });

  it.each([0, 1, 10, 100])(
    'accepts valid session revocation count %s',
    async count => {
      const f = fixture();

      f.tx.authSession.updateMany.mockResolvedValue({ count });

      expect(await f.reset()).toEqual({ kind: 'RESET' });
    },
  );

  it.each([
    null,
    undefined,
    '',
    'invalid',
    USER_ID.toUpperCase(),
    123,
    {},
  ])('rejects invalid internal user IDs', async userId => {
    const f = fixture();

    await expect(resetPasswordLocked(
      f.client,
      userId as string,
      TOKEN_HASH,
      NEW_HASH,
    )).rejects.toThrow('Password reset mutation failed.');

    expect(f.tx.authToken.findUnique).not.toHaveBeenCalled();
    f.expectNoWrites();
  });

  it.each([
    '',
    'a'.repeat(63),
    'a'.repeat(65),
    'A'.repeat(64),
    'z'.repeat(64),
    null,
    undefined,
  ])('rejects malformed token hashes', async hash => {
    const f = fixture();

    await expect(resetPasswordLocked(
      f.client,
      USER_ID,
      hash as string,
      NEW_HASH,
    )).rejects.toThrow('Password reset mutation failed.');

    f.expectNoWrites();
  });

  it.each(['', null, undefined, 123, {}])(
    'rejects invalid internal password hash input',
    async hash => {
      const f = fixture();

      await expect(resetPasswordLocked(
        f.client,
        USER_ID,
        TOKEN_HASH,
        hash as string,
      )).rejects.toThrow('Password reset mutation failed.');

      f.expectNoWrites();
    },
  );

  it('rejects an unknown token', async () => {
    const f = fixture();

    f.tx.authToken.findUnique.mockResolvedValue(null);

    expect(await f.reset()).toEqual({ kind: 'INVALID' });

    f.expectNoWrites();
  });

  it.each([
    { userId: OTHER_ID },
    { purpose: 'EMAIL_VERIFICATION' },
    { usedAt: NOW },
    { expiresAt: NOW },
    { expiresAt: new Date(NOW.getTime() - 1) },
    {
      createdAt: new Date(NOW.getTime() + 1),
      expiresAt: new Date(NOW.getTime() + 900000),
    },
  ])('rejects ineligible token state %#', async patch => {
    const f = fixture();

    f.tx.authToken.findUnique.mockResolvedValue({
      ...f.token,
      ...patch,
    });

    expect(await f.reset()).toEqual({ kind: 'INVALID' });

    f.expectNoWrites();
  });

  it('accepts a token expiring one millisecond later', async () => {
    const f = fixture();

    f.tx.authToken.findUnique.mockResolvedValue({
      ...f.token,
      expiresAt: new Date(NOW.getTime() + 1),
    });

    expect(await f.reset()).toEqual({ kind: 'RESET' });
  });

  it.each([
    { createdAt: new Date(NaN) },
    { expiresAt: new Date(NaN) },
    { expiresAt: new Date(NOW.getTime() - 60000) },
    { expiresAt: new Date(NOW.getTime() - 60001) },
  ])('rejects corrupt token timestamps %#', async patch => {
    const f = fixture();

    f.tx.authToken.findUnique.mockResolvedValue({
      ...f.token,
      ...patch,
    });

    await expect(f.reset())
      .rejects.toThrow('Password reset mutation failed.');

    f.expectNoWrites();
  });

  it('rejects a missing account', async () => {
    const f = fixture();

    f.tx.user.findUnique.mockResolvedValue(null);

    expect(await f.reset()).toEqual({ kind: 'INVALID' });

    f.expectNoWrites();
  });

  it('rejects an account without a password credential', async () => {
    const f = fixture();

    f.tx.user.findUnique.mockResolvedValue({
      ...f.account,
      passwordHash: null,
    });

    expect(await f.reset()).toEqual({ kind: 'INVALID' });

    f.expectNoWrites();
  });

  it.each([
    { id: OTHER_ID },
    { passwordHash: '' },
    { passwordHash: 123 },
  ])('rejects inconsistent account state %#', async patch => {
    const f = fixture();

    f.tx.user.findUnique.mockResolvedValue({
      ...f.account,
      ...patch,
    });

    await expect(f.reset())
      .rejects.toThrow('Password reset mutation failed.');

    f.expectNoWrites();
  });

  it.each([0, 2, -1, NaN])(
    'aborts when token consumption count is %s',
    async count => {
      const f = fixture();

      f.tx.authToken.updateMany.mockResolvedValueOnce({
        count,
      });

      await expect(f.reset())
        .rejects.toThrow('Password reset mutation failed.');

      expect(f.tx.user.updateMany).not.toHaveBeenCalled();
      expect(f.tx.authSession.updateMany).not.toHaveBeenCalled();
    },
  );

  it.each([0, 2, -1, NaN])(
    'aborts when password update count is %s',
    async count => {
      const f = fixture();

      f.tx.user.updateMany.mockResolvedValueOnce({ count });

      await expect(f.reset())
        .rejects.toThrow('Password reset mutation failed.');

      expect(f.tx.authToken.updateMany).toHaveBeenCalledTimes(1);
      expect(f.tx.authSession.updateMany).not.toHaveBeenCalled();
    },
  );

  it.each([
    null,
    undefined,
    {},
    { count: -1 },
    { count: 1.5 },
    { count: NaN },
    { count: Infinity },
    { count: '1' },
  ])('aborts on invalid session revocation result %#', async value => {
    const f = fixture();

    f.tx.authSession.updateMany.mockResolvedValueOnce(value);

    await expect(f.reset()).rejects.toThrow();
  });

  it('propagates token consumption failure to the transaction', async () => {
    const f = fixture();

    f.tx.authToken.updateMany.mockRejectedValueOnce(
      new Error('synthetic-consumption-failure'),
    );

    await expect(f.reset())
      .rejects.toThrow('synthetic-consumption-failure');

    expect(f.tx.user.updateMany).not.toHaveBeenCalled();
    expect(f.tx.authSession.updateMany).not.toHaveBeenCalled();
  });

  it('propagates password update failure', async () => {
    const f = fixture();

    f.tx.user.updateMany.mockRejectedValueOnce(
      new Error('synthetic-password-update-failure'),
    );

    await expect(f.reset())
      .rejects.toThrow('synthetic-password-update-failure');

    expect(f.tx.authSession.updateMany).not.toHaveBeenCalled();
  });

  it('propagates sibling invalidation failure', async () => {
    const f = fixture();

    f.tx.authToken.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(
        new Error('synthetic-sibling-failure'),
      );

    await expect(f.reset())
      .rejects.toThrow('synthetic-sibling-failure');

    expect(f.tx.authSession.updateMany).not.toHaveBeenCalled();
  });

  it('propagates session revocation failure', async () => {
    const f = fixture();

    f.tx.authSession.updateMany.mockRejectedValueOnce(
      new Error('synthetic-revocation-failure'),
    );

    await expect(f.reset())
      .rejects.toThrow('synthetic-revocation-failure');
  });
});
