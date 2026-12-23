import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProductionAuthContextService } from './production-auth-context.service';

import { AuthRecoveryService } from './auth-recovery.service';

import { AuthStateService } from '../state/auth-state.service';

import { BrowserAuthCoordinationService } from '../coordination/browser-auth-coordination.service';

import { CoordinatedAuthStartupService } from '../coordination/coordinated-auth-startup.service';

describe('explicit production context preparation', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  function fixture(readiness = 'CONTEXT_AVAILABLE') {
    const startup = {
      reinspect: vi.fn(async () => readiness),
      result: vi.fn(() => readiness),
    };

    const metadata = {
      context: { revision: '1' },
      refresh: null,
      operation: null,
      preparation: null,
    };

    const coordination = {
      initializeContext: vi.fn(async (): Promise<unknown> => ({
        kind: 'COMPLETED',
        value: {
          kind: 'CONTEXT_AVAILABLE',
          metadata,
        },
      })),
    };

    const state = {
      isCurrentGeneration: vi.fn(() => true),
      status: vi.fn(() => 'ANONYMOUS'),
      getSessionLifecycleId: vi.fn(() => null),
    };

    const recovery = {
      required: vi.fn(() => false),
    };

    TestBed.configureTestingModule({
      providers: [
        {
          provide: CoordinatedAuthStartupService,
          useValue: startup,
        },
        {
          provide: BrowserAuthCoordinationService,
          useValue: coordination,
        },
        {
          provide: AuthStateService,
          useValue: state,
        },
        {
          provide: AuthRecoveryService,
          useValue: recovery,
        },
      ],
    });

    return {
      context: TestBed.inject(ProductionAuthContextService),
      startup,
      coordination,
      state,
      recovery,
      metadata,
    };
  }

  for (const readiness of [
    'CONTEXT_REQUIRED',
    'CONTEXT_CONFIRMATION_REQUIRED',
    'CONTEXT_AVAILABLE',
  ]) {
    it(`prepares ${readiness} explicitly`, async () => {
      const f = fixture(readiness);

      expect(await f.context.prepare(1)).toBe(true);

      expect(f.coordination.initializeContext).toHaveBeenCalledTimes(1);
    });
  }

  for (const readiness of [
    'RESTORATION_REQUIRED',
    'PREPARATION_RECOVERY_REQUIRED',
    'OPERATION_RECOVERY_REQUIRED',
    'LOGOUT_PREPARATION_RECOVERY_REQUIRED',
    'LOGOUT_OPERATION_RECOVERY_REQUIRED',
    'RECOVERY_REQUIRED',
    'UNAVAILABLE',
    'UNCONFIRMED',
    'BUSY',
    'SUPERSEDED',
  ]) {
    it(`rejects context preparation for ${readiness}`, async () => {
      const f = fixture(readiness);

      expect(await f.context.prepare(1)).toBe(false);

      expect(f.coordination.initializeContext).not.toHaveBeenCalled();
    });
  }

  it('rejects stale post-inspection readiness', async () => {
    const f = fixture();

    f.startup.result.mockReturnValue('SUPERSEDED');

    expect(await f.context.prepare(1)).toBe(false);

    expect(f.coordination.initializeContext).not.toHaveBeenCalled();
  });

  it('rejects context containing an existing session', async () => {
    const f = fixture();

    f.coordination.initializeContext.mockResolvedValue({
      kind: 'COMPLETED',
      value: {
        kind: 'CONTEXT_AVAILABLE',
        metadata: {
          ...f.metadata,
          refresh: {},
        },
      },
    });

    expect(await f.context.prepare(1)).toBe(false);
  });

  it('rejects unresolved operation metadata', async () => {
    const f = fixture();

    f.coordination.initializeContext.mockResolvedValue({
      kind: 'COMPLETED',
      value: {
        kind: 'CONTEXT_AVAILABLE',
        metadata: {
          ...f.metadata,
          operation: {},
        },
      },
    });

    expect(await f.context.prepare(1)).toBe(false);
  });

  it('cannot bypass an existing recovery restriction', async () => {
    const f = fixture();

    f.recovery.required.mockReturnValue(true);

    expect(await f.context.prepare(1)).toBe(false);

    expect(f.startup.reinspect).not.toHaveBeenCalled();
  });

  it('rejects a newer application generation', async () => {
    const f = fixture();

    f.coordination.initializeContext.mockImplementation(async () => {
      f.state.isCurrentGeneration.mockReturnValue(false);

      return {
        kind: 'COMPLETED',
        value: {
          kind: 'CONTEXT_AVAILABLE',
          metadata: f.metadata,
        },
      };
    });

    expect(await f.context.prepare(1)).toBe(false);
  });
});
