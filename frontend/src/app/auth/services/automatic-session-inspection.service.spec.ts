import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { of, Subject, throwError } from 'rxjs';

import { PRODUCTION_COORDINATED_AUTH } from '../config/production-coordinated-auth.config';

import { BrowserAuthRuntimeService } from '../coordination/browser-auth-runtime.service';

import { BrowserRevocationRestriction } from '../coordination/browser-revocation-restriction.service';

import { CoordinatedAuthStartupService } from '../coordination/coordinated-auth-startup.service';

import type { BrowserCoordinationMetadata } from '../coordination/browser-coordination-metadata.policy';

import { AuthStateService } from '../state/auth-state.service';
import { AuthSessionService } from './auth-session.service';
import { AuthRecoveryService } from './auth-recovery.service';

import { SessionValidationRestrictionService } from './session-validation-restriction.service';

import {
  CoordinatedAuthApiService,
  type CoordinatedSessionInspection,
} from './coordinated-auth-api.service';

import { AutomaticSessionInspectionService } from './automatic-session-inspection.service';

import { BrowserAuthCoordinationService } from '../coordination/browser-auth-coordination.service';

describe('Automatic session inspection workflow', () => {
  const userId = '11111111-1111-4111-8111-111111111111';

  const sessionId = '22222222-2222-4222-8222-222222222222';

  const active: CoordinatedSessionInspection = {
    status: 'ACTIVE',
    userId,
    sessionId,
    contextRevision: '7',
  };

  let service: AutomaticSessionInspectionService;
  let metadata: BrowserCoordinationMetadata;
  let runtimeRevision: bigint;
  let generation: number;
  let authenticated: boolean;
  let token: string | null;
  let expiredToken: string | null;
  let refreshBarrier: boolean;
  let validationRestricted: boolean;
  let independentRecovery: boolean;
  let eligible: boolean;
  let lockBusy: boolean;
  let exclusiveBusy: boolean;
  let storageUnavailable: boolean;

  const inspectSession = vi.fn();
  const inspectExpiredSession = vi.fn();
  const reconcile = vi.fn();
  const reinspect = vi.fn();
  let healthy: boolean;
  const confirm = vi.fn();
  const clear = vi.fn();
  const read = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();

    runtimeRevision = 2n;
    generation = 5;
    authenticated = true;
    token = 'aaa.bbb.ccc';
    expiredToken = null;
    refreshBarrier = false;
    validationRestricted = false;
    independentRecovery = false;
    eligible = true;
    healthy = false;
    reinspect.mockResolvedValue('CONTEXT_AVAILABLE');
    lockBusy = false;
    exclusiveBusy = false;
    storageUnavailable = false;

    const expiresAt = new Date(Date.now() + 600000).toISOString();

    metadata = {
      version: 2,
      context: {
        slot: 'a'.repeat(64),
        revision: '7',
        expiresAt,
      },
      preparation: null,
      operation: null,
      refresh: {
        slot: 'b'.repeat(64),
        generation: '1',
        expiresAt,
      },
    };

    read.mockImplementation(() =>
      storageUnavailable ? { kind: 'UNAVAILABLE' } : { kind: 'AVAILABLE', metadata },
    );

    inspectSession.mockReturnValue(of(active));
    confirm.mockReturnValue(true);
    clear.mockReturnValue(true);

    TestBed.configureTestingModule({
      providers: [
        {
          provide: PRODUCTION_COORDINATED_AUTH,
          useValue: true,
        },
        {
          provide: BrowserAuthRuntimeService,
          useValue: {
            isCurrent: (value: bigint) => value === runtimeRevision,

            initialize: () => ({
              kind: 'AVAILABLE',
              runtime: {
                storage: { read },
                lock: {
                  run: async (action: () => Promise<unknown>) =>
                    lockBusy
                      ? { kind: 'BUSY' }
                      : {
                          kind: 'COMPLETED',
                          value: await action(),
                        },
                },
              },
            }),
          },
        },
        {
          provide: AuthStateService,
          useValue: {
            status: () => (authenticated ? 'AUTHENTICATED' : 'ANONYMOUS'),

            account: () => ({ id: userId }),
            getGeneration: () => generation,
            isCurrentGeneration: (value: number) => value === generation,
            getSessionLifecycleId: () => (authenticated ? 4 : null),
            getServerSessionId: () => (authenticated ? sessionId : null),
            getAccessTokenForLogout: () =>
              authenticated ? token ?? expiredToken : null,
            getAccessToken: () => token,
            finishAsAnonymous: clear,
          },
        },
        {
          provide: AuthSessionService,
          useValue: {
            hasInterruptedRefreshBarrier: () => refreshBarrier,

            runExclusiveSessionOperation: async (action: () => Promise<unknown>) =>
              exclusiveBusy
                ? { kind: 'BUSY' }
                : {
                    kind: 'COMPLETED',
                    value: await action(),
                  },
          },
        },
        {
          provide: AuthRecoveryService,
          useValue: {
            hasIndependentRecoveryRestriction: () => independentRecovery,
          },
        },
        {
          provide: BrowserRevocationRestriction,
          useValue: {
            canInspectInvalidatedStartup: () => eligible,
            canInspectCurrentStartup: () => healthy,
          },
        },
        {
          provide: SessionValidationRestrictionService,
          useValue: {
            isRestricted: () => validationRestricted,
          },
        },
        {
          provide: CoordinatedAuthStartupService,
          useValue: {
            confirmAuthoritativeReinspection: confirm,
            reinspect,
          },
        },
        {
          provide: BrowserAuthCoordinationService,
          useValue: { reconcileInspectedRevokedSessionLocked: reconcile },
        },
        {
          provide: CoordinatedAuthApiService,
          useValue: { inspectSession, inspectExpiredSession },
        },
      ],
    });

    service = TestBed.inject(AutomaticSessionInspectionService);
  });

  function unchanged() {
    expect(confirm).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  }

  it('probes healthy startup only for a scheduled trigger', async () => {
    eligible = false;
    healthy = true;
    expect(await service.inspect(2n)).toBe('NOT_ELIGIBLE');
    expect(await service.inspect(2n, true)).toBe('PRESERVED');
    expect(confirm).toHaveBeenCalledWith(2n, 'RESTORATION_REQUIRED', true);
    expect(reconcile).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });

  it('reconciles exactly revoked authority and freshly checks startup', async () => {
    inspectSession.mockReturnValue(
      of({
        ...active,
        status: 'REVOKED_RECONCILIATION_REQUIRED',
      }),
    );
    reconcile.mockImplementation(async () => {
      authenticated = false;
      generation += 1;
      return { kind: 'LOGGED_OUT', sessionId };
    });
    expect(await service.inspect(2n, true)).toBe('REVOKED');
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(reconcile.mock.calls[0]?.[1]).toBe(sessionId);
    expect(reconcile.mock.calls[0]?.[2]).toEqual(metadata);
    expect(reinspect).toHaveBeenCalledTimes(1);
    expect(clear).not.toHaveBeenCalled();
  });

  it('does not clear on ambiguous reconciliation', async () => {
    inspectSession.mockReturnValue(
      of({
        ...active,
        status: 'REVOKED_RECONCILIATION_REQUIRED',
      }),
    );
    reconcile.mockResolvedValue({ kind: 'UNCONFIRMED' });
    expect(await service.inspect(2n, true)).toBe('UNCONFIRMED');
    expect(reinspect).not.toHaveBeenCalled();
    unchanged();
  });

  it('rejects mismatched revoked authority before reconciliation', async () => {
    inspectSession.mockReturnValue(
      of({
        ...active,
        sessionId: userId,
        status: 'REVOKED_RECONCILIATION_REQUIRED',
      }),
    );
    expect(await service.inspect(2n, true)).toBe('UNCONFIRMED');
    expect(reconcile).not.toHaveBeenCalled();
    unchanged();
  });

  it('cannot reconcile without a retained refresh reference', async () => {
    metadata = { ...metadata, refresh: null };
    inspectSession.mockReturnValue(
      of({
        ...active,
        status: 'REVOKED_RECONCILIATION_REQUIRED',
      }),
    );
    expect(await service.inspect(2n, true)).toBe('UNCONFIRMED');
    expect(reconcile).not.toHaveBeenCalled();
    unchanged();
  });

  it('preserves exact active authentication', async () => {
    expect(await service.inspect(2n)).toBe('PRESERVED');

    expect(inspectSession).toHaveBeenCalledWith(
      {
        contextSlot: 'a'.repeat(64),
        contextRevision: '7',
      },
      token,
      userId,
      sessionId,
    );

    expect(confirm).toHaveBeenCalledWith(2n, 'RESTORATION_REQUIRED');

    expect(clear).not.toHaveBeenCalled();
  });

  it('clears only an exactly confirmed revoked session', async () => {
    metadata = {
      ...metadata,
      refresh: null,
    };

    inspectSession.mockReturnValue(of({ ...active, status: 'REVOKED' }));

    expect(await service.inspect(2n)).toBe('REVOKED');

    expect(confirm).toHaveBeenCalledWith(2n, 'CONTEXT_AVAILABLE');

    expect(clear).toHaveBeenCalledExactlyOnceWith(5);
  });

  it('does not inspect an interrupted refresh lifecycle', async () => {
    refreshBarrier = true;

    expect(await service.inspect(2n)).toBe('NOT_ELIGIBLE');

    expect(inspectSession).not.toHaveBeenCalled();
    unchanged();
  });

  it('retains the barrier if established during inspection', async () => {
    const response = new Subject<CoordinatedSessionInspection>();

    inspectSession.mockReturnValue(response);

    const operation = service.inspect(2n);

    refreshBarrier = true;

    response.next(active);
    response.complete();

    expect(await operation).toBe('SUPERSEDED');
    unchanged();
  });

  it('does not inspect separately restricted validation', async () => {
    validationRestricted = true;

    expect(await service.inspect(2n)).toBe('NOT_ELIGIBLE');

    expect(inspectSession).not.toHaveBeenCalled();
    unchanged();
  });

  it('preserves independent recovery ownership', async () => {
    independentRecovery = true;

    expect(await service.inspect(2n)).toBe('NOT_ELIGIBLE');

    expect(inspectSession).not.toHaveBeenCalled();
    unchanged();
  });

  it('does not inspect unconfirmed startup ownership', async () => {
    eligible = false;

    expect(await service.inspect(2n)).toBe('NOT_ELIGIBLE');

    expect(inspectSession).not.toHaveBeenCalled();
    unchanged();
  });

  it('does not inspect anonymous state', async () => {
    authenticated = false;

    expect(await service.inspect(2n)).toBe('NOT_ELIGIBLE');

    expect(inspectSession).not.toHaveBeenCalled();
    unchanged();
  });

  it('does not refresh an expired access credential', async () => {
    token = null;

    expect(await service.inspect(2n)).toBe('NOT_ELIGIBLE');

    expect(inspectSession).not.toHaveBeenCalled();
    unchanged();
  });

  it('rejects superseded notification revisions', async () => {
    expect(await service.inspect(1n)).toBe('NOT_ELIGIBLE');

    expect(inspectSession).not.toHaveBeenCalled();
    unchanged();
  });

  it('does not bypass the browser lock', async () => {
    lockBusy = true;

    expect(await service.inspect(2n)).toBe('BUSY');

    expect(inspectSession).not.toHaveBeenCalled();
    unchanged();
  });

  it('does not bypass the local exclusive operation', async () => {
    exclusiveBusy = true;

    expect(await service.inspect(2n)).toBe('BUSY');

    expect(inspectSession).not.toHaveBeenCalled();
    unchanged();
  });

  it('rejects unavailable durable metadata', async () => {
    storageUnavailable = true;

    expect(await service.inspect(2n)).toBe('UNCONFIRMED');

    expect(inspectSession).not.toHaveBeenCalled();
    unchanged();
  });

  it('rejects unconfirmed context revision', async () => {
    metadata = {
      ...metadata,
      context: {
        ...metadata.context,
        revision: '0',
      },
    };

    expect(await service.inspect(2n)).toBe('UNCONFIRMED');

    expect(inspectSession).not.toHaveBeenCalled();
    unchanged();
  });

  it('does not replay an interrupted refresh operation', async () => {
    metadata = {
      ...metadata,
      operation: {
        id: sessionId,
        kind: 'SESSION_REFRESH',
        slot: 'c'.repeat(64),
        expiresAt: metadata.context.expiresAt,
      },
    };

    expect(await service.inspect(2n)).toBe('UNCONFIRMED');

    expect(inspectSession).not.toHaveBeenCalled();
    unchanged();
  });

  it('does not replay an interrupted preparation', async () => {
    metadata = {
      ...metadata,
      preparation: {
        requestId: sessionId,
        kind: 'SESSION_REFRESH',
        contextRevision: '7',
      },
    };

    expect(await service.inspect(2n)).toBe('UNCONFIRMED');

    expect(inspectSession).not.toHaveBeenCalled();
    unchanged();
  });

  it('preserves a newer session generation', async () => {
    const response = new Subject<CoordinatedSessionInspection>();

    inspectSession.mockReturnValue(response);

    const operation = service.inspect(2n);

    generation += 1;

    response.next(active);
    response.complete();

    expect(await operation).toBe('SUPERSEDED');
    unchanged();
  });

  it('rejects changed browser revision during inspection', async () => {
    const response = new Subject<CoordinatedSessionInspection>();

    inspectSession.mockReturnValue(response);

    const operation = service.inspect(2n);

    runtimeRevision = 3n;

    response.next(active);
    response.complete();

    expect(await operation).toBe('SUPERSEDED');
    unchanged();
  });

  it('rejects changed durable metadata during inspection', async () => {
    const response = new Subject<CoordinatedSessionInspection>();

    inspectSession.mockReturnValue(response);

    const operation = service.inspect(2n);

    metadata = {
      ...metadata,
      context: {
        ...metadata.context,
        revision: '8',
      },
    };

    response.next(active);
    response.complete();

    expect(await operation).toBe('SUPERSEDED');
    unchanged();
  });

  it('rejects different server session evidence', async () => {
    inspectSession.mockReturnValue(
      of({
        ...active,
        sessionId: userId,
      }),
    );

    expect(await service.inspect(2n)).toBe('UNCONFIRMED');

    unchanged();
  });

  it('does not clear when a refresh reference remains', async () => {
    inspectSession.mockReturnValue(of({ ...active, status: 'REVOKED' }));

    expect(await service.inspect(2n)).toBe('UNCONFIRMED');

    unchanged();
  });

  it('does not confirm active session without refresh metadata', async () => {
    metadata = {
      ...metadata,
      refresh: null,
    };

    expect(await service.inspect(2n)).toBe('UNCONFIRMED');

    unchanged();
  });

  it('does not clear if readiness confirmation fails', async () => {
    metadata = {
      ...metadata,
      refresh: null,
    };

    inspectSession.mockReturnValue(of({ ...active, status: 'REVOKED' }));

    confirm.mockReturnValue(false);

    expect(await service.inspect(2n)).toBe('UNCONFIRMED');

    expect(clear).not.toHaveBeenCalled();
  });

  it('does not automatically retry HTTP failure', async () => {
    inspectSession.mockReturnValue(throwError(() => new Error('Unavailable')));

    expect(await service.inspect(2n)).toBe('UNCONFIRMED');

    expect(inspectSession).toHaveBeenCalledTimes(1);

    unchanged();
  });

  it('reconciles expired evidence only through revoked-only inspection', async () => {
    token = null;
    expiredToken = 'expired.header.signature';

    inspectExpiredSession.mockReturnValue(
      of({ ...active, status: 'REVOKED_RECONCILIATION_REQUIRED' }),
    );

    reconcile.mockImplementation(async () => {
      authenticated = false;
      generation += 1;
      return { kind: 'LOGGED_OUT', sessionId };
    });

    expect(await service.inspect(2n, true)).toBe('REVOKED');

    expect(inspectSession).not.toHaveBeenCalled();

    expect(inspectExpiredSession).toHaveBeenCalledExactlyOnceWith(
      {
        contextSlot: metadata.context.slot,
        contextRevision: '7',
      },
      metadata.refresh!.slot,
      expiredToken,
      userId,
      sessionId,
    );

    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(reconcile.mock.calls[0]?.[5]).toBe(expiredToken);
    expect(reinspect).toHaveBeenCalledTimes(1);
    expect(clear).not.toHaveBeenCalled();
  });

  it('does not log out healthy expired sessions without revoked proof', async () => {
    token = null;
    expiredToken = 'expired.header.signature';

    inspectExpiredSession.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 401 })),
    );

    expect(await service.inspect(2n, true)).toBe('NOT_ELIGIBLE');

    expect(reconcile).not.toHaveBeenCalled();
    expect(inspectSession).not.toHaveBeenCalled();
    unchanged();
  });

  it.each(['ACTIVE', 'REVOKED'])(
    'rejects non-reconciliation restricted status %s',
    async (status) => {
      token = null;
      expiredToken = 'expired.header.signature';

      inspectExpiredSession.mockReturnValue(
        of({ ...active, status }),
      );

      expect(await service.inspect(2n, true)).toBe('UNCONFIRMED');

      expect(reconcile).not.toHaveBeenCalled();
      unchanged();
    },
  );

  it('does not inspect expired evidence without a retained refresh slot', async () => {
    token = null;
    expiredToken = 'expired.header.signature';

    metadata = { ...metadata, refresh: null };

    expect(await service.inspect(2n, true)).toBe('NOT_ELIGIBLE');

    expect(inspectExpiredSession).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
    unchanged();
  });

  it('does not bypass independent recovery restrictions for expired evidence', async () => {
    token = null;
    expiredToken = 'expired.header.signature';
    independentRecovery = true;

    expect(await service.inspect(2n, true)).toBe('NOT_ELIGIBLE');

    expect(inspectExpiredSession).not.toHaveBeenCalled();
    unchanged();
  });

  it('preserves pending refresh operations during expired inspection', async () => {
    token = null;
    expiredToken = 'expired.header.signature';

    metadata = {
      ...metadata,
      operation: {
        id: sessionId,
        kind: 'SESSION_REFRESH',
        slot: 'c'.repeat(64),
        expiresAt: metadata.context.expiresAt,
      },
    };

    expect(await service.inspect(2n, true)).toBe('UNCONFIRMED');

    expect(inspectExpiredSession).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
    unchanged();
  });

  it('preserves a newer generation during expired inspection', async () => {
    token = null;
    expiredToken = 'expired.header.signature';

    const response = new Subject<CoordinatedSessionInspection>();

    inspectExpiredSession.mockReturnValue(response);

    const pending = service.inspect(2n, true);

    await vi.waitFor(() => {
      expect(inspectExpiredSession).toHaveBeenCalledTimes(1);
    });

    generation += 1;

    response.next({
      ...active,
      status: 'REVOKED_RECONCILIATION_REQUIRED',
    });
    response.complete();

    expect(await pending).toBe('SUPERSEDED');

    expect(reconcile).not.toHaveBeenCalled();
    unchanged();
  });

  it('rejects changed expired evidence during inspection', async () => {
    token = null;
    expiredToken = 'expired.header.signature';

    const response = new Subject<CoordinatedSessionInspection>();

    inspectExpiredSession.mockReturnValue(response);

    const pending = service.inspect(2n, true);

    await vi.waitFor(() => {
      expect(inspectExpiredSession).toHaveBeenCalledTimes(1);
    });

    expiredToken = 'different.header.signature';

    response.next({
      ...active,
      status: 'REVOKED_RECONCILIATION_REQUIRED',
    });
    response.complete();

    expect(await pending).toBe('SUPERSEDED');

    expect(reconcile).not.toHaveBeenCalled();
    unchanged();
  });

});
