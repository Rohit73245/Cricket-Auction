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
  BrowserDurablePreparation,
} from './browser-durable-preparation';

import {
  beginDurablePreparationMetadata,
} from './browser-metadata-transition.policy';

import {
  parseBrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

import type {
  CoordinatedAuthApiService,
} from '../services/coordinated-auth-api.service';

const ID = '18000000-0000-4000-8000-000000000001';
const OP = '18000000-0000-4000-8000-000000000002';

const ACTIVE = parseBrowserCoordinationMetadata({
  version: 1,
  context: {
    slot: 'a'.repeat(64),
    revision: '2',
    expiresAt: '2027-01-01T00:00:00.000Z',
  },
  operation: null,
  refresh: {
    slot: 'c'.repeat(64),
    generation: '1',
    expiresAt: '2027-01-01T00:00:00.000Z',
  },
});

const MARKER = beginDurablePreparationMetadata(
  ACTIVE, ID, 'EMAIL_LOGIN',
);

const RESPONSE = {
  requestId: ID,
  operationId: OP,
  kind: 'EMAIL_LOGIN' as const,
  operationSlot: 'b'.repeat(64),
  expiresAt: '2026-12-16T00:00:00.000Z',
};

const REQUIRED = {
  kind: 'COMPLETED',
  value: { kind: 'RECOVERY_REQUIRED' },
};

function fixture(initial: unknown = ACTIVE) {
  let raw: string | null = JSON.stringify(initial);
  let now = Date.parse('2026-12-15T00:00:00.000Z');

  const adapter = {
    getItem: vi.fn(() => raw),
    setItem: vi.fn((_key: string, value: string) => {
      raw = value;
    }),
  };

  const storage = new BrowserCoordinationStorage(adapter);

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

  const api = {
    prepareDurableOperation: vi.fn<
      CoordinatedAuthApiService['prepareDurableOperation']
    >(() => of(RESPONSE)),

    confirmOperation: vi.fn<
      CoordinatedAuthApiService['confirmOperation']
    >(() => of({
      operationId: OP,
      confirmed: true as const,
    })),

    preparationStatus: vi.fn<
      CoordinatedAuthApiService['preparationStatus']
    >(() => of({
      requestId: ID,
      outcome: 'ABANDONABLE' as const,
      operationId: OP,
      expiresAt: RESPONSE.expiresAt,
    })),

    cancelPreparationRequest: vi.fn<
      CoordinatedAuthApiService['cancelPreparationRequest']
    >(() => of({
      requestId: ID,
      cancelled: true as const,
    })),
  };

  const notification = {
    publish: vi.fn(() => true),
  };

  const requestId = vi.fn(() => ID);

  const create = () => new BrowserDurablePreparation(
    new BrowserAuthLock(locks as unknown as LockManager),
    storage,
    notification,
    api,
    requestId,
    () => now,
  );

  return {
    adapter, storage, locks, api, notification,
    requestId, create,
    service: create(),
    setNow: (value: number) => { now = value; },
    setRaw: (value: string | null) => { raw = value; },
  };
}

describe('bound recovery restoration preparation', () => {
  function restorationFixture() {
    const f = fixture();

    f.api.prepareDurableOperation.mockReturnValue(
      of({
        ...RESPONSE,
        kind: 'SESSION_RESTORE' as const,
      }),
    );

    return f;
  }

  it('prepares only the exact authorized restoration snapshot',
    async () => {
      const f = restorationFixture();

      const authorize = vi.fn(() => true);
      const execute = vi.fn(async () => 'executed');

      expect(
        await f.service.prepareBoundRestoration(
          ACTIVE,
          authorize,
          execute,
        ),
      ).toEqual({
        kind: 'COMPLETED',
        value: 'executed',
      });

      expect(f.api.prepareDurableOperation)
        .toHaveBeenCalledExactlyOnceWith(
          expect.anything(),
          'SESSION_RESTORE',
          ID,
        );

      expect(execute).toHaveBeenCalledTimes(1);
      expect(authorize).toHaveBeenCalledTimes(2);
    },
  );

  it('rejects changed context revision before preparation',
    async () => {
      const f = restorationFixture();

      f.setRaw(JSON.stringify({
        ...ACTIVE,
        context: {
          ...ACTIVE.context,
          revision: '3',
        },
      }));

      const execute = vi.fn(async () => 'executed');

      expect(
        await f.service.prepareBoundRestoration(
          ACTIVE,
          () => true,
          execute,
        ),
      ).toEqual(REQUIRED);

      expect(f.adapter.setItem).not.toHaveBeenCalled();
      expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('rejects changed refresh slot before preparation',
    async () => {
      const f = restorationFixture();

      f.setRaw(JSON.stringify({
        ...ACTIVE,
        refresh: {
          ...ACTIVE.refresh!,
          slot: 'd'.repeat(64),
        },
      }));

      const execute = vi.fn(async () => 'executed');

      expect(
        await f.service.prepareBoundRestoration(
          ACTIVE,
          () => true,
          execute,
        ),
      ).toEqual(REQUIRED);

      expect(f.adapter.setItem).not.toHaveBeenCalled();
      expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('rejects missing refresh metadata',
    async () => {
      const f = restorationFixture();

      const execute = vi.fn(async () => 'executed');

      expect(
        await f.service.prepareBoundRestoration(
          { ...ACTIVE, refresh: null },
          () => true,
          execute,
        ),
      ).toEqual(REQUIRED);

      expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('rejects an unresolved preparation marker',
    async () => {
      const f = restorationFixture();

      const execute = vi.fn(async () => 'executed');

      expect(
        await f.service.prepareBoundRestoration(
          MARKER,
          () => true,
          execute,
        ),
      ).toEqual(REQUIRED);

      expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('rejects missing authorization without mutation',
    async () => {
      const f = restorationFixture();

      const execute = vi.fn(async () => 'executed');

      expect(
        await f.service.prepareBoundRestoration(
          ACTIVE,
          () => false,
          execute,
        ),
      ).toEqual(REQUIRED);

      expect(f.adapter.setItem).not.toHaveBeenCalled();
      expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('preserves confirmed marker if authorization is lost',
    async () => {
      const f = restorationFixture();

      const authorize = vi.fn(() => true)
        .mockReturnValueOnce(true)
        .mockReturnValueOnce(false);

      const execute = vi.fn(async () => 'executed');

      expect(
        await f.service.prepareBoundRestoration(
          ACTIVE,
          authorize,
          execute,
        ),
      ).toEqual(REQUIRED);

      expect(f.api.confirmOperation).toHaveBeenCalledTimes(1);
      expect(execute).not.toHaveBeenCalled();

      expect(f.storage.read()).toMatchObject({
        kind: 'AVAILABLE',
        metadata: {
          operation: {
            id: OP,
            kind: 'SESSION_RESTORE',
          },
        },
      });
    },
  );

  it('rejects expired metadata before preparation',
    async () => {
      const f = restorationFixture();

      f.setNow(Date.parse(ACTIVE.context.expiresAt));

      const execute = vi.fn(async () => 'executed');

      expect(
        await f.service.prepareBoundRestoration(
          ACTIVE,
          () => true,
          execute,
        ),
      ).toEqual(REQUIRED);

      expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('fails closed when authorization throws',
    async () => {
      const f = restorationFixture();

      const execute = vi.fn(async () => 'executed');

      expect(
        await f.service.prepareBoundRestoration(
          ACTIVE,
          () => { throw new Error('Authorization unavailable'); },
          execute,
        ),
      ).toEqual({ kind: 'UNCONFIRMED' });

      expect(f.adapter.setItem).not.toHaveBeenCalled();
      expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    },
  );
});

describe('durable preparation execution', () => {

  it.each([
    'NOT_RECORDED',
    'CANCELLED',
  ] as const)('preserves marker after status %s', async outcome => {
    const f = fixture(MARKER);

    f.api.preparationStatus.mockReturnValueOnce(
      of({ requestId: ID, outcome }),
    );

    expect(await f.service.inspect()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'PREPARATION_STATUS',
        requestId: ID,
        outcome,
      },
    });

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: MARKER,
    });

    expect(f.adapter.setItem).not.toHaveBeenCalled();
    expect(f.api.cancelPreparationRequest).not.toHaveBeenCalled();

    expect(await f.create().prepare('EMAIL_LOGIN'))
      .toEqual(REQUIRED);

    expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();
  });

  it('rejects a substituted status response', async () => {
    const f = fixture(MARKER);

    f.api.preparationStatus.mockReturnValueOnce(
      of({
        requestId: OP,
        outcome: 'NOT_RECORDED' as const,
      }),
    );

    expect(await f.service.inspect()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('preserves marker after failed status inspection', async () => {
    const f = fixture(MARKER);

    f.api.preparationStatus.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.service.inspect())
      .toEqual({ kind: 'UNCONFIRMED' });

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: MARKER,
    });
  });

  it('rejects status after metadata changes', async () => {
    const f = fixture(MARKER);

    const newer = {
      ...ACTIVE,
      context: { ...ACTIVE.context, revision: '3' },
    };

    f.api.preparationStatus.mockImplementationOnce(() => {
      f.setRaw(JSON.stringify(newer));

      return of({
        requestId: ID,
        outcome: 'NOT_RECORDED' as const,
      });
    });

    expect(await f.service.inspect()).toEqual(REQUIRED);

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: newer,
    });

    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects a substituted cancellation response', async () => {
    const f = fixture(MARKER);

    f.api.cancelPreparationRequest.mockReturnValueOnce(
      of({ requestId: OP, cancelled: true as const }),
    );

    expect(await f.service.cancel(ID))
      .toEqual({ kind: 'UNCONFIRMED' });

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: MARKER,
    });

    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('preserves newer metadata during cancellation', async () => {
    const f = fixture(MARKER);

    const newer = {
      ...ACTIVE,
      context: { ...ACTIVE.context, revision: '3' },
    };

    f.api.cancelPreparationRequest.mockImplementationOnce(() => {
      f.setRaw(JSON.stringify(newer));

      return of({
        requestId: ID,
        cancelled: true as const,
      });
    });

    expect(await f.service.cancel(ID)).toEqual(REQUIRED);

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: newer,
    });

    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('reconciles lost cancellation through explicit retry', async () => {
    const f = fixture(MARKER);

    f.api.cancelPreparationRequest.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.service.cancel(ID))
      .toEqual({ kind: 'UNCONFIRMED' });

    expect(f.api.cancelPreparationRequest)
      .toHaveBeenCalledTimes(1);

    const reloaded = f.create();

    f.api.preparationStatus.mockReturnValueOnce(
      of({
        requestId: ID,
        outcome: 'CANCELLED' as const,
      }),
    );

    await reloaded.inspect();

    expect(f.api.cancelPreparationRequest)
      .toHaveBeenCalledTimes(1);

    expect(await reloaded.cancel(ID)).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'CANCELLED', requestId: ID },
    });

    expect(f.api.cancelPreparationRequest)
      .toHaveBeenCalledTimes(2);

    expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();
  });

  it('preserves marker when cancellation cannot be persisted', async () => {
    const f = fixture(MARKER);

    f.adapter.setItem.mockImplementation(() => {
      throw new Error('Storage unavailable');
    });

    expect(await f.service.cancel(ID)).toEqual(REQUIRED);

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: MARKER,
    });
  });

  it('does not clear marker after context expiry during cancellation', async () => {
    const f = fixture(MARKER);

    f.api.cancelPreparationRequest.mockImplementationOnce(() => {
      f.setNow(Date.parse(ACTIVE.context.expiresAt));

      return of({
        requestId: ID,
        cancelled: true as const,
      });
    });

    expect(await f.service.cancel(ID)).toEqual(REQUIRED);

    expect(f.adapter.setItem).not.toHaveBeenCalled();

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: MARKER,
    });
  });

  it('blocks confirmation when operation persistence fails', async () => {
    const f = fixture();

    f.api.prepareDurableOperation.mockImplementationOnce(() => {
      f.adapter.setItem.mockImplementation(() => {
        throw new Error('Storage unavailable');
      });

      return of(RESPONSE);
    });

    expect(await f.service.prepare('EMAIL_LOGIN'))
      .toEqual(REQUIRED);

    expect(f.api.confirmOperation).not.toHaveBeenCalled();

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: MARKER,
    });
  });

  it('blocks confirmation after second notification failure', async () => {
    const f = fixture();

    f.notification.publish
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);

    expect(await f.service.prepare('EMAIL_LOGIN'))
      .toEqual(REQUIRED);

    expect(f.api.confirmOperation).not.toHaveBeenCalled();

    expect(f.storage.read()).toMatchObject({
      kind: 'AVAILABLE',
      metadata: {
        preparation: null,
        operation: { id: OP },
      },
    });
  });

  it('does not accept confirmation after operation expiry', async () => {
    const f = fixture();

    f.api.confirmOperation.mockImplementationOnce(() => {
      f.setNow(Date.parse(RESPONSE.expiresAt));

      return of({
        operationId: OP,
        confirmed: true as const,
      });
    });

    expect(await f.service.prepare('EMAIL_LOGIN'))
      .toEqual(REQUIRED);

    expect(f.storage.read()).toMatchObject({
      kind: 'AVAILABLE',
      metadata: {
        operation: { id: OP },
      },
    });
  });


  it('persists marker before HTTP and operation before confirmation', async () => {
    const f = fixture();

    f.api.prepareDurableOperation.mockImplementation(() => {
      expect(f.storage.read()).toEqual({
        kind: 'AVAILABLE',
        metadata: MARKER,
      });

      return of(RESPONSE);
    });

    f.api.confirmOperation.mockImplementation(() => {
      const stored = f.storage.read();

      expect(stored.kind).toBe('AVAILABLE');

      if (stored.kind === 'AVAILABLE') {
        expect(stored.metadata.preparation).toBeNull();
        expect(stored.metadata.operation?.id).toBe(OP);
        expect(stored.metadata.refresh).toEqual(ACTIVE.refresh);
      }

      return of({
        operationId: OP,
        confirmed: true as const,
      });
    });

    const result = await f.service.prepare('EMAIL_LOGIN');

    expect(result).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'OPERATION_CONFIRMED' },
    });

    expect(f.adapter.setItem).toHaveBeenCalledTimes(2);
    expect(f.notification.publish).toHaveBeenCalledTimes(2);

    expect(f.api.prepareDurableOperation)
      .toHaveBeenCalledExactlyOnceWith({
        contextSlot: ACTIVE.context.slot,
        contextRevision: '2',
      }, 'EMAIL_LOGIN', ID);

    expect(f.api.confirmOperation)
      .toHaveBeenCalledExactlyOnceWith({
        contextSlot: ACTIVE.context.slot,
        contextRevision: '2',
        operationSlot: RESPONSE.operationSlot,
      }, 'EMAIL_LOGIN');
  });

  it('preserves marker after a lost response and blocks replay after reload', async () => {
    const f = fixture();

    f.api.prepareDurableOperation.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.service.prepare('EMAIL_LOGIN'))
      .toEqual({ kind: 'UNCONFIRMED' });

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: MARKER,
    });

    expect(await f.create().prepare('EMAIL_LOGIN'))
      .toEqual(REQUIRED);

    expect(f.api.prepareDurableOperation)
      .toHaveBeenCalledTimes(1);

    expect(f.api.confirmOperation).not.toHaveBeenCalled();
  });

  it('does not send preparation after a failed marker write', async () => {
    const f = fixture();

    f.adapter.setItem.mockImplementation(() => {
      throw new Error('Storage failure');
    });

    expect(await f.service.prepare('EMAIL_LOGIN'))
      .toEqual(REQUIRED);

    expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();
  });

  it('does not send preparation without confirmed readback', async () => {
    const f = fixture();

    f.adapter.setItem.mockImplementation(() => {});

    expect(await f.service.prepare('EMAIL_LOGIN'))
      .toEqual(REQUIRED);

    expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();
  });

  it('preserves marker when notification is unavailable', async () => {
    const f = fixture();

    f.notification.publish.mockReturnValue(false);

    expect(await f.service.prepare('EMAIL_LOGIN'))
      .toEqual(REQUIRED);

    expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: MARKER,
    });
  });

  it('does not overwrite changed metadata after preparation', async () => {
    const f = fixture();

    f.api.prepareDurableOperation.mockImplementation(() => {
      f.storage.write({
        ...ACTIVE,
        context: { ...ACTIVE.context, revision: '3' },
      });

      return of(RESPONSE);
    });

    expect(await f.service.prepare('EMAIL_LOGIN'))
      .toEqual(REQUIRED);

    expect(f.api.confirmOperation).not.toHaveBeenCalled();
  });

  it('rejects a substituted request identifier', async () => {
    const f = fixture();

    f.api.prepareDurableOperation.mockReturnValueOnce(
      of({ ...RESPONSE, requestId: OP }),
    );

    expect(await f.service.prepare('EMAIL_LOGIN'))
      .toEqual({ kind: 'UNCONFIRMED' });

    expect(f.api.confirmOperation).not.toHaveBeenCalled();
  });

  it('does not confirm expired operation metadata', async () => {
    const f = fixture();

    f.api.prepareDurableOperation.mockReturnValueOnce(
      of({
        ...RESPONSE,
        expiresAt: '2026-12-15T00:00:00.000Z',
      }),
    );

    expect(await f.service.prepare('EMAIL_LOGIN'))
      .toEqual(REQUIRED);

    expect(f.api.confirmOperation).not.toHaveBeenCalled();
  });

  it('preserves operation metadata after lost confirmation', async () => {
    const f = fixture();

    f.api.confirmOperation.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.service.prepare('EMAIL_LOGIN'))
      .toEqual({ kind: 'UNCONFIRMED' });

    expect(f.storage.read()).toMatchObject({
      kind: 'AVAILABLE',
      metadata: {
        preparation: null,
        operation: { id: OP },
      },
    });

    expect(await f.create().prepare('EMAIL_LOGIN'))
      .toEqual(REQUIRED);
  });

  it('rejects a substituted operation confirmation', async () => {
    const f = fixture();

    f.api.confirmOperation.mockReturnValueOnce(
      of({ operationId: ID, confirmed: true as const }),
    );

    expect(await f.service.prepare('EMAIL_LOGIN'))
      .toEqual({ kind: 'UNCONFIRMED' });
  });

  it('inspects persisted preparation without mutation', async () => {
    const f = fixture(MARKER);

    expect(await f.service.inspect()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'PREPARATION_STATUS',
        requestId: ID,
        outcome: 'ABANDONABLE',
      },
    });

    expect(f.adapter.setItem).not.toHaveBeenCalled();
    expect(f.api.cancelPreparationRequest).not.toHaveBeenCalled();
  });

  it('clears marker only after explicit confirmed cancellation', async () => {
    const f = fixture(MARKER);

    expect(await f.service.cancel(ID)).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'CANCELLED', requestId: ID },
    });

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: {
        ...ACTIVE,
        version: 2,
        preparation: null,
      },
    });

    expect(f.api.cancelPreparationRequest)
      .toHaveBeenCalledExactlyOnceWith({
        contextSlot: ACTIVE.context.slot,
        contextRevision: '2',
      }, 'EMAIL_LOGIN', ID);
  });

  it('rejects cancellation of a different request', async () => {
    const f = fixture(MARKER);

    expect(await f.service.cancel(OP)).toEqual(REQUIRED);

    expect(f.api.cancelPreparationRequest).not.toHaveBeenCalled();
  });

  it('preserves marker after interrupted cancellation', async () => {
    const f = fixture(MARKER);

    f.api.cancelPreparationRequest.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.service.cancel(ID))
      .toEqual({ kind: 'UNCONFIRMED' });

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: MARKER,
    });
  });

  it('blocks preparation on an expired context', async () => {
    const f = fixture();

    f.setNow(Date.parse(ACTIVE.context.expiresAt));

    expect(await f.service.prepare('EMAIL_LOGIN'))
      .toEqual(REQUIRED);

    expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();
  });

  it('blocks requests during browser lock contention', async () => {
    const f = fixture();

    f.locks.request.mockImplementationOnce(
      async (_name, _options, callback) => callback(null),
    );

    expect(await f.service.prepare('EMAIL_LOGIN'))
      .toEqual({ kind: 'BUSY' });

    expect(f.requestId).not.toHaveBeenCalled();
    expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();
  });
});
