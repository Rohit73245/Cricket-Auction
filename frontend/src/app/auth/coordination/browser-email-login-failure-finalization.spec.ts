import { describe, expect, it, vi } from 'vitest';
import { of, throwError, Subject } from 'rxjs';

import {
  BrowserEmailCompletionReceiptStore,
} from './browser-email-completion-receipt';

import {
  BrowserOperationRecovery,
} from './browser-operation-recovery';

import {
  BrowserSessionReconciliation,
} from './browser-session-reconciliation';

import type {
  BrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

import {
  BrowserAuthLock,
  BROWSER_AUTH_LOCK_NAME,
} from './browser-auth-lock';

import {
  BrowserCoordinationStorage,
} from './browser-coordination-storage';

import {
  BrowserEmailLoginFailureFinalization,
} from './browser-email-login-failure-finalization';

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
  refresh: {
    slot: 'c'.repeat(64),
    generation: '1',
    expiresAt: '2027-01-01T00:00:00.000Z',
  },
};

const REFERENCE = {
  contextSlot: METADATA.context.slot,
  contextRevision: '2',
  operationSlot: METADATA.operation.slot,
};

const PENDING = {
  outcome: 'PENDING',
  contextRevision: '2',
  originalRevision: '2',
} as const;

const FAILED = {
  outcome: 'FAILED',
  contextRevision: '2',
  originalRevision: '2',
} as const;

const REQUIRED = {
  kind: 'COMPLETED',
  value: { kind: 'RECOVERY_REQUIRED' },
};

const SUCCESS = {
  kind: 'COMPLETED',
  value: {
    kind: 'FAILURE_FINALIZED',
    operationId: ID,
    contextRevision: '2',
  },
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

  const notification = {
    publish: vi.fn(() => true),
  };

  const api = {
    status: vi.fn<CoordinatedAuthApiService['status']>(
      () => of(FAILED),
    ),
    finalizeEmailLoginFailure:
      vi.fn<CoordinatedAuthApiService['finalizeEmailLoginFailure']>(
        () => of(FAILED),
      ),
  };

  api.status.mockReturnValueOnce(of(PENDING));

  const receipts =
    new BrowserEmailCompletionReceiptStore(() => now);

  const service = new BrowserEmailLoginFailureFinalization(
    lock,
    storage,
    notification,
    api,
    () => now,
    receipts,
  );

  return {
    service,
    receipts,
    lock,
    storage,
    now: () => now,
    adapter,
    locks,
    api,
    notification,
    finalize: () => service.finalize(ID),
    stored: () => JSON.parse(raw),
    replace: (value: unknown) => {
      raw = JSON.stringify(value);
    },
    change: () => {
      raw = JSON.stringify({
        ...METADATA,
        operation: {
          ...METADATA.operation,
          id: '18000000-0000-4000-8000-000000000002',
        },
      });
    },
    expire: () => {
      now = Date.parse(METADATA.operation.expiresAt);
    },
    setTime: (value: number) => { now = value; },
    close: () => { available = false; },
  };
}

describe('lock-held email-login failure finalization', () => {
  describe('terminal failure receipt security', () => {
    it('rejects contradictory pending status after receipt creation',
      async () => {
        const f = fixture();

        f.adapter.setItem.mockImplementationOnce(() => {
          throw new Error('Storage interrupted');
        });

        expect(await f.finalize()).toEqual(REQUIRED);
        expect(f.stored()).toEqual(METADATA);

        f.api.status.mockReturnValueOnce(of(PENDING));

        expect(await f.finalize()).toEqual(REQUIRED);

        expect(f.api.finalizeEmailLoginFailure)
          .toHaveBeenCalledTimes(1);

        expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
        expect(f.stored()).toEqual(METADATA);
      },
    );

    it('retries original marker using verified failure only',
      async () => {
        const f = fixture();

        f.adapter.setItem.mockImplementationOnce(() => {
          throw new Error('Storage interrupted');
        });

        expect(await f.finalize()).toEqual(REQUIRED);
        expect(await f.finalize()).toEqual(SUCCESS);

        expect(f.api.finalizeEmailLoginFailure)
          .toHaveBeenCalledTimes(1);

        expect(f.stored().operation).toBeNull();
        expect(f.stored().refresh).toEqual(METADATA.refresh);
        expect(f.stored().context).toEqual(METADATA.context);
      },
    );

    it.each([
      'SESSION_COMMITTED',
      'ACKNOWLEDGED',
    ] as const)(
      'preserves metadata for committed outcome %s',
      async outcome => {
        const f = fixture();

        f.api.status.mockReset();
        f.api.status.mockReturnValue(of({
          outcome,
          contextRevision: '3',
          originalRevision: '2',
        }));

        expect(await f.finalize()).toEqual(REQUIRED);

        expect(f.api.finalizeEmailLoginFailure)
          .not.toHaveBeenCalled();

        expect(f.adapter.setItem).not.toHaveBeenCalled();
        expect(f.notification.publish).not.toHaveBeenCalled();
        expect(f.stored()).toEqual(METADATA);
      },
    );
  });

  describe('expected context revision binding', () => {
    it('accepts the exact expected revision', async () => {
      const f = fixture();

      expect(await f.service.finalize(ID, '2'))
        .toEqual(SUCCESS);

      expect(f.api.status).toHaveBeenCalledTimes(2);

      expect(f.api.finalizeEmailLoginFailure)
        .toHaveBeenCalledExactlyOnceWith(REFERENCE);

      expect(f.stored().operation).toBeNull();
      expect(f.stored().refresh).toEqual(METADATA.refresh);
      expect(f.stored().context).toEqual(METADATA.context);
    });

    it.each([
      '0',
      '1',
      '3',
      '02',
      '',
      ' 2',
      '2 ',
      '+2',
      '-2',
      '2.0',
      '9223372036854775808',
    ])('rejects expected revision %s before requests', async revision => {
      const f = fixture();

      expect(await f.service.finalize(ID, revision))
        .toEqual(REQUIRED);

      expect(f.api.status).not.toHaveBeenCalled();
      expect(f.api.finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();

      expect(f.adapter.setItem).not.toHaveBeenCalled();
      expect(f.notification.publish).not.toHaveBeenCalled();
      expect(f.stored()).toEqual(METADATA);
    });

    it.each([
      null,
      2,
      2n,
      true,
      {},
      ['2'],
    ])('rejects non-string revision %s', async revision => {
      const f = fixture();

      expect(await f.service.finalize(
        ID,
        revision as unknown as string,
      )).toEqual(REQUIRED);

      expect(f.api.status).not.toHaveBeenCalled();
      expect(f.api.finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();

      expect(f.adapter.setItem).not.toHaveBeenCalled();
      expect(f.notification.publish).not.toHaveBeenCalled();
      expect(f.stored()).toEqual(METADATA);
    });

    it('rejects the same operation under a newer revision', async () => {
      const f = fixture();

      const replacement = {
        ...METADATA,
        context: {
          ...METADATA.context,
          revision: '3',
        },
      };

      f.replace(replacement);

      expect(await f.service.finalize(ID, '2'))
        .toEqual(REQUIRED);

      expect(f.api.status).not.toHaveBeenCalled();
      expect(f.api.finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();

      expect(f.adapter.setItem).not.toHaveBeenCalled();
      expect(f.notification.publish).not.toHaveBeenCalled();
      expect(f.stored()).toEqual(replacement);
    });

    it('rejects a substituted ID despite matching revision', async () => {
      const f = fixture();

      expect(await f.service.finalize(
        '18000000-0000-4000-8000-000000000002',
        '2',
      )).toEqual(REQUIRED);

      expect(f.api.status).not.toHaveBeenCalled();
      expect(f.api.finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();

      expect(f.adapter.setItem).not.toHaveBeenCalled();
      expect(f.notification.publish).not.toHaveBeenCalled();
    });

    it('reconciles an already failed revision-bound operation', async () => {
      const f = fixture();

      f.api.status.mockReset();
      f.api.status.mockReturnValue(of(FAILED));

      expect(await f.service.finalize(ID, '2'))
        .toEqual(SUCCESS);

      expect(f.api.status).toHaveBeenCalledTimes(2);
      expect(f.api.finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();

      expect(f.stored().operation).toBeNull();
      expect(f.stored().refresh).toEqual(METADATA.refresh);
    });

    it('preserves BUSY for revision-bound finalization', async () => {
      const f = fixture();

      f.locks.request.mockImplementationOnce(
        async (_name, _options, callback) => callback(null),
      );

      expect(await f.service.finalize(ID, '2'))
        .toEqual({ kind: 'BUSY' });

      expect(f.api.status).not.toHaveBeenCalled();
      expect(f.api.finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();

      expect(f.adapter.setItem).not.toHaveBeenCalled();
    });
  });

  it('finalizes a pending operation under one lock', async () => {
    const f = fixture();

    expect(await f.finalize()).toEqual(SUCCESS);

    expect(f.locks.request).toHaveBeenCalledTimes(1);
    expect(f.api.status).toHaveBeenCalledTimes(2);

    expect(f.api.status).toHaveBeenNthCalledWith(
      1, REFERENCE, 'EMAIL_LOGIN',
    );

    expect(f.api.status).toHaveBeenNthCalledWith(
      2, REFERENCE, 'EMAIL_LOGIN',
    );

    expect(f.api.finalizeEmailLoginFailure)
      .toHaveBeenCalledExactlyOnceWith(REFERENCE);

    expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    expect(f.notification.publish).toHaveBeenCalledTimes(1);

    expect(f.stored()).toEqual({
      ...METADATA,
      operation: null,
    });
  });

  it('preserves existing refresh metadata exactly', async () => {
    const f = fixture();

    expect(await f.finalize()).toEqual(SUCCESS);
    expect(f.stored().refresh).toEqual(METADATA.refresh);
    expect(f.stored().context).toEqual(METADATA.context);
  });

  it('supports a browser without refresh metadata', async () => {
    const f = fixture();

    f.replace({ ...METADATA, refresh: null });

    expect(await f.finalize()).toEqual(SUCCESS);
    expect(f.stored().refresh).toBeNull();
  });

  it('reconciles an already failed operation without mutation', async () => {
    const f = fixture();

    f.api.status.mockReset();
    f.api.status.mockReturnValue(of(FAILED));

    expect(await f.finalize()).toEqual(SUCCESS);

    expect(f.api.status).toHaveBeenCalledTimes(2);
    expect(f.api.finalizeEmailLoginFailure)
      .not.toHaveBeenCalled();
  });

  it('rejects a substituted operation ID', async () => {
    const f = fixture();

    expect(await f.service.finalize('wrong'))
      .toEqual(REQUIRED);

    expect(f.api.status).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it.each([
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
    'GOOGLE_CHALLENGE',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('rejects operation kind %s', async kind => {
    const f = fixture(kind);

    expect(await f.finalize()).toEqual(REQUIRED);
    expect(f.api.status).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it.each([
    'SESSION_COMMITTED',
    'ACCOUNT_COMMITTED',
    'ACKNOWLEDGED',
    'RECOVERED',
    'REPLAY_REVOKED',
    'HANDED_OFF',
    'SUPERSEDED',
  ] as const)(
    'rejects initial status %s',
    async outcome => {
      const f = fixture();

      f.api.status.mockReset();
      f.api.status.mockReturnValue(of({
        outcome,
        contextRevision: '2',
        originalRevision: '2',
      }));

      expect(await f.finalize()).toEqual(REQUIRED);

      expect(f.api.finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();

      expect(f.adapter.setItem).not.toHaveBeenCalled();
    },
  );

  it.each(['1', '3', '02', '0'])(
    'rejects inconsistent initial revision %s',
    async contextRevision => {
      const f = fixture();

      f.api.status.mockReset();
      f.api.status.mockReturnValue(of({
        ...PENDING,
        contextRevision,
        originalRevision: '2',
      }));

      expect(await f.finalize()).toEqual(REQUIRED);

      expect(f.api.finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();

      expect(f.adapter.setItem).not.toHaveBeenCalled();
    },
  );

  it('rejects a mismatched failure response revision', async () => {
    const f = fixture();

    f.api.finalizeEmailLoginFailure.mockReturnValueOnce(
      of({ ...FAILED, contextRevision: '3' }),
    );

    expect(await f.finalize()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
    expect(f.api.status).toHaveBeenCalledTimes(1);
  });

  it.each([
    'PENDING',
    'SESSION_COMMITTED',
    'SUPERSEDED',
    'RECOVERED',
    'ACKNOWLEDGED',
  ] as const)(
    'preserves metadata after verification status %s',
    async outcome => {
      const f = fixture();

      f.api.status.mockReset();

      f.api.status
        .mockReturnValueOnce(of(PENDING))
        .mockReturnValueOnce(of({
          outcome,
          contextRevision: '2',
          originalRevision: '2',
        }));

      expect(await f.finalize()).toEqual(REQUIRED);
      expect(f.adapter.setItem).not.toHaveBeenCalled();
      expect(f.notification.publish).not.toHaveBeenCalled();
    },
  );

  it('rejects a mismatched verification revision', async () => {
    const f = fixture();

    f.api.status.mockReset();

    f.api.status
      .mockReturnValueOnce(of(PENDING))
      .mockReturnValueOnce(of({
        ...FAILED,
        contextRevision: '3',
        originalRevision: '2',
      }));

    expect(await f.finalize()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('preserves metadata after interrupted finalization', async () => {
    const f = fixture();

    f.api.finalizeEmailLoginFailure.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.finalize()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.stored()).toEqual(METADATA);
    expect(f.adapter.setItem).not.toHaveBeenCalled();

    expect(f.api.finalizeEmailLoginFailure)
      .toHaveBeenCalledTimes(1);
  });

  it('recovers after a lost finalization response', async () => {
    const f = fixture();

    f.api.finalizeEmailLoginFailure.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.finalize()).toEqual({
      kind: 'UNCONFIRMED',
    });

    // The next explicit request observes the server's
    // durable FAILED outcome, without replaying login.
    expect(await f.finalize()).toEqual(SUCCESS);

    expect(f.api.finalizeEmailLoginFailure)
      .toHaveBeenCalledTimes(1);
  });

  it('preserves metadata after interrupted verification', async () => {
    const f = fixture();

    f.api.status.mockReset();

    f.api.status
      .mockReturnValueOnce(of(PENDING))
      .mockReturnValueOnce(
        throwError(() => new Error('Interrupted')),
      );

    expect(await f.finalize()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.stored()).toEqual(METADATA);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects metadata replacement during initial status', async () => {
    const f = fixture();

    f.api.status.mockReset();

    f.api.status.mockImplementationOnce(() => {
      f.change();
      return of(PENDING);
    });

    expect(await f.finalize()).toEqual(REQUIRED);

    expect(f.api.finalizeEmailLoginFailure)
      .not.toHaveBeenCalled();

    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects replacement during finalization', async () => {
    const f = fixture();

    f.api.finalizeEmailLoginFailure.mockImplementationOnce(
      () => {
        f.change();
        return of(FAILED);
      },
    );

    expect(await f.finalize()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
    expect(f.stored().operation.id).not.toBe(ID);
  });

  it('rejects replacement during verification', async () => {
    const f = fixture();

    f.api.status.mockReset();

    f.api.status
      .mockReturnValueOnce(of(PENDING))
      .mockImplementationOnce(() => {
        f.change();
        return of(FAILED);
      });

    expect(await f.finalize()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects expiry before any server request', async () => {
    const f = fixture();

    f.expire();

    expect(await f.finalize()).toEqual(REQUIRED);
    expect(f.api.status).not.toHaveBeenCalled();
  });

  it('rejects expiry during finalization', async () => {
    const f = fixture();

    f.api.finalizeEmailLoginFailure.mockImplementationOnce(
      () => {
        f.expire();
        return of(FAILED);
      },
    );

    expect(await f.finalize()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects expiry during verification', async () => {
    const f = fixture();

    f.api.status.mockReset();

    f.api.status
      .mockReturnValueOnce(of(PENDING))
      .mockImplementationOnce(() => {
        f.expire();
        return of(FAILED);
      });

    expect(await f.finalize()).toEqual(REQUIRED);
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it.each([NaN, Infinity, -1, 1.5])(
    'rejects invalid clock value %s',
    async now => {
      const f = fixture();

      f.setTime(now);

      expect(await f.finalize()).toEqual(REQUIRED);
      expect(f.api.status).not.toHaveBeenCalled();
    },
  );

  it('rejects missing operation metadata', async () => {
    const f = fixture();

    f.replace({ ...METADATA, operation: null });

    expect(await f.finalize()).toEqual(REQUIRED);
    expect(f.api.status).not.toHaveBeenCalled();
  });

  it('rejects an unconfirmed storage write', async () => {
    const f = fixture();

    f.adapter.setItem.mockImplementationOnce(() => {});

    expect(await f.finalize()).toEqual(REQUIRED);
    expect(f.notification.publish).not.toHaveBeenCalled();
    expect(f.stored()).toEqual(METADATA);
  });

  it('does not assume rollback after a write throws', async () => {
    const f = fixture();

    f.adapter.setItem.mockImplementationOnce(
      (_key, value) => {
        f.replace(JSON.parse(value));
        throw new Error('Unconfirmed write');
      },
    );

    expect(await f.finalize()).toEqual(REQUIRED);

    expect(f.stored().operation).toBeNull();
    expect(f.stored().refresh).toEqual(METADATA.refresh);
    expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    expect(f.notification.publish).not.toHaveBeenCalled();
  });

  it('does not report success after notification failure', async () => {
    const f = fixture();

    f.notification.publish.mockReturnValueOnce(false);

    expect(await f.finalize()).toEqual(REQUIRED);
    expect(f.stored().operation).toBeNull();
    expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite metadata replaced during notification', async () => {
    const f = fixture();

    f.notification.publish.mockImplementationOnce(() => {
      f.change();
      return true;
    });

    expect(await f.finalize()).toEqual(REQUIRED);
    expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    expect(f.stored().operation.id).not.toBe(ID);
  });

  it('rejects expiry during notification', async () => {
    const f = fixture();

    f.notification.publish.mockImplementationOnce(() => {
      f.expire();
      return true;
    });

    expect(await f.finalize()).toEqual(REQUIRED);
  });

  it('rejects runtime closure during finalization', async () => {
    const f = fixture();

    f.api.finalizeEmailLoginFailure.mockImplementationOnce(
      () => {
        f.close();
        return of(FAILED);
      },
    );

    expect(await f.finalize()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('blocks external browser lock contention', async () => {
    const f = fixture();

    f.locks.request.mockImplementationOnce(
      async (_name, _options, callback) => callback(null),
    );

    expect(await f.finalize()).toEqual({
      kind: 'BUSY',
    });

    expect(f.api.status).not.toHaveBeenCalled();
  });

  it('blocks concurrent local finalization without queueing', async () => {
    const f = fixture();

    const pending = new Subject<typeof FAILED>();

    f.api.finalizeEmailLoginFailure.mockReturnValueOnce(
      pending,
    );

    const first = f.finalize();

    expect(await f.finalize()).toEqual({
      kind: 'BUSY',
    });

    await Promise.resolve();

    expect(f.api.finalizeEmailLoginFailure)
      .toHaveBeenCalledTimes(1);

    pending.next(FAILED);
    pending.complete();

    expect(await first).toEqual(SUCCESS);

    expect(f.locks.request).toHaveBeenCalledTimes(1);
    expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
  });

  describe('uncertain marker removal recovery', () => {
    it('retries after a committed write throws', async () => {
      const f = fixture();

      f.adapter.setItem.mockImplementationOnce(
        (_key, value) => {
          f.replace(JSON.parse(value));
          throw new Error('Unconfirmed write');
        },
      );

      expect(await f.finalize()).toEqual(REQUIRED);
      expect(f.stored().operation).toBeNull();

      expect(await f.finalize()).toEqual(SUCCESS);

      expect(f.api.status).toHaveBeenCalledTimes(3);
      expect(f.api.finalizeEmailLoginFailure)
        .toHaveBeenCalledTimes(1);
      expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
      expect(f.stored().refresh).toEqual(METADATA.refresh);
    });

    it('retries after notification failure', async () => {
      const f = fixture();

      f.notification.publish.mockReturnValueOnce(false);

      expect(await f.finalize()).toEqual(REQUIRED);
      expect(await f.finalize()).toEqual(SUCCESS);

      expect(f.api.status).toHaveBeenLastCalledWith(
        REFERENCE, 'EMAIL_LOGIN',
      );
      expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
      expect(f.notification.publish).toHaveBeenCalledTimes(2);
    });

    it('requires fresh authoritative FAILED evidence', async () => {
      const f = fixture();

      f.notification.publish.mockReturnValueOnce(false);
      expect(await f.finalize()).toEqual(REQUIRED);

      f.api.status.mockReturnValueOnce(of(PENDING));

      expect(await f.finalize()).toEqual(REQUIRED);
      expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
      expect(f.api.finalizeEmailLoginFailure)
        .toHaveBeenCalledTimes(1);

      expect(await f.finalize()).toEqual(SUCCESS);
    });

    it('rejects a different operation ID or revision', async () => {
      const f = fixture();

      f.notification.publish.mockReturnValueOnce(false);
      expect(await f.finalize()).toEqual(REQUIRED);

      expect(await f.service.finalize('wrong', '2'))
        .toEqual(REQUIRED);

      expect(await f.service.finalize(ID, '3'))
        .toEqual(REQUIRED);

      expect(f.api.status).toHaveBeenCalledTimes(2);
      expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    });

    it('rejects changed refresh metadata', async () => {
      const f = fixture();

      f.notification.publish.mockReturnValueOnce(false);
      expect(await f.finalize()).toEqual(REQUIRED);

      f.replace({
        ...METADATA,
        operation: null,
        refresh: {
          ...METADATA.refresh,
          generation: '2',
        },
      });

      expect(await f.finalize()).toEqual(REQUIRED);
      expect(f.api.status).toHaveBeenCalledTimes(2);
      expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
      expect(f.stored().refresh.generation).toBe('2');
    });

    it('rejects replacement during retry verification', async () => {
      const f = fixture();

      f.notification.publish.mockReturnValueOnce(false);
      expect(await f.finalize()).toEqual(REQUIRED);

      f.api.status.mockImplementationOnce(() => {
        f.change();
        return of(FAILED);
      });

      expect(await f.finalize()).toEqual(REQUIRED);
      expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
      expect(f.stored().operation.id).not.toBe(ID);
    });

    it('rejects expired receipt evidence', async () => {
      const f = fixture();

      f.notification.publish.mockReturnValueOnce(false);
      expect(await f.finalize()).toEqual(REQUIRED);

      f.expire();

      expect(await f.finalize()).toEqual(REQUIRED);
      expect(f.api.status).toHaveBeenCalledTimes(2);
      expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    });

    it('retains evidence after interrupted retry status', async () => {
      const f = fixture();

      f.notification.publish.mockReturnValueOnce(false);
      expect(await f.finalize()).toEqual(REQUIRED);

      f.api.status.mockReturnValueOnce(
        throwError(() => new Error('Interrupted')),
      );

      expect(await f.finalize()).toEqual({
        kind: 'UNCONFIRMED',
      });

      expect(await f.finalize()).toEqual(SUCCESS);
      expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    });

    it('discards receipt after confirmed retry completion', async () => {
      const f = fixture();

      f.notification.publish.mockReturnValueOnce(false);
      expect(await f.finalize()).toEqual(REQUIRED);
      expect(await f.finalize()).toEqual(SUCCESS);
      expect(await f.finalize()).toEqual(REQUIRED);

      expect(f.api.status).toHaveBeenCalledTimes(3);
      expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    });

    it('preserves retry evidence during browser lock contention', async () => {
      const f = fixture();

      f.notification.publish.mockReturnValueOnce(false);
      expect(await f.finalize()).toEqual(REQUIRED);

      f.locks.request.mockImplementationOnce(
        async (_name, _options, callback) => callback(null),
      );

      expect(await f.finalize()).toEqual({ kind: 'BUSY' });
      expect(f.api.status).toHaveBeenCalledTimes(2);

      expect(await f.finalize()).toEqual(SUCCESS);
    });
  });

  describe('receipt retention and acknowledgement', () => {
    it('retains evidence after successful finalization', async () => {
      const f = fixture();

      expect(await f.service.finalize(ID, '2', true))
        .toEqual(SUCCESS);

      expect(await f.service.finalize(ID, '2', true))
        .toEqual(SUCCESS);

      expect(f.api.status).toHaveBeenCalledTimes(3);
      expect(f.api.finalizeEmailLoginFailure)
        .toHaveBeenCalledTimes(1);
      expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    });

    it('requires an exact revision for retained recovery', async () => {
      const f = fixture();

      expect(await f.service.finalize(ID, undefined, true))
        .toEqual(REQUIRED);

      expect(f.api.status).not.toHaveBeenCalled();
      expect(f.adapter.setItem).not.toHaveBeenCalled();
    });

    it('acknowledges only matching receipt ownership', async () => {
      const f = fixture();

      expect(await f.service.finalize(ID, '2', true))
        .toEqual(SUCCESS);

      expect(f.service.acknowledgeReceipt('wrong', '2'))
        .toBe(false);

      expect(f.service.acknowledgeReceipt(ID, '3'))
        .toBe(false);

      expect(await f.service.finalize(ID, '2', true))
        .toEqual(SUCCESS);

      expect(f.service.acknowledgeReceipt(ID, '2'))
        .toBe(true);

      expect(f.service.acknowledgeReceipt(ID, '2'))
        .toBe(false);

      expect(await f.service.finalize(ID, '2', true))
        .toEqual(REQUIRED);

      expect(f.api.status).toHaveBeenCalledTimes(3);
      expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    });

    it('acknowledges no receipt before finalization', () => {
      const f = fixture();

      expect(f.service.acknowledgeReceipt(ID, '2'))
        .toBe(false);

      expect(f.api.status).not.toHaveBeenCalled();
      expect(f.adapter.setItem).not.toHaveBeenCalled();
    });

    it('retains evidence after successful interrupted retry', async () => {
      const f = fixture();

      f.notification.publish.mockReturnValueOnce(false);

      expect(await f.service.finalize(ID, '2', true))
        .toEqual(REQUIRED);

      expect(await f.service.finalize(ID, '2', true))
        .toEqual(SUCCESS);

      expect(await f.service.finalize(ID, '2', true))
        .toEqual(SUCCESS);

      expect(f.api.status).toHaveBeenCalledTimes(4);
      expect(f.adapter.setItem).toHaveBeenCalledTimes(1);

      expect(f.service.acknowledgeReceipt(ID, '2'))
        .toBe(true);
    });

    it('does not mutate storage or call APIs during acknowledgement', async () => {
      const f = fixture();

      expect(await f.service.finalize(ID, '2', true))
        .toEqual(SUCCESS);

      expect(f.service.acknowledgeReceipt(ID, '2'))
        .toBe(true);

      expect(f.api.status).toHaveBeenCalledTimes(2);
      expect(f.api.finalizeEmailLoginFailure)
        .toHaveBeenCalledTimes(1);
      expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
      expect(f.notification.publish).toHaveBeenCalledTimes(1);
      expect(f.stored().refresh).toEqual(METADATA.refresh);
    });

    it('does not extend retained receipt lifetime', async () => {
      const f = fixture();

      expect(await f.service.finalize(ID, '2', true))
        .toEqual(SUCCESS);

      f.expire();

      expect(await f.service.finalize(ID, '2', true))
        .toEqual(REQUIRED);

      expect(f.service.acknowledgeReceipt(ID, '2'))
        .toBe(false);

      expect(f.api.status).toHaveBeenCalledTimes(2);
      expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    });
  });

  it('does not repeat finalization after confirmed completion', async () => {
    const f = fixture();

    expect(await f.finalize()).toEqual(SUCCESS);
    expect(await f.finalize()).toEqual(REQUIRED);

    expect(f.api.finalizeEmailLoginFailure)
      .toHaveBeenCalledTimes(1);

    expect(f.api.status).toHaveBeenCalledTimes(2);
    expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
  });
});

describe('cross-component completion receipt isolation', () => {
  function sharedFixture() {
    const f = fixture();

    const api = {
      ...f.api,
      recover: vi.fn<CoordinatedAuthApiService['recover']>(
        () => { throw new Error('Unexpected recovery'); },
      ),
      acknowledge:
        vi.fn<CoordinatedAuthApiService['acknowledge']>(
          () => { throw new Error('Unexpected acknowledgement'); },
        ),
      reconcileSession:
        vi.fn<CoordinatedAuthApiService['reconcileSession']>(
          () => { throw new Error('Unexpected reconciliation'); },
        ),
    };

    const recovery = new BrowserOperationRecovery(
      f.lock, f.storage, api, f.now, f.receipts,
    );

    const reconciliation = new BrowserSessionReconciliation(
      f.lock, f.storage, f.notification,
      api, f.now, f.receipts,
    );

    return { f, api, recovery, reconciliation };
  }

  function retain(
    f: ReturnType<typeof fixture>,
    outcome: 'FAILED' | 'ACKNOWLEDGED' | 'RECOVERED',
  ) {
    const original = METADATA as BrowserCoordinationMetadata;

    const candidate: BrowserCoordinationMetadata = {
      ...original,
      context: {
        ...original.context,
        revision:
          outcome === 'FAILED' ? '2' :
          outcome === 'ACKNOWLEDGED' ? '3' : '4',
      },
      operation: null,
      refresh: outcome === 'RECOVERED'
        ? null
        : outcome === 'ACKNOWLEDGED'
          ? {
              slot: 'd'.repeat(64),
              generation: '0',
              expiresAt: original.context.expiresAt,
            }
          : original.refresh,
    };

    const receipt = f.receipts.retain(
      original, candidate, outcome,
    );

    expect(receipt).not.toBeNull();

    return receipt!;
  }

  it.each(['ACKNOWLEDGED', 'RECOVERED'] as const)(
    'failure finalization rejects retained %s evidence',
    async outcome => {
      const { f } = sharedFixture();

      const receipt = retain(f, outcome);

      expect(await f.service.finalize(ID, '2', true))
        .toEqual(REQUIRED);

      expect(f.service.acknowledgeReceipt(ID, '2'))
        .toBe(false);

      expect(f.receipts.find(ID, '2')).toBe(receipt);
      expect(f.api.status).not.toHaveBeenCalled();
      expect(f.api.finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();
      expect(f.adapter.setItem).not.toHaveBeenCalled();
    },
  );

  it.each(['FAILED', 'ACKNOWLEDGED'] as const)(
    'session recovery rejects retained %s evidence',
    async outcome => {
      const { f, api, recovery } = sharedFixture();

      const receipt = retain(f, outcome);

      expect(await recovery.recoverAndFinalize(
        ID, f.notification, '2',
      )).toEqual(REQUIRED);

      expect(f.receipts.find(ID, '2')).toBe(receipt);
      expect(api.status).not.toHaveBeenCalled();
      expect(api.recover).not.toHaveBeenCalled();
      expect(f.adapter.setItem).not.toHaveBeenCalled();
    },
  );

  it.each(['FAILED', 'RECOVERED'] as const)(
    'reconciliation rejects retained %s evidence',
    async outcome => {
      const { f, api, reconciliation } = sharedFixture();

      const receipt = retain(f, outcome);

      expect(await reconciliation.reconcile(ID, '2'))
        .toEqual(REQUIRED);

      expect(await reconciliation.acknowledgeAndReconcile(
        ID, '2',
      )).toEqual(REQUIRED);

      expect(f.receipts.find(ID, '2')).toBe(receipt);
      expect(api.status).not.toHaveBeenCalled();
      expect(api.acknowledge).not.toHaveBeenCalled();
      expect(api.reconcileSession).not.toHaveBeenCalled();
      expect(f.adapter.setItem).not.toHaveBeenCalled();
    },
  );

  it('shares an actual finalized failure receipt',
    async () => {
      const { f, api, recovery, reconciliation } =
        sharedFixture();

      expect(await f.service.finalize(ID, '2', true))
        .toEqual(SUCCESS);

      const receipt = f.receipts.find(ID, '2');

      expect(receipt?.outcome).toBe('FAILED');

      api.status.mockClear();

      expect(await recovery.recoverAndFinalize(
        ID, f.notification, '2',
      )).toEqual(REQUIRED);

      expect(await reconciliation.reconcile(ID, '2'))
        .toEqual(REQUIRED);

      expect(api.status).not.toHaveBeenCalled();
      expect(api.recover).not.toHaveBeenCalled();
      expect(api.reconcileSession).not.toHaveBeenCalled();

      expect(f.receipts.find(ID, '2')).toBe(receipt);
      expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects acknowledgement after metadata changes',
    async () => {
      const { f } = sharedFixture();

      expect(await f.service.finalize(ID, '2', true))
        .toEqual(SUCCESS);

      const receipt = f.receipts.find(ID, '2');

      f.change();

      expect(f.service.acknowledgeReceipt(ID, '2'))
        .toBe(false);

      expect(f.receipts.find(ID, '2')).toBe(receipt);
      expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
    },
  );
});
