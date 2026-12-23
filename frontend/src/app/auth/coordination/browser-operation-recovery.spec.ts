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
  BrowserOperationRecovery,
} from './browser-operation-recovery';

import type {
  CoordinatedAuthApiService,
} from '../services/coordinated-auth-api.service';

const ID = '18000000-0000-4000-8000-000000000001';

const METADATA = {
  version: 2,
  preparation: null,
  context: {
    slot: 'a'.repeat(64),
    revision: '2',
    expiresAt: '2027-01-01T00:00:00.000Z',
  },
  operation: {
    id: ID,
    kind: 'EMAIL_LOGIN',
    slot: 'b'.repeat(64),
    expiresAt: '2026-12-16T00:00:00.000Z',
  },
  refresh: null,
};

const REQUIRED = {
  kind: 'COMPLETED',
  value: { kind: 'RECOVERY_REQUIRED' },
};

function fixture(kind = 'EMAIL_LOGIN') {
  let raw = JSON.stringify({
    ...METADATA,
    operation: { ...METADATA.operation, kind },
  });

  let available = true;
  let now = Date.parse('2026-12-15T00:00:00.000Z');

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

  const api = {
    status: vi.fn<CoordinatedAuthApiService['status']>(
      () => of({
        outcome: 'SESSION_COMMITTED',
        contextRevision: '3',
        originalRevision: '2',
      }),
    ),
    recover: vi.fn<CoordinatedAuthApiService['recover']>(
      () => of({
        outcome: 'RECOVERED',
        contextRevision: '4',
        originalRevision: '2',
      }),
    ),
    acknowledge:
      vi.fn<CoordinatedAuthApiService['acknowledge']>(
        () => of({
          acknowledged: true,
          outcome: 'SESSION',
        }),
      ),
  };

  const service = new BrowserOperationRecovery(
    lock, storage, api, () => now,
  );

  return {
    service, api, adapter, locks,
    close: () => { available = false; },
    change: () => {
      raw = JSON.stringify({
        ...METADATA,
        operation: null,
      });
    },
    expire: () => {
      now = Date.parse(METADATA.operation.expiresAt);
    },
  };
}

describe('explicit browser operation recovery', () => {

  it.each([
    ['EMAIL_LOGIN', 'SESSION_COMMITTED', '4'],
    ['GOOGLE_LOGIN', 'SESSION_COMMITTED', '5'],
    ['GOOGLE_ENROLLMENT', 'SESSION_COMMITTED', '4'],
    ['GOOGLE_ENROLLMENT', 'ACCOUNT_COMMITTED', '3'],
    ['EMAIL_LOGIN', 'ACCOUNT_COMMITTED', '2'],
    ['EMAIL_LOGIN', 'REPLAY_REVOKED', '3'],
    ['GOOGLE_LOGIN', 'REPLAY_REVOKED', '3'],
    ['SESSION_REFRESH', 'REPLAY_REVOKED', '4'],
    ['SESSION_RESTORE', 'SESSION_COMMITTED', '5'],
    ['EMAIL_LOGIN', 'RECOVERED', '5'],
    ['SESSION_REFRESH', 'RECOVERED', '5'],
    ['SESSION_RESTORE', 'RECOVERED', '9223372036854775807'],
  ] as const)(
    'rejects impossible recovery boundary %s %s %s',
    async (kind, outcome, contextRevision) => {
      const f = fixture(kind);

      f.api.status.mockReturnValue(of({
        outcome,
        contextRevision,
        originalRevision: '2',
      }));

      expect(await f.service.recover(ID)).toEqual(REQUIRED);
      expect(await f.service.acknowledge(ID)).toEqual(REQUIRED);

      expect(f.api.recover).not.toHaveBeenCalled();
      expect(f.api.acknowledge).not.toHaveBeenCalled();
      expect(f.adapter.setItem).not.toHaveBeenCalled();
    },
  );

  it('preserves recovery from an already committed revision',
    async () => {
      const f = fixture();

      f.api.status.mockReturnValueOnce(of({
        outcome: 'SESSION_COMMITTED',
        contextRevision: '2',
        originalRevision: '1',
      }));

      f.api.recover.mockReturnValueOnce(of({
        outcome: 'RECOVERED',
        contextRevision: '3',
      }));

      expect(await f.service.recover(ID)).toEqual({
        kind: 'COMPLETED',
        value: {
          kind: 'RECOVERY_RESPONSE',
          operationId: ID,
          outcome: 'RECOVERED',
          contextRevision: '3',
        },
      });

      expect(f.adapter.setItem).not.toHaveBeenCalled();
    },
  );


  it('recovers using the fresh server revision', async () => {
    const f = fixture();

    expect(await f.service.recover(ID)).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'RECOVERY_RESPONSE',
        operationId: ID,
        outcome: 'RECOVERED',
        contextRevision: '4',
      },
    });

    expect(f.api.recover).toHaveBeenCalledExactlyOnceWith({
      contextSlot: METADATA.context.slot,
      contextRevision: '3',
      operationSlot: METADATA.operation.slot,
    }, 'EMAIL_LOGIN');

    expect(f.adapter.setItem).not.toHaveBeenCalled();
    expect(f.api.acknowledge).not.toHaveBeenCalled();
    expect(f.locks.request).toHaveBeenCalledTimes(1);
  });

  it('requires explicit acknowledgement', async () => {
    const f = fixture();

    f.api.recover.mockReturnValueOnce(of({
      outcome: 'ACKNOWLEDGEMENT_REQUIRED',
      contextRevision: '3',
    }));

    expect(await f.service.recover(ID)).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'RECOVERY_RESPONSE',
        operationId: ID,
        outcome: 'ACKNOWLEDGEMENT_REQUIRED',
        contextRevision: '3',
      },
    });

    expect(f.api.acknowledge).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('acknowledges a committed session without recovery', async () => {
    const f = fixture();

    expect(await f.service.acknowledge(ID)).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'ACKNOWLEDGEMENT_RESPONSE',
        operationId: ID,
        outcome: 'SESSION',
        contextRevision: '3',
      },
    });

    expect(f.api.recover).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('acknowledges a durable replay revocation', async () => {
    const f = fixture('SESSION_REFRESH');

    f.api.status.mockReturnValueOnce(of({
      outcome: 'REPLAY_REVOKED',
      contextRevision: '3',
      originalRevision: '2',
    }));

    f.api.acknowledge.mockReturnValueOnce(of({
      acknowledged: true,
      outcome: 'REVOKED',
    }));

    expect(await f.service.acknowledge(ID)).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'ACKNOWLEDGEMENT_RESPONSE',
        operationId: ID,
        outcome: 'REVOKED',
        contextRevision: '3',
      },
    });
  });

  it('preserves account-committed enrollment', async () => {
    const f = fixture('GOOGLE_ENROLLMENT');

    f.api.status.mockReturnValueOnce(of({
      outcome: 'ACCOUNT_COMMITTED',
      contextRevision: '2',
      originalRevision: '2',
    }));

    f.api.recover.mockReturnValueOnce(of({
      outcome: 'CONTINUE_ENROLLMENT',
      contextRevision: '2',
    }));

    expect(await f.service.recover(ID)).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'RECOVERY_RESPONSE',
        operationId: ID,
        outcome: 'CONTINUE_ENROLLMENT',
        contextRevision: '2',
      },
    });

    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it.each([
    'PENDING',
    'HANDED_OFF',
    'SUPERSEDED',
    'ACKNOWLEDGED',
  ] as const)(
    'blocks recovery and acknowledgement for %s',
    async outcome => {
      const f = fixture();

      f.api.status.mockReturnValue(of({
        outcome,
        contextRevision: '3',
        originalRevision: '2',
      }));

      expect(await f.service.recover(ID)).toEqual(REQUIRED);
      expect(await f.service.acknowledge(ID)).toEqual(REQUIRED);

      expect(f.api.recover).not.toHaveBeenCalled();
      expect(f.api.acknowledge).not.toHaveBeenCalled();
    },
  );

  it('blocks Google challenge recovery', async () => {
    const f = fixture('GOOGLE_CHALLENGE');

    expect(await f.service.recover(ID)).toEqual(REQUIRED);
    expect(f.api.status).not.toHaveBeenCalled();
  });

  it('blocks a substituted operation ID', async () => {
    const f = fixture();

    expect(await f.service.recover('wrong')).toEqual(REQUIRED);
    expect(f.api.status).not.toHaveBeenCalled();
  });

  it('blocks an older server revision', async () => {
    const f = fixture();

    f.api.status.mockReturnValueOnce(of({
      outcome: 'SESSION_COMMITTED',
      contextRevision: '1',
      originalRevision: '2',
    }));

    expect(await f.service.recover(ID)).toEqual(REQUIRED);
    expect(f.api.recover).not.toHaveBeenCalled();
  });

  it('blocks metadata replacement before recovery', async () => {
    const f = fixture();

    f.api.status.mockImplementationOnce(() => {
      f.change();

      return of({
        outcome: 'SESSION_COMMITTED',
        contextRevision: '3',
        originalRevision: '2',
      });
    });

    expect(await f.service.recover(ID)).toEqual(REQUIRED);
    expect(f.api.recover).not.toHaveBeenCalled();
  });

  it('rejects an inconsistent recovery revision', async () => {
    const f = fixture();

    f.api.recover.mockReturnValueOnce(of({
      outcome: 'RECOVERED',
      contextRevision: '5',
    }));

    expect(await f.service.recover(ID)).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects an inconsistent acknowledgement outcome', async () => {
    const f = fixture();

    f.api.acknowledge.mockReturnValueOnce(of({
      acknowledged: true,
      outcome: 'REVOKED',
    }));

    expect(await f.service.acknowledge(ID)).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('preserves metadata after lost recovery response', async () => {
    const f = fixture();

    f.api.recover.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.service.recover(ID)).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.api.recover).toHaveBeenCalledTimes(1);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects expiry during recovery', async () => {
    const f = fixture();

    f.api.recover.mockImplementationOnce(() => {
      f.expire();

      return of({
        outcome: 'RECOVERED',
        contextRevision: '4',
        originalRevision: '2',
      });
    });

    expect(await f.service.recover(ID)).toEqual(REQUIRED);
  });

  it('rejects closure during acknowledgement', async () => {
    const f = fixture();

    f.api.acknowledge.mockImplementationOnce(() => {
      f.close();

      return of({
        acknowledged: true,
        outcome: 'SESSION',
      });
    });

    expect(await f.service.acknowledge(ID)).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('blocks recovery during lock contention', async () => {
    const f = fixture();

    f.locks.request.mockImplementationOnce(
      async (_name, _options, callback) => callback(null),
    );

    expect(await f.service.recover(ID)).toEqual({
      kind: 'BUSY',
    });

    expect(f.api.status).not.toHaveBeenCalled();
    expect(f.api.recover).not.toHaveBeenCalled();
  });
});

describe('verified recovery persistence', () => {
  function finalizationFixture() {
    const f = fixture();

    f.api.status
      .mockReturnValueOnce(of({
        outcome: 'SESSION_COMMITTED',
        contextRevision: '3',
        originalRevision: '2',
      }))
      .mockReturnValueOnce(of({
        outcome: 'RECOVERED',
        contextRevision: '4',
        originalRevision: '2',
      }));

    const notification = {
      publish: vi.fn(() => true),
    };

    return {
      ...f,
      notification,
      finalize: () => f.service.recoverAndFinalize(
        ID, notification,
      ),
    };
  }

  it('persists verified recovery under one lock', async () => {
    const f = finalizationFixture();

    expect(await f.finalize()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'RECOVERY_FINALIZED',
        operationId: ID,
        contextRevision: '4',
      },
    });

    expect(f.locks.request).toHaveBeenCalledTimes(1);
    expect(f.api.status).toHaveBeenCalledTimes(2);
    expect(f.api.recover).toHaveBeenCalledTimes(1);
    expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    expect(f.notification.publish).toHaveBeenCalledTimes(1);

    const stored = JSON.parse(f.adapter.getItem());

    expect(stored.operation).toBeNull();
    expect(stored.refresh).toBeNull();
    expect(stored.context.revision).toBe('4');
    expect(stored.context.slot).toBe(METADATA.context.slot);
    expect(stored.context.expiresAt)
      .toBe(METADATA.context.expiresAt);
  });

  it('rechecks the exact recovered revision', async () => {
    const f = finalizationFixture();

    await f.finalize();

    expect(f.api.status).toHaveBeenNthCalledWith(
      2,
      {
        contextSlot: METADATA.context.slot,
        contextRevision: '4',
        operationSlot: METADATA.operation.slot,
      },
      'EMAIL_LOGIN',
    );
  });

  it.each([
    'SESSION_COMMITTED',
    'SUPERSEDED',
    'ACKNOWLEDGED',
    'PENDING',
  ] as const)(
    'preserves the marker when verification returns %s',
    async outcome => {
      const f = finalizationFixture();

      f.api.status.mockReset();

      f.api.status
        .mockReturnValueOnce(of({
          outcome: 'SESSION_COMMITTED',
          contextRevision: '3',
          originalRevision: '2',
        }))
        .mockReturnValueOnce(of({
          outcome,
          contextRevision: '4',
          originalRevision: '2',
        }));

      expect(await f.finalize()).toEqual(REQUIRED);
      expect(f.adapter.setItem).not.toHaveBeenCalled();
      expect(f.notification.publish).not.toHaveBeenCalled();
    },
  );

  it('rejects an inconsistent final revision', async () => {
    const f = finalizationFixture();

    f.api.status.mockReset();

    f.api.status
      .mockReturnValueOnce(of({
        outcome: 'SESSION_COMMITTED',
        contextRevision: '3',
        originalRevision: '2',
      }))
      .mockReturnValueOnce(of({
        outcome: 'RECOVERED',
        contextRevision: '5',
        originalRevision: '2',
      }));

    expect(await f.finalize()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('preserves the marker after lost verification', async () => {
    const f = finalizationFixture();

    f.api.status.mockReset();

    f.api.status
      .mockReturnValueOnce(of({
        outcome: 'SESSION_COMMITTED',
        contextRevision: '3',
        originalRevision: '2',
      }))
      .mockReturnValueOnce(
        throwError(() => new Error('Interrupted')),
      );

    expect(await f.finalize()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.adapter.setItem).not.toHaveBeenCalled();
    expect(f.api.recover).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite replaced metadata', async () => {
    const f = finalizationFixture();

    f.api.status.mockReset();

    f.api.status
      .mockReturnValueOnce(of({
        outcome: 'SESSION_COMMITTED',
        contextRevision: '3',
        originalRevision: '2',
      }))
      .mockImplementationOnce(() => {
        f.change();

        return of({
          outcome: 'RECOVERED',
          contextRevision: '4',
          originalRevision: '2',
        });
      });

    expect(await f.finalize()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects an unconfirmed storage write', async () => {
    const f = finalizationFixture();

    f.adapter.setItem.mockImplementationOnce(() => {});

    expect(await f.finalize()).toEqual(REQUIRED);
    expect(f.notification.publish).not.toHaveBeenCalled();
  });

  it('does not report success after notification failure', async () => {
    const f = finalizationFixture();

    f.notification.publish.mockReturnValueOnce(false);

    expect(await f.finalize()).toEqual(REQUIRED);
    expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    expect(f.api.recover).toHaveBeenCalledTimes(1);
  });

  it('rejects replacement during notification', async () => {
    const f = finalizationFixture();

    f.notification.publish.mockImplementationOnce(() => {
      f.change();
      return true;
    });

    expect(await f.finalize()).toEqual(REQUIRED);
  });

  it('preserves metadata when acknowledgement is required', async () => {
    const f = finalizationFixture();

    f.api.recover.mockReturnValueOnce(of({
      outcome: 'ACKNOWLEDGEMENT_REQUIRED',
      contextRevision: '3',
    }));

    expect(await f.finalize()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'RECOVERY_RESPONSE',
        operationId: ID,
        outcome: 'ACKNOWLEDGEMENT_REQUIRED',
        contextRevision: '3',
      },
    });

    expect(f.adapter.setItem).not.toHaveBeenCalled();
    expect(f.api.acknowledge).not.toHaveBeenCalled();
    expect(f.api.status).toHaveBeenCalledTimes(1);
  });

  it('finalizes an already recovered operation', async () => {
    const f = finalizationFixture();

    f.api.status.mockReset();

    f.api.status.mockReturnValue(of({
      outcome: 'RECOVERED',
      contextRevision: '4',
      originalRevision: '2',
    }));

    expect(await f.finalize()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'RECOVERY_FINALIZED',
        operationId: ID,
        contextRevision: '4',
      },
    });

    expect(f.api.recover).toHaveBeenCalledTimes(1);
    expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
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

      const service = new BrowserOperationRecovery(
        lock as never,
        storage as never,

        api as never,
        () => Date.parse('2026-12-15T00:00:00.000Z'),
      );

      expect(await service.recoverAndFinalize(operationId, notification, revision)).toEqual({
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
  it('accepts the exact committed revision', async () => {
    const f = fixture();
    const notification = { publish: vi.fn(() => true) };

    f.api.status.mockReturnValueOnce(of({
      outcome: 'SESSION_COMMITTED',
      contextRevision: '3',
      originalRevision: '2',
    }));

    f.api.status.mockReturnValueOnce(of({
      outcome: 'RECOVERED',
      contextRevision: '4',
      originalRevision: '2',
    }));

    expect(
      await f.service.recoverAndFinalize(ID, notification, '2'),
    ).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'RECOVERY_FINALIZED',
        operationId: ID,
        contextRevision: '4',
      },
    });

    expect(f.api.recover).toHaveBeenCalledTimes(1);
    expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    expect(notification.publish).toHaveBeenCalledTimes(1);
  });

  it.each(['2', '4', '5', '9223372036854775807'])(
    'rejects unexpected committed revision %s',
    async (revision) => {
      const f = fixture();
    const notification = { publish: vi.fn(() => true) };

      f.api.status.mockReturnValueOnce(of({
        outcome: 'SESSION_COMMITTED',
        contextRevision: revision,
        originalRevision: '2',
      }));

      expect(await f.service.recoverAndFinalize(ID, notification, '2')).toEqual(REQUIRED);
      expect(f.api.recover).not.toHaveBeenCalled();
      expect(f.api.acknowledge).not.toHaveBeenCalled();
      expect(f.adapter.setItem).not.toHaveBeenCalled();
    },
  );

  it('rejects a different original revision', async () => {
    const f = fixture();
    const notification = { publish: vi.fn(() => true) };

    expect(await f.service.recoverAndFinalize(ID, notification, '1')).toEqual(REQUIRED);
    expect(f.api.recover).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects a different operation kind', async () => {
    const f = fixture('SESSION_REFRESH');
    const notification = { publish: vi.fn(() => true) };

    expect(await f.service.recoverAndFinalize(ID, notification, '2')).toEqual(REQUIRED);
    expect(f.api.recover).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });
});

describe('recovery completion lifetime boundary', () => {
  it('keeps recovery unresolved when notification crosses operation expiry', async () => {
    const f = fixture();

    f.api.status.mockReturnValueOnce(of({
      outcome: 'SESSION_COMMITTED',
      contextRevision: '3',
      originalRevision: '2',
    }));

    f.api.status.mockReturnValueOnce(of({
      outcome: 'RECOVERED',
      contextRevision: '4',
      originalRevision: '2',
    }));

    const notification = {
      publish: vi.fn(() => {
        f.expire();
        return true;
      }),
    };

    expect(
      await f.service.recoverAndFinalize(ID, notification, '2'),
    ).toEqual(REQUIRED);

    expect(f.api.recover).toHaveBeenCalledTimes(1);
    expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    expect(notification.publish).toHaveBeenCalledTimes(1);
  });
});

describe('bound completion receipt retries', () => {
  function receiptFixture() {

    const f = fixture();
    const notification = { publish: vi.fn(() => true) };

    f.api.status.mockReturnValueOnce(of({
      outcome: 'SESSION_COMMITTED',
      contextRevision: '3',
      originalRevision: '2',
    }));

    f.api.status.mockReturnValue(of({
      outcome: 'RECOVERED',
      contextRevision: '4',
      originalRevision: '2',
    }));

    const execute = () =>
      f.service.recoverAndFinalize(ID, notification, '2');

    return {
      f,
      execute,
      publish: notification.publish,
      mutation: f.api.recover,
      change: () => f.change(),
      other: () => f.service.recoverAndFinalize('18000000-0000-4000-8000-000000000002', notification, '2'),
      unbound: () => f.service.recoverAndFinalize(ID, notification),
    };
  }

  const completed = {
    kind: 'COMPLETED',
    value: {
      kind: 'RECOVERY_FINALIZED',
      operationId: ID,
      contextRevision: '4',
    },
  };

  it('retries notification failure without repeating mutation',
    async () => {
      const r = receiptFixture();

      r.publish.mockReturnValueOnce(false);

      expect(await r.execute()).toEqual(REQUIRED);
      expect(await r.execute()).toEqual(completed);

      expect(r.mutation).toHaveBeenCalledTimes(1);
      expect(r.f.adapter.setItem).toHaveBeenCalledTimes(1);
      expect(r.publish).toHaveBeenCalledTimes(2);

      expect(r.f.api.status).toHaveBeenLastCalledWith({
        contextSlot: METADATA.context.slot,
        operationSlot: METADATA.operation.slot,
        contextRevision: '4',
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

      expect(r.mutation).toHaveBeenCalledTimes(1);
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
