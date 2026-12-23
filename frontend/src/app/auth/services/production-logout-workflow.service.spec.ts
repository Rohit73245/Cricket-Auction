import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { PRODUCTION_COORDINATED_AUTH } from '../config/production-coordinated-auth.config';

import { BrowserAuthCoordinationService } from '../coordination/browser-auth-coordination.service';

import { BrowserRevocationRestriction } from '../coordination/browser-revocation-restriction.service';

import { AuthStateService } from '../state/auth-state.service';
import { CoordinatedAuthStartupService } from '../coordination/coordinated-auth-startup.service';
import { AuthRecoveryService } from './auth-recovery.service';

import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';
import { AuthLogoutService } from './auth-logout.service';

import { ProductionLogoutWorkflowService } from './production-logout-workflow.service';

describe('production coordinated logout', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  function fixture() {
    let status = 'AUTHENTICATED';
    let generation = 10;
    let lifecycleId: number | null = 5;
    let sessionId: string | null = 'session-id';

    const state = {
      status: vi.fn(() => status),
      getGeneration: vi.fn(() => generation),

      isCurrentGeneration: vi.fn((g: number) => generation === g),

      getSessionLifecycleId: vi.fn(() => lifecycleId),

      getServerSessionId: vi.fn(() => sessionId),

      getAccessTokenForLogout: vi.fn(() =>
        status === 'AUTHENTICATED' ? 'signed-logout-evidence' : null,
      ),

      account: vi.fn(() => (status === 'AUTHENTICATED' ? { id: 'user-id' } : null)),

      finishAsAnonymous: vi.fn(),
    };

    const commitment = Object.freeze({
      kind: 'LOGOUT_COMMITTED',
      operationId: 'operation-id',
      originalRevision: '4',
      contextRevision: '5',
    });

    const acknowledgement = Object.freeze({
      kind: 'LOGOUT_ACKNOWLEDGED',
      operationId: 'operation-id',
      originalRevision: '4',
      contextRevision: '5',
    });

    const coordination = {
      executeCoordinatedLogout: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
        kind: 'COMPLETED',
        value: commitment,
      })),

      acknowledgeCoordinatedLogout: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
        kind: 'COMPLETED',
        value: acknowledgement,
      })),

      finalizeAcknowledgedLogout: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
        kind: 'UNCONFIRMED',
      })),
    };

    const restriction = {
      required: vi.fn(() => false),
      canInspectInvalidatedStartup: vi.fn(() => false),
    };

    const startup = {
      reinspect: vi.fn(async () => 'CONTEXT_AVAILABLE'),
    };

    const recovery = {
      hasIndependentRecoveryRestriction: vi.fn(() => false),
    };

    const api = {
      logout: vi.fn(),
      refresh: vi.fn(),
    };

    TestBed.configureTestingModule({
      providers: [
        {
          provide: PRODUCTION_COORDINATED_AUTH,
          useValue: true,
        },
        {
          provide: AuthApiService,
          useValue: api,
        },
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
          provide: AuthRecoveryService,
          useValue: recovery,
        },
        {
          provide: AuthSessionService,
          useValue: {
            runExclusiveSessionOperation: async (operation: () => Promise<unknown>) => ({
              kind: 'COMPLETED',
              value: await operation(),
            }),
          },
        },
      ],
    });

    function finalize() {
      generation++;
      lifecycleId = null;
      sessionId = null;
      status = 'ANONYMOUS';

      return {
        kind: 'COMPLETED',
        value: {
          kind: 'LOGGED_OUT',
          sessionId: 'session-id',
        },
      };
    }

    return {
      logout: TestBed.inject(AuthLogoutService),

      production: TestBed.inject(ProductionLogoutWorkflowService),

      coordination,
      restriction,
      startup,
      recovery,
      api,
      state,
      finalize,

      supersede() {
        generation++;
        lifecycleId = generation;
        sessionId = 'newer-session';
      },
    };
  }

  it('reinspects eligible startup after exact logout finalization', async () => {
    const f = fixture();

    f.restriction.canInspectInvalidatedStartup.mockReturnValue(true);

    f.coordination.finalizeAcknowledgedLogout.mockImplementation(async () => {
      expect(f.startup.reinspect).not.toHaveBeenCalled();
      return f.finalize();
    });

    f.startup.reinspect.mockImplementation(async () => {
      expect(f.state.status()).toBe('ANONYMOUS');
      expect(f.state.getGeneration()).toBe(11);
      expect(f.state.getSessionLifecycleId()).toBeNull();
      expect(f.state.getServerSessionId()).toBeNull();
      expect(f.state.getAccessTokenForLogout()).toBeNull();
      return 'CONTEXT_AVAILABLE';
    });

    expect(await f.logout.logout()).toEqual({
      kind: 'LOGGED_OUT',
    });

    expect(f.startup.reinspect).toHaveBeenCalledTimes(1);
    expect(f.coordination.executeCoordinatedLogout).toHaveBeenCalledTimes(1);
    expect(f.api.refresh).not.toHaveBeenCalled();
  });

  it('does not reinspect after uncertain logout finalization', async () => {
    const f = fixture();

    f.restriction.canInspectInvalidatedStartup.mockReturnValue(true);

    expect(await f.logout.logout()).toEqual({
      kind: 'REVOCATION_UNCONFIRMED',
    });

    expect(f.startup.reinspect).not.toHaveBeenCalled();
  });

  it('does not reinspect an ineligible startup fence', async () => {
    const f = fixture();

    f.coordination.finalizeAcknowledgedLogout.mockImplementation(
      async () => f.finalize(),
    );

    expect(await f.logout.logout()).toEqual({
      kind: 'LOGGED_OUT',
    });

    expect(f.startup.reinspect).not.toHaveBeenCalled();
  });

  it('preserves independent recovery restrictions after logout', async () => {
    const f = fixture();

    f.restriction.canInspectInvalidatedStartup.mockReturnValue(true);

    f.recovery.hasIndependentRecoveryRestriction.mockReturnValue(true);

    f.coordination.finalizeAcknowledgedLogout.mockImplementation(
      async () => f.finalize(),
    );

    expect(await f.logout.logout()).toEqual({
      kind: 'LOGGED_OUT',
    });

    expect(f.startup.reinspect).not.toHaveBeenCalled();

    expect(
      f.recovery.hasIndependentRecoveryRestriction(),
    ).toBe(true);
  });

  it('preserves acknowledged logout when readiness inspection rejects', async () => {
    const f = fixture();

    f.restriction.canInspectInvalidatedStartup.mockReturnValue(true);

    f.coordination.finalizeAcknowledgedLogout.mockImplementation(
      async () => f.finalize(),
    );

    f.startup.reinspect.mockRejectedValue(
      new Error('Inspection unavailable'),
    );

    expect(await f.logout.logout()).toEqual({
      kind: 'LOGGED_OUT',
    });

    expect(f.startup.reinspect).toHaveBeenCalledTimes(1);
    expect(f.api.refresh).not.toHaveBeenCalled();
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('preserves a newer session during post-logout reinspection', async () => {
    const f = fixture();

    f.restriction.canInspectInvalidatedStartup.mockReturnValue(true);

    f.coordination.finalizeAcknowledgedLogout.mockImplementation(
      async () => f.finalize(),
    );

    f.startup.reinspect.mockImplementation(async () => {
      f.supersede();
      return 'CONTEXT_AVAILABLE';
    });

    expect(await f.logout.logout()).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(f.state.getServerSessionId()).toBe('newer-session');
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('executes, acknowledges and finalizes exact logout', async () => {
    const f = fixture();

    f.coordination.finalizeAcknowledgedLogout.mockImplementation(async () => f.finalize());

    expect(await f.logout.logout()).toEqual({
      kind: 'LOGGED_OUT',
    });

    expect(f.coordination.executeCoordinatedLogout).toHaveBeenCalledWith(f.state);

    expect(f.coordination.acknowledgeCoordinatedLogout).toHaveBeenCalledWith(
      f.state,
      'operation-id',
      '4',
    );

    expect(f.coordination.finalizeAcknowledgedLogout).toHaveBeenCalledWith(
      f.state,
      'operation-id',
      '4',
    );

    expect(f.api.logout).not.toHaveBeenCalled();
    expect(f.api.refresh).not.toHaveBeenCalled();

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not acknowledge or clear after uncertain execution', async () => {
    const f = fixture();

    f.coordination.executeCoordinatedLogout.mockResolvedValue({
      kind: 'UNCONFIRMED',
    });

    expect(await f.logout.logout()).toEqual({
      kind: 'REVOCATION_UNCONFIRMED',
    });

    expect(f.coordination.acknowledgeCoordinatedLogout).not.toHaveBeenCalled();

    expect(f.coordination.finalizeAcknowledgedLogout).not.toHaveBeenCalled();

    expect(f.api.logout).not.toHaveBeenCalled();
  });

  it('never repeats uncertain execution for the same session', async () => {
    const f = fixture();

    f.coordination.executeCoordinatedLogout.mockResolvedValue({
      kind: 'UNCONFIRMED',
    });

    await f.logout.logout();
    await f.logout.logout();

    expect(f.coordination.executeCoordinatedLogout).toHaveBeenCalledTimes(1);
  });

  it('retains commitment for explicit acknowledgement recovery', async () => {
    const f = fixture();

    f.coordination.acknowledgeCoordinatedLogout.mockResolvedValueOnce({
      kind: 'UNCONFIRMED',
    });

    expect(await f.logout.logout()).toEqual({
      kind: 'REVOCATION_UNCONFIRMED',
    });

    expect(f.production.hasRetainedCommitment()).toBe(true);

    f.coordination.finalizeAcknowledgedLogout.mockImplementation(async () => f.finalize());

    expect(await f.production.retryCommitted()).toEqual({
      kind: 'LOGGED_OUT',
    });

    expect(f.coordination.executeCoordinatedLogout).toHaveBeenCalledTimes(1);

    expect(f.coordination.acknowledgeCoordinatedLogout).toHaveBeenCalledTimes(2);
  });

  it('retries only local finalization after verified acknowledgement', async () => {
    const f = fixture();

    await f.logout.logout();

    f.coordination.finalizeAcknowledgedLogout.mockImplementation(async () => f.finalize());

    expect(await f.production.retryCommitted()).toEqual({
      kind: 'LOGGED_OUT',
    });

    expect(f.coordination.acknowledgeCoordinatedLogout).toHaveBeenCalledTimes(1);

    expect(f.coordination.finalizeAcknowledgedLogout).toHaveBeenCalledTimes(2);
  });

  it('preserves a newer session after logout execution', async () => {
    const f = fixture();

    f.coordination.executeCoordinatedLogout.mockImplementation(async () => {
      f.supersede();

      return {
        kind: 'UNCONFIRMED',
      };
    });

    expect(await f.logout.logout()).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(f.coordination.finalizeAcknowledgedLogout).not.toHaveBeenCalled();

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('rejects mismatched acknowledgement identity', async () => {
    const f = fixture();

    f.coordination.acknowledgeCoordinatedLogout.mockResolvedValue({
      kind: 'COMPLETED',
      value: {
        kind: 'LOGOUT_ACKNOWLEDGED',
        operationId: 'different-operation',
        originalRevision: '4',
      },
    });

    expect(await f.logout.logout()).toEqual({
      kind: 'REVOCATION_UNCONFIRMED',
    });

    expect(f.coordination.finalizeAcknowledgedLogout).not.toHaveBeenCalled();
  });

  it('does not start a new logout during recovery restriction', async () => {
    const f = fixture();

    f.restriction.required.mockReturnValue(true);

    expect(await f.logout.logout()).toEqual({
      kind: 'REVOCATION_UNCONFIRMED',
    });

    expect(f.coordination.executeCoordinatedLogout).not.toHaveBeenCalled();

    expect(f.api.logout).not.toHaveBeenCalled();
  });

  it('does not report successful logout without exact local finalization', async () => {
    const f = fixture();

    f.coordination.finalizeAcknowledgedLogout.mockResolvedValue({
      kind: 'COMPLETED',
      value: {
        kind: 'LOGGED_OUT',
        sessionId: 'session-id',
      },
    });

    expect(await f.logout.logout()).toEqual({
      kind: 'REVOCATION_UNCONFIRMED',
    });
  });

  it('never acknowledges retained commitment against a newer session', async () => {
    const f = fixture();

    f.coordination.acknowledgeCoordinatedLogout.mockResolvedValue({
      kind: 'UNCONFIRMED',
    });

    await f.logout.logout();

    f.supersede();

    expect(await f.production.retryCommitted()).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(f.coordination.acknowledgeCoordinatedLogout).toHaveBeenCalledTimes(1);
  });
});
