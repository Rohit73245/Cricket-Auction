import { describe, expect, it, vi } from 'vitest';

import type { BrowserAuthLock } from './browser-auth-lock';

import { BrowserCoordinationStorage } from './browser-coordination-storage';

import { BrowserStartupReadiness } from './browser-startup-readiness';

import {
  acceptLogoutPreparationMetadata,
  beginLogoutPreparationMetadata,
  parseBrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

const NOW = Date.parse('2026-12-19T12:00:00.000Z');
const FUTURE = '2026-12-20T12:00:00.000Z';
const PAST = '2026-12-18T12:00:00.000Z';

const requestId = '11111111-1111-4111-8111-111111111111';
const operationId = '22222222-2222-4222-8222-222222222222';

function stableMetadata() {
  return parseBrowserCoordinationMetadata({
    version: 2,
    context: {
      slot: 'a'.repeat(64),
      revision: '7',
      expiresAt: FUTURE,
    },
    preparation: null,
    operation: null,
    refresh: {
      slot: 'b'.repeat(64),
      generation: '4',
      expiresAt: FUTURE,
    },
  });
}

function preparation() {
  return beginLogoutPreparationMetadata(stableMetadata(), requestId);
}

function operation() {
  return acceptLogoutPreparationMetadata(preparation(), {
    requestId,
    operationId,
    kind: 'SESSION_LOGOUT',
    operationSlot: 'c'.repeat(64),
    expiresAt: FUTURE,
  });
}

function fixture(metadata: unknown, now = NOW, busy = false) {
  const getItem = vi.fn(() => (metadata === null ? null : JSON.stringify(metadata)));

  const setItem = vi.fn();

  const storage = new BrowserCoordinationStorage({
    getItem,
    setItem,
  });

  const lock = {
    run: async <T>(callback: () => Promise<T>) =>
      busy
        ? { kind: 'BUSY' as const }
        : {
            kind: 'COMPLETED' as const,
            value: await callback(),
          },
  } as unknown as BrowserAuthLock;

  const readiness = new BrowserStartupReadiness(lock, storage, () => now);

  return {
    readiness,
    storage,
    getItem,
    setItem,
  };
}

describe('Logout-specific startup readiness', () => {
  it('recognizes a durable logout preparation after reload', async () => {
    const f = fixture(preparation());

    expect(f.storage.read().kind).toBe('INVALID');

    expect(await f.readiness.inspect()).toEqual({
      kind: 'COMPLETED',
      value: 'LOGOUT_PREPARATION_RECOVERY_REQUIRED',
    });

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('recognizes an unresolved logout operation after reload', async () => {
    const f = fixture(operation());

    expect(f.storage.read().kind).toBe('INVALID');

    expect(await f.readiness.inspect()).toEqual({
      kind: 'COMPLETED',
      value: 'LOGOUT_OPERATION_RECOVERY_REQUIRED',
    });

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it.each([preparation(), operation()])(
    'keeps an expired logout context restricted',
    async (metadata) => {
      const f = fixture({
        ...metadata,
        context: {
          ...metadata.context,
          expiresAt: PAST,
        },
      });

      expect(await f.readiness.inspect()).toEqual({
        kind: 'COMPLETED',
        value: 'RECOVERY_REQUIRED',
      });

      expect(f.setItem).not.toHaveBeenCalled();
    },
  );

  it('keeps an expired logout operation restricted', async () => {
    const stored = operation();

    const f = fixture({
      ...stored,
      operation: {
        ...stored.operation,
        expiresAt: PAST,
      },
    });

    expect(await f.readiness.inspect()).toEqual({
      kind: 'COMPLETED',
      value: 'RECOVERY_REQUIRED',
    });

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it.each([
    [preparation(), 'LOGOUT_PREPARATION_RECOVERY_REQUIRED'],
    [operation(), 'LOGOUT_OPERATION_RECOVERY_REQUIRED'],
  ] as const)(
    'does not convert expired refresh metadata into ordinary restoration',
    async (stored, expected) => {
      const f = fixture({
        ...stored,
        refresh: {
          ...stored.refresh,
          expiresAt: PAST,
        },
      });

      expect(await f.readiness.inspect()).toEqual({
        kind: 'COMPLETED',
        value: expected,
      });

      expect(f.setItem).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      ...preparation(),
      refresh: null,
    },
    {
      ...preparation(),
      preparation: {
        requestId,
        kind: 'SESSION_LOGOUT',
        contextRevision: '8',
      },
    },
    {
      ...operation(),
      preparation: preparation().preparation,
    },
    {
      ...operation(),
      operation: {
        ...operation().operation,
        id: 'invalid',
      },
    },
  ])('rejects malformed logout-specific metadata', async (stored) => {
    const f = fixture(stored);

    expect(await f.readiness.inspect()).toEqual({
      kind: 'COMPLETED',
      value: 'RECOVERY_REQUIRED',
    });

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('preserves ordinary session restoration classification', async () => {
    const f = fixture(stableMetadata());

    expect(await f.readiness.inspect()).toEqual({
      kind: 'COMPLETED',
      value: 'RESTORATION_REQUIRED',
    });

    expect(f.getItem).toHaveBeenCalledTimes(1);
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('preserves ordinary empty-storage startup classification', async () => {
    const f = fixture(null);

    expect(await f.readiness.inspect()).toEqual({
      kind: 'COMPLETED',
      value: 'CONTEXT_REQUIRED',
    });

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('keeps unavailable storage restricted', async () => {
    const f = fixture(preparation());

    f.getItem.mockImplementation(() => {
      throw new Error('Storage unavailable');
    });

    expect(await f.readiness.inspect()).toEqual({
      kind: 'COMPLETED',
      value: 'RECOVERY_REQUIRED',
    });

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('does not inspect logout metadata without the shared lock', async () => {
    const f = fixture(operation(), NOW, true);

    expect(await f.readiness.inspect()).toEqual({
      kind: 'BUSY',
    });

    expect(f.getItem).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('keeps an invalid security clock restricted', async () => {
    const f = fixture(preparation(), NaN);

    expect(await f.readiness.inspect()).toEqual({
      kind: 'COMPLETED',
      value: 'RECOVERY_REQUIRED',
    });

    expect(f.setItem).not.toHaveBeenCalled();
  });
});
