import { describe, expect, it, vi } from 'vitest';

import {
  BrowserCoordinationMetadataError,
  parseBrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

import {
  BROWSER_COORDINATION_STORAGE_KEY,
  BrowserCoordinationStorage,
} from './browser-coordination-storage';

const fixture = {
  version: 1,
  context: {
    slot: 'a'.repeat(64),
    revision: '2',
    expiresAt: '2027-01-14T00:00:00.000Z',
  },
  operation: {
    id: '11111111-1111-4111-8111-111111111111',
    kind: 'EMAIL_LOGIN',
    slot: 'b'.repeat(64),
    expiresAt: '2026-12-16T00:00:00.000Z',
  },
  refresh: {
    slot: 'c'.repeat(64),
    generation: '0',
    expiresAt: '2027-01-14T00:00:00.000Z',
  },
};

function reject(value: unknown): void {
  expect(() => parseBrowserCoordinationMetadata(value))
    .toThrow(BrowserCoordinationMetadataError);
}

describe('browser coordination metadata', () => {
  it('accepts and freezes the exact metadata structure', () => {
    const parsed = parseBrowserCoordinationMetadata(fixture);

    expect(parsed).toEqual(fixture);

    for (const value of [
      parsed,
      parsed.context,
      parsed.operation,
      parsed.refresh,
    ]) {
      expect(Object.isFrozen(value)).toBe(true);
    }
  });

  it('accepts a context without an operation or refresh reference', () => {
    const value = {
      ...fixture,
      operation: null,
      refresh: null,
    };

    expect(parseBrowserCoordinationMetadata(value)).toEqual(value);
  });

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_CHALLENGE',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('accepts supported operation kind %s', kind => {
    expect(parseBrowserCoordinationMetadata({
      ...fixture,
      operation: { ...fixture.operation, kind },
    }).operation?.kind).toBe(kind);
  });

  it.each([
    null, undefined, [], true, false, 1, 'invalid',
  ])('rejects invalid metadata %#', value => reject(value));

  it.each([0, 2, '1', null])(
    'rejects unsupported version %#',
    version => reject({ ...fixture, version }),
  );

  it.each([
    '', '-1', '01', '1.0', '1\n',
    '9223372036854775808', 2, null,
  ])('rejects invalid revision %#', revision => {
    reject({
      ...fixture,
      context: { ...fixture.context, revision },
    });
  });

  it.each([
    '0', '1', '9223372036854775807',
  ])('accepts canonical revision %s', revision => {
    expect(parseBrowserCoordinationMetadata({
      ...fixture,
      context: { ...fixture.context, revision },
    }).context.revision).toBe(revision);
  });

  it.each([
    '', 'A'.repeat(64), 'a'.repeat(63),
    'a'.repeat(65), 'g'.repeat(64), null,
  ])('rejects invalid slot %#', slot => {
    reject({
      ...fixture,
      context: { ...fixture.context, slot },
    });
  });

  it.each([
    '',
    '2026-12-15',
    '2026-12-15T05:30:00+05:30',
    '2026-02-30T00:00:00.000Z',
    '2026-12-15T00:00:00Z',
    null,
  ])('rejects invalid timestamp %#', expiresAt => {
    reject({
      ...fixture,
      context: { ...fixture.context, expiresAt },
    });
  });

  it.each([
    'SESSION_LOGOUT',
    'PASSWORD_RESET',
    'SESSION_RECOVERY',
    'UNKNOWN',
    null,
  ])('rejects unsupported operation kind %#', kind => {
    reject({
      ...fixture,
      operation: { ...fixture.operation, kind },
    });
  });

  it.each([
    'accessToken',
    'refreshToken',
    'password',
    'credential',
    'recoveryCredential',
    'browserBinding',
    'nonce',
    'token',
    'email',
    'userId',
  ])('rejects unauthorized stored field %s', field => {
    reject({ ...fixture, [field]: 'synthetic-value' });

    for (const section of [
      'context', 'operation', 'refresh',
    ] as const) {
      reject({
        ...fixture,
        [section]: {
          ...fixture[section],
          [field]: 'synthetic-value',
        },
      });
    }
  });

  it('rejects overlapping context and operation slots', () => {
    reject({
      ...fixture,
      operation: {
        ...fixture.operation,
        slot: fixture.context.slot,
      },
    });
  });

  it('rejects overlapping operation and refresh slots', () => {
    reject({
      ...fixture,
      refresh: {
        ...fixture.refresh,
        slot: fixture.operation.slot,
      },
    });
  });

  it('rejects overlapping context and refresh slots', () => {
    reject({
      ...fixture,
      refresh: {
        ...fixture.refresh,
        slot: fixture.context.slot,
      },
    });
  });

  it('rejects accessors without executing them', () => {
    const getter = vi.fn(() => fixture.context);

    const value = Object.defineProperty(
      { ...fixture },
      'context',
      { enumerable: true, get: getter },
    );

    reject(value);
    expect(getter).not.toHaveBeenCalled();
  });

  it('rejects unexpected symbol properties', () => {
    reject({
      ...fixture,
      [Symbol('unexpected')]: true,
    });
  });

  it('rejects inherited metadata', () => {
    reject(Object.create(fixture));
  });

  it('retains expired metadata for authoritative reconciliation', () => {
    const value = {
      ...fixture,
      context: {
        ...fixture.context,
        expiresAt: '2020-01-01T00:00:00.000Z',
      },
    };

    expect(parseBrowserCoordinationMetadata(value)).toEqual(value);
  });
});

describe('browser coordination storage', () => {
  function createStorage(initial: string | null = null) {
    let raw = initial;

    const storage = {
      getItem: vi.fn((_key: string) => raw),
      setItem: vi.fn((_key: string, value: string) => {
        raw = value;
      }),
    };

    return {
      storage,
      adapter: new BrowserCoordinationStorage(storage),
    };
  }

  it('distinguishes absent metadata', () => {
    expect(createStorage().adapter.read()).toEqual({
      kind: 'EMPTY',
    });
  });

  it('persists and reads exact validated metadata', () => {
    const { adapter, storage } = createStorage();

    expect(adapter.write(fixture)).toBe('SAVED');

    expect(storage.setItem).toHaveBeenCalledWith(
      BROWSER_COORDINATION_STORAGE_KEY,
      JSON.stringify(fixture),
    );

    expect(adapter.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: fixture,
    });
  });

  it.each([
    '', '{', 'null', '[]', '{}', 'x'.repeat(4097),
  ])('rejects malformed stored metadata %#', raw => {
    const { adapter, storage } = createStorage(raw);

    expect(adapter.read()).toEqual({ kind: 'INVALID' });
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('does not overwrite storage with invalid metadata', () => {
    const { adapter, storage } = createStorage();

    expect(adapter.write({
      ...fixture,
      accessToken: 'synthetic-secret',
    })).toBe('INVALID');

    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('reports inaccessible storage without claiming absence', () => {
    const { adapter, storage } = createStorage();

    storage.getItem.mockImplementation(() => {
      throw new Error('Storage unavailable');
    });

    expect(adapter.read()).toEqual({ kind: 'UNAVAILABLE' });
  });

  it('treats failed writes as unconfirmed', () => {
    const { adapter, storage } = createStorage();

    storage.setItem.mockImplementation(() => {
      throw new Error('Write failed');
    });

    expect(adapter.write(fixture)).toBe('UNCONFIRMED');
  });

  it('requires successful readback', () => {
    const { adapter, storage } = createStorage();

    storage.getItem.mockReturnValue(null);

    expect(adapter.write(fixture)).toBe('UNCONFIRMED');
  });

  it('rejects unconfirmed readback after a write', () => {
    const { adapter, storage } = createStorage();

    storage.getItem.mockImplementation(() => {
      throw new Error('Readback unavailable');
    });

    expect(adapter.write(fixture)).toBe('UNCONFIRMED');
  });
});
