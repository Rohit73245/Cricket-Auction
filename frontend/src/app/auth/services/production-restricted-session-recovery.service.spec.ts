import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PRODUCTION_COORDINATED_AUTH } from '../config/production-coordinated-auth.config';

import { BrowserAuthCoordinationService } from '../coordination/browser-auth-coordination.service';

import { CoordinatedAuthStartupService } from '../coordination/coordinated-auth-startup.service';

import { AuthStateService } from '../state/auth-state.service';
import { AuthSessionService } from './auth-session.service';

import { SessionValidationRestrictionService } from './session-validation-restriction.service';

import { SessionReconciliationService } from './session-reconciliation.service';

import { ProductionRestrictedSessionRecoveryService } from './production-restricted-session-recovery.service';

describe('Restricted production session recovery', () => {
  afterEach(() => TestBed.resetTestingModule());

  function setup(enabled = true) {
    const generation = signal(7);
    const status = signal<'AUTHENTICATED' | 'ANONYMOUS'>('AUTHENTICATED');

    const sessionId = signal<string | null>('original-session');
    const lifecycleId = signal<number | null>(7);
    const userId = signal('original-user');
    const token = signal<string | null>('aaa.bbb.ccc');
    const required = signal(true);

    const state = {
      status,
      account: () => ({ id: userId() }),
      getGeneration: generation,
      isCurrentGeneration: (value: number) => generation() === value,
      getSessionLifecycleId: lifecycleId,
      getServerSessionId: sessionId,
      getAccessToken: token,
      getAccessTokenForLogout: token,
    };

    const validation = vi.fn(async () => 'RESTRICTED');

    const reconcile = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({
      kind: 'COMPLETED',
      value: {
        kind: 'REVOCATION_RECONCILED',
        sessionId: 'original-session',
        originalRevision: '4',
      },
    }));

    const finalize = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => {
      generation.set(8);
      status.set('ANONYMOUS');
      lifecycleId.set(null);
      sessionId.set(null);
      token.set(null);

      return {
        kind: 'COMPLETED',
        value: {
          kind: 'LOGGED_OUT',
          sessionId: 'original-session',
        },
      };
    });

    const discardObsolete = vi.fn();
    const reinspect = vi.fn(async () => 'CONTEXT_AVAILABLE');

    const runExclusive = vi.fn(async (action: () => Promise<unknown>) => ({
      kind: 'COMPLETED',
      value: await action(),
    }));

    TestBed.configureTestingModule({
      providers: [
        {
          provide: PRODUCTION_COORDINATED_AUTH,
          useValue: enabled,
        },
        { provide: AuthStateService, useValue: state },
        {
          provide: AuthSessionService,
          useValue: { runExclusiveSessionOperation: runExclusive },
        },
        {
          provide: SessionValidationRestrictionService,
          useValue: {
            isRestricted: required,
            discardObsolete,
          },
        },
        {
          provide: SessionReconciliationService,
          useValue: { reconcileCurrentSession: validation },
        },
        {
          provide: BrowserAuthCoordinationService,
          useValue: {
            reconcileCoordinatedRevokedSession: reconcile,
            finalizeReconciledRevokedSession: finalize,
          },
        },
        {
          provide: CoordinatedAuthStartupService,
          useValue: { reinspect },
        },
      ],
    });

    return {
      recovery: TestBed.inject(ProductionRestrictedSessionRecoveryService),
      state,
      generation,
      status,
      sessionId,
      lifecycleId,
      userId,
      token,
      required,
      validation,
      reconcile,
      finalize,
      discardObsolete,
      reinspect,
      runExclusive,
    };
  }

  it('does not perform recovery automatically', () => {
    const f = setup();

    expect(f.recovery.required()).toBe(true);
    expect(f.reconcile).not.toHaveBeenCalled();
    expect(f.validation).not.toHaveBeenCalled();
  });

  it('does not operate in compatibility mode', async () => {
    const f = setup(false);

    expect(await f.recovery.reconcileRevokedSession()).toBe('NOT_REQUIRED');

    expect(f.reconcile).not.toHaveBeenCalled();
  });

  it('requires a current lifecycle restriction', async () => {
    const f = setup();
    f.required.set(false);

    expect(await f.recovery.reconcileRevokedSession()).toBe('NOT_REQUIRED');

    expect(f.reconcile).not.toHaveBeenCalled();
  });

  it('does not reconcile with expired access evidence', async () => {
    const f = setup();
    f.token.set(null);

    expect(await f.recovery.reconcileRevokedSession()).toBe('UNCONFIRMED');

    expect(f.reconcile).not.toHaveBeenCalled();
    expect(f.finalize).not.toHaveBeenCalled();
  });

  it('keeps read-only validation separate', async () => {
    const f = setup();

    expect(await f.recovery.retryValidation()).toBe('UNCONFIRMED');

    expect(f.validation).toHaveBeenCalledTimes(1);
    expect(f.reconcile).not.toHaveBeenCalled();
    expect(f.finalize).not.toHaveBeenCalled();
  });

  it('preserves an independently validated session', async () => {
    const f = setup();

    f.validation.mockImplementationOnce(async () => {
      f.required.set(false);
      return 'PRESERVED';
    });

    expect(await f.recovery.retryValidation()).toBe('PRESERVED');

    expect(f.status()).toBe('AUTHENTICATED');
    expect(f.finalize).not.toHaveBeenCalled();
  });

  it('does not treat preserved validation as release of unresolved restriction', async () => {
    const f = setup();

    f.validation.mockResolvedValueOnce('PRESERVED');

    expect(await f.recovery.retryValidation()).toBe('UNCONFIRMED');

    expect(f.required()).toBe(true);
  });

  it('reconciles and finalizes only the original revoked session', async () => {
    const f = setup();

    expect(await f.recovery.reconcileRevokedSession()).toBe('RECOVERED');

    expect(f.reconcile).toHaveBeenCalledWith(f.state, 'original-session');

    expect(f.finalize).toHaveBeenCalledWith(f.state, 'original-session', '4');

    expect(f.status()).toBe('ANONYMOUS');
    expect(f.discardObsolete).toHaveBeenCalledWith(null);
    expect(f.reinspect).toHaveBeenCalledTimes(1);
  });

  it('does not finalize an unconfirmed backend response', async () => {
    const f = setup();

    f.reconcile.mockResolvedValueOnce({
      kind: 'UNCONFIRMED',
    });

    expect(await f.recovery.reconcileRevokedSession()).toBe('UNCONFIRMED');

    expect(f.finalize).not.toHaveBeenCalled();
    expect(f.discardObsolete).not.toHaveBeenCalled();
    expect(f.status()).toBe('AUTHENTICATED');
  });

  it('rejects another session identity', async () => {
    const f = setup();

    f.reconcile.mockResolvedValueOnce({
      kind: 'COMPLETED',
      value: {
        kind: 'REVOCATION_RECONCILED',
        sessionId: 'unrelated-session',
        originalRevision: '4',
      },
    });

    expect(await f.recovery.reconcileRevokedSession()).toBe('UNCONFIRMED');

    expect(f.finalize).not.toHaveBeenCalled();
  });

  it('preserves a newer session established during reconciliation', async () => {
    const f = setup();

    f.reconcile.mockImplementationOnce(async () => {
      f.generation.set(9);
      f.lifecycleId.set(9);
      f.sessionId.set('newer-session');

      return {
        kind: 'COMPLETED',
        value: {
          kind: 'REVOCATION_RECONCILED',
          sessionId: 'original-session',
          originalRevision: '4',
        },
      };
    });

    expect(await f.recovery.reconcileRevokedSession()).toBe('STATE_CHANGED');

    expect(f.finalize).not.toHaveBeenCalled();
    expect(f.sessionId()).toBe('newer-session');
    expect(f.discardObsolete).not.toHaveBeenCalled();
  });

  it('does not retry backend reconciliation after an error', async () => {
    const f = setup();

    f.reconcile.mockRejectedValueOnce(new Error('Unavailable'));

    expect(await f.recovery.reconcileRevokedSession()).toBe('UNCONFIRMED');

    expect(f.reconcile).toHaveBeenCalledTimes(1);
    expect(f.finalize).not.toHaveBeenCalled();
  });

  it('does not bypass an unavailable browser lock', async () => {
    const f = setup();

    f.reconcile.mockResolvedValueOnce({ kind: 'BUSY' });

    expect(await f.recovery.reconcileRevokedSession()).toBe('BUSY');

    expect(f.finalize).not.toHaveBeenCalled();
  });

  it('does not report recovery without exact local finalization', async () => {
    const f = setup();

    f.finalize.mockResolvedValueOnce({
      kind: 'COMPLETED',
      value: {
        kind: 'LOGGED_OUT',
        sessionId: 'original-session',
      },
    });

    expect(await f.recovery.reconcileRevokedSession()).toBe('UNCONFIRMED');

    expect(f.discardObsolete).not.toHaveBeenCalled();
    expect(f.reinspect).not.toHaveBeenCalled();
  });
});
