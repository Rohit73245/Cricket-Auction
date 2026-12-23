import { describe, expect, it, vi } from 'vitest';

import {
  BrowserStartupReadiness,
} from './browser-startup-readiness';

import type {
  BrowserAuthLock,
} from './browser-auth-lock';

import type {
  BrowserCoordinationStorage,
} from './browser-coordination-storage';

const NOW = Date.parse('2026-12-17T00:00:00.000Z');
const FUTURE = '2027-01-16T00:00:00.000Z';
const PAST = '2026-12-16T00:00:00.000Z';

function metadata() {
  return {
    version: 2,
    context: {
      slot: 'a'.repeat(64),
      revision: '1',
      expiresAt: FUTURE,
    },
    preparation: null,
    operation: null,
    refresh: null,
  };
}

function fixture(
  value: unknown,
  now = NOW,
  lockFailure?: 'BUSY' | 'UNAVAILABLE' | 'UNCONFIRMED',
) {
  const read = vi.fn(() => value);
  const write = vi.fn();

  const run = vi.fn(async (
    action: () => Promise<unknown>,
  ) => lockFailure
    ? { kind: lockFailure }
    : { kind: 'COMPLETED', value: await action() });

  const service = new BrowserStartupReadiness(
    { run } as unknown as BrowserAuthLock,
    { read, write } as unknown as BrowserCoordinationStorage,
    () => now,
  );

  return { service, read, write, run };
}

describe('Browser startup readiness', () => {
  const cases = [
    ['EMPTY', 'CONTEXT_REQUIRED'],
    ['INVALID', 'RECOVERY_REQUIRED'],
    ['UNAVAILABLE', 'RECOVERY_REQUIRED'],
  ] as const;

  it.each(cases)('classifies %s safely', async (kind, expected) => {
    const f = fixture({ kind });

    expect(await f.service.inspect()).toEqual({
      kind: 'COMPLETED',
      value: expected,
    });

    expect(f.write).not.toHaveBeenCalled();
  });

  const availableCases = [
    [
      'active context',
      metadata(),
      'CONTEXT_AVAILABLE',
    ],
    [
      'prepared context',
      {
        ...metadata(),
        context: { ...metadata().context, revision: '0' },
      },
      'CONTEXT_CONFIRMATION_REQUIRED',
    ],
    [
      'expired context',
      {
        ...metadata(),
        context: { ...metadata().context, expiresAt: PAST },
      },
      'RECOVERY_REQUIRED',
    ],
    [
      'pending preparation',
      {
        ...metadata(),
        preparation: {
          requestId: '12345678-1234-4234-8234-123456789abc',
          kind: 'EMAIL_LOGIN',
          contextRevision: '1',
        },
      },
      'PREPARATION_RECOVERY_REQUIRED',
    ],
    [
      'unresolved operation',
      {
        ...metadata(),
        operation: {
          id: '12345678-1234-4234-8234-123456789abc',
          kind: 'EMAIL_LOGIN',
          slot: 'b'.repeat(64),
          expiresAt: FUTURE,
        },
      },
      'OPERATION_RECOVERY_REQUIRED',
    ],
    [
      'refresh reference',
      {
        ...metadata(),
        refresh: {
          slot: 'c'.repeat(64),
          generation: '0',
          expiresAt: FUTURE,
        },
      },
      'RESTORATION_REQUIRED',
    ],
    [
      'expired refresh reference',
      {
        ...metadata(),
        refresh: {
          slot: 'c'.repeat(64),
          generation: '0',
          expiresAt: PAST,
        },
      },
      'RECOVERY_REQUIRED',
    ],
  ] as const;

  it.each(availableCases)(
    'classifies %s without mutation',
    async (_name, stored, expected) => {
      const f = fixture({
        kind: 'AVAILABLE',
        metadata: stored,
      });

      expect(await f.service.inspect()).toEqual({
        kind: 'COMPLETED',
        value: expected,
      });

      expect(f.write).not.toHaveBeenCalled();
      expect(f.run).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    'BUSY', 'UNAVAILABLE', 'UNCONFIRMED',
  ] as const)('preserves lock failure %s', async kind => {
    const f = fixture({ kind: 'EMPTY' }, NOW, kind);

    expect(await f.service.inspect()).toEqual({ kind });
    expect(f.read).not.toHaveBeenCalled();
    expect(f.write).not.toHaveBeenCalled();
  });

  it.each([NaN, Infinity, -1])(
    'rejects invalid clock %s',
    async now => {
      const f = fixture({ kind: 'EMPTY' }, now);

      expect(await f.service.inspect()).toEqual({
        kind: 'COMPLETED',
        value: 'RECOVERY_REQUIRED',
      });
    },
  );

  it('reads fresh metadata on every inspection', async () => {
    const f = fixture({ kind: 'EMPTY' });

    await f.service.inspect();

    f.read.mockReturnValue({
      kind: 'AVAILABLE',
      metadata: metadata(),
    });

    expect(await f.service.inspect()).toEqual({
      kind: 'COMPLETED',
      value: 'CONTEXT_AVAILABLE',
    });

    expect(f.read).toHaveBeenCalledTimes(2);
    expect(f.write).not.toHaveBeenCalled();
  });
});


describe('Startup readiness defensive validation', () => {
  it.each([
    {
      ...metadata(),
      context: {
        ...metadata().context,
        revision: 'invalid',
      },
    },
    {
      ...metadata(),
      context: {
        ...metadata().context,
        expiresAt: 'invalid',
      },
    },
    {
      ...metadata(),
      unexpectedCredential: 'not-allowed',
    },
    {
      ...metadata(),
      context: {
        ...metadata().context,
        revision: '0',
      },
      operation: {
        id: '12345678-1234-4234-8234-123456789abc',
        kind: 'EMAIL_LOGIN',
        slot: 'b'.repeat(64),
        expiresAt: FUTURE,
      },
    },
    {
      ...metadata(),
      context: {
        ...metadata().context,
        revision: '0',
      },
      refresh: {
        slot: 'c'.repeat(64),
        generation: '0',
        expiresAt: FUTURE,
      },
    },
    {
      ...metadata(),
      operation: {
        id: '12345678-1234-4234-8234-123456789abc',
        kind: 'UNKNOWN_OPERATION',
        slot: 'b'.repeat(64),
        expiresAt: FUTURE,
      },
    },
    {
      ...metadata(),
      preparation: {
        requestId: '12345678-1234-4234-8234-123456789abc',
        kind: 'EMAIL_LOGIN',
        contextRevision: '2',
      },
    },
  ])('rejects inconsistent metadata %#', async stored => {
    const f = fixture({
      kind: 'AVAILABLE',
      metadata: stored,
    });

    expect(await f.service.inspect()).toEqual({
      kind: 'COMPLETED',
      value: 'RECOVERY_REQUIRED',
    });

    expect(f.write).not.toHaveBeenCalled();
  });

  it('accepts valid legacy version-one metadata', async () => {
    const { preparation, ...rest } = metadata();

    const f = fixture({
      kind: 'AVAILABLE',
      metadata: { ...rest, version: 1 },
    });

    expect(await f.service.inspect()).toEqual({
      kind: 'COMPLETED',
      value: 'CONTEXT_AVAILABLE',
    });

    expect(f.write).not.toHaveBeenCalled();
  });
});
