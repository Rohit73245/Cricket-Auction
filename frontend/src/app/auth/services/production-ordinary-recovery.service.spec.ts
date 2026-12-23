import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthStateService } from '../state/auth-state.service';

import { BrowserAuthCoordinationService } from '../coordination/browser-auth-coordination.service';

import { BrowserRevocationRestriction } from '../coordination/browser-revocation-restriction.service';

import { CoordinatedAuthStartupService } from '../coordination/coordinated-auth-startup.service';

import { ProductionOrdinaryRecoveryService } from './production-ordinary-recovery.service';

describe('production ordinary recovery routing', () => {
  afterEach(() => TestBed.resetTestingModule());

  function fixture(readiness = 'OPERATION_RECOVERY_REQUIRED', outcome = 'ACCOUNT_COMMITTED') {
    let generation = 4;
    let authenticated = false;

    const startup = {
      reinspect: vi.fn(async () => readiness),
      result: vi.fn(() => readiness),
    };

    const restriction = {
      required: vi.fn(() => false),
    };

    const state = {
      status: vi.fn(() => (authenticated ? 'AUTHENTICATED' : 'ANONYMOUS')),

      getGeneration: vi.fn(() => generation),

      isCurrentGeneration: vi.fn((expected: number) => generation === expected),

      getSessionLifecycleId: vi.fn(() => (authenticated ? generation : null)),

      getServerSessionId: vi.fn(() => (authenticated ? 'session-id' : null)),

      account: vi.fn(() => (authenticated ? { id: 'user-id' } : null)),

      getAccessToken: vi.fn(() => (authenticated ? 'signed-evidence' : null)),

      getAccessTokenForLogout: vi.fn(() => (authenticated ? 'signed-evidence' : null)),

      finishAsAnonymous: vi.fn(),
    };

    const response = (value: unknown) => ({
      kind: 'COMPLETED',
      value,
    });

    const coordination = {
      invalidationRevision: vi.fn(() => 0n),
      isCurrent: vi.fn(() => true),

      inspectOperation: vi.fn(async () =>
        response({
          kind: 'OPERATION_STATUS',
          operationId: 'operation-id',
          contextRevision: '4',
          outcome,
        }),
      ),

      discoverPreparation: vi.fn(async () =>
        response({
          kind: 'ABANDONABLE',
          operationId: 'operation-id',
        }),
      ),

      cancelPreparation: vi.fn(async () =>
        response({
          kind: 'CANCELLED',
          operationId: 'operation-id',
        }),
      ),

      recoverAndFinalizeOperation: vi.fn(async () =>
        response({
          kind: 'RECOVERY_RESPONSE',
          operationId: 'operation-id',
          contextRevision: '4',
          outcome: 'CONTINUE_ENROLLMENT',
        }),
      ),

      executeGoogleEnrollmentContinuation: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
        kind: 'UNCONFIRMED',
      })),

      executeRestore: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
        kind: 'UNCONFIRMED',
      })),

      finalizeEmailLoginFailure: vi.fn(async () =>
        response({
          kind: 'FAILURE_FINALIZED',
          operationId: 'operation-id',
        }),
      ),

      reconcileSession: vi.fn(async () =>
        response({
          kind: 'SESSION_METADATA_RECONCILED',
          operationId: 'operation-id',
        }),
      ),

      acknowledgeAndReconcileSession: vi.fn(async () =>
        response({
          kind: 'SESSION_METADATA_RECONCILED',
          operationId: 'operation-id',
        }),
      ),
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
      ],
    });

    return {
      recovery: TestBed.inject(ProductionOrdinaryRecoveryService),
      state,
      startup,
      restriction,
      coordination,

      adopt() {
        authenticated = true;
        generation++;
      },

      ready() {
        readiness = 'CONTEXT_AVAILABLE';
      },
    };
  }

  it('continues only authoritative account-committed enrollment', async () => {
    const f = fixture();

    f.coordination.executeGoogleEnrollmentContinuation.mockImplementation(async () => {
      f.adopt();

      return {
        kind: 'COMPLETED',
        value: {
          kind: 'SESSION_FINALIZED',
          session: {
            userId: 'user-id',
            sessionId: 'session-id',
          },
        },
      };
    });

    expect(await f.recovery.retry()).toBe('RECOVERED');

    expect(f.coordination.executeGoogleEnrollmentContinuation).toHaveBeenCalledWith(
      {
        generation: 4,
        lifecycleId: null,
        mode: 'ESTABLISH',
      },
      'operation-id',
    );
  });

  it('never replays a pending operation', async () => {
    const f = fixture('OPERATION_RECOVERY_REQUIRED', 'PENDING');

    expect(await f.recovery.retry()).toBe('UNCONFIRMED');

    expect(f.coordination.recoverAndFinalizeOperation).not.toHaveBeenCalled();

    expect(f.coordination.executeGoogleEnrollmentContinuation).not.toHaveBeenCalled();
  });

  it('rejects recovery against an authenticated session', async () => {
    const f = fixture();

    f.adopt();

    expect(await f.recovery.retry()).toBe('UNCONFIRMED');

    expect(f.startup.reinspect).not.toHaveBeenCalled();

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not bypass existing revocation restriction', async () => {
    const f = fixture();

    f.restriction.required.mockReturnValue(true);

    expect(await f.recovery.retry()).toBe('UNCONFIRMED');

    expect(f.coordination.inspectOperation).not.toHaveBeenCalled();
  });

  it('discards recovery after runtime supersession', async () => {
    const f = fixture();

    f.coordination.isCurrent.mockReturnValue(false);

    expect(await f.recovery.retry()).toBe('UNCONFIRMED');

    expect(f.coordination.recoverAndFinalizeOperation).not.toHaveBeenCalled();
  });

  it('cancels only verified abandonable preparation', async () => {
    const f = fixture('PREPARATION_RECOVERY_REQUIRED');

    f.coordination.cancelPreparation.mockImplementation(async () => {
      f.ready();

      return {
        kind: 'COMPLETED',
        value: {
          kind: 'CANCELLED',
          operationId: 'operation-id',
        },
      };
    });

    expect(await f.recovery.retry()).toBe('RECOVERED');

    expect(f.coordination.cancelPreparation).toHaveBeenCalledWith('operation-id');
  });

  it('finalizes an authoritative failed email login', async () => {
    const f = fixture('OPERATION_RECOVERY_REQUIRED', 'FAILED');

    f.coordination.finalizeEmailLoginFailure.mockImplementation(async () => {
      f.ready();

      return {
        kind: 'COMPLETED',
        value: {
          kind: 'FAILURE_FINALIZED',
          operationId: 'operation-id',
        },
      };
    });

    expect(await f.recovery.retry()).toBe('RECOVERED');

    expect(f.coordination.finalizeEmailLoginFailure).toHaveBeenCalledWith('operation-id', '4');

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not report recovery from unadopted enrollment', async () => {
    const f = fixture();

    f.coordination.executeGoogleEnrollmentContinuation.mockResolvedValue({
      kind: 'COMPLETED',
      value: {
        kind: 'SESSION_FINALIZED',
        session: {
          userId: 'user-id',
          sessionId: 'session-id',
        },
      },
    });

    expect(await f.recovery.retry()).toBe('UNCONFIRMED');
  });

  it('permits explicit coordinated restoration without clearing state', async () => {
    const f = fixture('RESTORATION_REQUIRED');

    await f.recovery.retry();

    expect(f.coordination.executeRestore).toHaveBeenCalledWith({
      generation: 4,
      lifecycleId: null,
      mode: 'ESTABLISH',
    });

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });
});
