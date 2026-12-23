import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { PRODUCTION_COORDINATED_AUTH } from '../config/production-coordinated-auth.config';

import { BrowserAuthCoordinationService } from '../coordination/browser-auth-coordination.service';

import { AuthStateService } from '../state/auth-state.service';

import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';
import { AuthRecoveryService } from './auth-recovery.service';

import { GoogleAuthWorkflowService } from './google-auth-workflow.service';

import { ProductionAuthContextService } from './production-auth-context.service';

import { SessionValidationRestrictionService } from './session-validation-restriction.service';

describe('production coordinated Google routing', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  function fixture() {
    let generation = 0;
    let status = 'ANONYMOUS';
    let lifecycleId: number | null = null;

    const expiresAt = new Date(Date.now() + 60_000).toISOString();

    const challenge = Object.freeze({
      kind: 'CHALLENGE_AVAILABLE',
      contextSlot: 'context-slot',
      contextRevision: '2',
      challengeSlot: 'challenge-slot',
      nonce: 'fixture-nonce',
      expiresAt,
    });

    const enrollment = Object.freeze({
      kind: 'ENROLLMENT_AVAILABLE',
      operationId: 'enrollment-operation',
      contextSlot: 'context-slot',
      contextRevision: '3',
      enrollmentSlot: 'enrollment-slot',
      enrollmentExpiresAt: expiresAt,
      token: 'fixture-enrollment-token',
      fullName: 'Test User',
    });

    const coordination = {
      issueGoogleChallenge: vi.fn(async (): Promise<unknown> => ({
        kind: 'COMPLETED',
        value: challenge,
      })),

      executeGoogleLogin: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
        kind: 'COMPLETED',
        value: enrollment,
      })),

      executeGoogleEnrollment: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
        kind: 'UNCONFIRMED',
      })),
    };

    const state = {
      status: vi.fn(() => status),

      isCurrentGeneration: vi.fn((g: number) => generation === g),

      getGeneration: vi.fn(() => generation),

      getSessionLifecycleId: vi.fn(() => lifecycleId),

      getServerSessionId: vi.fn(() => 'session-id'),

      account: vi.fn(() => ({
        id: 'user-id',
        username: 'testuser',
        fullName: 'Test User',
      })),

      beginAuthentication: vi.fn(() => ++generation),

      finishAsAnonymous: vi.fn(),

      establishSession: vi.fn(),
    };

    const api = {
      googleChallenge: vi.fn(),
      googleLogin: vi.fn(),
      googleEnrollment: vi.fn(),
      logout: vi.fn(),
      me: vi.fn(),
    };

    const recovery = {
      required: vi.fn(() => false),
    };

    const context = {
      prepare: vi.fn(async () => true),
    };

    const validation = {
      restrict: vi.fn(),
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
          provide: BrowserAuthCoordinationService,
          useValue: coordination,
        },
        {
          provide: SessionValidationRestrictionService,
          useValue: validation,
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
      workflow: TestBed.inject(GoogleAuthWorkflowService),
      coordination,
      api,
      state,
      context,
      recovery,
      validation,
      challenge,
      enrollment,

      adopt() {
        generation++;
        lifecycleId = generation;
        status = 'AUTHENTICATED';
      },
    };
  }

  const credential = 'fixture.payload.signature';

  function finalized() {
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
  }

  it('issues only coordinated challenge evidence', async () => {
    const f = fixture();

    expect(await f.workflow.requestChallenge()).toMatchObject({
      kind: 'CHALLENGE_READY',
      nonce: f.challenge.nonce,
    });

    expect(f.context.prepare).toHaveBeenCalledWith(0);

    expect(f.api.googleChallenge).not.toHaveBeenCalled();
  });

  it('does not issue a challenge without context preparation', async () => {
    const f = fixture();

    f.context.prepare.mockResolvedValue(false);

    expect(await f.workflow.requestChallenge()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.coordination.issueGoogleChallenge).not.toHaveBeenCalled();
  });

  it('passes exact challenge evidence to coordinated login', async () => {
    const f = fixture();

    await f.workflow.requestChallenge();

    expect(await f.workflow.authenticate(credential, f.challenge.nonce)).toMatchObject({
      kind: 'REGISTRATION_REQUIRED',
    });

    expect(f.coordination.executeGoogleLogin).toHaveBeenCalledWith(
      {
        generation: 1,
        lifecycleId: null,
        mode: 'ESTABLISH',
      },
      f.challenge,
      credential,
      expect.any(Function),
    );

    expect(f.api.googleLogin).not.toHaveBeenCalled();
  });

  it('preserves the exact enrollment evidence object', async () => {
    const f = fixture();

    await f.workflow.requestChallenge();

    const result = await f.workflow.authenticate(credential, f.challenge.nonce);

    if (result.kind !== 'REGISTRATION_REQUIRED') {
      throw new Error('Expected enrollment');
    }

    await f.workflow.completeEnrollment('testuser', undefined, result.enrollmentIdentity);

    expect(f.coordination.executeGoogleEnrollment.mock.calls[0][1]).toBe(f.enrollment);

    expect(f.api.googleEnrollment).not.toHaveBeenCalled();

    expect(f.workflow.getPendingEnrollment()).toBeNull();
  });

  it('never replays an unconfirmed enrollment', async () => {
    const f = fixture();

    await f.workflow.requestChallenge();

    await f.workflow.authenticate(credential, f.challenge.nonce);

    expect(await f.workflow.completeEnrollment('testuser')).toEqual({
      kind: 'SESSION_CLEANUP_UNCONFIRMED',
    });

    await f.workflow.completeEnrollment('testuser');

    expect(f.coordination.executeGoogleEnrollment).toHaveBeenCalledTimes(1);

    expect(f.api.logout).not.toHaveBeenCalled();
  });

  it('recognizes an exact adopted Google session', async () => {
    const f = fixture();

    await f.workflow.requestChallenge();

    f.coordination.executeGoogleLogin.mockImplementation(async () => {
      f.adopt();
      return finalized();
    });

    expect(await f.workflow.authenticate(credential, f.challenge.nonce)).toMatchObject({
      kind: 'AUTHENTICATED',
      sessionLifecycleId: 2,
    });

    expect(f.state.establishSession).not.toHaveBeenCalled();
  });

  it('invalidates the execution fence when its route is cancelled', async () => {
    const f = fixture();

    const owner = Symbol('route-owner');

    await f.workflow.requestChallenge(owner);

    f.coordination.executeGoogleLogin.mockImplementation(async (...args: unknown[]) => {
      const current = args[3] as () => boolean;

      expect(current()).toBe(true);

      expect(f.workflow.cancelOwnedAttempt(owner)).toBe(true);

      expect(current()).toBe(false);

      return {
        kind: 'UNCONFIRMED',
      };
    });

    expect(await f.workflow.authenticate(credential, f.challenge.nonce)).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(f.api.logout).not.toHaveBeenCalled();
  });

  it('never invokes legacy login after an uncertain result', async () => {
    const f = fixture();

    await f.workflow.requestChallenge();

    f.coordination.executeGoogleLogin.mockRejectedValue(new Error('Unconfirmed Google login'));

    expect(await f.workflow.authenticate(credential, f.challenge.nonce)).toEqual({
      kind: 'SESSION_CLEANUP_UNCONFIRMED',
    });

    expect(f.api.googleLogin).not.toHaveBeenCalled();
    expect(f.api.logout).not.toHaveBeenCalled();
  });
});
