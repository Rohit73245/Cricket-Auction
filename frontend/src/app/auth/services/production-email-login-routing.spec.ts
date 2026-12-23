import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { PRODUCTION_COORDINATED_AUTH } from '../config/production-coordinated-auth.config';

import { AuthStateService } from '../state/auth-state.service';

import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';
import { AuthRecoveryService } from './auth-recovery.service';
import { AuthWorkflowService } from './auth-workflow.service';

import { ProductionAuthContextService } from './production-auth-context.service';

import { CoordinatedEmailLoginOrchestrationService } from './coordinated-email-login-orchestration.service';

describe('production coordinated email login routing', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  const request = {
    identifier: 'test@example.invalid',
    password: 'fixture-only-password',
  };

  function fixture() {
    let generation = 0;
    let status = 'ANONYMOUS';
    let lifecycleId: number | null = null;

    const api = {
      login: vi.fn(),
      logout: vi.fn(),
      me: vi.fn(),
    };

    const state = {
      status: vi.fn(() => status),

      getGeneration: vi.fn(() => generation),

      isCurrentGeneration: vi.fn((g: number) => generation === g),

      getSessionLifecycleId: vi.fn(() => lifecycleId),

      getServerSessionId: vi.fn(() => 'session-id'),

      account: vi.fn(() => ({
        id: 'account-id',
      })),

      beginAuthentication: vi.fn(() => {
        generation++;
        return generation;
      }),

      establishSession: vi.fn(),

      finishAsAnonymous: vi.fn(),
    };

    const recovery = {
      required: vi.fn(() => false),
      requireRecovery: vi.fn(),
    };

    const context = {
      prepare: vi.fn(async () => true),
    };

    const orchestration = {
      execute: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
        kind: 'EXECUTION_RESULT',
        result: {
          kind: 'UNAVAILABLE',
        },
      })),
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
          provide: AuthRecoveryService,
          useValue: recovery,
        },
        {
          provide: ProductionAuthContextService,
          useValue: context,
        },
        {
          provide: CoordinatedEmailLoginOrchestrationService,
          useValue: orchestration,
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

    return {
      workflow: TestBed.inject(AuthWorkflowService),
      state,
      api,
      recovery,
      context,
      orchestration,

      adopt() {
        generation++;
        status = 'AUTHENTICATED';
        lifecycleId = generation;
      },
    };
  }

  it('routes login through context and coordinated orchestration', async () => {
    const f = fixture();

    await f.workflow.login(request);

    expect(f.context.prepare).toHaveBeenCalledWith(1);

    expect(f.orchestration.execute).toHaveBeenCalledWith(1, request.identifier, request.password);

    expect(f.api.login).not.toHaveBeenCalled();
    expect(f.api.logout).not.toHaveBeenCalled();
    expect(f.api.me).not.toHaveBeenCalled();
  });

  it('does not issue login when context preparation fails', async () => {
    const f = fixture();

    f.context.prepare.mockResolvedValue(false);

    expect(await f.workflow.login(request)).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.orchestration.execute).not.toHaveBeenCalled();

    expect(f.api.login).not.toHaveBeenCalled();
  });

  it('returns authentication only for exact adopted session', async () => {
    const f = fixture();

    f.orchestration.execute.mockImplementation(async () => {
      f.adopt();

      return {
        kind: 'EXECUTION_RESULT',
        result: {
          kind: 'COMPLETED',
          value: {
            kind: 'SESSION_FINALIZED',
            session: {
              userId: 'account-id',
              sessionId: 'session-id',
            },
          },
        },
      };
    });

    expect(await f.workflow.login(request)).toMatchObject({
      kind: 'AUTHENTICATED',
      sessionLifecycleId: 2,
    });

    expect(f.state.establishSession).not.toHaveBeenCalled();
  });

  for (const kind of ['RECOVERY_REQUIRED', 'UNCONFIRMED', 'BLOCKED']) {
    it(`preserves ${kind} without legacy compensation`, async () => {
      const f = fixture();

      f.orchestration.execute.mockResolvedValue({
        kind,
      });

      expect(await f.workflow.login(request)).toEqual({
        kind: 'SESSION_CLEANUP_UNCONFIRMED',
      });

      expect(f.api.login).not.toHaveBeenCalled();
      expect(f.api.logout).not.toHaveBeenCalled();

      expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
    });
  }

  it('never falls back when coordinated execution rejects', async () => {
    const f = fixture();

    f.orchestration.execute.mockRejectedValue(new Error('Unconfirmed execution'));

    expect(await f.workflow.login(request)).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.api.login).not.toHaveBeenCalled();
    expect(f.api.logout).not.toHaveBeenCalled();
  });

  it('honors existing recovery restrictions', async () => {
    const f = fixture();

    f.recovery.required.mockReturnValue(true);

    expect(await f.workflow.login(request)).toEqual({
      kind: 'SESSION_CLEANUP_UNCONFIRMED',
    });

    expect(f.context.prepare).not.toHaveBeenCalled();

    expect(f.orchestration.execute).not.toHaveBeenCalled();
  });
});
