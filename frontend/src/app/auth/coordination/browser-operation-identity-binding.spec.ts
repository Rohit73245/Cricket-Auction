import { describe, expect, it, vi } from 'vitest';
import { of } from 'rxjs';

import {
  BrowserOperationReconciliation,
} from './browser-operation-reconciliation';

import type {
  BrowserAuthLock,
} from './browser-auth-lock';

import type {
  BrowserCoordinationStorage,
} from './browser-coordination-storage';

import type {
  CoordinatedAuthApiService,
} from '../services/coordinated-auth-api.service';

const ID = '18000000-0000-4000-8000-000000000001';

const OTHER_ID =
  '18000000-0000-4000-8000-000000000002';

const EXPECTED = Object.freeze({
  operationId: ID,
  contextRevision: '2',
});

function fixture(
  kind = 'EMAIL_LOGIN',
  operationId = ID,
  revision = '2',
) {
  const metadata = {
    version: 2,
    context: {
      slot: 'a'.repeat(64),
      revision,
      expiresAt: '2027-01-01T00:00:00.000Z',
    },
    preparation: null,
    operation: {
      id: operationId,
      kind,
      slot: 'b'.repeat(64),
      expiresAt: '2026-12-16T00:00:00.000Z',
    },
    refresh: null,
  };

  const lock = {
    run: async <T>(work: () => Promise<T>) => ({
      kind: 'COMPLETED' as const,
      value: await work(),
    }),
  };

  const storage = {
    read: vi.fn(() => ({
      kind: 'AVAILABLE',
      metadata,
    })),
    write: vi.fn(),
  };

  const api = {
    status: vi.fn(() => of({
      outcome: 'PENDING',
      contextRevision: revision,
      originalRevision: revision,
    })),
  };

  const service = new BrowserOperationReconciliation(
    lock as unknown as BrowserAuthLock,
    storage as unknown as BrowserCoordinationStorage,
    api as unknown as CoordinatedAuthApiService,
    () => Date.parse('2026-12-15T00:00:00.000Z'),
  );

  return { service, api, storage };
}

const REQUIRED = {
  kind: 'COMPLETED',
  value: {
    kind: 'RECOVERY_REQUIRED',
  },
};

describe('exact email operation inspection binding', () => {
  it('captures expected identity before asynchronous inspection',
    async () => {
      const f = fixture();

      const expected = {
        operationId: ID,
        contextRevision: '2',
      };

      const result = f.service.inspect(expected);

      expected.operationId = OTHER_ID;
      expected.contextRevision = '3';

      expect(await result).toEqual({
        kind: 'COMPLETED',
        value: {
          kind: 'OPERATION_STATUS',
          operationId: ID,
          outcome: 'PENDING',
          contextRevision: '2',
        },
      });

      expect(f.api.status).toHaveBeenCalledTimes(1);
      expect(f.storage.write).not.toHaveBeenCalled();
    },
  );

  it.each([
    '0',
    '-1',
    '2.0',
    ' 2',
    '9223372036854775808',
  ])('rejects invalid expected revision %s',
    async contextRevision => {
      const f = fixture();

      expect(await f.service.inspect({
        operationId: ID,
        contextRevision,
      })).toEqual(REQUIRED);

      expect(f.api.status).not.toHaveBeenCalled();
      expect(f.storage.write).not.toHaveBeenCalled();
    },
  );

  it('does not retain a previous caller identity',
    async () => {
      const f = fixture();

      expect(await f.service.inspect({
        operationId: OTHER_ID,
        contextRevision: '2',
      })).toEqual(REQUIRED);

      expect(await f.service.inspect(EXPECTED)).toEqual({
        kind: 'COMPLETED',
        value: {
          kind: 'OPERATION_STATUS',
          operationId: ID,
          outcome: 'PENDING',
          contextRevision: '2',
        },
      });

      expect(f.api.status).toHaveBeenCalledTimes(1);
    },
  );

  it('accepts the exact email operation identity', async () => {
    const f = fixture();

    expect(await f.service.inspect(EXPECTED)).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'OPERATION_STATUS',
        operationId: ID,
        outcome: 'PENDING',
        contextRevision: '2',
      },
    });

    expect(f.api.status).toHaveBeenCalledTimes(1);
    expect(f.storage.write).not.toHaveBeenCalled();
  });

  it('rejects a different operation ID', async () => {
    const f = fixture('EMAIL_LOGIN', OTHER_ID);

    expect(await f.service.inspect(EXPECTED))
      .toEqual(REQUIRED);

    expect(f.api.status).not.toHaveBeenCalled();
  });

  it.each(['1', '3'])(
    'rejects a different context revision %s',
    async revision => {
      const f = fixture('EMAIL_LOGIN', ID, revision);

      expect(await f.service.inspect(EXPECTED))
        .toEqual(REQUIRED);

      expect(f.api.status).not.toHaveBeenCalled();
    },
  );

  it.each([
    'GOOGLE_LOGIN',
    'GOOGLE_CHALLENGE',
    'GOOGLE_ENROLLMENT',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('rejects an unrelated operation kind %s',
    async kind => {
      const f = fixture(kind);

      expect(await f.service.inspect(EXPECTED))
        .toEqual(REQUIRED);

      expect(f.api.status).not.toHaveBeenCalled();
      expect(f.storage.write).not.toHaveBeenCalled();
    },
  );

  it('preserves existing unbound inspection', async () => {
    const f = fixture();

    expect(await f.service.inspect()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'OPERATION_STATUS',
        operationId: ID,
        outcome: 'PENDING',
        contextRevision: '2',
      },
    });

    expect(f.api.status).toHaveBeenCalledTimes(1);
  });

  it('rejects an empty expected operation ID', async () => {
    const f = fixture();

    expect(await f.service.inspect({
      operationId: '',
      contextRevision: '2',
    })).toEqual(REQUIRED);

    expect(f.api.status).not.toHaveBeenCalled();
  });

  it('rejects a noncanonical expected revision', async () => {
    const f = fixture();

    expect(await f.service.inspect({
      operationId: ID,
      contextRevision: '02',
    })).toEqual(REQUIRED);

    expect(f.api.status).not.toHaveBeenCalled();
  });
});
