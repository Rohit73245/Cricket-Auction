import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { defer, of, throwError } from 'rxjs';

import type { BrowserAuthLock } from './browser-auth-lock';

import { BrowserCoordinationStorage } from './browser-coordination-storage';

import { BrowserRevocationRestriction } from './browser-revocation-restriction.service';

import { BrowserStartupReadiness } from './browser-startup-readiness';

import { BrowserLogoutRecovery } from './browser-logout-recovery';

import { BrowserLogoutReloadAcknowledgement } from './browser-logout-reload-acknowledgement';

import { AuthRecoveryService } from '../services/auth-recovery.service';

import {
  acceptLogoutPreparationMetadata,
  beginLogoutPreparationMetadata,
  parseBrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

const NOW = Date.parse('2026-12-19T12:00:00.000Z');

const FUTURE = '2026-12-20T12:00:00.000Z';

const requestId = '11111111-1111-4111-8111-111111111111';

const operationId = '22222222-2222-4222-8222-222222222222';

const acknowledgement = {
  operationId,
  originalRevision: '7',
  contextRevision: '8',
  outcome: 'LOGOUT_ACKNOWLEDGED' as const,
  acknowledgedAt: '2026-12-19T11:55:00.000Z',
};

const cancellation = {
  requestId,
  cancelled: true as const,
};

function fixture(kind: 'preparation' | 'operation') {
  TestBed.configureTestingModule({});

  const restriction = TestBed.inject(BrowserRevocationRestriction);

  const applicationRecovery = TestBed.inject(AuthRecoveryService);

  const revision = signal(0n);

  const stable = parseBrowserCoordinationMetadata({
    version: 2,
    context: {
      slot: 'a'.repeat(64),
      revision: '7',
      expiresAt: FUTURE,
    },
    operation: null,
    preparation: null,
    refresh: {
      slot: 'b'.repeat(64),
      generation: '4',
      expiresAt: FUTURE,
    },
  });

  const preparation = beginLogoutPreparationMetadata(stable, requestId);

  const operation = acceptLogoutPreparationMetadata(preparation, {
    requestId,
    operationId,
    kind: 'SESSION_LOGOUT',
    operationSlot: 'c'.repeat(64),
    expiresAt: FUTURE,
  });

  let raw = JSON.stringify(kind === 'preparation' ? preparation : operation);

  let generation = 0;
  let authenticated = false;

  const getItem = vi.fn(() => raw);

  const setItem = vi.fn((_key: string, value: string) => {
    raw = value;
  });

  const storage = new BrowserCoordinationStorage({
    getItem,
    setItem,
  });

  const lock = {
    run: async <T>(callback: () => Promise<T>) => ({
      kind: 'COMPLETED' as const,
      value: await callback(),
    }),
  } as unknown as BrowserAuthLock;

  const state = {
    status: () => (authenticated ? 'AUTHENTICATED' : 'ANONYMOUS'),

    account: () => (authenticated ? { id: 'new-user' } : null),

    getGeneration: () => generation,

    getSessionLifecycleId: () => (authenticated ? 3 : null),

    getServerSessionId: () => (authenticated ? 'new-session' : null),

    getAccessToken: () => (authenticated ? 'new.access.token' : null),

    getAccessTokenForLogout: () => (authenticated ? 'new.access.token' : null),

    finishAsAnonymous: vi.fn(),
  };

  const logoutPreparationStatus = vi.fn(() =>
    of({
      requestId,
      outcome: 'NOT_RECORDED' as const,
    }),
  );

  const cancelLogoutPreparation = vi.fn(() => of(cancellation));

  const acknowledgeLogout = vi.fn(() => of(acknowledgement));

  const readiness = new BrowserStartupReadiness(
    lock,
    storage,
    () => NOW,
    restriction,
    revision.asReadonly(),
  );

  const recovery = new BrowserLogoutRecovery(
    lock,
    storage,
    {
      logoutPreparationStatus,
      cancelLogoutPreparation,
      logoutStatus: vi.fn(),
    },
    () => NOW,
    restriction,
  );

  const reloadAcknowledgement = new BrowserLogoutReloadAcknowledgement(
    lock,
    storage,
    { acknowledgeLogout },
    () => NOW,
    restriction,
  );

  const owner = {
    kind: 'RECONCILIATION' as const,
    generation: 9,
    lifecycleId: 11,
    userId: 'unrelated-account',
    sessionId: '33333333-3333-4333-8333-333333333333',
    contextSlot: 'd'.repeat(64),
    originalRevision: '10',
    requestId: null,
  };

  return {
    restriction,
    applicationRecovery,
    readiness,
    recovery,
    reloadAcknowledgement,
    state,
    storage,
    revision,
    operation,
    preparation,
    owner,
    setItem,
    cancelLogoutPreparation,
    logoutPreparationStatus,
    acknowledgeLogout,

    replaceMetadata: (value: unknown) => {
      raw = JSON.stringify(value);
    },

    applyRaw: (value: string) => {
      raw = value;
    },

    authenticate: () => {
      authenticated = true;
      generation++;
    },
  };
}

afterEach(() => TestBed.resetTestingModule());

const cancelled = {
  kind: 'COMPLETED',
  value: {
    kind: 'CANCELLATION_CONFIRMED',
    requestId,
  },
};

const acknowledged = {
  kind: 'COMPLETED',
  value: {
    kind: 'ACKNOWLEDGED_ANONYMOUS_CONTEXT',
    operationId,
    originalRevision: '7',
    contextRevision: '8',
  },
};

const unconfirmed = {
  kind: 'COMPLETED',
  value: { kind: 'UNCONFIRMED' },
};

describe('Reconstructed logout restriction completion', () => {
  it('releases exact reconstructed preparation after verified cancellation', async () => {
    const f = fixture('preparation');

    await f.readiness.inspect();

    expect(f.applicationRecovery.required()).toBe(true);

    expect(await f.recovery.cancelPreparation(requestId)).toEqual(cancelled);

    expect(f.restriction.required()).toBe(false);

    expect(f.applicationRecovery.required()).toBe(false);

    expect(f.cancelLogoutPreparation).toHaveBeenCalledTimes(1);
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('releases exact reconstructed operation after anonymous acknowledgement', async () => {
    const f = fixture('operation');

    await f.readiness.inspect();

    expect(f.applicationRecovery.required()).toBe(true);

    expect(await f.reloadAcknowledgement.run(f.state, operationId, '7')).toEqual(acknowledged);

    expect(f.restriction.required()).toBe(false);

    expect(f.applicationRecovery.required()).toBe(false);

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('retains restriction until uncertain cancellation persistence is verified', async () => {
    const f = fixture('preparation');

    await f.readiness.inspect();

    f.setItem.mockImplementationOnce((_key, value) => {
      f.applyRaw(value);
      throw new Error('Uncertain local write');
    });

    expect(await f.recovery.cancelPreparation(requestId)).toEqual(unconfirmed);

    expect(f.applicationRecovery.required()).toBe(true);

    expect(await f.recovery.cancelPreparation(requestId)).toEqual(cancelled);

    expect(f.applicationRecovery.required()).toBe(false);

    expect(f.cancelLogoutPreparation).toHaveBeenCalledTimes(1);
  });

  it('retains restriction until uncertain acknowledgement persistence is verified', async () => {
    const f = fixture('operation');

    await f.readiness.inspect();

    f.setItem.mockImplementationOnce(() => {
      throw new Error('Storage unavailable');
    });

    expect(await f.reloadAcknowledgement.run(f.state, operationId, '7')).toEqual(unconfirmed);

    expect(f.applicationRecovery.required()).toBe(true);

    expect(await f.reloadAcknowledgement.run(f.state, operationId, '7')).toEqual(acknowledged);

    expect(f.applicationRecovery.required()).toBe(false);

    expect(f.acknowledgeLogout).toHaveBeenCalledTimes(1);
    expect(f.setItem).toHaveBeenCalledTimes(2);
  });

  it('does not release restriction for an unrelated preparation request', async () => {
    const f = fixture('preparation');

    await f.readiness.inspect();

    expect(await f.recovery.cancelPreparation(operationId)).toEqual(unconfirmed);

    expect(f.applicationRecovery.required()).toBe(true);

    expect(f.cancelLogoutPreparation).not.toHaveBeenCalled();
  });

  it('does not release restriction on a pending-operation conflict', async () => {
    const f = fixture('operation');

    await f.readiness.inspect();

    f.acknowledgeLogout.mockReturnValueOnce(throwError(() => ({ status: 409 })));

    expect(await f.reloadAcknowledgement.run(f.state, operationId, '7')).toEqual(unconfirmed);

    expect(f.applicationRecovery.required()).toBe(true);
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('preserves the restriction and a newer authenticated session', async () => {
    const f = fixture('operation');

    await f.readiness.inspect();

    f.acknowledgeLogout.mockReturnValueOnce(
      defer(() => {
        f.authenticate();
        return of(acknowledgement);
      }),
    );

    expect(await f.reloadAcknowledgement.run(f.state, operationId, '7')).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'SUPERSEDED' },
    });

    expect(f.state.status()).toBe('AUTHENTICATED');
    expect(f.state.getAccessToken()).toBe('new.access.token');

    expect(f.applicationRecovery.required()).toBe(true);

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('preserves an unrelated original in-memory revocation owner', async () => {
    const f = fixture('operation');

    const retained = f.restriction.claim(f.owner);

    expect(retained).not.toBeNull();

    await f.readiness.inspect();

    expect(await f.reloadAcknowledgement.run(f.state, operationId, '7')).toEqual(acknowledged);

    expect(f.applicationRecovery.required()).toBe(true);

    f.restriction.releaseFinalized(retained!);

    expect(f.applicationRecovery.required()).toBe(false);
  });

  it('preserves an independent legacy recovery restriction', async () => {
    const f = fixture('preparation');

    f.applicationRecovery.requireRecovery('aaa.bbb.ccc');

    await f.readiness.inspect();

    expect(await f.recovery.cancelPreparation(requestId)).toEqual(cancelled);

    expect(f.restriction.required()).toBe(false);

    expect(f.applicationRecovery.required()).toBe(true);

    expect(f.applicationRecovery.hasRecoveryCredential()).toBe(true);
  });

  it('does not release a stale startup fence when reconstructed recovery completes', async () => {
    const f = fixture('operation');

    await f.readiness.inspect();

    f.revision.update((value) => value + 1n);

    const currentRevision = f.revision();

    expect(
      await f.reloadAcknowledgement.run(
        f.state,
        operationId,
        '7',
        () => f.revision() === currentRevision,
      ),
    ).toEqual(acknowledged);

    // The exact logout owner is resolved, but previously
    // published startup readiness remains superseded.
    expect(f.applicationRecovery.required()).toBe(true);

    expect(await f.readiness.inspect()).toEqual({
      kind: 'COMPLETED',
      value: 'CONTEXT_AVAILABLE',
    });

    expect(f.applicationRecovery.required()).toBe(false);
  });

  it('fails closed when conflicting reconstructed ownership was observed', async () => {
    const f = fixture('preparation');

    await f.readiness.inspect();

    f.replaceMetadata(f.operation);

    f.revision.update((value) => value + 1n);

    expect(await f.readiness.inspect()).toEqual({
      kind: 'COMPLETED',
      value: 'RECOVERY_REQUIRED',
    });

    expect(await f.reloadAcknowledgement.run(f.state, operationId, '7')).toEqual(acknowledged);

    // A confirmed different operation does not prove that
    // the earlier reconstructed owner can be discarded.
    expect(f.applicationRecovery.required()).toBe(true);
  });

  it('does not release restriction on an ordinary storage observation alone', async () => {
    const f = fixture('operation');

    await f.readiness.inspect();

    f.replaceMetadata({
      version: 2,
      context: {
        ...f.operation.context,
        revision: '8',
      },
      operation: null,
      preparation: null,
      refresh: null,
    });

    f.revision.update((value) => value + 1n);

    await f.readiness.inspect();

    expect(f.applicationRecovery.required()).toBe(true);

    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
  });
});
