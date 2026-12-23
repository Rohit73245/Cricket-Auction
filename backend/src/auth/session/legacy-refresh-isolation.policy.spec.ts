import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  isLockedLegacyRefreshSession,
} from './legacy-refresh-isolation.policy.js';

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OTHER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const legacy = {
  id: SESSION,
  userId: USER,
  browserContextId: null,
  refreshCookieSlot: null,
  refreshGeneration: null,
  isContextAuthoritative: false,
  creationOperationId: null,
};

function fixture(row: unknown = legacy) {
  const findUnique = vi.fn().mockResolvedValue(row);

  const tx = {
    authSession: { findUnique },
  } as unknown as Prisma.TransactionClient;

  return {
    tx,
    findUnique,
    run: (
      user: unknown = USER,
      session: unknown = SESSION,
    ) => isLockedLegacyRefreshSession(
      tx,
      user,
      session,
    ),
  };
}

describe('Legacy refresh isolation', () => {
  it('accepts a completely legacy session', async () => {
    expect(await fixture().run()).toBe(true);
  });

  it('normalizes identifiers', async () => {
    expect(await fixture().run(
      USER.toUpperCase(),
      SESSION.toUpperCase(),
    )).toBe(true);
  });

  it('rejects a missing session', async () => {
    expect(await fixture(null).run()).toBe(false);
  });

  it.each([
    { browserContextId: OTHER },
    { refreshCookieSlot: 'a'.repeat(64) },
    { refreshGeneration: 0n },
    { refreshGeneration: 1n },
    { isContextAuthoritative: true },
    { creationOperationId: OTHER },
    { id: OTHER },
    { userId: OTHER },
    { browserContextId: undefined },
    { refreshCookieSlot: undefined },
    { refreshGeneration: undefined },
    { isContextAuthoritative: undefined },
    { creationOperationId: undefined },
  ])('rejects non-legacy metadata %#', async (change) => {
    expect(await fixture({
      ...legacy,
      ...change,
    }).run()).toBe(false);
  });

  it.each([
    [null, SESSION],
    [USER, null],
    ['invalid', SESSION],
    [USER, 'invalid'],
  ])('rejects invalid identifiers', async (user, session) => {
    const f = fixture();

    expect(await f.run(user, session)).toBe(false);
    expect(f.findUnique).not.toHaveBeenCalled();
  });

  it('propagates database failures', async () => {
    const f = fixture();

    f.findUnique.mockRejectedValue(
      new Error('Synthetic database failure'),
    );

    await expect(f.run()).rejects.toThrow(
      'Synthetic database failure',
    );
  });
});
