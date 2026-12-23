import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProductionAuthStartupService } from './production-auth-startup.service';

import { AuthSessionService } from './auth-session.service';

import { AuthStateService } from '../state/auth-state.service';

import { BrowserAuthCoordinationService } from '../coordination/browser-auth-coordination.service';

import { BrowserRevocationRestriction } from '../coordination/browser-revocation-restriction.service';

import {
  CoordinatedAuthStartupService,
  type CoordinatedStartupOutcome,
} from '../coordination/coordinated-auth-startup.service';

describe('production authentication startup', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  function fixture(readiness: CoordinatedStartupOutcome) {
    const published = signal<CoordinatedStartupOutcome | null>(readiness);

    let status = 'UNINITIALIZED';
    let generation = 0;
    let lifecycleId: number | null = null;

    const restriction = {
      required: vi.fn(() => false),
    };

    const startup = {
      initialize: vi.fn(async () => readiness),
      result: published.asReadonly(),
    };

    const coordination = {
      executeRestore: vi.fn(async (_target: unknown): Promise<unknown> => ({
        kind: 'UNAVAILABLE',
      })),

      initializeContext: vi.fn(),
    };

    const state = {
      status: vi.fn(() => status),

      getGeneration: vi.fn(() => generation),

      getSessionLifecycleId: vi.fn(() => lifecycleId),

      isCurrentGeneration: vi.fn((expected: number) => expected === generation),

      beginRestoration: vi.fn(() => {
        generation++;
        status = 'RESTORING';
        return generation;
      }),

      finishAsAnonymous: vi.fn((expected: number) => {
        if (generation !== expected || status !== 'RESTORING') {
          return false;
        }

        generation++;
        status = 'ANONYMOUS';
        return true;
      }),

      account: vi.fn(() => ({
        id: 'account-id',
      })),

      getServerSessionId: vi.fn(() => 'session-id'),
    };

    const session = {
      restoreSession: vi.fn(),
      refreshSession: vi.fn(),

      runExclusiveSessionOperation: vi.fn(async (operation: () => Promise<unknown>) => ({
        kind: 'COMPLETED',
        value: await operation(),
      })),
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
          provide: BrowserRevocationRestriction,
          useValue: restriction,
        },
        {
          provide: AuthStateService,
          useValue: state,
        },
        {
          provide: AuthSessionService,
          useValue: session,
        },
      ],
    });

    return {
      production: TestBed.inject(ProductionAuthStartupService),
      restriction,
      startup,
      coordination,
      state,
      session,
      published,

      adopt() {
        generation++;
        lifecycleId = generation;
        status = 'AUTHENTICATED';
      },
    };
  }

  for (const readiness of [
    'CONTEXT_REQUIRED',
    'CONTEXT_CONFIRMATION_REQUIRED',
    'CONTEXT_AVAILABLE',
  ] as const) {
    it(`keeps ${readiness} locally unauthenticated`, async () => {
      const f = fixture(readiness);

      expect(await f.production.initialize()).toEqual({
        kind: 'ANONYMOUS',
      });

      expect(f.coordination.executeRestore).not.toHaveBeenCalled();

      expect(f.coordination.initializeContext).not.toHaveBeenCalled();

      expect(f.session.restoreSession).not.toHaveBeenCalled();

      expect(f.state.finishAsAnonymous).toHaveBeenCalledWith(1);
    });
  }

  for (const readiness of [
    'PREPARATION_RECOVERY_REQUIRED',
    'OPERATION_RECOVERY_REQUIRED',
    'LOGOUT_PREPARATION_RECOVERY_REQUIRED',
    'LOGOUT_OPERATION_RECOVERY_REQUIRED',
    'RECOVERY_REQUIRED',
    'UNAVAILABLE',
    'BUSY',
    'UNCONFIRMED',
    'SUPERSEDED',
  ] as const) {
    it(`fails closed for ${readiness}`, async () => {
      const f = fixture(readiness);

      expect(await f.production.initialize()).toEqual({
        kind: 'UNAVAILABLE',
      });

      expect(f.coordination.executeRestore).not.toHaveBeenCalled();

      expect(f.session.restoreSession).not.toHaveBeenCalled();

      expect(f.coordination.initializeContext).not.toHaveBeenCalled();
    });
  }

  it('starts coordinated inspection synchronously', async () => {
    const f = fixture('CONTEXT_AVAILABLE');

    const operation = f.production.initialize();

    expect(f.startup.initialize).toHaveBeenCalledTimes(1);

    expect(f.production.status()).toBe('RUNNING');

    await operation;

    expect(f.production.status()).toBe('COMPLETED');
  });

  it('preserves one-shot startup execution', async () => {
    const f = fixture('RESTORATION_REQUIRED');

    const first = f.production.initialize();
    const second = f.production.initialize();

    expect(first).toBe(second);

    await first;

    expect(f.coordination.executeRestore).toHaveBeenCalledTimes(1);

    expect(f.session.restoreSession).not.toHaveBeenCalled();
  });

  it('blocks restoration while revocation restricted', async () => {
    const f = fixture('RESTORATION_REQUIRED');

    f.restriction.required.mockReturnValue(true);

    expect(await f.production.initialize()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.coordination.executeRestore).not.toHaveBeenCalled();
  });

  it('rejects invalidated readiness', async () => {
    const f = fixture('RESTORATION_REQUIRED');

    const operation = f.production.initialize();

    f.published.set('SUPERSEDED');

    expect(await operation).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.coordination.executeRestore).not.toHaveBeenCalled();
  });

  it('routes restoration with exact application generation', async () => {
    const f = fixture('RESTORATION_REQUIRED');

    await f.production.initialize();

    expect(f.coordination.executeRestore).toHaveBeenCalledWith({
      generation: 1,
      lifecycleId: null,
      mode: 'ESTABLISH',
    });

    expect(f.session.restoreSession).not.toHaveBeenCalled();
  });

  it('reports authentication only after coordinated adoption', async () => {
    const f = fixture('RESTORATION_REQUIRED');

    f.coordination.executeRestore.mockImplementation(async () => {
      f.adopt();

      return {
        kind: 'COMPLETED',
        value: {
          kind: 'SESSION_FINALIZED',
          session: {
            userId: 'account-id',
            sessionId: 'session-id',
          },
        },
      };
    });

    expect(await f.production.initialize()).toEqual({
      kind: 'AUTHENTICATED',
    });

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not treat an unadopted result as authentication', async () => {
    const f = fixture('RESTORATION_REQUIRED');

    f.coordination.executeRestore.mockResolvedValue({
      kind: 'COMPLETED',
      value: {
        kind: 'SESSION_FINALIZED',
        session: {
          userId: 'account-id',
          sessionId: 'session-id',
        },
      },
    });

    expect(await f.production.initialize()).toEqual({
      kind: 'UNAVAILABLE',
    });
  });

  it('preserves a newer session after uncertain restoration', async () => {
    const f = fixture('RESTORATION_REQUIRED');

    f.coordination.executeRestore.mockImplementation(async () => {
      f.adopt();

      return {
        kind: 'UNCONFIRMED',
      };
    });

    expect(await f.production.initialize()).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not retry after restoration rejects', async () => {
    const f = fixture('RESTORATION_REQUIRED');

    f.coordination.executeRestore.mockRejectedValue(new Error('Unconfirmed restoration'));

    expect(await f.production.initialize()).toEqual({
      kind: 'UNAVAILABLE',
    });

    await f.production.initialize();

    expect(f.coordination.executeRestore).toHaveBeenCalledTimes(1);

    expect(f.session.restoreSession).not.toHaveBeenCalled();
  });
});
