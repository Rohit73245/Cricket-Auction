import { describe, expect, it, vi } from 'vitest';
import { of, throwError } from 'rxjs';

import {
  BrowserEmailCompletionBoundary,
} from './browser-email-completion-boundary';

import type {
  BrowserAuthLock,
} from './browser-auth-lock';

import type {
  BrowserCoordinationStorage,
} from './browser-coordination-storage';

import type {
  BrowserEmailCompletionReceiptStore,
} from './browser-email-completion-receipt';

import type {
  CoordinatedAuthApiService,
} from '../services/coordinated-auth-api.service';

const ID = '18000000-0000-4000-8000-000000000001';

function fixture(
  outcome: 'FAILED' | 'RECOVERED' | 'ACKNOWLEDGED' = 'FAILED',
) {
  let held = false;

  const revision =
    outcome === 'FAILED' ? '2' :
    outcome === 'RECOVERED' ? '4' : '3';

  const original = {
    version: 2,
    context: {
      slot: 'a'.repeat(64),
      revision: '2',
      expiresAt: '2027-01-14T00:00:00.000Z',
    },
    preparation: null,
    operation: {
      id: ID,
      kind: 'EMAIL_LOGIN',
      slot: 'b'.repeat(64),
      expiresAt: '2026-12-18T00:00:00.000Z',
    },
    refresh: null,
  };

  const candidate = {
    ...original,
    context: {
      ...original.context,
      revision,
    },
    operation: null,
    refresh: outcome === 'ACKNOWLEDGED'
      ? {
          slot: 'c'.repeat(64),
          generation: '0',
          expiresAt: original.context.expiresAt,
        }
      : null,
  };

  const receipt = {
    operationId: ID,
    originalRevision: '2',
    finalRevision: revision,
    outcome,
    original,
    candidate,
  };

  const lock = {
    run: vi.fn(async (action: () => Promise<unknown>) => {
      held = true;

      try {
        return {
          kind: 'COMPLETED',
          value: await action(),
        };
      } finally {
        held = false;
      }
    }),
  };

  const storage = {
    read: vi.fn(() => ({
      kind: 'AVAILABLE',
      metadata: candidate,
    })),
  };

  const receipts = {
    find: vi.fn((): typeof receipt | null => receipt),
    matchesCandidate: vi.fn(() => true),
    consumeAfterVerifiedRelease: vi.fn(() => true),
  };

  const api = {
    status: vi.fn(() => of({
      outcome,
      contextRevision: revision,
      originalRevision: '2',
    })),
  };

  const current = vi.fn(() => true);

  const release = vi.fn(() => {
    expect(held).toBe(true);
    return true;
  });

  const boundary = new BrowserEmailCompletionBoundary(
    lock as unknown as BrowserAuthLock,
    storage as unknown as BrowserCoordinationStorage,
    receipts as unknown as BrowserEmailCompletionReceiptStore,
    api as unknown as Pick<CoordinatedAuthApiService, 'status'>,
  );

  return {
    boundary, lock, storage, receipts, api,
    current, release, revision, receipt,
    execute: () => boundary.complete(
      ID, '2', current, release,
    ),
  };
}

const REQUIRED = {
  kind: 'COMPLETED',
  value: { kind: 'RECOVERY_REQUIRED' },
};

describe('Email completion boundary', () => {

  it('does not consume evidence before verification', () => {
    const f = fixture();

    expect(f.boundary.consumeConfirmedReceipt(
      ID, '2', f.current,
    )).toBe(false);

    expect(f.receipts.consumeAfterVerifiedRelease)
      .not.toHaveBeenCalled();
  });

  it.each(['FAILED', 'RECOVERED'] as const)(
    'consumes confirmed %s evidence exactly once',
    async outcome => {
      const f = fixture(outcome);

      await f.boundary.verifyCompletion(
        ID, '2', f.current,
      );

      expect(f.boundary.consumeConfirmedReceipt(
        ID, '2', f.current,
      )).toBe(true);

      expect(f.boundary.consumeConfirmedReceipt(
        ID, '2', f.current,
      )).toBe(false);

      expect(f.boundary.hasConfirmedReceipt(
        ID, '2', f.current,
      )).toBe(false);

      expect(f.receipts.consumeAfterVerifiedRelease)
        .toHaveBeenCalledExactlyOnceWith(f.receipt);

      expect(f.api.status).toHaveBeenCalledTimes(1);
      expect(f.release).not.toHaveBeenCalled();
    },
  );

  it('rejects consumption of acknowledged recovery',
    async () => {
      const f = fixture('ACKNOWLEDGED');

      await f.boundary.verifyCompletion(
        ID, '2', f.current,
      );

      expect(f.boundary.consumeConfirmedReceipt(
        ID, '2', f.current,
      )).toBe(false);

      expect(f.receipts.consumeAfterVerifiedRelease)
        .not.toHaveBeenCalled();
    },
  );

  it.each([
    'identity',
    'revision',
    'replacement',
    'expiry',
    'metadata',
    'ownership',
  ] as const)(
    'rejects consumption after %s mismatch',
    async mismatch => {
      const f = fixture();

      await f.boundary.verifyCompletion(
        ID, '2', f.current,
      );

      let operationId = ID;
      let revision = '2';

      switch (mismatch) {
        case 'identity':
          operationId =
            '18000000-0000-4000-8000-000000000002';
          break;
        case 'revision':
          revision = '3';
          break;
        case 'replacement':
          f.receipts.find.mockReturnValue({
            ...f.receipt,
          });
          break;
        case 'expiry':
          f.receipts.find.mockReturnValue(null);
          break;
        case 'metadata':
          f.receipts.matchesCandidate.mockReturnValue(false);
          break;
        case 'ownership':
          f.current.mockReturnValue(false);
          break;
      }

      expect(f.boundary.consumeConfirmedReceipt(
        operationId, revision, f.current,
      )).toBe(false);

      expect(f.receipts.consumeAfterVerifiedRelease)
        .not.toHaveBeenCalled();

      expect(f.release).not.toHaveBeenCalled();
    },
  );

  it('preserves confirmation when consumption is refused',
    async () => {
      const f = fixture();

      await f.boundary.verifyCompletion(
        ID, '2', f.current,
      );

      f.receipts.consumeAfterVerifiedRelease
        .mockReturnValue(false);

      expect(f.boundary.consumeConfirmedReceipt(
        ID, '2', f.current,
      )).toBe(false);

      expect(f.boundary.hasConfirmedReceipt(
        ID, '2', f.current,
      )).toBe(true);

      expect(f.release).not.toHaveBeenCalled();
    },
  );


  it('requires verification before confirming receipt identity',
    async () => {
      const f = fixture();

      expect(f.boundary.hasConfirmedReceipt(
        ID, '2', f.current,
      )).toBe(false);

      await f.boundary.verifyCompletion(
        ID, '2', f.current,
      );

      expect(f.boundary.hasConfirmedReceipt(
        ID, '2', f.current,
      )).toBe(true);

      expect(f.receipts.consumeAfterVerifiedRelease)
        .not.toHaveBeenCalled();
    },
  );

  it('rejects a different operation or original revision',
    async () => {
      const f = fixture();

      await f.boundary.verifyCompletion(
        ID, '2', f.current,
      );

      expect(f.boundary.hasConfirmedReceipt(
        '18000000-0000-4000-8000-000000000002',
        '2', f.current,
      )).toBe(false);

      expect(f.boundary.hasConfirmedReceipt(
        ID, '3', f.current,
      )).toBe(false);
    },
  );

  it('rejects replacement receipt identity', async () => {
    const f = fixture();

    await f.boundary.verifyCompletion(
      ID, '2', f.current,
    );

    f.receipts.find.mockReturnValue({
      ...f.receipt,
    });

    expect(f.boundary.hasConfirmedReceipt(
      ID, '2', f.current,
    )).toBe(false);
  });

  it('rejects metadata changes after verification', async () => {
    const f = fixture();

    await f.boundary.verifyCompletion(
      ID, '2', f.current,
    );

    f.receipts.matchesCandidate.mockReturnValue(false);

    expect(f.boundary.hasConfirmedReceipt(
      ID, '2', f.current,
    )).toBe(false);
  });

  it('rejects ownership changes after verification', async () => {
    const f = fixture();

    await f.boundary.verifyCompletion(
      ID, '2', f.current,
    );

    f.current.mockReturnValue(false);

    expect(f.boundary.hasConfirmedReceipt(
      ID, '2', f.current,
    )).toBe(false);
  });

  it('does not confirm evidence when the outer lock rejects',
    async () => {
      const f = fixture();

      f.lock.run.mockImplementationOnce(async action => {
        await action();
        throw new Error('Outer completion unconfirmed');
      });

      expect(await f.boundary.verifyCompletion(
        ID, '2', f.current,
      )).toEqual({ kind: 'UNCONFIRMED' });

      expect(f.boundary.hasConfirmedReceipt(
        ID, '2', f.current,
      )).toBe(false);

      expect(f.receipts.consumeAfterVerifiedRelease)
        .not.toHaveBeenCalled();
    },
  );

  it('prevents obsolete verification from restoring confirmation',
    async () => {
      const f = fixture();

      let resume!: () => void;

      const gate = new Promise<void>(resolve => {
        resume = resolve;
      });

      let entered!: () => void;

      const ready = new Promise<void>(resolve => {
        entered = resolve;
      });

      f.lock.run.mockImplementationOnce(async action => {
        const value = await action();

        entered();
        await gate;

        return {
          kind: 'COMPLETED',
          value,
        };
      });

      const earlier = f.boundary.verifyCompletion(
        ID, '2', f.current,
      );

      await ready;

      f.api.status.mockReturnValue(
        throwError(() => new Error('Verification unavailable')),
      );

      try {
        expect(await f.boundary.verifyCompletion(
          ID, '2', f.current,
        )).toEqual(REQUIRED);
      } finally {
        resume();
      }

      expect(await earlier).toEqual({
        kind: 'UNCONFIRMED',
      });

      expect(f.boundary.hasConfirmedReceipt(
        ID, '2', f.current,
      )).toBe(false);

      expect(f.receipts.consumeAfterVerifiedRelease)
        .not.toHaveBeenCalled();
    },
  );


  it.each(['FAILED', 'RECOVERED'] as const)(
    'verifies %s without consuming completion evidence',
    async outcome => {
      const f = fixture(outcome);

      expect(await f.boundary.verifyCompletion(
        ID, '2', f.current,
      )).toEqual({
        kind: 'COMPLETED',
        value: {
          kind: 'COMPLETION_CONFIRMED',
          operationId: ID,
          contextRevision: f.revision,
          outcome,
        },
      });

      expect(f.api.status).toHaveBeenCalledTimes(1);
      expect(f.release).not.toHaveBeenCalled();
      expect(f.receipts.consumeAfterVerifiedRelease)
        .not.toHaveBeenCalled();
    },
  );

  it('preserves acknowledged recovery during verification',
    async () => {
      const f = fixture('ACKNOWLEDGED');

      expect(await f.boundary.verifyCompletion(
        ID, '2', f.current,
      )).toEqual(REQUIRED);

      expect(f.release).not.toHaveBeenCalled();
      expect(f.receipts.consumeAfterVerifiedRelease)
        .not.toHaveBeenCalled();
    },
  );

  it('rejects verification after ownership invalidation',
    async () => {
      const f = fixture();

      f.current.mockReturnValue(false);

      expect(await f.boundary.verifyCompletion(
        ID, '2', f.current,
      )).toEqual(REQUIRED);

      expect(f.api.status).not.toHaveBeenCalled();
      expect(f.receipts.consumeAfterVerifiedRelease)
        .not.toHaveBeenCalled();
    },
  );

  it('rejects verification when candidate metadata changes',
    async () => {
      const f = fixture();

      f.receipts.matchesCandidate.mockReturnValue(false);

      expect(await f.boundary.verifyCompletion(
        ID, '2', f.current,
      )).toEqual(REQUIRED);

      expect(f.release).not.toHaveBeenCalled();
      expect(f.receipts.consumeAfterVerifiedRelease)
        .not.toHaveBeenCalled();
    },
  );


  it('reverifies retained evidence on a subsequent completion',
    async () => {
      const f = fixture();

      const retained = await f.boundary.complete(
        ID, '2', f.current, f.release, true,
      );

      expect(retained.kind).toBe('COMPLETED');

      expect(f.receipts.consumeAfterVerifiedRelease)
        .not.toHaveBeenCalled();

      expect(await f.execute()).toEqual(retained);

      expect(f.api.status).toHaveBeenCalledTimes(2);
      expect(f.release).toHaveBeenCalledTimes(2);

      expect(f.receipts.consumeAfterVerifiedRelease)
        .toHaveBeenCalledExactlyOnceWith(f.receipt);
    },
  );

  it('does not consume retained evidence after metadata changes',
    async () => {
      const f = fixture();

      await f.boundary.complete(
        ID, '2', f.current, f.release, true,
      );

      f.receipts.matchesCandidate.mockReturnValue(false);

      expect(await f.execute()).toEqual(REQUIRED);

      expect(f.release).toHaveBeenCalledTimes(1);

      expect(f.receipts.consumeAfterVerifiedRelease)
        .not.toHaveBeenCalled();
    },
  );

  it('does not consume retained evidence after server state changes',
    async () => {
      const f = fixture();

      await f.boundary.complete(
        ID, '2', f.current, f.release, true,
      );

      f.api.status.mockReturnValue(of({
        outcome: 'FAILED',
        contextRevision: '5',
        originalRevision: '2',
      }));

      expect(await f.execute()).toEqual(REQUIRED);

      expect(f.api.status).toHaveBeenCalledTimes(2);
      expect(f.release).toHaveBeenCalledTimes(1);

      expect(f.receipts.consumeAfterVerifiedRelease)
        .not.toHaveBeenCalled();
    },
  );

  it('does not consume retained evidence after ownership invalidation',
    async () => {
      const f = fixture();

      await f.boundary.complete(
        ID, '2', f.current, f.release, true,
      );

      f.current.mockReturnValue(false);

      expect(await f.execute()).toEqual(REQUIRED);

      expect(f.release).toHaveBeenCalledTimes(1);

      expect(f.receipts.consumeAfterVerifiedRelease)
        .not.toHaveBeenCalled();
    },
  );


  it.each(['FAILED', 'RECOVERED'] as const)(
    'retains verified %s completion evidence when requested',
    async outcome => {
      const f = fixture(outcome);

      expect(await f.boundary.complete(
        ID, '2', f.current, f.release, true,
      )).toEqual({
        kind: 'COMPLETED',
        value: {
          kind: 'COMPLETION_CONFIRMED',
          operationId: ID,
          contextRevision: f.revision,
          outcome,
        },
      });

      expect(f.api.status).toHaveBeenCalledTimes(1);
      expect(f.release).toHaveBeenCalledTimes(1);
      expect(f.receipts.consumeAfterVerifiedRelease)
        .not.toHaveBeenCalled();
    },
  );

  it('does not release acknowledged recovery with retention', async () => {
    const f = fixture('ACKNOWLEDGED');

    expect(await f.boundary.complete(
      ID, '2', f.current, f.release, true,
    )).toEqual(REQUIRED);

    expect(f.release).not.toHaveBeenCalled();
    expect(f.receipts.consumeAfterVerifiedRelease)
      .not.toHaveBeenCalled();
  });

  it('retains evidence when release is refused', async () => {
    const f = fixture();

    f.release.mockReturnValue(false);

    expect(await f.boundary.complete(
      ID, '2', f.current, f.release, true,
    )).toEqual(REQUIRED);

    expect(f.receipts.consumeAfterVerifiedRelease)
      .not.toHaveBeenCalled();
  });

  it('rejects a non-boolean retention option', async () => {
    const f = fixture();

    expect(await f.boundary.complete(
      ID, '2', f.current, f.release,
      'true' as unknown as boolean,
    )).toEqual(REQUIRED);

    expect(f.api.status).not.toHaveBeenCalled();
    expect(f.release).not.toHaveBeenCalled();
    expect(f.receipts.consumeAfterVerifiedRelease)
      .not.toHaveBeenCalled();
  });

  it.each(['FAILED', 'RECOVERED'] as const)(
    'confirms %s and releases inside the lock',
    async outcome => {
      const f = fixture(outcome);

      expect(await f.execute()).toEqual({
        kind: 'COMPLETED',
        value: {
          kind: 'COMPLETION_CONFIRMED',
          operationId: ID,
          contextRevision: f.revision,
          outcome,
        },
      });

      expect(f.api.status).toHaveBeenCalledExactlyOnceWith(
        {
          contextSlot: 'a'.repeat(64),
          contextRevision: f.revision,
          operationSlot: 'b'.repeat(64),
        },
        'EMAIL_LOGIN',
      );

      expect(f.release).toHaveBeenCalledTimes(1);
      expect(f.receipts.consumeAfterVerifiedRelease)
        .toHaveBeenCalledExactlyOnceWith(f.receipt);
    },
  );

  it('rejects a mismatched receipt operation identity', async () => {
    const f = fixture();

    f.receipts.find.mockReturnValue({
      ...f.receipt,
      operationId: '18000000-0000-4000-8000-000000000002',
    });

    expect(await f.execute()).toEqual(REQUIRED);
    expect(f.api.status).not.toHaveBeenCalled();
    expect(f.release).not.toHaveBeenCalled();
  });

  it('rejects a mismatched original revision', async () => {
    const f = fixture();

    f.receipts.find.mockReturnValue({
      ...f.receipt,
      originalRevision: '3',
    });

    expect(await f.execute()).toEqual(REQUIRED);
    expect(f.api.status).not.toHaveBeenCalled();
    expect(f.release).not.toHaveBeenCalled();
  });

  it('rejects invalidation at the final release boundary', async () => {
    const f = fixture();

    f.current
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);

    expect(await f.execute()).toEqual(REQUIRED);
    expect(f.release).not.toHaveBeenCalled();
    expect(f.receipts.consumeAfterVerifiedRelease).not.toHaveBeenCalled();
  });

  it('preserves the receipt when release throws', async () => {
    const f = fixture();

    f.release.mockImplementation(() => {
      throw new Error('Release unavailable');
    });

    expect(await f.execute()).toEqual(REQUIRED);
    expect(f.receipts.consumeAfterVerifiedRelease).not.toHaveBeenCalled();
  });

  it('reports unsuccessful cleanup after release', async () => {
    const f = fixture();

    f.receipts.consumeAfterVerifiedRelease.mockReturnValue(false);

    expect(await f.execute()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'RELEASED_CLEANUP_UNCONFIRMED',
        operationId: ID,
        contextRevision: '2',
      },
    });

    expect(f.release).toHaveBeenCalledTimes(1);
  });

  it('reports a cleanup exception after release', async () => {
    const f = fixture();

    f.receipts.consumeAfterVerifiedRelease.mockImplementation(() => {
      throw new Error('Cleanup unavailable');
    });

    expect(await f.execute()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'RELEASED_CLEANUP_UNCONFIRMED',
        operationId: ID,
        contextRevision: '2',
      },
    });

    expect(f.release).toHaveBeenCalledTimes(1);
  });

  it('preserves acknowledged recovery for restoration', async () => {
    const f = fixture('ACKNOWLEDGED');

    expect(await f.execute()).toEqual(REQUIRED);
    expect(f.api.status).not.toHaveBeenCalled();
    expect(f.release).not.toHaveBeenCalled();
    expect(f.receipts.consumeAfterVerifiedRelease).not.toHaveBeenCalled();
  });

  it('rejects obsolete ownership before server verification', async () => {
    const f = fixture();

    f.current.mockReturnValue(false);

    expect(await f.execute()).toEqual(REQUIRED);
    expect(f.api.status).not.toHaveBeenCalled();
    expect(f.release).not.toHaveBeenCalled();
  });

  it('rejects invalidated ownership after server verification', async () => {
    const f = fixture();

    f.current
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);

    expect(await f.execute()).toEqual(REQUIRED);
    expect(f.release).not.toHaveBeenCalled();
    expect(f.receipts.consumeAfterVerifiedRelease).not.toHaveBeenCalled();
  });

  it('rejects changed metadata before release', async () => {
    const f = fixture();

    f.receipts.matchesCandidate
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);

    expect(await f.execute()).toEqual(REQUIRED);
    expect(f.release).not.toHaveBeenCalled();
  });

  it('preserves receipt when release is refused', async () => {
    const f = fixture();

    f.release.mockReturnValue(false);

    expect(await f.execute()).toEqual(REQUIRED);
    expect(f.receipts.consumeAfterVerifiedRelease).not.toHaveBeenCalled();
  });

  it('preserves receipt when server verification fails', async () => {
    const f = fixture();

    f.api.status.mockReturnValue(
      throwError(() => new Error('Unavailable')),
    );

    expect(await f.execute()).toEqual(REQUIRED);
    expect(f.release).not.toHaveBeenCalled();
    expect(f.receipts.consumeAfterVerifiedRelease).not.toHaveBeenCalled();
  });

  it('rejects a mismatched authoritative revision', async () => {
    const f = fixture();

    f.api.status.mockReturnValue(of({
      outcome: 'FAILED',
      contextRevision: '5',
      originalRevision: '2',
    }));

    expect(await f.execute()).toEqual(REQUIRED);
    expect(f.release).not.toHaveBeenCalled();
  });
});
