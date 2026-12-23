import { TestBed } from '@angular/core/testing';
import { defer, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserRevocationRestriction } from '../coordination/browser-revocation-restriction.service';

import { AuthRecoveryService } from './auth-recovery.service';
import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';
import { AuthStateService } from '../state/auth-state.service';

describe('Application-wide revocation recovery restriction', () => {
  let recovery: AuthRecoveryService;
  let restriction: BrowserRevocationRestriction;

  const userId = '11111111-1111-4111-8111-111111111111';
  const sessionId = '22222222-2222-4222-8222-222222222222';
  const contextSlot = '33333333-3333-4333-8333-333333333333';
  const requestId = '44444444-4444-4444-8444-444444444444';

  const owner = (kind: 'LOGOUT' | 'RECONCILIATION') => ({
    kind,
    generation: 7,
    lifecycleId: 9,
    userId,
    sessionId,
    contextSlot,
    originalRevision: '12',
    requestId: kind === 'LOGOUT' ? requestId : null,
  });

  const recoverSession = vi.fn();

  const runExclusiveSessionOperation = vi.fn();

  beforeEach(() => {
    recoverSession.mockReset();
    recoverSession.mockReturnValue(of(undefined));

    runExclusiveSessionOperation.mockReset();
    runExclusiveSessionOperation.mockImplementation(async (action: () => Promise<unknown>) => ({
      kind: 'COMPLETED',
      value: await action(),
    }));

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthApiService,
          useValue: { recoverSession },
        },
        {
          provide: AuthSessionService,
          useValue: { runExclusiveSessionOperation },
        },
        {
          provide: AuthStateService,
          useValue: {
            status: () => 'ANONYMOUS',
            getGeneration: () => 7,
            isCurrentGeneration: (generation: number) => generation === 7,
            getSessionLifecycleId: () => null,
          },
        },
      ],
    });

    recovery = TestBed.inject(AuthRecoveryService);
    restriction = TestBed.inject(BrowserRevocationRestriction);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('does not restrict a fresh application instance', () => {
    expect(recovery.required()).toBe(false);
    expect(recovery.hasRecoveryCredential()).toBe(false);
  });

  it.each(['LOGOUT', 'RECONCILIATION'] as const)(
    'publishes unresolved %s ownership through the shared restriction',
    (kind) => {
      const retained = restriction.claim(owner(kind));

      expect(retained).not.toBeNull();
      expect(recovery.required()).toBe(true);
      expect(recovery.hasRecoveryCredential()).toBe(false);

      restriction.releaseFinalized(retained!);

      expect(recovery.required()).toBe(false);
    },
  );

  it('does not create a legacy recovery credential or target', () => {
    restriction.claim(owner('LOGOUT'));

    expect(recovery.required()).toBe(true);
    expect(recovery.hasRecoveryCredential()).toBe(false);
    expect(recovery.coordinatedRecoveryTarget()).toBeNull();
  });

  it('rejects a copied ownership receipt', () => {
    const retained = restriction.claim(owner('LOGOUT'));

    expect(retained).not.toBeNull();

    restriction.releaseFinalized({ ...retained! });

    expect(recovery.required()).toBe(true);

    restriction.releaseFinalized(retained!);

    expect(recovery.required()).toBe(false);
  });

  it('preserves a pre-existing independent legacy restriction', () => {
    recovery.requireRecovery();

    const retained = restriction.claim(owner('LOGOUT'));

    expect(retained).not.toBeNull();

    restriction.releaseFinalized(retained!);

    expect(recovery.required()).toBe(true);
    expect(restriction.required()).toBe(false);
  });

  it('preserves a legacy restriction acquired during logout recovery', () => {
    const retained = restriction.claim(owner('LOGOUT'));

    recovery.requireRecovery('aaa.bbb.ccc');

    expect(recovery.hasRecoveryCredential()).toBe(true);

    restriction.releaseFinalized(retained!);

    expect(recovery.required()).toBe(true);
    expect(recovery.hasRecoveryCredential()).toBe(true);
  });

  it('does not report successful legacy recovery for a logout owner', async () => {
    restriction.claim(owner('LOGOUT'));

    expect(await recovery.retryRecovery()).toBe('UNCONFIRMED');

    expect(recovery.required()).toBe(true);
    expect(recoverSession).not.toHaveBeenCalled();
    expect(runExclusiveSessionOperation).not.toHaveBeenCalled();
  });

  it('blocks acknowledged email restoration recovery for a revocation owner', async () => {
    restriction.claim(owner('RECONCILIATION'));

    expect(await recovery.retryCoordinatedEmailRecovery()).toBe('UNCONFIRMED');

    expect(recovery.required()).toBe(true);
    expect(await recovery.inspectCoordinatedEmailRecovery()).toEqual({
      kind: 'KEEP_RESTRICTED',
    });

    expect(recovery.authorizesCoordinatedRestoration(requestId, '12', 7)).toBe(false);
  });

  it('retains both owners when a legacy credential exists', async () => {
    recovery.requireRecovery('aaa.bbb.ccc');

    const retained = restriction.claim(owner('RECONCILIATION'));

    expect(await recovery.retryRecovery()).toBe('UNCONFIRMED');
    expect(recoverSession).not.toHaveBeenCalled();
    expect(recovery.hasRecoveryCredential()).toBe(true);
    expect(recovery.required()).toBe(true);

    restriction.releaseFinalized(retained!);

    expect(recovery.required()).toBe(true);
    expect(recovery.hasRecoveryCredential()).toBe(true);
  });

  it('rechecks revocation restriction after acquiring the legacy lock', async () => {
    recovery.requireRecovery('aaa.bbb.ccc');

    runExclusiveSessionOperation.mockImplementationOnce(async (action: () => Promise<unknown>) => {
      restriction.claim(owner('LOGOUT'));

      return {
        kind: 'COMPLETED',
        value: await action(),
      };
    });

    expect(await recovery.retryRecovery()).toBe('STATE_CHANGED');
    expect(recoverSession).not.toHaveBeenCalled();
    expect(recovery.hasRecoveryCredential()).toBe(true);
    expect(recovery.required()).toBe(true);
  });

  it('preserves recovery evidence when revocation becomes restricted during HTTP', async () => {
    recovery.requireRecovery('aaa.bbb.ccc');

    recoverSession.mockReturnValueOnce(
      defer(() => {
        restriction.claim(owner('LOGOUT'));
        return of(undefined);
      }),
    );

    expect(await recovery.retryRecovery()).toBe('STATE_CHANGED');
    expect(recoverSession).toHaveBeenCalledTimes(1);
    expect(recovery.hasRecoveryCredential()).toBe(true);
    expect(recovery.required()).toBe(true);
  });

  it('preserves ordinary legacy recovery when no revocation owner exists', async () => {
    recovery.requireRecovery('aaa.bbb.ccc');

    expect(await recovery.retryRecovery()).toBe('RECOVERED');
    expect(recovery.required()).toBe(false);
    expect(recovery.hasRecoveryCredential()).toBe(false);
    expect(recoverSession).toHaveBeenCalledTimes(1);
  });

  it('preserves NOT_REQUIRED when neither recovery owner exists', async () => {
    expect(await recovery.retryRecovery()).toBe('NOT_REQUIRED');

    expect(await recovery.retryCoordinatedEmailRecovery()).toBe('NOT_REQUIRED');

    expect(recoverSession).not.toHaveBeenCalled();
  });
});
