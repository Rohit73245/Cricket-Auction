import { describe, expect, it, vi } from 'vitest';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  LockedOperationFence,
} from '../operation/auth-operation-fencing.policy.js';

import {
  isRefreshCookieSlot,
  isCoordinatedRefreshKind,
  isRefreshGeneration,
  nextRefreshGeneration,
  verifyLockedRefreshBinding,
} from './coordinated-refresh-binding.policy.js';

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CONTEXT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OPERATION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const HASH = 'a'.repeat(64);
const SLOT = 'b'.repeat(64);
const OLD_SLOT = 'c'.repeat(64);
const MAX = 9223372036854775807n;

const fence: LockedOperationFence = {
  contextId: CONTEXT,
  operationId: OPERATION,
  kind: 'SESSION_REFRESH',
  revision: 1n,
  processingDeadlineAt: new Date(Date.now() + 10000),
};

const current = {
  sessionId: SESSION,
  userId: USER,
  contextId: CONTEXT,
  currentGeneration: 2n,
  presentedGeneration: 2n,
  currentCookieSlot: SLOT,
  presentedCookieSlot: SLOT,
  source: 'CURRENT',
};

function fixture(rows: unknown = [current]) {
  const queryRaw = vi.fn().mockResolvedValue(rows);

  const tx = {
    $queryRaw: queryRaw,
  } as unknown as Prisma.TransactionClient;

  return {
    queryRaw,
    execute(
      proof = fence,
      userId: unknown = USER,
      sessionId: unknown = SESSION,
      hash: unknown = HASH,
      slot: unknown = SLOT,
    ) {
      return verifyLockedRefreshBinding(
        tx, proof, userId, sessionId, hash, slot,
      );
    },
  };
}

describe('Coordinated refresh metadata', () => {
  it.each([
    null, undefined, 123, {}, [],
    '', 'a'.repeat(63), 'a'.repeat(65),
    'A'.repeat(64), 'g'.repeat(64),
    SLOT + '\n',
  ])('rejects invalid cookie slot %#', (value) => {
    expect(isRefreshCookieSlot(value)).toBe(false);
  });

  it('accepts canonical cookie slot', () => {
    expect(isRefreshCookieSlot(SLOT)).toBe(true);
  });

  it.each([
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('accepts operation %s', (kind) => {
    expect(isCoordinatedRefreshKind(kind)).toBe(true);
  });

  it.each([
    'EMAIL_LOGIN', 'GOOGLE_LOGIN', 'GOOGLE_CHALLENGE',
    'GOOGLE_ENROLLMENT', 'SESSION_LOGOUT',
    'PASSWORD_RESET', 'SESSION_RECOVERY',
    null, undefined,
  ])('rejects unrelated operation %#', (kind) => {
    expect(isCoordinatedRefreshKind(kind)).toBe(false);
  });

  it.each([
    -1n, MAX + 1n, 0, 1, '1', null, undefined,
  ])('rejects invalid generation %#', (value) => {
    expect(isRefreshGeneration(value)).toBe(false);
    expect(() => nextRefreshGeneration(value)).toThrow();
  });

  it.each([0n, 1n, MAX - 1n])(
    'increments generation exactly once %#',
    (value) => {
      expect(nextRefreshGeneration(value)).toBe(value + 1n);
    },
  );

  it('rejects generation overflow', () => {
    expect(isRefreshGeneration(MAX)).toBe(true);
    expect(() => nextRefreshGeneration(MAX)).toThrow();
  });
});

describe('Locked coordinated refresh binding', () => {
  it('accepts exact current credential binding', async () => {
    const f = fixture();
    const result = await f.execute();

    expect(result).toEqual(current);
    expect(Object.isFrozen(result)).toBe(true);
    expect(f.queryRaw).toHaveBeenCalledTimes(1);
  });

  it('accepts restore operation binding', async () => {
    await expect(fixture().execute({
      ...fence,
      kind: 'SESSION_RESTORE',
    })).resolves.toEqual(current);
  });

  it('accepts correctly bound historical credential', async () => {
    const historical = {
      ...current,
      source: 'HISTORICAL',
      presentedGeneration: 1n,
      presentedCookieSlot: OLD_SLOT,
    };

    await expect(fixture([historical]).execute(
      fence, USER, SESSION, HASH, OLD_SLOT,
    )).resolves.toEqual(historical);
  });

  it('rejects unknown credential', async () => {
    await expect(fixture([]).execute())
      .rejects.toMatchObject({ status: 401 });
  });

  it('rejects ambiguous credential ownership', async () => {
    await expect(fixture([current, current]).execute())
      .rejects.toMatchObject({ status: 409 });
  });

  it.each([
    { sessionId: USER },
    { userId: SESSION },
    { contextId: OPERATION },
    { presentedCookieSlot: OLD_SLOT },
    { currentCookieSlot: OLD_SLOT },
    { currentCookieSlot: 'invalid' },
    { currentGeneration: -1n },
    { currentGeneration: MAX + 1n },
    { presentedGeneration: 1n },
    { presentedGeneration: null },
    { source: 'UNKNOWN' },
    { source: 'HISTORICAL' },
    {
      source: 'HISTORICAL',
      presentedGeneration: 3n,
    },
    {
      source: 'HISTORICAL',
      presentedGeneration: 1n,
    },
  ])('rejects inconsistent binding %#', async (patch) => {
    await expect(fixture([{
      ...current,
      ...patch,
    }]).execute()).rejects.toMatchObject({ status: 409 });
  });

  it('rejects malformed inputs before querying', async () => {
    const f = fixture();

    await expect(f.execute(
      fence, USER, SESSION, 'invalid', SLOT,
    )).rejects.toMatchObject({ status: 401 });

    await expect(f.execute(
      fence, USER, SESSION, HASH, 'invalid',
    )).rejects.toMatchObject({ status: 401 });

    await expect(f.execute({
      ...fence,
      kind: 'EMAIL_LOGIN',
    })).rejects.toMatchObject({ status: 401 });

    expect(f.queryRaw).not.toHaveBeenCalled();
  });

  it('propagates database failure', async () => {
    const f = fixture();
    const error = new Error('Synthetic database failure');

    f.queryRaw.mockRejectedValueOnce(error);

    await expect(f.execute()).rejects.toBe(error);
  });
});
