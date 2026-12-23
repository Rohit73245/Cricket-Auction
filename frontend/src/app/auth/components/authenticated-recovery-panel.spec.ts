import { ProductionRestrictedSessionRecoveryService } from '../services/production-restricted-session-recovery.service';

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, vi, afterEach } from 'vitest';

import { AuthenticatedRecoveryPanel } from './authenticated-recovery-panel';

import { PRODUCTION_COORDINATED_AUTH } from '../config/production-coordinated-auth.config';

import { AuthStateService } from '../state/auth-state.service';
import { AuthRecoveryService } from '../services/auth-recovery.service';

describe('Application authenticated recovery panel', () => {
  afterEach(() => TestBed.resetTestingModule());

  function setup(enabled = true) {
    const status = signal<'AUTHENTICATED' | 'ANONYMOUS'>('AUTHENTICATED');

    const required = signal(true);
    const retrying = signal(false);

    const validationRequired = signal(false);
    const validationRunning = signal(false);
    const retryValidation = vi.fn(async () => 'UNCONFIRMED');
    const reconcileRevokedSession = vi.fn(async () => 'UNCONFIRMED');

    const retryRecovery = vi.fn(async () => 'UNCONFIRMED');

    TestBed.configureTestingModule({
      imports: [AuthenticatedRecoveryPanel],
      providers: [
        {
          provide: PRODUCTION_COORDINATED_AUTH,
          useValue: enabled,
        },
        {
          provide: AuthStateService,
          useValue: { status },
        },
        {
          provide: ProductionRestrictedSessionRecoveryService,
          useValue: {
            required: validationRequired,
            running: validationRunning,
            retryValidation,
            reconcileRevokedSession,
          },
        },
        {
          provide: AuthRecoveryService,
          useValue: {
            recoveryActionRequired: required,
            retrying,
            retryRecovery,
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(AuthenticatedRecoveryPanel);

    fixture.detectChanges();

    return {
      fixture,
      panel: fixture.componentInstance,
      required,
      status,
      retrying,
      retryRecovery,
      validationRequired,
      validationRunning,
      retryValidation,
      reconcileRevokedSession,
    };
  }

  it('provides recovery to an authenticated restricted user', () => {
    const f = setup();
    expect(f.panel.visible()).toBe(true);
    expect(f.fixture.nativeElement.querySelector('button')).not.toBeNull();
  });

  it('does not initiate recovery on application rendering', () => {
    const f = setup();
    expect(f.retryRecovery).not.toHaveBeenCalled();
  });

  it('does not activate in compatibility mode', async () => {
    const f = setup(false);
    expect(f.panel.visible()).toBe(false);
    await f.panel.retry();
    expect(f.retryRecovery).not.toHaveBeenCalled();
  });

  it('does not duplicate anonymous authentication recovery', async () => {
    const f = setup();
    f.status.set('ANONYMOUS');

    expect(f.panel.visible()).toBe(false);

    await f.panel.retry();

    expect(f.retryRecovery).not.toHaveBeenCalled();
  });

  it('does not offer recovery without an active restriction', async () => {
    const f = setup();
    f.required.set(false);

    expect(f.panel.visible()).toBe(false);

    await f.panel.retry();

    expect(f.retryRecovery).not.toHaveBeenCalled();
  });

  it('requires an explicit recovery action', async () => {
    const f = setup();

    await f.panel.retry();

    expect(f.retryRecovery).toHaveBeenCalledTimes(1);
    expect(f.panel.message()).toContain('unconfirmed');
    expect(f.required()).toBe(true);
  });

  it('does not duplicate an existing recovery action', async () => {
    const f = setup();
    f.retrying.set(true);

    await f.panel.retry();

    expect(f.retryRecovery).not.toHaveBeenCalled();
  });

  it('prevents concurrent explicit recovery calls', async () => {
    const f = setup();

    let finish!: (value: string) => void;

    f.retryRecovery.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );

    const first = f.panel.retry();

    await f.panel.retry();

    expect(f.retryRecovery).toHaveBeenCalledTimes(1);

    finish('UNCONFIRMED');
    await first;

    expect(f.panel.busy()).toBe(false);
  });

  it('preserves a restriction when recovery throws', async () => {
    const f = setup();

    f.retryRecovery.mockRejectedValueOnce(new Error('Unavailable'));

    await f.panel.retry();

    expect(f.panel.visible()).toBe(true);
    expect(f.panel.message()).toContain('could not be confirmed');
    expect(f.panel.busy()).toBe(false);
  });

  it('hides recovery after independent verified release', async () => {
    const f = setup();

    f.retryRecovery.mockImplementationOnce(async () => {
      f.required.set(false);
      return 'RECOVERED';
    });

    await f.panel.retry();

    expect(f.panel.visible()).toBe(false);
    expect(f.panel.message()).toBe('');
  });

  it('offers separate recovery for lifecycle validation restriction', () => {
    const f = setup();

    f.required.set(false);
    f.validationRequired.set(true);

    expect(f.panel.visible()).toBe(true);
    expect(f.panel.validationRequired()).toBe(true);
    expect(f.panel.recoveryRequired()).toBe(false);
  });

  it('read-only validation does not invoke revocation reconciliation', async () => {
    const f = setup();

    f.required.set(false);
    f.validationRequired.set(true);

    await f.panel.retryValidation();

    expect(f.retryValidation).toHaveBeenCalledTimes(1);
    expect(f.reconcileRevokedSession).not.toHaveBeenCalled();
    expect(f.retryRecovery).not.toHaveBeenCalled();
  });

  it('requires explicit action for already-revoked session reconciliation', async () => {
    const f = setup();

    f.required.set(false);
    f.validationRequired.set(true);

    expect(f.reconcileRevokedSession).not.toHaveBeenCalled();

    await f.panel.reconcileRevokedSession();

    expect(f.reconcileRevokedSession).toHaveBeenCalledTimes(1);
    expect(f.retryValidation).not.toHaveBeenCalled();
  });
});
