import { map } from 'rxjs';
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
  BrowserSessionReconciliation,
} from './browser-session-reconciliation';

import type {
  CoordinatedAuthApiService,
} from '../services/coordinated-auth-api.service';

const ID = '18000000-0000-4000-8000-000000000001';

const EXPIRY = '2027-01-14T00:00:00.000Z';

const METADATA = {
  version: 2,
  preparation: null,
  context: {
    slot: 'a'.repeat(64),
    revision: '2',
    expiresAt: EXPIRY,
  },
  operation: {
    id: ID,
    kind: 'EMAIL_LOGIN',
    slot: 'b'.repeat(64),
    expiresAt: '2026-12-16T00:00:00.000Z',
  },
  refresh: null,
};

const RESPONSE = {
  operationId: ID,
  userId: '18000000-0000-4000-8000-000000000003',
  sessionId: '18000000-0000-4000-8000-000000000004',
  contextRevision: '3',
  contextExpiresAt: EXPIRY,
  sessionCreatedAt: '2026-12-15T00:00:00.000Z',
  sessionExpiresAt: EXPIRY,
  refreshCookieSlot: 'c'.repeat(64),
  refreshGeneration: '0',
};

const ACKNOWLEDGED = {
  outcome: 'ACKNOWLEDGED' as const,
  contextRevision: '3',
  originalRevision: '2',
};

const COMMITTED = {
  outcome: 'SESSION_COMMITTED' as const,
  contextRevision: '3',
  originalRevision: '2',
};

const REQUIRED = {
  kind: 'COMPLETED',
  value: { kind: 'RECOVERY_REQUIRED' },
};

const SUCCESS = {
  kind: 'COMPLETED',
  value: {
    kind: 'SESSION_METADATA_RECONCILED',
    operationId: ID,
    contextRevision: '3',
  },
};

function fixture(initial: unknown = METADATA) {
  let raw = JSON.stringify(initial);
  let available = true;
  let now = Date.parse('2026-12-15T01:00:00.000Z');

  const adapter = {
    getItem: vi.fn(() => raw),
    setItem: vi.fn((_key: string, value: string) => {
      raw = value;
    }),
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

  const notification = {
    publish: vi.fn(() => true),
  };

  const api = {
    status: vi.fn<CoordinatedAuthApiService['status']>(
      () => of(ACKNOWLEDGED),
    ),
    acknowledge:
      vi.fn<CoordinatedAuthApiService['acknowledge']>(
        () => of({
          acknowledged: true,
          outcome: 'SESSION',
        }),
      ),
    reconcileSession:
      vi.fn<CoordinatedAuthApiService['reconcileSession']>(
        () => of(RESPONSE),
      ),
  };

  const service = new BrowserSessionReconciliation(
    lock, storage, notification, api, () => now,
  );

  return {
    service, api, adapter, notification, locks,
    reconcile: () => service.reconcile(ID),
    acknowledge: () => service.acknowledgeAndReconcile(ID),
    stored: () => JSON.parse(raw),
    close: () => { available = false; },
    expire: () => {
      now = Date.parse(METADATA.operation.expiresAt);
    },
    replace: () => {
      raw = JSON.stringify({
        ...METADATA,
        operation: null,
      });
    },
  };
}

describe('locked authoritative session reconciliation', () => {
  it('finalizes an acknowledged session under one lock', async () => {
    const f = fixture();

    expect(await f.reconcile()).toEqual(SUCCESS);
    expect(f.locks.request).toHaveBeenCalledTimes(1);
    expect(f.api.status).toHaveBeenCalledTimes(2);
    expect(f.api.acknowledge).not.toHaveBeenCalled();

    expect(f.api.reconcileSession)
      .toHaveBeenCalledExactlyOnceWith({
        contextSlot: METADATA.context.slot,
        contextRevision: '3',
        operationSlot: METADATA.operation.slot,
      }, 'EMAIL_LOGIN');

    expect(f.stored()).toEqual({
      ...METADATA,
      context: {
        ...METADATA.context,
        revision: '3',
      },
      operation: null,
      refresh: {
        slot: RESPONSE.refreshCookieSlot,
        generation: '0',
        expiresAt: EXPIRY,
      },
    });

    expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    expect(f.notification.publish).toHaveBeenCalledTimes(1);
  });

  it('finalizes an already persisted committed snapshot', async () => {
    const f = fixture({
      ...METADATA,
      context: {
        ...METADATA.context,
        revision: '3',
      },
      refresh: {
        slot: RESPONSE.refreshCookieSlot,
        generation: '0',
        expiresAt: EXPIRY,
      },
    });

    expect(await f.reconcile()).toEqual(SUCCESS);
    expect(f.stored().operation).toBeNull();
  });

  it('does not implicitly acknowledge a committed session', async () => {
    const f = fixture();

    f.api.status.mockReturnValueOnce(of(COMMITTED));

    expect(await f.reconcile()).toEqual(REQUIRED);
    expect(f.api.acknowledge).not.toHaveBeenCalled();
    expect(f.api.reconcileSession).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('explicitly acknowledges and reconciles under one lock', async () => {
    const f = fixture();

    f.api.status.mockReturnValueOnce(of(COMMITTED));

    expect(await f.acknowledge()).toEqual(SUCCESS);
    expect(f.locks.request).toHaveBeenCalledTimes(1);
    expect(f.api.acknowledge).toHaveBeenCalledTimes(1);
    expect(f.api.status).toHaveBeenCalledTimes(3);
    expect(f.api.reconcileSession).toHaveBeenCalledTimes(1);
  });

  it('does not repeat an already completed acknowledgement', async () => {
    const f = fixture();

    expect(await f.acknowledge()).toEqual(SUCCESS);
    expect(f.api.acknowledge).not.toHaveBeenCalled();
  });

  it.each([
    'PENDING',
    'ACCOUNT_COMMITTED',
    'REPLAY_REVOKED',
    'RECOVERED',
    'HANDED_OFF',
    'SUPERSEDED',
  ] as const)('preserves unresolved outcome %s', async outcome => {
    const f = fixture();

    f.api.status.mockReturnValueOnce(of({
      outcome,
      contextRevision: '3',
      originalRevision: '2',
    }));

    expect(await f.acknowledge()).toEqual(REQUIRED);
    expect(f.api.acknowledge).not.toHaveBeenCalled();
    expect(f.api.reconcileSession).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it.each(['1', '4', '03', '-1'])(
    'rejects inconsistent revision %s',
    async contextRevision => {
      const f = fixture();

      f.api.status.mockReturnValueOnce(of({
        ...ACKNOWLEDGED,
        contextRevision,
        originalRevision: '2',
      }));

      expect(await f.reconcile()).toEqual(REQUIRED);
      expect(f.api.reconcileSession).not.toHaveBeenCalled();
    },
  );

  it('rejects a substituted operation ID', async () => {
    const f = fixture();

    expect(await f.service.reconcile('wrong')).toEqual(REQUIRED);
    expect(f.api.status).not.toHaveBeenCalled();
  });

  it('rejects challenge operations', async () => {
    const f = fixture({
      ...METADATA,
      operation: {
        ...METADATA.operation,
        kind: 'GOOGLE_CHALLENGE',
      },
    });

    expect(await f.reconcile()).toEqual(REQUIRED);
    expect(f.api.status).not.toHaveBeenCalled();
  });

  it('rejects a revoked acknowledgement', async () => {
    const f = fixture();

    f.api.status.mockReturnValueOnce(of(COMMITTED));
    f.api.acknowledge.mockReturnValueOnce(of({
      acknowledged: true,
      outcome: 'REVOKED',
    }));

    expect(await f.acknowledge()).toEqual(REQUIRED);
    expect(f.api.reconcileSession).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('preserves the marker after interrupted acknowledgement', async () => {
    const f = fixture();

    f.api.status.mockReturnValueOnce(of(COMMITTED));
    f.api.acknowledge.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.acknowledge()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.api.acknowledge).toHaveBeenCalledTimes(1);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects acknowledgement without durable confirmation', async () => {
    const f = fixture();

    f.api.status.mockReturnValue(of(COMMITTED));

    expect(await f.acknowledge()).toEqual(REQUIRED);
    expect(f.api.reconcileSession).not.toHaveBeenCalled();
  });

  it.each([
    { operationId: '28000000-0000-4000-8000-000000000001' },
    { contextRevision: '4' },
    { refreshGeneration: '1' },
    { refreshCookieSlot: METADATA.context.slot },
    { refreshCookieSlot: METADATA.operation.slot },
  ])('rejects inconsistent authoritative metadata %#', async patch => {
    const f = fixture();

    f.api.reconcileSession.mockReturnValueOnce(of({
      ...RESPONSE,
      ...patch,
    }));

    expect(await f.reconcile()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('preserves the marker after interrupted reconciliation', async () => {
    const f = fixture();

    f.api.reconcileSession.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.reconcile()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects a superseded final status', async () => {
    const f = fixture();

    f.api.status
      .mockReturnValueOnce(of(ACKNOWLEDGED))
      .mockReturnValueOnce(of({
        outcome: 'SUPERSEDED',
        contextRevision: '4',
        originalRevision: '2',
      }));

    expect(await f.reconcile()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects metadata replacement during reconciliation', async () => {
    const f = fixture();

    f.api.reconcileSession.mockImplementationOnce(() => {
      f.replace();
      return of(RESPONSE);
    });

    expect(await f.reconcile()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects expiry during reconciliation', async () => {
    const f = fixture();

    f.api.reconcileSession.mockImplementationOnce(() => {
      f.expire();
      return of(RESPONSE);
    });

    expect(await f.reconcile()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects runtime closure during reconciliation', async () => {
    const f = fixture();

    f.api.reconcileSession.mockImplementationOnce(() => {
      f.close();
      return of(RESPONSE);
    });

    expect(await f.reconcile()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects an unconfirmed storage write', async () => {
    const f = fixture();

    f.adapter.setItem.mockImplementationOnce(() => {});

    expect(await f.reconcile()).toEqual(REQUIRED);
    expect(f.notification.publish).not.toHaveBeenCalled();
  });

  it('does not report success after notification failure', async () => {
    const f = fixture();

    f.notification.publish.mockReturnValueOnce(false);

    expect(await f.reconcile()).toEqual(REQUIRED);
    expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
  });

  it('rejects replacement during notification', async () => {
    const f = fixture();

    f.notification.publish.mockImplementationOnce(() => {
      f.replace();
      return true;
    });

    expect(await f.reconcile()).toEqual(REQUIRED);
  });

  it('does not proceed during lock contention', async () => {
    const f = fixture();

    f.locks.request.mockImplementationOnce(
      async (_name, _options, callback) => callback(null),
    );

    expect(await f.reconcile()).toEqual({ kind: 'BUSY' });
    expect(f.api.status).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it.each([
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ] as const)('reconciles rotated metadata for %s', async kind => {
    const f = fixture({
      ...METADATA,
      operation: {
        ...METADATA.operation,
        kind,
      },
      refresh: {
        slot: 'd'.repeat(64),
        generation: '4',
        expiresAt: EXPIRY,
      },
    });

    f.api.reconcileSession.mockReturnValueOnce(of({
      ...RESPONSE,
      refreshGeneration: '5',
    }));

    expect(await f.reconcile()).toEqual(SUCCESS);
    expect(f.stored().refresh.generation).toBe('5');
    expect(f.stored().refresh.expiresAt).toBe(EXPIRY);
  });
});


describe('Exact email recovery revision binding', () => {
  it.each([
    '1',
    '3',
    '02',
    '',
    'invalid',
  ])('rejects mismatched revision %s before server access',
    async revision => {
      const operationId =
        '18000000-0000-4000-8000-000000000001';

      const metadata = {
        version: 2,
        preparation: null,
        context: {
          slot: 'a'.repeat(64),
          revision: '2',
          expiresAt: '2027-01-14T00:00:00.000Z',
        },
        operation: {
          id: operationId,
          kind: 'EMAIL_LOGIN',
          slot: 'b'.repeat(64),
          expiresAt: '2026-12-16T00:00:00.000Z',
        },
        refresh: null,
      };

      const status = vi.fn(() => {
        throw new Error('Unexpected server request');
      });

      const lock = {
        run: async (callback: () => Promise<unknown>) => ({
          kind: 'COMPLETED',
          value: await callback(),
        }),
      };

      const storage = {
        read: () => ({
          kind: 'AVAILABLE',
          metadata,
        }),
        write: vi.fn(),
      };

      const notification = { publish: vi.fn(() => true) };

      const api = {
        status,
        acknowledge: vi.fn(),
        reconcileSession: vi.fn(),
        recover: vi.fn(),
      };

      const service = new BrowserSessionReconciliation(
        lock as never,
        storage as never,
        notification,

        api as never,
        () => Date.parse('2026-12-15T00:00:00.000Z'),
      );

      expect(await service.acknowledgeAndReconcile(operationId, revision)).toEqual({
        kind: 'COMPLETED',
        value: { kind: 'RECOVERY_REQUIRED' },
      });

      expect(status).not.toHaveBeenCalled();
      expect(api.acknowledge).not.toHaveBeenCalled();
      expect(api.recover).not.toHaveBeenCalled();
      expect(storage.write).not.toHaveBeenCalled();
      expect(notification.publish).not.toHaveBeenCalled();
    },
  );
});

describe('bound email-login revision enforcement', () => {
  it('accepts the exact acknowledged revision', async () => {
    const f = fixture();

    expect(await f.service.reconcile(ID, '2')).toEqual(SUCCESS);
    expect(f.stored().operation).toBeNull();
  });

  it.each(['2', '4', '5', '9223372036854775807'])(
    'rejects unexpected acknowledged revision %s',
    async (revision) => {
      const f = fixture();

      f.api.status.mockReturnValueOnce(of({
        outcome: 'ACKNOWLEDGED',
        contextRevision: revision,
        originalRevision: '2',
      }));

      expect(await f.service.reconcile(ID, '2')).toEqual(REQUIRED);
      expect(f.api.reconcileSession).not.toHaveBeenCalled();
      expect(f.api.acknowledge).not.toHaveBeenCalled();
      expect(f.adapter.setItem).not.toHaveBeenCalled();
    },
  );

  it.each(['2', '4', '5'])(
    'does not acknowledge unexpected committed revision %s',
    async (revision) => {
      const f = fixture();

      f.api.status.mockReturnValueOnce(of({
        outcome: 'SESSION_COMMITTED',
        contextRevision: revision,
        originalRevision: '2',
      }));

      expect(
        await f.service.acknowledgeAndReconcile(ID, '2'),
      ).toEqual(REQUIRED);

      expect(f.api.acknowledge).not.toHaveBeenCalled();
      expect(f.api.reconcileSession).not.toHaveBeenCalled();
      expect(f.adapter.setItem).not.toHaveBeenCalled();
    },
  );

  it('acknowledges the exact committed revision', async () => {
    const f = fixture();

    f.api.status.mockReturnValueOnce(of(COMMITTED));

    expect(
      await f.service.acknowledgeAndReconcile(ID, '2'),
    ).toEqual(SUCCESS);

    expect(f.api.acknowledge).toHaveBeenCalledTimes(1);
    expect(f.stored().operation).toBeNull();
  });
});

describe('canonical reconciliation revision boundary', () => {
  it.each([
    '3\n',
    '3\r',
    '3\r\n',
    '3\u2028',
    '3\u2029',
    ' 3',
    '3 ',
    '03',
    '+3',
  ])('rejects noncanonical revision %j', async (revision) => {
    const f = fixture();

    f.api.status.mockReturnValueOnce(of({
      outcome: 'ACKNOWLEDGED',
      contextRevision: revision,
      originalRevision: '2',
    }));

    expect(await f.reconcile()).toEqual(REQUIRED);

    expect(f.api.acknowledge).not.toHaveBeenCalled();
    expect(f.api.reconcileSession).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
    expect(f.notification.publish).not.toHaveBeenCalled();
  });

  it('preserves the canonical revision success path', async () => {
    const f = fixture();

    expect(await f.reconcile()).toEqual(SUCCESS);

    expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    expect(f.notification.publish).toHaveBeenCalledTimes(1);
  });
});

describe('bound completion receipt retries', () => {
  function receiptFixture() {

    const f = fixture();

    const execute = () =>
      f.service.reconcile(ID, '2');

    return {
      f,
      execute,
      publish: f.notification.publish,
      mutation: f.api.reconcileSession,
      change: () => f.replace(),
      other: () => f.service.reconcile('18000000-0000-4000-8000-000000000002', '2'),
      unbound: () => f.service.reconcile(ID),
    };
  }

  const completed = {
    kind: 'COMPLETED',
    value: {
      kind: 'SESSION_METADATA_RECONCILED',
      operationId: ID,
      contextRevision: '3',
    },
  };

  it('retries notification failure without repeating storage mutation',
    async () => {
      const r = receiptFixture();

      r.publish.mockReturnValueOnce(false);

      expect(await r.execute()).toEqual(REQUIRED);
      expect(await r.execute()).toEqual(completed);

      // Initial reconciliation and independent read-only verification.
      expect(r.mutation).toHaveBeenCalledTimes(2);
      expect(r.f.adapter.setItem).toHaveBeenCalledTimes(1);
      expect(r.publish).toHaveBeenCalledTimes(2);

      expect(r.f.api.status).toHaveBeenLastCalledWith({
        contextSlot: METADATA.context.slot,
        operationSlot: METADATA.operation.slot,
        contextRevision: '3',
      }, 'EMAIL_LOGIN');
    },
  );

  it('recovers a write that committed before throwing',
    async () => {
      const r = receiptFixture();

      const write = r.f.adapter.setItem.getMockImplementation()!;

      r.f.adapter.setItem.mockImplementationOnce(
        (key, value) => {
          write(key, value);
          throw new Error('Write confirmation interrupted');
        },
      );

      expect(await r.execute()).toEqual(REQUIRED);
      expect(await r.execute()).toEqual(completed);

      // Initial reconciliation and independent read-only verification.
      expect(r.mutation).toHaveBeenCalledTimes(2);
      expect(r.f.adapter.setItem).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects contradictory authoritative status on retry',
    async () => {
      const r = receiptFixture();

      r.publish.mockReturnValueOnce(false);

      expect(await r.execute()).toEqual(REQUIRED);

      r.f.api.status.mockReturnValueOnce(of({
        outcome: 'SUPERSEDED',
        contextRevision: '5',
        originalRevision: '2',
      }));

      expect(await r.execute()).toEqual(REQUIRED);

      expect(r.mutation).toHaveBeenCalledTimes(1);
      expect(r.f.adapter.setItem).toHaveBeenCalledTimes(1);
      expect(r.publish).toHaveBeenCalledTimes(1);
    },
  );

  it('preserves receipt when authoritative verification throws',
    async () => {
      const r = receiptFixture();

      r.publish.mockReturnValueOnce(false);

      expect(await r.execute()).toEqual(REQUIRED);

      r.mutation.mockImplementationOnce(() => {
        throw new Error('Authoritative verification interrupted');
      });

      expect(await r.execute()).toEqual({
        kind: 'UNCONFIRMED',
      });

      expect(r.mutation).toHaveBeenCalledTimes(2);
      expect(r.f.adapter.setItem).toHaveBeenCalledTimes(1);
      expect(r.publish).toHaveBeenCalledTimes(1);

      expect(await r.execute()).toEqual(completed);
      expect(r.f.adapter.setItem).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    {
      operationId: '18000000-0000-4000-8000-000000000002',
      contextRevision: '3',
    },
    {
      operationId: ID,
      contextRevision: '4',
    },
  ])('rejects contradictory receipt identity: %j',
    async response => {
      const r = receiptFixture();

      r.publish.mockReturnValueOnce(false);

      expect(await r.execute()).toEqual(REQUIRED);

      const originalResponse: ReturnType<typeof r.mutation> =
        r.mutation.mock.results[0].value;

      r.mutation.mockImplementationOnce(() =>
        originalResponse.pipe(
          map(value => ({
            ...value,
            ...response,
          })),
        ),
      );

      expect(await r.execute()).toEqual(REQUIRED);

      expect(r.mutation).toHaveBeenCalledTimes(2);
      expect(r.f.adapter.setItem).toHaveBeenCalledTimes(1);
      expect(r.publish).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    { userId: '28000000-0000-4000-8000-000000000003' },
    { sessionId: '28000000-0000-4000-8000-000000000004' },
    { userId: 'invalid' },
    { sessionId: 'invalid' },
  ])('rejects substituted restoration identity %j', async patch => {
    const r = receiptFixture();

    r.publish.mockReturnValueOnce(false);

    expect(await r.execute()).toEqual(REQUIRED);

    r.mutation.mockReturnValueOnce(of({
      ...RESPONSE,
      ...patch,
    }));

    expect(await r.execute()).toEqual(REQUIRED);

    expect(r.f.adapter.setItem).toHaveBeenCalledTimes(1);
    expect(r.publish).toHaveBeenCalledTimes(1);

    // A contradictory response must not replace retained identity.
    expect(await r.execute()).toEqual(completed);
    expect(r.f.adapter.setItem).toHaveBeenCalledTimes(1);
    expect(r.publish).toHaveBeenCalledTimes(2);
  });

  it('rejects supersession after authoritative verification',
    async () => {
      const r = receiptFixture();

      r.publish.mockReturnValueOnce(false);

      expect(await r.execute()).toEqual(REQUIRED);

      r.f.api.status
        .mockReturnValueOnce(of({
          outcome: 'ACKNOWLEDGED',
          contextRevision: '3',
          originalRevision: '2',
        }))
        .mockReturnValueOnce(of({
          outcome: 'SUPERSEDED',
          contextRevision: '5',
          originalRevision: '2',
        }));

      expect(await r.execute()).toEqual(REQUIRED);

      expect(r.mutation).toHaveBeenCalledTimes(2);
      expect(r.f.adapter.setItem).toHaveBeenCalledTimes(1);
      expect(r.publish).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects expiry during authoritative verification',
    async () => {
      const r = receiptFixture();

      r.publish.mockReturnValueOnce(false);

      expect(await r.execute()).toEqual(REQUIRED);

      const response = r.mutation.mock.results[0].value;

      r.mutation.mockImplementationOnce(() => {
        r.f.expire();
        return response;
      });

      expect(await r.execute()).toEqual(REQUIRED);

      expect(r.mutation).toHaveBeenCalledTimes(2);
      expect(r.f.adapter.setItem).toHaveBeenCalledTimes(1);
      expect(r.publish).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects expired receipt evidence before server access',
    async () => {
      const r = receiptFixture();

      r.publish.mockReturnValueOnce(false);

      expect(await r.execute()).toEqual(REQUIRED);

      r.f.api.status.mockClear();
      r.f.expire();

      expect(await r.execute()).toEqual(REQUIRED);

      expect(r.f.api.status).not.toHaveBeenCalled();
      expect(r.mutation).toHaveBeenCalledTimes(1);
    },
  );

  it('does not overwrite changed browser metadata',
    async () => {
      const r = receiptFixture();

      r.publish.mockReturnValueOnce(false);

      expect(await r.execute()).toEqual(REQUIRED);

      r.change();
      r.f.api.status.mockClear();

      expect(await r.execute()).toEqual(REQUIRED);

      expect(r.f.api.status).not.toHaveBeenCalled();
      expect(r.f.adapter.setItem).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects another operation while receipt is retained',
    async () => {
      const r = receiptFixture();

      expect(await r.execute()).toEqual(completed);

      r.f.api.status.mockClear();

      expect(await r.other()).toEqual(REQUIRED);
      expect(r.f.api.status).not.toHaveBeenCalled();
      expect(r.mutation).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects unbound execution while receipt is retained',
    async () => {
      const r = receiptFixture();

      expect(await r.execute()).toEqual(completed);

      r.f.api.status.mockClear();

      expect(await r.unbound()).toEqual(REQUIRED);
      expect(r.f.api.status).not.toHaveBeenCalled();
      expect(r.mutation).toHaveBeenCalledTimes(1);
    },
  );
});

describe('initial bound restoration identity validation', () => {
  it.each([
    { userId: '' },
    { sessionId: '' },
    { userId: '18000000-0000-1000-8000-000000000003' },
    { sessionId: '18000000-0000-4000-7000-000000000004' },
    { userId: RESPONSE.userId + String.fromCharCode(10) },
    { sessionId: RESPONSE.sessionId + String.fromCharCode(13) },
  ])('rejects invalid initial identity %j', async patch => {
    const f = fixture();

    f.api.reconcileSession.mockReturnValueOnce(of({
      ...RESPONSE,
      ...patch,
    }));

    expect(await f.service.reconcile(ID, '2')).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
    expect(f.notification.publish).not.toHaveBeenCalled();
  });
});

describe('receipt-bound restoration successor evidence', () => {
  const successor =
    '18000000-0000-4000-8000-000000000099';

  async function successorFixture(
    phase: 'PREPARED' | 'COMMITTED' = 'PREPARED',
  ) {
    const f = fixture();

    expect(
      await f.service.reconcile(ID, '2'),
    ).toEqual(SUCCESS);

    const originalEvidence =
      f.service.acknowledgedRestorationEvidence(
        ID, '2',
      );

    expect(originalEvidence).not.toBeNull();
    expect(originalEvidence?.predecessor.operationId)
      .toBe(ID);

    const original = f.stored();

    expect(originalEvidence?.metadata).toEqual(original);

    const metadata = {
      ...original,
      context: {
        ...original.context,
        revision: phase === 'PREPARED' ? '3' : '4',
      },
      operation: {
        id: successor,
        kind: 'SESSION_RESTORE',
        slot: 'd'.repeat(64),
        expiresAt: METADATA.operation.expiresAt,
      },
      refresh: {
        ...original.refresh,
        slot: phase === 'PREPARED'
          ? original.refresh.slot
          : 'e'.repeat(64),
        generation: phase === 'PREPARED' ? '0' : '1',
      },
    };

    function persist(value: unknown) {
      const key = f.adapter.setItem.mock.calls[0][0];

      f.adapter.setItem(key, JSON.stringify(value));
    }

    persist(metadata);

    expect(f.stored()).toEqual(metadata);

    const initialEvidence =
      f.service.acknowledgedSuccessorRecoveryEvidence(
        ID, '2',
      );

    expect(initialEvidence).not.toBeNull();

    return {
      ...f,
      original,
      metadata,
      persist,
      evidence: () =>
        f.service.acknowledgedSuccessorRecoveryEvidence(
          ID, '2',
        ),
    };
  }

  it.each([
    ['PREPARED', 'PREPARED_REVISION'],
    ['COMMITTED', 'COMMITTED_REVISION'],
  ] as const)(
    'selects exact %s successor evidence',
    async (phase, expected) => {
      const f = await successorFixture(phase);

      const writes = f.adapter.setItem.mock.calls.length;
      const notifications =
        f.notification.publish.mock.calls.length;

      const result = f.evidence();

      expect(result).not.toBeNull();

      expect(result?.candidate).toEqual({
        operationId: successor,
        originalRevision: '2',
        preparedRevision: '3',
        committedRevision: '4',
        localPhase: expected,
      });

      expect(result?.metadata).toEqual(f.metadata);
      expect(result?.originalMetadata).toEqual(f.original);

      expect(result?.predecessor.operationId).toBe(ID);

      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result?.predecessor)).toBe(true);

      expect(f.adapter.setItem).toHaveBeenCalledTimes(writes);

      expect(f.notification.publish)
        .toHaveBeenCalledTimes(notifications);
    },
  );

  it('rejects successor evidence without an original receipt', () => {
    const f = fixture();

    expect(
      f.service.acknowledgedSuccessorRecoveryEvidence(
        ID, '2',
      ),
    ).toBeNull();
  });

  it('rejects a different predecessor operation', async () => {
    const f = await successorFixture();

    expect(
      f.service.acknowledgedSuccessorRecoveryEvidence(
        successor, '2',
      ),
    ).toBeNull();
  });

  it('rejects a different original revision', async () => {
    const f = await successorFixture();

    expect(
      f.service.acknowledgedSuccessorRecoveryEvidence(
        ID, '3',
      ),
    ).toBeNull();
  });

  it.each([
    'EMAIL_LOGIN',
    'SESSION_REFRESH',
    'GOOGLE_LOGIN',
    'SESSION_LOGOUT',
  ])('rejects unrelated operation %s', async kind => {
    const f = await successorFixture();

    f.persist({
      ...f.metadata,
      operation: {
        ...f.metadata.operation,
        kind,
      },
    });

    expect(f.evidence()).toBeNull();
  });

  it('rejects a substituted context slot', async () => {
    const f = await successorFixture();

    f.persist({
      ...f.metadata,
      context: {
        ...f.metadata.context,
        slot: 'f'.repeat(64),
      },
    });

    expect(f.evidence()).toBeNull();
  });

  it('rejects a changed context lifetime', async () => {
    const f = await successorFixture();

    f.persist({
      ...f.metadata,
      context: {
        ...f.metadata.context,
        expiresAt: '2027-01-15T00:00:00.000Z',
      },
    });

    expect(f.evidence()).toBeNull();
  });

  it('rejects a changed session lifetime', async () => {
    const f = await successorFixture();

    f.persist({
      ...f.metadata,
      refresh: {
        ...f.metadata.refresh,
        expiresAt: '2027-01-13T00:00:00.000Z',
      },
    });

    expect(f.evidence()).toBeNull();
  });

  it('rejects a substituted precommit refresh slot', async () => {
    const f = await successorFixture();

    f.persist({
      ...f.metadata,
      refresh: {
        ...f.metadata.refresh,
        slot: 'e'.repeat(64),
      },
    });

    expect(f.evidence()).toBeNull();
  });

  it('rejects the predecessor refresh slot after commitment', async () => {
    const f = await successorFixture('COMMITTED');

    f.persist({
      ...f.metadata,
      refresh: {
        ...f.metadata.refresh,
        slot: f.original.refresh.slot,
      },
    });

    expect(f.evidence()).toBeNull();
  });

  it('rejects a missing operation marker', async () => {
    const f = await successorFixture();

    f.persist({
      ...f.metadata,
      operation: null,
    });

    expect(f.evidence()).toBeNull();
  });

  it('rejects a missing refresh marker', async () => {
    const f = await successorFixture();

    f.persist({
      ...f.metadata,
      refresh: null,
    });

    expect(f.evidence()).toBeNull();
  });

  it('rejects expired recovery evidence', async () => {
    const f = await successorFixture();

    f.expire();

    expect(f.evidence()).toBeNull();
  });

  it('rejects unavailable browser coordination', async () => {
    const f = await successorFixture();

    f.close();

    expect(f.evidence()).toBeNull();
  });

  it('does not relax the original acknowledgement accessor', async () => {
    const f = await successorFixture();

    expect(f.evidence()).not.toBeNull();

    expect(
      f.service.acknowledgedRestorationEvidence(
        ID, '2',
      ),
    ).toBeNull();
  });
});
