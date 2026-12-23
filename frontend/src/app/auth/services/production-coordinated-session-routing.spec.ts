import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { PRODUCTION_COORDINATED_AUTH } from '../config/production-coordinated-auth.config';

import { BrowserAuthCoordinationService } from '../coordination/browser-auth-coordination.service';

import { CoordinatedAuthStartupService } from '../coordination/coordinated-auth-startup.service';

import { BrowserRevocationRestriction } from '../coordination/browser-revocation-restriction.service';

import { AuthStateService } from '../state/auth-state.service';

import { SessionValidationRestrictionService } from './session-validation-restriction.service';

import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';

describe('production coordinated session transport', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  function fixture(mode: 'RESTORE' | 'REFRESH' = 'REFRESH') {
    let generation = 1;

    let status = mode === 'RESTORE' ? 'UNINITIALIZED' : 'AUTHENTICATED';

    let lifecycleId: number | null = mode === 'REFRESH' ? 1 : null;

    let userId = 'account-id';
    let serverSessionId = 'session-id';

    const api = {
      refresh: vi.fn(),
      refreshBound: vi.fn(),
      me: vi.fn(),
    };

    const coordination = {
      executeRestore: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
        kind: 'UNAVAILABLE',
      })),

      executeRefresh: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
        kind: 'UNAVAILABLE',
      })),
    };

    const startup = {
      result: vi.fn((): string => 'RESTORATION_REQUIRED'),
    };

    const restriction = {
      required: vi.fn(() => false),
    };

    const validation = {
      isRestricted: vi.fn(() => false),
    };

    const state = {
      status: vi.fn(() => status),

      getGeneration: vi.fn(() => generation),

      isCurrentGeneration: vi.fn((value: number) => generation === value),

      getSessionLifecycleId: vi.fn(() => lifecycleId),

      getServerSessionId: vi.fn(() => serverSessionId),

      getAccessTokenForRefresh: vi.fn((): string | null => 'signed-evidence'),

      getAccessToken: vi.fn(() => null),

      account: vi.fn(() => ({
        id: userId,
      })),

      beginRestoration: vi.fn(() => {
        generation++;
        status = 'RESTORING';
        return generation;
      }),

      finishAsAnonymous: vi.fn(() => {
        generation++;
        status = 'ANONYMOUS';
        lifecycleId = null;
        return true;
      }),

      establishSession: vi.fn(),

      replaceCredentials: vi.fn(),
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
          provide: CoordinatedAuthStartupService,
          useValue: startup,
        },
        {
          provide: BrowserRevocationRestriction,
          useValue: restriction,
        },
        {
          provide: SessionValidationRestrictionService,
          useValue: validation,
        },
      ],
    });

    return {
      session: TestBed.inject(AuthSessionService),
      api,
      state,
      coordination,
      startup,
      restriction,
      validation,

      adopt() {
        generation++;

        if (mode === 'RESTORE') {
          lifecycleId = generation;
        }

        status = 'AUTHENTICATED';
      },

      supersede() {
        generation++;
        lifecycleId = generation;
        status = 'AUTHENTICATED';
        userId = 'newer-account';
        serverSessionId = 'newer-session';
      },
    };
  }

  function finalized() {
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
  }

  it('routes refresh through exact signed session identity', async () => {
    const f = fixture();

    await f.session.refreshSession();

    expect(f.coordination.executeRefresh).toHaveBeenCalledWith(
      {
        generation: 1,
        lifecycleId: 1,
        mode: 'REFRESH',
      },
      'signed-evidence',
      'account-id',
      'session-id',
    );

    expect(f.api.refreshBound).not.toHaveBeenCalled();
    expect(f.api.refresh).not.toHaveBeenCalled();
  });

  it('recognizes exact adopted coordinated refresh', async () => {
    const f = fixture();

    f.coordination.executeRefresh.mockImplementation(async () => {
      f.adopt();
      return finalized();
    });

    expect(await f.session.refreshSession()).toEqual({
      kind: 'AUTHENTICATED',
    });

    expect(f.state.replaceCredentials).not.toHaveBeenCalled();
  });

  it('does not report authentication without adoption', async () => {
    const f = fixture();

    f.coordination.executeRefresh.mockResolvedValue(finalized());

    expect(await f.session.refreshSession()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.api.refreshBound).not.toHaveBeenCalled();
  });

  for (const kind of ['BUSY', 'UNAVAILABLE', 'UNCONFIRMED']) {
    it(`does not retry or fall back after ${kind}`, async () => {
      const f = fixture();

      f.coordination.executeRefresh.mockResolvedValue({
        kind,
      });

      expect(await f.session.refreshSession()).toEqual({
        kind: 'UNAVAILABLE',
      });

      await f.session.refreshSession();

      expect(f.coordination.executeRefresh).toHaveBeenCalledTimes(1);

      expect(f.api.refreshBound).not.toHaveBeenCalled();

      expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
    });
  }

  it('preserves a newer session after unconfirmed refresh', async () => {
    const f = fixture();

    f.coordination.executeRefresh.mockImplementation(async () => {
      f.supersede();
      return { kind: 'UNCONFIRMED' };
    });

    expect(await f.session.refreshSession()).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('rejects refresh without signed evidence', async () => {
    const f = fixture();

    f.state.getAccessTokenForRefresh.mockReturnValue(null);

    expect(await f.session.refreshSession()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.coordination.executeRefresh).not.toHaveBeenCalled();

    expect(f.api.refreshBound).not.toHaveBeenCalled();
  });

  it('blocks coordinated refresh during recovery restriction', async () => {
    const f = fixture();

    f.restriction.required.mockReturnValue(true);

    expect(await f.session.refreshSession()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.coordination.executeRefresh).not.toHaveBeenCalled();
  });

  it('routes restoration only using coordinated readiness', async () => {
    const f = fixture('RESTORE');

    await f.session.restoreSession();

    expect(f.coordination.executeRestore).toHaveBeenCalledWith({
      generation: 2,
      lifecycleId: null,
      mode: 'ESTABLISH',
    });

    expect(f.api.refresh).not.toHaveBeenCalled();
  });

  it('rejects restoration without fresh applicable readiness', async () => {
    const f = fixture('RESTORE');

    f.startup.result.mockReturnValue('SUPERSEDED');

    expect(await f.session.restoreSession()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.coordination.executeRestore).not.toHaveBeenCalled();

    expect(f.api.refresh).not.toHaveBeenCalled();
  });

  it('recognizes exact adopted coordinated restoration', async () => {
    const f = fixture('RESTORE');

    f.coordination.executeRestore.mockImplementation(async () => {
      f.adopt();
      return finalized();
    });

    expect(await f.session.restoreSession()).toEqual({
      kind: 'AUTHENTICATED',
    });

    expect(f.state.establishSession).not.toHaveBeenCalled();

    expect(f.api.refresh).not.toHaveBeenCalled();
  });

  it('never falls back when coordinated restoration rejects', async () => {
    const f = fixture('RESTORE');

    f.coordination.executeRestore.mockRejectedValue(new Error('Unconfirmed mutation'));

    expect(await f.session.restoreSession()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.api.refresh).not.toHaveBeenCalled();
  });
});
