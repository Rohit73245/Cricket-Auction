import { describe, expect, it, vi } from 'vitest';
import { of, Subject, throwError } from 'rxjs';
import { BrowserRevokedSessionReconciliation } from './browser-revoked-session-reconciliation';
import { BrowserRevocationRestriction } from './browser-revocation-restriction.service';
import { acceptReconciledRevocationMetadata } from './browser-revocation-reconciliation.policy';
import type { BrowserAuthLock } from './browser-auth-lock';
import type { BrowserCoordinationStorage } from './browser-coordination-storage';
import {
  parseBrowserCoordinationMetadata,
  type BrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

const userId = '11111111-1111-4111-8111-111111111111';
const sessionId = '22222222-2222-4222-8222-222222222222';
function fixture() {
  const expiry = new Date(Date.now() + 600000).toISOString();
  const original: BrowserCoordinationMetadata = parseBrowserCoordinationMetadata({
    version: 2,
    context: { slot: 'a'.repeat(64), revision: '7', expiresAt: expiry },
    operation: null,
    preparation: null,
    refresh: { slot: 'b'.repeat(64), generation: '1', expiresAt: expiry },
  });
  let metadata = original;
  let generation = 5;
  let authenticated = true;
  let valid = true;
  const state = {
    status: () => (authenticated ? 'AUTHENTICATED' : 'ANONYMOUS'),
    account: () => (authenticated ? { id: userId } : null),
    getGeneration: () => generation,
    getSessionLifecycleId: () => (authenticated ? 4 : null),
    getServerSessionId: () => (authenticated ? sessionId : null),
    getAccessToken: () => (authenticated ? 'aaa.bbb.ccc' : null),
    getAccessTokenForLogout: () => (authenticated ? 'aaa.bbb.ccc' : null),
    finishAsAnonymous: vi.fn((expected: number) => {
      if (expected !== generation) return false;
      authenticated = false;
      generation += 1;
      return true;
    }),
  };
  const lock = { run: vi.fn() };
  const storage = {
    read: () => ({ kind: 'AVAILABLE', metadata }),
    reconcileRevokedSession: vi.fn((expected: BrowserCoordinationMetadata, response: unknown) => {
      metadata = acceptReconciledRevocationMetadata(expected, response);
      return 'SAVED';
    }),
  };
  const restriction = new BrowserRevocationRestriction();
  const fence = restriction.beginStartupInspection(() => 0n);
  restriction.confirmStartupInspection(fence);
  const api = { reconcileRevokedSession: vi.fn().mockReturnValue(of({ contextRevision: '8' })) };
  const workflow = new BrowserRevokedSessionReconciliation(
    lock as unknown as BrowserAuthLock,
    storage as unknown as BrowserCoordinationStorage,
    api,
    Date.now,
    restriction,
  );
  const run = (expected = sessionId, snapshot = original) =>
    workflow.reconcileAndFinalizeAfterInspectionLocked(
      state,
      expected,
      snapshot,
      () => restriction.canInspectCurrentStartup(),
      () => valid,
    );
  return {
    original,
    state,
    lock,
    storage,
    restriction,
    api,
    run,
    invalidate: () => {
      valid = false;
    },
    supersede: () => {
      generation += 1;
    },
    metadata: () => metadata,
  };
}

describe('lock-held exact automatic revoked reconciliation', () => {
  it('releases only the verified original session and never reacquires the lock', async () => {
    const f = fixture();
    expect(await f.run()).toEqual({ kind: 'LOGGED_OUT', sessionId });
    expect(f.lock.run).not.toHaveBeenCalled();
    expect(f.api.reconcileRevokedSession).toHaveBeenCalledExactlyOnceWith(
      { contextSlot: f.original.context.slot, contextRevision: '7' },
      'aaa.bbb.ccc',
    );
    expect(f.state.finishAsAnonymous).toHaveBeenCalledExactlyOnceWith(5);
    expect(f.metadata().refresh).toBeNull();
    expect(f.metadata().context.revision).toBe('8');
    expect(f.restriction.required()).toBe(false);
  });

  it('rejects wrong identity and mismatching snapshot without network access', async () => {
    const f = fixture();
    expect(await f.run(userId)).toEqual({ kind: 'UNCONFIRMED' });
    expect(
      await f.run(sessionId, {
        ...f.original,
        context: { ...f.original.context, revision: '6' },
      }),
    ).toEqual({ kind: 'UNCONFIRMED' });
    expect(f.api.reconcileRevokedSession).not.toHaveBeenCalled();
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it.each(['7', '9'])('keeps restriction after unexpected revision %s', async (revision) => {
    const f = fixture();
    f.api.reconcileRevokedSession.mockReturnValue(of({ contextRevision: revision }));
    expect(await f.run()).toEqual({ kind: 'UNCONFIRMED' });
    expect(f.storage.reconcileRevokedSession).not.toHaveBeenCalled();
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
    expect(f.restriction.required()).toBe(true);
  });

  it('keeps the exact owner on ambiguous HTTP failure', async () => {
    const f = fixture();
    f.api.reconcileRevokedSession.mockReturnValue(throwError(() => new Error('unavailable')));
    expect(await f.run()).toEqual({ kind: 'UNCONFIRMED' });
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
    expect(f.restriction.required()).toBe(true);
  });

  it('does not write or finalize when current proof becomes invalid', async () => {
    const f = fixture();
    const reply = new Subject<{ contextRevision: string }>();
    f.api.reconcileRevokedSession.mockReturnValue(reply);
    const pending = f.run();
    f.invalidate();
    reply.next({ contextRevision: '8' });
    reply.complete();
    expect(await pending).toEqual({ kind: 'UNCONFIRMED' });
    expect(f.storage.reconcileRevokedSession).not.toHaveBeenCalled();
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
    expect(f.restriction.required()).toBe(true);
  });

  it('does not clear a newer local generation after backend response', async () => {
    const f = fixture();
    const reply = new Subject<{ contextRevision: string }>();
    f.api.reconcileRevokedSession.mockReturnValue(reply);
    const pending = f.run();
    f.supersede();
    reply.next({ contextRevision: '8' });
    reply.complete();
    expect(await pending).toEqual({ kind: 'UNCONFIRMED' });
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
    expect(f.storage.reconcileRevokedSession).not.toHaveBeenCalled();
  });
});
