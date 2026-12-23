import { describe, expect, it, vi } from 'vitest';

import {
  acceptResolvedExpiredLogoutMetadata,
  acceptAcknowledgedLogoutMetadata,
  parseBrowserLogoutMetadata,
  parseBrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

import {
  BrowserCoordinationStorage,
  BROWSER_COORDINATION_STORAGE_KEY,
} from './browser-coordination-storage';

const now = Date.parse('2026-12-23T05:00:00.000Z');

const original = parseBrowserLogoutMetadata({
  version: 2,
  context: {
    slot: 'a'.repeat(64),
    revision: '4',
    expiresAt: '2027-01-20T11:47:26.000Z',
  },
  operation: {
    id: '12345678-1234-4234-8234-123456789abc',
    kind: 'SESSION_LOGOUT',
    slot: 'b'.repeat(64),
    expiresAt: '2026-12-22T12:08:32.000Z',
  },
  preparation: null,
  refresh: {
    slot: 'c'.repeat(64),
    generation: '1',
    expiresAt: '2027-01-20T11:47:26.000Z',
  },
});

if (original.operation === null) {
  throw new Error('Invalid test fixture.');
}

const operation = original.operation;

const receipt = {
  operationId: operation.id,
  contextRevision: '5',
};

const candidate = parseBrowserCoordinationMetadata({
  version: 2,
  context: {
    ...original.context,
    revision: '5',
  },
  operation: null,
  preparation: null,
  refresh: null,
});

function setup(
  initial: unknown = original,
  available = true,
) {
  let raw: string | null =
    initial === null ? null : JSON.stringify(initial);

  const getItem = vi.fn((_key: string) => raw);

  const setItem = vi.fn((_key: string, value: string) => {
    raw = value;
  });

  const storage = new BrowserCoordinationStorage(
    { getItem, setItem },
    () => available,
  );

  return {
    storage,
    getItem,
    setItem,
    raw: () => raw,
  };
}

describe('expired logout resolution metadata', () => {
  it('accepts an exact expired logout resolution receipt', () => {
    expect(
      acceptResolvedExpiredLogoutMetadata(
        original,
        receipt,
        now,
      ),
    ).toEqual(candidate);
  });

  it('preserves context identity and absolute expiry', () => {
    const result = acceptResolvedExpiredLogoutMetadata(
      original,
      receipt,
      now,
    );

    expect(result.context.slot).toBe(original.context.slot);

    expect(result.context.expiresAt).toBe(
      original.context.expiresAt,
    );

    expect(result.context.revision).toBe('5');
    expect(result.refresh).toBeNull();
    expect(result.operation).toBeNull();
    expect(result.preparation).toBeNull();
  });

  it('accepts the exact inclusive operation expiry boundary', () => {
    expect(
      acceptResolvedExpiredLogoutMetadata(
        original,
        receipt,
        Date.parse(operation.expiresAt),
      ),
    ).toEqual(candidate);
  });

  it('rejects an operation that has not expired', () => {
    expect(() =>
      acceptResolvedExpiredLogoutMetadata(
        original,
        receipt,
        Date.parse(operation.expiresAt) - 1,
      ),
    ).toThrow();
  });

  it('rejects context expiry at the exact boundary', () => {
    expect(() =>
      acceptResolvedExpiredLogoutMetadata(
        original,
        receipt,
        Date.parse(original.context.expiresAt),
      ),
    ).toThrow();
  });

  it('rejects expired retained refresh metadata', () => {
    const expiredRefresh = parseBrowserLogoutMetadata({
      ...original,
      refresh: {
        ...original.refresh,
        expiresAt: new Date(now).toISOString(),
      },
    });

    expect(() =>
      acceptResolvedExpiredLogoutMetadata(
        expiredRefresh,
        receipt,
        now,
      ),
    ).toThrow();
  });

  it('rejects preparation-only metadata', () => {
    const preparation = parseBrowserLogoutMetadata({
      ...original,
      operation: null,
      preparation: {
        requestId: 'abcdef12-1234-4234-8234-123456789abc',
        kind: 'SESSION_LOGOUT',
        contextRevision: '4',
      },
    });

    expect(() =>
      acceptResolvedExpiredLogoutMetadata(
        preparation,
        receipt,
        now,
      ),
    ).toThrow();
  });

  it.each([
    ['unchanged revision', '4'],
    ['older revision', '3'],
    ['multiple revision advance', '6'],
    ['noncanonical revision', '05'],
    ['numeric revision', 5],
    ['invalid revision', 'invalid'],
  ])('rejects %s', (_label, revision) => {
    expect(() =>
      acceptResolvedExpiredLogoutMetadata(
        original,
        {
          ...receipt,
          contextRevision: revision,
        },
        now,
      ),
    ).toThrow();
  });

  it('rejects mismatched operation identification', () => {
    expect(() =>
      acceptResolvedExpiredLogoutMetadata(
        original,
        {
          ...receipt,
          operationId:
            '87654321-1234-4234-8234-123456789abc',
        },
        now,
      ),
    ).toThrow();
  });

  it('rejects unexpected receipt properties', () => {
    expect(() =>
      acceptResolvedExpiredLogoutMetadata(
        original,
        {
          ...receipt,
          acknowledgedAt: new Date(now).toISOString(),
        },
        now,
      ),
    ).toThrow();
  });

  it('rejects missing receipt properties', () => {
    expect(() =>
      acceptResolvedExpiredLogoutMetadata(
        original,
        { operationId: operation.id },
        now,
      ),
    ).toThrow();
  });

  it.each([
    NaN,
    Infinity,
    -1,
    now + 0.5,
  ])('rejects invalid clock value %s', clock => {
    expect(() =>
      acceptResolvedExpiredLogoutMetadata(
        original,
        receipt,
        clock,
      ),
    ).toThrow();
  });

  it('does not reinterpret resolution as acknowledgement', () => {
    expect(() =>
      acceptAcknowledgedLogoutMetadata(
        original,
        receipt,
      ),
    ).toThrow();
  });

  it('preserves the original metadata object', () => {
    const before = JSON.stringify(original);

    acceptResolvedExpiredLogoutMetadata(
      original,
      receipt,
      now,
    );

    expect(JSON.stringify(original)).toBe(before);
  });
});

describe('expired logout resolution persistence', () => {
  it('persists and verifies the exact final anonymous metadata', () => {
    const f = setup();

    expect(
      f.storage.resolveExpiredLogout(
        original,
        receipt,
        now,
      ),
    ).toBe('SAVED');

    expect(f.setItem).toHaveBeenCalledExactlyOnceWith(
      BROWSER_COORDINATION_STORAGE_KEY,
      JSON.stringify(candidate),
    );

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: candidate,
    });
  });

  it('preserves a newer logout marker', () => {
    const newer = parseBrowserLogoutMetadata({
      ...original,
      context: {
        ...original.context,
        revision: '6',
      },
    });

    const f = setup(newer);

    expect(
      f.storage.resolveExpiredLogout(
        original,
        receipt,
        now,
      ),
    ).toBe('UNCONFIRMED');

    expect(f.setItem).not.toHaveBeenCalled();
    expect(f.raw()).toBe(JSON.stringify(newer));
  });

  it('preserves a different operation at the same revision', () => {
    const different = parseBrowserLogoutMetadata({
      ...original,
      operation: {
        ...operation,
        id: '87654321-1234-4234-8234-123456789abc',
      },
    });

    const f = setup(different);

    expect(
      f.storage.resolveExpiredLogout(
        original,
        receipt,
        now,
      ),
    ).toBe('UNCONFIRMED');

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('preserves a different refresh slot at the same revision', () => {
    const different = parseBrowserLogoutMetadata({
      ...original,
      refresh: {
        ...original.refresh,
        slot: 'd'.repeat(64),
      },
    });

    const f = setup(different);

    expect(
      f.storage.resolveExpiredLogout(
        original,
        receipt,
        now,
      ),
    ).toBe('UNCONFIRMED');

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('preserves independently established stable metadata', () => {
    const stable = parseBrowserCoordinationMetadata({
      ...candidate,
      context: {
        ...candidate.context,
        revision: '7',
      },
      refresh: {
        ...original.refresh,
        slot: 'd'.repeat(64),
      },
    });

    const f = setup(stable);

    expect(
      f.storage.resolveExpiredLogout(
        original,
        receipt,
        now,
      ),
    ).toBe('UNCONFIRMED');

    expect(f.setItem).not.toHaveBeenCalled();
    expect(f.raw()).toBe(JSON.stringify(stable));
  });

  it('does not recreate missing coordination metadata', () => {
    const f = setup(null);

    expect(
      f.storage.resolveExpiredLogout(
        original,
        receipt,
        now,
      ),
    ).toBe('UNCONFIRMED');

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('rejects a mismatched receipt before storage mutation', () => {
    const f = setup();

    expect(
      f.storage.resolveExpiredLogout(
        original,
        {
          ...receipt,
          contextRevision: '6',
        },
        now,
      ),
    ).toBe('INVALID');

    expect(f.setItem).not.toHaveBeenCalled();
    expect(f.raw()).toBe(JSON.stringify(original));
  });

  it('fails closed when storage is unavailable', () => {
    const f = setup(original, false);

    expect(
      f.storage.resolveExpiredLogout(
        original,
        receipt,
        now,
      ),
    ).toBe('UNAVAILABLE');

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('fails closed when storage reading throws', () => {
    const f = setup();

    f.getItem.mockImplementation(() => {
      throw new Error('read unavailable');
    });

    expect(
      f.storage.resolveExpiredLogout(
        original,
        receipt,
        now,
      ),
    ).toBe('UNAVAILABLE');

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('does not report success after a failed write', () => {
    const f = setup();

    f.setItem.mockImplementation(() => {
      throw new Error('write unavailable');
    });

    expect(
      f.storage.resolveExpiredLogout(
        original,
        receipt,
        now,
      ),
    ).toBe('UNCONFIRMED');
  });

  it('does not report success without exact readback', () => {
    const f = setup();

    f.setItem.mockImplementation(() => {});

    expect(
      f.storage.resolveExpiredLogout(
        original,
        receipt,
        now,
      ),
    ).toBe('UNCONFIRMED');

    expect(f.raw()).toBe(JSON.stringify(original));
  });

  it('does not report success when post-write reading fails', () => {
    const f = setup();

    f.getItem
      .mockReturnValueOnce(JSON.stringify(original))
      .mockImplementation(() => {
        throw new Error('readback unavailable');
      });

    expect(
      f.storage.resolveExpiredLogout(
        original,
        receipt,
        now,
      ),
    ).toBe('UNCONFIRMED');

    expect(f.raw()).toBe(JSON.stringify(candidate));
  });

  it('never overwrites already resolved stable metadata on retry', () => {
    const f = setup(candidate);

    expect(
      f.storage.resolveExpiredLogout(
        original,
        receipt,
        now,
      ),
    ).toBe('UNCONFIRMED');

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('allows exact persistence retry while the original remains', () => {
    const f = setup();

    f.setItem.mockImplementationOnce(() => {
      throw new Error('first write failed');
    });

    expect(
      f.storage.resolveExpiredLogout(
        original,
        receipt,
        now,
      ),
    ).toBe('UNCONFIRMED');

    expect(
      f.storage.resolveExpiredLogout(
        original,
        receipt,
        now,
      ),
    ).toBe('SAVED');

    expect(f.raw()).toBe(JSON.stringify(candidate));
  });

  it('does not permit ordinary storage writes over logout metadata', () => {
    const f = setup();

    expect(f.storage.write(candidate)).toBe('INVALID');

    expect(f.setItem).not.toHaveBeenCalled();
    expect(f.raw()).toBe(JSON.stringify(original));
  });
});
