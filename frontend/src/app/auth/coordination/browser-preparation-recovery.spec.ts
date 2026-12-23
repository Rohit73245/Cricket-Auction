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
  BrowserPreparationRecovery,
} from './browser-preparation-recovery';

import type {
  CoordinatedAuthApiService,
} from '../services/coordinated-auth-api.service';

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const METADATA = {
  version: 1,
  context: {
    slot: 'a'.repeat(64),
    revision: '1',
    expiresAt: '2027-01-01T00:00:00.000Z',
  },
  operation: null,
  refresh: {
    slot: 'c'.repeat(64),
    generation: '2',
    expiresAt: '2027-01-01T00:00:00.000Z',
  },
};

const CANDIDATE = {
  outcome: 'ABANDONABLE' as const,
  operationId: ID,
  kind: 'EMAIL_LOGIN' as const,
  expiresAt: '2026-12-16T00:00:00.000Z',
};

function fixture() {
  let raw: string | null = JSON.stringify(METADATA);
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
    abandonmentStatus: vi.fn<
      CoordinatedAuthApiService['abandonmentStatus']
    >(() => of(CANDIDATE)),

    abandonPreparation: vi.fn<
      CoordinatedAuthApiService['abandonPreparation']
    >(() => of({
      operationId: ID,
      cancelled: true as const,
    })),
  };

  const service = new BrowserPreparationRecovery(
    new BrowserAuthLock(locks as unknown as LockManager),
    storage,
    api,
    () => now,
  );

  return {
    adapter,
    storage,
    locks,
    api,
    service,
    setRaw: (value: string | null) => { raw = value; },
    setNow: (value: number) => { now = value; },
  };
}

const REQUIRED = {
  kind: 'COMPLETED',
  value: { kind: 'RECOVERY_REQUIRED' },
};

describe('Browser preparation recovery', () => {
  it('discovers without cancelling or writing metadata', async () => {
    const f = fixture();

    expect(await f.service.discover()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'ABANDONABLE',
        operationId: ID,
        operationKind: 'EMAIL_LOGIN',
        expiresAt: CANDIDATE.expiresAt,
      },
    });

    expect(f.api.abandonPreparation).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('requires explicit cancellation of the discovered operation', async () => {
    const f = fixture();

    await f.service.discover();

    expect(await f.service.cancel(ID)).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'CANCELLED',
        operationId: ID,
      },
    });

    expect(f.api.abandonmentStatus).toHaveBeenCalledTimes(2);

    expect(f.api.abandonPreparation)
      .toHaveBeenCalledExactlyOnceWith({
        contextSlot: METADATA.context.slot,
        contextRevision: '1',
      }, ID);

    expect(f.adapter.setItem).not.toHaveBeenCalled();

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: METADATA,
    });
  });

  it('does not cancel without discovery', async () => {
    const f = fixture();

    expect(await f.service.cancel(ID)).toEqual(REQUIRED);
    expect(f.api.abandonPreparation).not.toHaveBeenCalled();
  });

  it('rejects a different operation identifier', async () => {
    const f = fixture();

    await f.service.discover();

    expect(await f.service.cancel(OTHER)).toEqual(REQUIRED);
    expect(f.api.abandonPreparation).not.toHaveBeenCalled();
  });

  it('reports absence without mutating the server', async () => {
    const f = fixture();

    f.api.abandonmentStatus.mockReturnValueOnce(
      of({ outcome: 'NONE' as const }),
    );

    expect(await f.service.discover()).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'NONE' },
    });

    expect(f.api.abandonPreparation).not.toHaveBeenCalled();
  });

  it('rejects changed server preparation before cancellation', async () => {
    const f = fixture();

    await f.service.discover();

    f.api.abandonmentStatus.mockReturnValueOnce(
      of({ ...CANDIDATE, operationId: OTHER }),
    );

    expect(await f.service.cancel(ID)).toEqual(REQUIRED);
    expect(f.api.abandonPreparation).not.toHaveBeenCalled();
  });

  it('rejects changed browser revision', async () => {
    const f = fixture();

    await f.service.discover();

    f.storage.write({
      ...METADATA,
      context: { ...METADATA.context, revision: '2' },
    });

    expect(await f.service.cancel(ID)).toEqual(REQUIRED);
    expect(f.api.abandonPreparation).not.toHaveBeenCalled();
  });

  it('rejects an expired discovery', async () => {
    const f = fixture();

    await f.service.discover();

    f.setNow(Date.parse(CANDIDATE.expiresAt));

    expect(await f.service.cancel(ID)).toEqual(REQUIRED);
    expect(f.api.abandonPreparation).not.toHaveBeenCalled();
  });

  it('does not repeat an uncertain cancellation', async () => {
    const f = fixture();

    await f.service.discover();

    f.api.abandonPreparation.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.service.cancel(ID)).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(await f.service.cancel(ID)).toEqual(REQUIRED);
    expect(f.api.abandonPreparation).toHaveBeenCalledTimes(1);
  });

  it('does not reuse successful cancellation approval', async () => {
    const f = fixture();

    await f.service.discover();
    await f.service.cancel(ID);

    expect(await f.service.cancel(ID)).toEqual(REQUIRED);
    expect(f.api.abandonPreparation).toHaveBeenCalledTimes(1);
  });

  it('blocks recovery when an operation is already recorded', async () => {
    const f = fixture();

    f.storage.write({
      ...METADATA,
      operation: {
        id: ID,
        kind: 'EMAIL_LOGIN',
        slot: 'b'.repeat(64),
        expiresAt: CANDIDATE.expiresAt,
      },
    });

    expect(await f.service.discover()).toEqual(REQUIRED);
    expect(f.api.abandonmentStatus).not.toHaveBeenCalled();
  });

  it.each([null, 'invalid'])(
    'blocks missing or invalid metadata %#',
    async raw => {
      const f = fixture();

      f.setRaw(raw);

      expect(await f.service.discover()).toEqual(REQUIRED);
      expect(f.api.abandonmentStatus).not.toHaveBeenCalled();
    },
  );

  it('blocks requests during browser lock contention', async () => {
    const f = fixture();

    f.locks.request.mockImplementationOnce(
      async (_name, _options, callback) => callback(null),
    );

    expect(await f.service.discover()).toEqual({
      kind: 'BUSY',
    });

    expect(f.api.abandonmentStatus).not.toHaveBeenCalled();
  });

  it('rejects metadata changes during discovery', async () => {
    const f = fixture();

    f.api.abandonmentStatus.mockImplementationOnce(() => {
      f.storage.write({
        ...METADATA,
        context: { ...METADATA.context, revision: '2' },
      });

      return of(CANDIDATE);
    });

    expect(await f.service.discover()).toEqual(REQUIRED);
    expect(f.api.abandonPreparation).not.toHaveBeenCalled();
  });
});
