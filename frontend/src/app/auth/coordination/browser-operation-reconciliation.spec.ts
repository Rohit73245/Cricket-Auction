import { describe, expect, it, vi } from 'vitest';
import { of, throwError } from 'rxjs';

import {
  BrowserAuthLock,
  BROWSER_AUTH_LOCK_NAME,
} from './browser-auth-lock';

import {
  BrowserCoordinationStorage,
} from './browser-coordination-storage';

import {
  BrowserOperationReconciliation,
} from './browser-operation-reconciliation';

import type {
  CoordinatedAuthApiService,
} from '../services/coordinated-auth-api.service';

const METADATA = {
  version: 2,
  preparation: null,
  context: {
    slot: 'a'.repeat(64),
    revision: '2',
    expiresAt: '2027-01-01T00:00:00.000Z',
  },
  operation: {
    id: '18000000-0000-4000-8000-000000000001',
    kind: 'EMAIL_LOGIN',
    slot: 'b'.repeat(64),
    expiresAt: '2026-12-16T00:00:00.000Z',
  },
  refresh: {
    slot: 'c'.repeat(64),
    generation: '1',
    expiresAt: '2027-01-01T00:00:00.000Z',
  },
};

const REQUIRED = {
  kind: 'COMPLETED',
  value: { kind: 'RECOVERY_REQUIRED' },
};

function fixture(initial: unknown = METADATA) {
  let raw: string | null = JSON.stringify(initial);
  let available = true;
  let now = Date.parse('2026-12-15T00:00:00.000Z');

  const adapter = {
    getItem: vi.fn(() => raw),
    setItem: vi.fn(),
  };

  const locks = {
    request: vi.fn(async (
      _name: string,
      _options: LockOptions,
      callback: (lock: Lock | null) => Promise<unknown>,
    ) => callback({
      name: BROWSER_AUTH_LOCK_NAME,
      mode: 'exclusive',
    } as Lock)),
  };

  const lock = new BrowserAuthLock(
    locks as unknown as LockManager,
    () => available,
  );

  const storage = new BrowserCoordinationStorage(
    adapter,
    () => available,
  );

  const api = {
    status: vi.fn<CoordinatedAuthApiService['status']>(
      () => of({
        outcome: 'PENDING',
        contextRevision: '2',
        originalRevision: '2',
      }),
    ),
  };

  const service = new BrowserOperationReconciliation(
    lock, storage, api, () => now,
  );

  return {
    service, api, adapter, locks,
    close: () => { available = false; },
    setRaw: (value: string | null) => { raw = value; },
    setNow: (value: number) => { now = value; },
  };
}

describe('persisted operation reconciliation', () => {
  it.each([
    ['PENDING', '2'],
    ['SESSION_COMMITTED', '3'],
    ['ACCOUNT_COMMITTED', '2'],
    ['REPLAY_REVOKED', '3'],
    ['ACKNOWLEDGED', '3'],
    ['RECOVERED', '4'],
    ['HANDED_OFF', '2'],
    ['SUPERSEDED', '5'],
    ['FAILED', '2'],
  ] as const)(
    'reports %s without changing persisted metadata',
    async (outcome, contextRevision) => {
      const kind =
        outcome === 'ACCOUNT_COMMITTED'
          ? 'GOOGLE_ENROLLMENT'
          : outcome === 'REPLAY_REVOKED'
            ? 'SESSION_REFRESH'
            : outcome === 'HANDED_OFF'
              ? 'GOOGLE_LOGIN'
              : 'EMAIL_LOGIN';
      const f = fixture({
        ...METADATA,
        operation: {
          ...METADATA.operation,
          kind,
        },
      });

      f.api.status.mockReturnValueOnce(of({
        outcome,
        contextRevision,
        originalRevision: '2',
      }));

      expect(await f.service.inspect()).toEqual({
        kind: 'COMPLETED',
        value: {
          kind: 'OPERATION_STATUS',
          operationId: METADATA.operation.id,
          outcome,
          contextRevision,
        },
      });

      expect(f.api.status).toHaveBeenCalledExactlyOnceWith({
        contextSlot: METADATA.context.slot,
        contextRevision: '2',
        operationSlot: METADATA.operation.slot,
      }, kind);

      expect(f.adapter.setItem).not.toHaveBeenCalled();
    },
  );

  it.each([
    '0', '1', '02', '-1', '2.0', '2\n',
    '9223372036854775808',
  ])('rejects invalid revision %j', async revision => {
    const f = fixture();

    f.api.status.mockReturnValueOnce(
      of({
        outcome: 'SESSION_COMMITTED',
        contextRevision: revision,
        originalRevision: '2',
      }),
    );

    expect(await f.service.inspect()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects pending status at a different revision', async () => {
    const f = fixture();

    f.api.status.mockReturnValueOnce(
      of({
        outcome: 'PENDING',
        contextRevision: '3',
        originalRevision: '2',
      }),
    );

    expect(await f.service.inspect()).toEqual(REQUIRED);
  });

  it.each([
    '0',
    '1',
    '3',
    '02',
    '2.0',
    '9223372036854775808',
  ])('rejects FAILED at inconsistent revision %s', async revision => {
    const f = fixture();

    f.api.status.mockReturnValueOnce(
      of({
        outcome: 'FAILED',
        contextRevision: revision,
        originalRevision: '2',
      }),
    );

    expect(await f.service.inspect()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it.each([
    'SESSION_REFRESH',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
  ])('rejects FAILED for operation kind %s', async kind => {
    const f = fixture({
      ...METADATA,
      operation: {
        ...METADATA.operation,
        kind,
      },
    });

    f.api.status.mockReturnValueOnce(
      of({
        outcome: 'FAILED',
        contextRevision: '2',
        originalRevision: '2',
      }),
    );

    expect(await f.service.inspect()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects FAILED after operation identity changes', async () => {
    const f = fixture();

    f.api.status.mockImplementationOnce(() => {
      f.setRaw(JSON.stringify({
        ...METADATA,
        operation: {
          ...METADATA.operation,
          id: '18000000-0000-4000-8000-000000000002',
        },
      }));

      return of({
        outcome: 'FAILED',
        contextRevision: '2',
        originalRevision: '2',
      });
    });

    expect(await f.service.inspect()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects FAILED after refresh metadata changes', async () => {
    const f = fixture();

    f.api.status.mockImplementationOnce(() => {
      f.setRaw(JSON.stringify({
        ...METADATA,
        refresh: {
          ...METADATA.refresh,
          generation: '2',
        },
      }));

      return of({
        outcome: 'FAILED',
        contextRevision: '2',
        originalRevision: '2',
      });
    });

    expect(await f.service.inspect()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects FAILED after operation expiry', async () => {
    const f = fixture();

    f.api.status.mockImplementationOnce(() => {
      f.setNow(Date.parse(METADATA.operation.expiresAt));

      return of({
        outcome: 'FAILED',
        contextRevision: '2',
        originalRevision: '2',
      });
    });

    expect(await f.service.inspect()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('preserves metadata during repeated FAILED inspection', async () => {
    const f = fixture();

    f.api.status.mockReturnValue(
      of({
        outcome: 'FAILED',
        contextRevision: '2',
        originalRevision: '2',
      }),
    );

    const first = await f.service.inspect();
    const second = await f.service.inspect();

    expect(first).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'OPERATION_STATUS',
        operationId: METADATA.operation.id,
        outcome: 'FAILED',
        contextRevision: '2',
      },
    });

    expect(second).toEqual(first);
    expect(f.api.status).toHaveBeenCalledTimes(2);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('blocks missing operation references', async () => {
    const f = fixture({
      ...METADATA,
      operation: null,
    });

    expect(await f.service.inspect()).toEqual(REQUIRED);
    expect(f.api.status).not.toHaveBeenCalled();
  });

  it('blocks expired operation references', async () => {
    const f = fixture();

    f.setNow(Date.parse(METADATA.operation.expiresAt));

    expect(await f.service.inspect()).toEqual(REQUIRED);
    expect(f.api.status).not.toHaveBeenCalled();
  });

  it('rejects metadata changed during status inspection', async () => {
    const f = fixture();

    f.api.status.mockImplementationOnce(() => {
      f.setRaw(JSON.stringify({
        ...METADATA,
        context: {
          ...METADATA.context,
          revision: '3',
        },
      }));

      return of({
        outcome: 'SESSION_COMMITTED',
        contextRevision: '3',
        originalRevision: '2',
      });
    });

    expect(await f.service.inspect()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects expiry during status inspection', async () => {
    const f = fixture();

    f.api.status.mockImplementationOnce(() => {
      f.setNow(Date.parse(METADATA.operation.expiresAt));

      return of({
        outcome: 'PENDING',
        contextRevision: '2',
        originalRevision: '2',
      });
    });

    expect(await f.service.inspect()).toEqual(REQUIRED);
  });

  it('preserves metadata after failed inspection', async () => {
    const f = fixture();

    f.api.status.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.service.inspect())
      .toEqual({ kind: 'UNCONFIRMED' });

    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('does not inspect during lock contention', async () => {
    const f = fixture();

    f.locks.request.mockImplementationOnce(
      async (_name, _options, callback) => callback(null),
    );

    expect(await f.service.inspect())
      .toEqual({ kind: 'BUSY' });

    expect(f.api.status).not.toHaveBeenCalled();
  });

  it('rejects closure before lock acquisition', async () => {
    const f = fixture();

    f.close();

    expect(await f.service.inspect())
      .toEqual({ kind: 'UNAVAILABLE' });

    expect(f.api.status).not.toHaveBeenCalled();
  });

  it('rejects closure during an in-flight status request', async () => {
    const f = fixture();

    f.api.status.mockImplementationOnce(() => {
      f.close();

      return of({
        outcome: 'PENDING',
        contextRevision: '2',
        originalRevision: '2',
      });
    });

    expect(await f.service.inspect())
      .toEqual({ kind: 'UNCONFIRMED' });

    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });
});
