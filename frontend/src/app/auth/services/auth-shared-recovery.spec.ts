import { TestBed } from '@angular/core/testing';
import { describe, beforeEach, expect, it, vi } from 'vitest';

import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';
import { AuthWorkflowService } from './auth-workflow.service';
import { GoogleAuthWorkflowService } from './google-auth-workflow.service';
import { AuthRecoveryService } from './auth-recovery.service';
import { AuthStateService } from '../state/auth-state.service';

describe('Shared authentication recovery protection', () => {
  const unexpectedHttp = vi.fn(() => {
    throw new Error('Unexpected authentication HTTP request');
  });

  let recovery: AuthRecoveryService;
  let email: AuthWorkflowService;
  let google: GoogleAuthWorkflowService;
  let status: ReturnType<AuthStateService['status']>;

  const registration = {
    fullName: 'Synthetic Test',
    username: 'synthetic_test',
    email: 'synthetic@example.com',
    password: 'SyntheticPassword123!',
    confirmPassword: 'SyntheticPassword123!',
  };

  const login = {
    identifier: 'synthetic_test',
    password: 'SyntheticPassword123!',
  };

  beforeEach(() => {
    unexpectedHttp.mockClear();
    status = 'ANONYMOUS';

    const api = new Proxy({}, {
      get: (_target, property) => {
        // Angular inspects lifecycle hooks during injector teardown.
        // These property accesses are not authentication HTTP calls.
        if (
          typeof property !== 'string' ||
          property === 'ngOnDestroy' ||
          property === 'then'
        ) {
          return undefined;
        }

        return unexpectedHttp;
      },
    });

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthApiService,
          useValue: api,
        },
        {
          provide: AuthStateService,
          useValue: {
            status: () => status,
          },
        },
        {
          provide: AuthSessionService,
          useValue: {
            runExclusiveSessionOperation:
              async (operation: () => Promise<unknown>) => ({
                kind: 'COMPLETED',
                value: await operation(),
              }),
          },
        },
      ],
    });

    recovery = TestBed.inject(AuthRecoveryService);
    email = TestBed.inject(AuthWorkflowService);
    google = TestBed.inject(GoogleAuthWorkflowService);

    recovery.requireRecovery();
  });

  it('blocks email registration without HTTP', async () => {
    expect(await email.register(registration)).toEqual({
      kind: 'SESSION_CLEANUP_UNCONFIRMED',
    });

    expect(unexpectedHttp).not.toHaveBeenCalled();
  });

  it('blocks email login without HTTP', async () => {
    expect(await email.login(login)).toEqual({
      kind: 'SESSION_CLEANUP_UNCONFIRMED',
    });

    expect(unexpectedHttp).not.toHaveBeenCalled();
  });

  it('blocks Google challenge creation without HTTP', async () => {
    expect(await google.requestChallenge()).toEqual({
      kind: 'SESSION_CLEANUP_UNCONFIRMED',
    });

    expect(unexpectedHttp).not.toHaveBeenCalled();
  });

  it('blocks Google credential authentication without HTTP', async () => {
    expect(
      await google.authenticate('synthetic', 'synthetic'),
    ).toEqual({
      kind: 'SESSION_CLEANUP_UNCONFIRMED',
    });

    expect(unexpectedHttp).not.toHaveBeenCalled();
  });

  it('blocks Google enrollment without HTTP', async () => {
    expect(
      await google.completeEnrollment('synthetic_test'),
    ).toEqual({
      kind: 'SESSION_CLEANUP_UNCONFIRMED',
    });

    expect(unexpectedHttp).not.toHaveBeenCalled();
  });

  it('shares the restriction across both workflows', async () => {
    expect((await email.login(login)).kind)
      .toBe('SESSION_CLEANUP_UNCONFIRMED');

    expect((await google.requestChallenge()).kind)
      .toBe('SESSION_CLEANUP_UNCONFIRMED');

    expect((await email.register(registration)).kind)
      .toBe('SESSION_CLEANUP_UNCONFIRMED');

    expect(recovery.required()).toBe(true);
    expect(unexpectedHttp).not.toHaveBeenCalled();
  });

  it('preserves the authenticated-state restriction', async () => {
    status = 'AUTHENTICATED';

    expect((await email.login(login)).kind)
      .toBe('ALREADY_AUTHENTICATED');

    expect((await google.requestChallenge()).kind)
      .toBe('ALREADY_AUTHENTICATED');

    expect(status).toBe('AUTHENTICATED');
    expect(recovery.required()).toBe(true);
    expect(unexpectedHttp).not.toHaveBeenCalled();
  });

  it('does not bypass startup readiness', async () => {
    status = 'UNINITIALIZED';

    expect((await email.login(login)).kind)
      .toBe('NOT_INITIALIZED');

    expect((await google.requestChallenge()).kind)
      .toBe('NOT_INITIALIZED');

    expect(unexpectedHttp).not.toHaveBeenCalled();
  });

  it('does not bypass active session restoration', async () => {
    status = 'RESTORING';

    expect((await email.login(login)).kind)
      .toBe('BUSY');

    expect((await google.requestChallenge()).kind)
      .toBe('BUSY');

    expect(unexpectedHttp).not.toHaveBeenCalled();
  });

  it('retains recovery after Google attempt cancellation', async () => {
    google.cancel();

    expect(recovery.required()).toBe(true);

    expect((await google.requestChallenge()).kind)
      .toBe('SESSION_CLEANUP_UNCONFIRMED');

    expect(unexpectedHttp).not.toHaveBeenCalled();
  });
});
