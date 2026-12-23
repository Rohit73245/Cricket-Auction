import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthStateService } from '../state/auth-state.service';

import { BrowserAuthCoordinationService } from '../coordination/browser-auth-coordination.service';

import { BrowserRevocationRestriction } from '../coordination/browser-revocation-restriction.service';

import { CoordinatedAuthStartupService } from '../coordination/coordinated-auth-startup.service';

import { ProductionLogoutRecoveryService } from './production-logout-recovery.service';

import { ProductionLogoutWorkflowService } from './production-logout-workflow.service';

describe('explicit production logout recovery', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  function fixture(kind = 'LOGOUT_COMMITTED', authenticated = false) {
    const restriction = {
      required: vi.fn(() => false),
    };

    const state = {
      status: vi.fn(() => (authenticated ? 'AUTHENTICATED' : 'ANONYMOUS')),
      account: vi.fn(() => (
        authenticated ? { id: 'session-user' } : null
      )),

      getGeneration: vi.fn(() => 1),

      isCurrentGeneration: vi.fn(() => true),

      getSessionLifecycleId: vi.fn(() => (authenticated ? 1 : null)),

      getServerSessionId: vi.fn(() => (authenticated ? 'session-id' : null)),

      getAccessToken: vi.fn(() => (authenticated ? 'signed-evidence' : null)),

      getAccessTokenForLogout: vi.fn(() => (authenticated ? 'signed-evidence' : null)),

      finishAsAnonymous: vi.fn(),
    };

    const startup = {
      inspectLogoutRecovery: vi.fn(async (): Promise<unknown> => ({
        kind,
        requestId: 'request-id',
        operationId: 'operation-id',
        originalRevision: '4',
        contextRevision: kind === 'EXPIRED_LOGOUT_RESOLUTION_REQUIRED' ? '4' : '5',
      })),

      reinspect: vi.fn(async () => 'CONTEXT_AVAILABLE'),

      result: vi.fn(() => 'CONTEXT_AVAILABLE'),
    };

    const coordination = {
      resolveExpiredCoordinatedLogout: vi.fn(
        async (..._args: unknown[]): Promise<unknown> => ({
          kind: 'COMPLETED',
          value: {
            kind: 'RESOLVED_EXPIRED_ANONYMOUS_CONTEXT',
            operationId: 'operation-id',
            originalRevision: '4',
            contextRevision: '5',
          },
        }),
      ),
      recoverReloadedCoordinatedLogout: vi.fn(
        async (..._args: unknown[]): Promise<unknown> => ({
          kind: 'COMPLETED',
          value: { kind: 'UNCONFIRMED' },
        }),
      ),

      acknowledgeReloadedCoordinatedLogout: vi.fn(
        async (..._args: unknown[]): Promise<unknown> => ({
          kind: 'COMPLETED',
          value: {
            kind: 'ACKNOWLEDGED_ANONYMOUS_CONTEXT',
            operationId: 'operation-id',
            originalRevision: '4',
          },
        }),
      ),

      cancelCoordinatedLogoutPreparation: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
        kind: 'COMPLETED',
        value: {
          kind: 'CANCELLATION_CONFIRMED',
          requestId: 'request-id',
        },
      })),

      executeCoordinatedLogout: vi.fn(),
    };

    const logout = {
      hasRetainedCommitment: vi.fn(() => false),

      retryCommitted: vi.fn(async (): Promise<unknown> => ({
        kind: 'LOGGED_OUT',
      })),

      recoverDiscovered: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
        kind: 'LOGGED_OUT',
      })),

      reconcileAttempted: vi.fn(async (): Promise<unknown> => ({
        kind: 'REVOCATION_UNCONFIRMED',
      })),
    };

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthStateService,
          useValue: state,
        },
        {
          provide: BrowserAuthCoordinationService,
          useValue: coordination,
        },
        {
          provide: BrowserRevocationRestriction,
          useValue: restriction,
        },
        {
          provide: CoordinatedAuthStartupService,
          useValue: startup,
        },
        {
          provide: ProductionLogoutWorkflowService,
          useValue: logout,
        },
      ],
    });

    return {
      recovery: TestBed.inject(ProductionLogoutRecoveryService),
      state,
      startup,
      coordination,
      restriction,
      logout,
    };
  }


  it('routes exact expired anonymous logout through restricted resolution', async () => {
    const f = fixture('EXPIRED_LOGOUT_RESOLUTION_REQUIRED');

    expect(await f.recovery.retry()).toBe('RECOVERED');

    expect(f.coordination.resolveExpiredCoordinatedLogout)
      .toHaveBeenCalledExactlyOnceWith(
        f.state,
        'operation-id',
        '4',
      );

    expect(f.startup.reinspect).toHaveBeenCalledTimes(1);
    expect(f.coordination.recoverReloadedCoordinatedLogout)
      .not.toHaveBeenCalled();
    expect(f.coordination.acknowledgeReloadedCoordinatedLogout)
      .not.toHaveBeenCalled();
    expect(f.logout.recoverDiscovered).not.toHaveBeenCalled();
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('rejects expired resolution for authenticated local state', async () => {
    const f = fixture('EXPIRED_LOGOUT_RESOLUTION_REQUIRED', true);

    expect(await f.recovery.retry()).toBe('UNCONFIRMED');
    expect(f.coordination.resolveExpiredCoordinatedLogout)
      .not.toHaveBeenCalled();
    expect(f.logout.recoverDiscovered).not.toHaveBeenCalled();
  });

  it('rejects expired discovery with a mismatched original revision', async () => {
    const f = fixture('EXPIRED_LOGOUT_RESOLUTION_REQUIRED');

    f.startup.inspectLogoutRecovery.mockResolvedValueOnce({
      kind: 'EXPIRED_LOGOUT_RESOLUTION_REQUIRED',
      operationId: 'operation-id',
      originalRevision: '4',
      contextRevision: '5',
    });

    expect(await f.recovery.retry()).toBe('UNCONFIRMED');
    expect(f.coordination.resolveExpiredCoordinatedLogout)
      .not.toHaveBeenCalled();
  });

  it('preserves expired recovery lock contention', async () => {
    const f = fixture('EXPIRED_LOGOUT_RESOLUTION_REQUIRED');

    f.coordination.resolveExpiredCoordinatedLogout
      .mockResolvedValueOnce({ kind: 'BUSY' });

    expect(await f.recovery.retry()).toBe('BUSY');
    expect(f.startup.reinspect).not.toHaveBeenCalled();
  });

  it('does not fall back to ordinary logout after failed resolution', async () => {
    const f = fixture('EXPIRED_LOGOUT_RESOLUTION_REQUIRED');

    f.coordination.resolveExpiredCoordinatedLogout
      .mockResolvedValueOnce({
        kind: 'COMPLETED',
        value: { kind: 'UNCONFIRMED' },
      });

    expect(await f.recovery.retry()).toBe('UNCONFIRMED');

    expect(f.coordination.recoverReloadedCoordinatedLogout)
      .not.toHaveBeenCalled();
    expect(f.coordination.acknowledgeReloadedCoordinatedLogout)
      .not.toHaveBeenCalled();
    expect(f.startup.reinspect).not.toHaveBeenCalled();
  });

  it('rejects expired resolution receipt for another operation', async () => {
    const f = fixture('EXPIRED_LOGOUT_RESOLUTION_REQUIRED');

    f.coordination.resolveExpiredCoordinatedLogout
      .mockResolvedValueOnce({
        kind: 'COMPLETED',
        value: {
          kind: 'RESOLVED_EXPIRED_ANONYMOUS_CONTEXT',
          operationId: 'other-operation',
          originalRevision: '4',
          contextRevision: '5',
        },
      });

    expect(await f.recovery.retry()).toBe('UNCONFIRMED');
    expect(f.startup.reinspect).not.toHaveBeenCalled();
  });

  it('rejects expired resolution with more than one revision advance', async () => {
    const f = fixture('EXPIRED_LOGOUT_RESOLUTION_REQUIRED');

    f.coordination.resolveExpiredCoordinatedLogout
      .mockResolvedValueOnce({
        kind: 'COMPLETED',
        value: {
          kind: 'RESOLVED_EXPIRED_ANONYMOUS_CONTEXT',
          operationId: 'operation-id',
          originalRevision: '4',
          contextRevision: '6',
        },
      });

    expect(await f.recovery.retry()).toBe('UNCONFIRMED');
    expect(f.startup.reinspect).not.toHaveBeenCalled();
  });

  it('preserves an independent restriction after expired resolution', async () => {
    const f = fixture('EXPIRED_LOGOUT_RESOLUTION_REQUIRED');

    f.restriction.required.mockReturnValue(true);

    expect(await f.recovery.retry()).toBe('UNCONFIRMED');
    expect(f.startup.reinspect).toHaveBeenCalledTimes(1);
  });

  it('rejects expired resolution after generation supersession', async () => {
    const f = fixture('EXPIRED_LOGOUT_RESOLUTION_REQUIRED');

    f.state.isCurrentGeneration
      .mockReturnValueOnce(true)
      .mockReturnValue(false);

    expect(await f.recovery.retry()).toBe('STATE_CHANGED');
    expect(f.startup.reinspect).not.toHaveBeenCalled();
  });

  it('prioritizes the retained exact commitment', async () => {
    const f = fixture();

    f.logout.hasRetainedCommitment.mockReturnValue(true);

    expect(await f.recovery.retry()).toBe('RECOVERED');

    expect(f.logout.retryCommitted).toHaveBeenCalledTimes(1);

    expect(f.startup.inspectLogoutRecovery).not.toHaveBeenCalled();
  });

  for (const kind of [
    'PREPARATION_ABANDONABLE',
    'PREPARATION_NOT_RECORDED',
    'PREPARATION_CANCELLED',
  ]) {
    it(`routes exact preparation cancellation for ${kind}`, async () => {
      const f = fixture(kind);

      expect(await f.recovery.retry()).toBe('RECOVERED');

      expect(f.coordination.cancelCoordinatedLogoutPreparation).toHaveBeenCalledWith('request-id');

      expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
    });
  }

  it('resumes pending logout only through original-session recovery', async () => {
    const f = fixture('PENDING', true);

    expect(await f.recovery.retry()).toBe('RECOVERED');

    expect(f.logout.recoverDiscovered).toHaveBeenCalledWith('PENDING', 'operation-id', '4');

    expect(f.coordination.executeCoordinatedLogout).not.toHaveBeenCalled();
  });

  it('does not resume ordinary logout after unconfirmed anonymous recovery', async () => {
    const f = fixture('PENDING');

    expect(await f.recovery.retry()).toBe('UNCONFIRMED');

    expect(f.coordination.recoverReloadedCoordinatedLogout)
      .toHaveBeenCalledExactlyOnceWith(
        f.state,
        'operation-id',
        '4',
      );

    expect(f.startup.reinspect).not.toHaveBeenCalled();

    expect(f.logout.recoverDiscovered).not.toHaveBeenCalled();

    expect(f.coordination.acknowledgeReloadedCoordinatedLogout).not.toHaveBeenCalled();
  });


  it('routes anonymous pending logout through restricted recovery', async () => {
    const f = fixture('PENDING');

    f.coordination.recoverReloadedCoordinatedLogout
      .mockResolvedValueOnce({
        kind: 'COMPLETED',
        value: {
          kind: 'ACKNOWLEDGED_ANONYMOUS_CONTEXT',
          operationId: 'operation-id',
          originalRevision: '4',
          contextRevision: '5',
        },
      });

    expect(await f.recovery.retry()).toBe('RECOVERED');

    expect(f.coordination.recoverReloadedCoordinatedLogout)
      .toHaveBeenCalledExactlyOnceWith(
        f.state,
        'operation-id',
        '4',
      );

    expect(f.startup.reinspect).toHaveBeenCalledTimes(1);
    expect(f.logout.recoverDiscovered).not.toHaveBeenCalled();
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('preserves recovery restriction when the browser lock is busy', async () => {
    const f = fixture('PENDING');

    f.coordination.recoverReloadedCoordinatedLogout
      .mockResolvedValueOnce({ kind: 'BUSY' });

    expect(await f.recovery.retry()).toBe('BUSY');

    expect(f.startup.reinspect).not.toHaveBeenCalled();
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('rejects restricted recovery evidence for another operation', async () => {
    const f = fixture('PENDING');

    f.coordination.recoverReloadedCoordinatedLogout
      .mockResolvedValueOnce({
        kind: 'COMPLETED',
        value: {
          kind: 'ACKNOWLEDGED_ANONYMOUS_CONTEXT',
          operationId: 'different-operation',
          originalRevision: '4',
          contextRevision: '5',
        },
      });

    expect(await f.recovery.retry()).toBe('UNCONFIRMED');

    expect(f.startup.reinspect).not.toHaveBeenCalled();
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not report recovery while an independent restriction remains', async () => {
    const f = fixture('PENDING');

    f.restriction.required.mockReturnValue(true);

    f.coordination.recoverReloadedCoordinatedLogout
      .mockResolvedValueOnce({
        kind: 'COMPLETED',
        value: {
          kind: 'ACKNOWLEDGED_ANONYMOUS_CONTEXT',
          operationId: 'operation-id',
          originalRevision: '4',
          contextRevision: '5',
        },
      });

    expect(await f.recovery.retry()).toBe('UNCONFIRMED');

    expect(f.startup.reinspect).toHaveBeenCalledTimes(1);
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('rejects successful recovery after local generation supersession', async () => {
    const f = fixture('PENDING');

    f.state.isCurrentGeneration
      .mockReturnValueOnce(true)
      .mockReturnValue(false);

    f.coordination.recoverReloadedCoordinatedLogout
      .mockResolvedValueOnce({
        kind: 'COMPLETED',
        value: {
          kind: 'ACKNOWLEDGED_ANONYMOUS_CONTEXT',
          operationId: 'operation-id',
          originalRevision: '4',
          contextRevision: '5',
        },
      });

    expect(await f.recovery.retry()).toBe('STATE_CHANGED');

    expect(f.startup.reinspect).not.toHaveBeenCalled();
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('routes authenticated committed logout to exact local recovery', async () => {
    const f = fixture('LOGOUT_COMMITTED', true);

    expect(await f.recovery.retry()).toBe('RECOVERED');

    expect(f.logout.recoverDiscovered).toHaveBeenCalledWith(
      'LOGOUT_COMMITTED',
      'operation-id',
      '4',
    );

    expect(f.coordination.acknowledgeReloadedCoordinatedLogout).not.toHaveBeenCalled();
  });

  it('acknowledges reconstructed committed logout anonymously', async () => {
    const f = fixture();

    expect(await f.recovery.retry()).toBe('RECOVERED');

    expect(f.coordination.acknowledgeReloadedCoordinatedLogout).toHaveBeenCalledWith(
      f.state,
      'operation-id',
      '4',
    );

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not treat absent metadata as verified revocation', async () => {
    const f = fixture('NOT_APPLICABLE');

    f.restriction.required.mockReturnValue(true);

    expect(await f.recovery.retry()).toBe('UNCONFIRMED');

    expect(f.logout.reconcileAttempted).toHaveBeenCalledTimes(1);
  });

  it('preserves an independent restriction after acknowledgement', async () => {
    const f = fixture();

    f.restriction.required.mockReturnValue(true);

    expect(await f.recovery.retry()).toBe('UNCONFIRMED');
  });

  it('blocks recovery after generation supersession', async () => {
    const f = fixture();

    f.state.isCurrentGeneration.mockReturnValue(false);

    expect(await f.recovery.retry()).toBe('STATE_CHANGED');

    expect(f.coordination.acknowledgeReloadedCoordinatedLogout).not.toHaveBeenCalled();
  });

  it('fails closed on unknown discovery evidence', async () => {
    const f = fixture('UNCONFIRMED');

    expect(await f.recovery.retry()).toBe('UNCONFIRMED');

    expect(f.coordination.executeCoordinatedLogout).not.toHaveBeenCalled();

    expect(f.logout.recoverDiscovered).not.toHaveBeenCalled();
  });
});
