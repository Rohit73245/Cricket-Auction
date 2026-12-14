import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  of,
  Subject,
  throwError,
} from 'rxjs';

import type {
  AccessCredentialsResponse,
  OwnAccountResponse,
} from '../models/auth.models';

import { AuthStateService } from '../state/auth-state.service';
import { AuthApiService } from './auth-api.service';

import {
  ResetPasswordLifecycle,
} from './reset-password-lifecycle';

import { AuthSessionService } from './auth-session.service';

import {
  ResetPasswordWorkflowService,
} from './reset-password-workflow.service';

import {
  SessionValidationRestrictionService,
} from './session-validation-restriction.service';

import {
  SessionReconciliationService,
} from './session-reconciliation.service';

const NOW = Date.parse('2026-12-14T02:00:00.000Z');

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const OTHER_USER_ID =
  '22222222-2222-4222-8222-222222222222';

const TOKEN = 'A'.repeat(43);

const PASSWORD = 'NewPassword123!';

const ACCOUNT: OwnAccountResponse = {
  id: USER_ID,
  fullName: 'Fixture User',
  username: 'fixture_user',
  email: 'fixture@example.invalid',
  emailVerified: true,
  createdAt: '2026-12-11T12:00:00.000Z',
  updatedAt: '2026-12-11T12:00:00.000Z',
};

const CREDENTIALS: AccessCredentialsResponse = {
  userId: USER_ID,
  accessToken: 'fixture.header.signature',
  tokenType: 'Bearer',
  expiresIn: 900,
};

describe('Password reset real-service integration', () => {
  let workflow: ResetPasswordWorkflowService;
  let state: AuthStateService;
  let session: AuthSessionService;
  let restriction: SessionValidationRestrictionService;
  let reconciliation: SessionReconciliationService;

  const api = {
    resetPassword: vi.fn(),
    me: vi.fn(),
    refresh: vi.fn(),
    refreshBound: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
    recoverSession: vi.fn(),
  };

  function authenticate(
    account = ACCOUNT,
    credentials = CREDENTIALS,
  ): void {
    const generation = state.beginAuthentication();

    expect(
      state.establishSession(
        generation,
        credentials,
        account,
        NOW,
      ),
    ).toBe(true);
  }

  function reset() {
    return workflow.reset(TOKEN, PASSWORD, PASSWORD);
  }

  function reject(status: number) {
    return throwError(
      () => new HttpErrorResponse({ status }),
    );
  }

  function isRestricted(): boolean {
    return restriction.isRestricted(
      state.getSessionLifecycleId(),
    );
  }

  beforeEach(() => {
    vi.resetAllMocks();

    vi.spyOn(Date, 'now').mockReturnValue(NOW);

    api.resetPassword.mockReturnValue(of({ reset: true }));
    api.me.mockReturnValue(of(ACCOUNT));

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthApiService,
          useValue: api,
        },
      ],
    });

    workflow = TestBed.inject(ResetPasswordWorkflowService);
    state = TestBed.inject(AuthStateService);
    session = TestBed.inject(AuthSessionService);

    restriction = TestBed.inject(
      SessionValidationRestrictionService,
    );

    reconciliation = TestBed.inject(
      SessionReconciliationService,
    );
  });

  afterEach(() => {
    expect(api.refresh).not.toHaveBeenCalled();
    expect(api.refreshBound).not.toHaveBeenCalled();
    expect(api.login).not.toHaveBeenCalled();
    expect(api.logout).not.toHaveBeenCalled();
    expect(api.recoverSession).not.toHaveBeenCalled();

    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('does not validate when no local session exists', async () => {
    expect(await reset()).toEqual({ kind: 'RESET' });

    expect(api.me).not.toHaveBeenCalled();
    expect(isRestricted()).toBe(false);
  });

  it('preserves a successfully validated session', async () => {
    authenticate();

    const lifecycle = state.getSessionLifecycleId();
    const generation = state.getGeneration();

    expect(await reset()).toEqual({ kind: 'RESET' });

    expect(api.me).toHaveBeenCalledExactlyOnceWith(
      CREDENTIALS.accessToken,
    );

    expect(state.getSessionLifecycleId()).toBe(lifecycle);
    expect(state.getGeneration()).toBe(generation);
    expect(state.account()?.id).toBe(USER_ID);
    expect(isRestricted()).toBe(false);

    expect(await session.getValidAccessToken())
      .toBe(CREDENTIALS.accessToken);
  });

  it('restricts a session rejected after password reset', async () => {
    authenticate();

    api.me.mockReturnValue(reject(401));

    expect(await reset()).toEqual({ kind: 'RESET' });

    expect(isRestricted()).toBe(true);

    expect(state.account()?.id).toBe(USER_ID);

    expect(await session.getValidAccessToken()).toBeNull();

    expect(await session.refreshSession())
      .toEqual({ kind: 'UNAVAILABLE' });

    expect(await session.restoreSession())
      .toEqual({ kind: 'UNAVAILABLE' });
  });

  it.each([0, 429, 500, 503])(
    'retains restriction when validation returns HTTP %s',
    async status => {
      authenticate();

      api.me.mockReturnValue(reject(status));

      expect(await reset()).toEqual({ kind: 'RESET' });

      expect(isRestricted()).toBe(true);
      expect(await session.getValidAccessToken()).toBeNull();
    },
  );

  it('restricts after an uncertain reset and rejected validation', async () => {
    authenticate();

    api.resetPassword.mockReturnValue(reject(0));
    api.me.mockReturnValue(reject(401));

    expect(await reset()).toEqual({ kind: 'UNCONFIRMED' });

    expect(isRestricted()).toBe(true);
    expect(api.resetPassword).toHaveBeenCalledTimes(1);
    expect(await session.getValidAccessToken()).toBeNull();
  });

  it('retains restriction after an uncertain reset despite valid session response', async () => {
    authenticate();

    api.resetPassword.mockReturnValue(reject(0));

    expect(await reset()).toEqual({ kind: 'UNCONFIRMED' });

    expect(api.me).toHaveBeenCalledTimes(1);
    expect(isRestricted()).toBe(true);

    expect(
      restriction.hasUnresolvedReset(
        state.getSessionLifecycleId(),
      ),
    ).toBe(true);

    expect(await session.getValidAccessToken()).toBeNull();

    expect(await reconciliation.reconcileCurrentSession())
      .toBe('RESTRICTED');

    expect(isRestricted()).toBe(true);
    expect(await session.getValidAccessToken()).toBeNull();
    expect(api.resetPassword).toHaveBeenCalledTimes(1);
  });

  it('preserves existing restriction after a rejected reset link', async () => {
    authenticate();

    const lifecycle = state.getSessionLifecycleId();

    expect(lifecycle).not.toBeNull();

    restriction.restrict(lifecycle!, lifecycle);

    api.resetPassword.mockReturnValue(reject(400));

    expect(await reset()).toEqual({ kind: 'INVALID_LINK' });

    expect(isRestricted()).toBe(true);
    expect(api.me).not.toHaveBeenCalled();
  });

  it('restricts expired access credentials without refreshing', async () => {
    authenticate();

    vi.mocked(Date.now).mockReturnValue(
      NOW + 901_000,
    );

    expect(await reset()).toEqual({ kind: 'RESET' });

    expect(api.me).not.toHaveBeenCalled();
    expect(isRestricted()).toBe(true);
    expect(await session.getValidAccessToken()).toBeNull();
  });

  it('blocks session access throughout mutation and validation', async () => {
    authenticate();

    const mutation = new Subject<unknown>();
    const validation = new Subject<OwnAccountResponse>();

    api.resetPassword.mockReturnValue(mutation);
    api.me.mockReturnValue(validation);

    const pending = reset();

    expect(session.isExclusiveOperationPending()).toBe(true);
    expect(await session.getValidAccessToken()).toBeNull();

    mutation.next({ reset: true });
    mutation.complete();

    await vi.waitFor(() => {
      expect(api.me).toHaveBeenCalledTimes(1);
    });

    expect(isRestricted()).toBe(true);
    expect(await session.getValidAccessToken()).toBeNull();

    validation.next(ACCOUNT);
    validation.complete();

    expect(await pending).toEqual({ kind: 'RESET' });

    expect(session.isExclusiveOperationPending()).toBe(false);
    expect(isRestricted()).toBe(false);

    expect(await session.getValidAccessToken())
      .toBe(CREDENTIALS.accessToken);
  });

  it('rejects an account mismatch without clearing local state', async () => {
    authenticate();

    api.me.mockReturnValue(of({
      ...ACCOUNT,
      id: OTHER_USER_ID,
    }));

    expect(await reset()).toEqual({ kind: 'RESET' });

    expect(isRestricted()).toBe(true);
    expect(state.account()?.id).toBe(USER_ID);
  });

  it('does not restrict a newer independently established lifecycle', async () => {
    authenticate();

    const validation = new Subject<OwnAccountResponse>();

    api.me.mockReturnValue(validation);

    const pending = reset();

    await vi.waitFor(() => {
      expect(api.me).toHaveBeenCalledTimes(1);
    });

    const oldLifecycle = state.getSessionLifecycleId();

    authenticate(
      {
        ...ACCOUNT,
        id: OTHER_USER_ID,
      },
      {
        ...CREDENTIALS,
        userId: OTHER_USER_ID,
        accessToken: 'newer.header.signature',
      },
    );

    expect(state.getSessionLifecycleId())
      .not.toBe(oldLifecycle);

    validation.error(new HttpErrorResponse({ status: 401 }));

    expect(await pending).toEqual({ kind: 'RESET' });

    expect(state.account()?.id).toBe(OTHER_USER_ID);
    expect(isRestricted()).toBe(false);

    expect(await session.getValidAccessToken())
      .toBe('newer.header.signature');
  });

  it('allows successful explicit revalidation of a restricted session', async () => {
    authenticate();

    api.me.mockReturnValue(reject(503));

    expect(await reset()).toEqual({ kind: 'RESET' });
    expect(isRestricted()).toBe(true);

    api.me.mockReturnValue(of(ACCOUNT));

    expect(await reconciliation.reconcileCurrentSession())
      .toBe('PRESERVED');

    expect(isRestricted()).toBe(false);

    expect(await session.getValidAccessToken())
      .toBe(CREDENTIALS.accessToken);
  });

  it.each([0, 401, 403, 409, 500, 502, 503, 504])(
    'retains unresolved restriction for uncertain HTTP %s',
    async status => {
      authenticate();

      api.resetPassword.mockReturnValue(reject(status));

      await reset();

      expect(
        restriction.hasUnresolvedReset(
          state.getSessionLifecycleId(),
        ),
      ).toBe(true);

      expect(await session.getValidAccessToken()).toBeNull();

      expect(await reconciliation.reconcileCurrentSession())
        .toBe('RESTRICTED');

      expect(api.resetPassword).toHaveBeenCalledTimes(1);
    },
  );

  it('retains restriction after malformed reset success', async () => {
    authenticate();

    api.resetPassword.mockReturnValue(of({ reset: false }));

    expect(await reset()).toEqual({ kind: 'INVALID_RESPONSE' });

    expect(isRestricted()).toBe(true);

    expect(await reconciliation.reconcileCurrentSession())
      .toBe('RESTRICTED');
  });

  it('establishes restriction if reconciliation throws before validation', async () => {
    authenticate();

    vi.spyOn(reconciliation, 'reconcileCurrentSession')
      .mockRejectedValue(new Error('Unexpected failure'));

    expect(await reset()).toEqual({ kind: 'UNCONFIRMED' });

    expect(session.isExclusiveOperationPending()).toBe(false);
    expect(isRestricted()).toBe(true);

    expect(
      restriction.hasUnresolvedReset(
        state.getSessionLifecycleId(),
      ),
    ).toBe(true);

    expect(await session.getValidAccessToken()).toBeNull();
    expect(api.resetPassword).toHaveBeenCalledTimes(1);
  });

  it('does not downgrade an unresolved restriction after a later confirmed reset', async () => {
    authenticate();

    api.resetPassword.mockReturnValue(reject(0));

    await reset();

    api.resetPassword.mockReturnValue(of({ reset: true }));

    expect(
      await workflow.reset(
        'B'.repeat(42) + 'A',
        PASSWORD,
        PASSWORD,
      ),
    ).toEqual({ kind: 'RESET' });

    expect(isRestricted()).toBe(true);
    expect(await session.getValidAccessToken()).toBeNull();
  });

  it('does not restrict an anonymous application after uncertain reset', async () => {
    api.resetPassword.mockReturnValue(reject(0));

    expect(await reset()).toEqual({ kind: 'UNCONFIRMED' });

    expect(isRestricted()).toBe(false);
    expect(api.me).not.toHaveBeenCalled();
  });

  it('preserves newer lifecycle established during uncertain mutation', async () => {
    authenticate();

    const mutation = new Subject<unknown>();

    api.resetPassword.mockReturnValue(mutation);

    const pending = reset();

    authenticate(
      {
        ...ACCOUNT,
        id: OTHER_USER_ID,
      },
      {
        ...CREDENTIALS,
        userId: OTHER_USER_ID,
        accessToken: 'newer.header.signature',
      },
    );

    mutation.error(new HttpErrorResponse({ status: 0 }));

    expect(await pending).toEqual({ kind: 'UNCONFIRMED' });

    expect(state.account()?.id).toBe(OTHER_USER_ID);
    expect(isRestricted()).toBe(false);
    expect(api.me).not.toHaveBeenCalled();

    expect(await session.getValidAccessToken())
      .toBe('newer.header.signature');
  });

  it('preserves newer lifecycle when obsolete reconciliation throws', async () => {
    authenticate();

    let rejectValidation!: (error: Error) => void;

    const validation = new Promise<never>((_, reject) => {
      rejectValidation = reject;
    });

    const reconcile = vi.spyOn(
      reconciliation,
      'reconcileCurrentSession',
    ).mockReturnValue(validation);

    const pending = reset();

    await vi.waitFor(() => {
      expect(reconcile).toHaveBeenCalledTimes(1);
    });

    authenticate(
      {
        ...ACCOUNT,
        id: OTHER_USER_ID,
      },
      {
        ...CREDENTIALS,
        userId: OTHER_USER_ID,
        accessToken: 'newer.header.signature',
      },
    );

    rejectValidation(new Error('Obsolete failure'));

    expect(await pending).toEqual({ kind: 'UNCONFIRMED' });

    expect(isRestricted()).toBe(false);
    expect(state.account()?.id).toBe(OTHER_USER_ID);

    expect(await session.getValidAccessToken())
      .toBe('newer.header.signature');
  });

  it('does not release unresolved restriction after definitive rejection', async () => {
    authenticate();

    api.resetPassword.mockReturnValue(reject(0));

    await reset();

    api.resetPassword.mockReturnValue(reject(429));

    expect(
      await workflow.reset(
        'B'.repeat(42) + 'A',
        PASSWORD,
        PASSWORD,
      ),
    ).toEqual({ kind: 'RATE_LIMITED' });

    expect(isRestricted()).toBe(true);
    expect(await session.getValidAccessToken()).toBeNull();
  });


  it('continues confirmed reset reconciliation after page abandonment', async () => {
    authenticate();

    const mutation = new Subject<unknown>();
    const publish = vi.fn();

    api.resetPassword.mockReturnValue(mutation);
    api.me.mockReturnValue(reject(401));

    const lifecycle = new ResetPasswordLifecycle(
      workflow,
      publish,
    );

    lifecycle.initialize(TOKEN);

    const pending = lifecycle.submit(PASSWORD, PASSWORD);

    expect(lifecycle.state).toBe('SUBMITTING');

    lifecycle.destroy();

    const publications = publish.mock.calls.length;

    mutation.next({ reset: true });
    mutation.complete();

    await pending;

    expect(lifecycle.state).toBe('DESTROYED');
    expect(publish).toHaveBeenCalledTimes(publications);

    expect(api.resetPassword).toHaveBeenCalledTimes(1);
    expect(api.me).toHaveBeenCalledTimes(1);

    expect(isRestricted()).toBe(true);
    expect(await session.getValidAccessToken()).toBeNull();
    expect(session.isExclusiveOperationPending()).toBe(false);
  });

  it('retains unresolved restriction after abandoned uncertain mutation', async () => {
    authenticate();

    const mutation = new Subject<unknown>();
    const publish = vi.fn();

    api.resetPassword.mockReturnValue(mutation);

    const lifecycle = new ResetPasswordLifecycle(
      workflow,
      publish,
    );

    lifecycle.initialize(TOKEN);

    const pending = lifecycle.submit(PASSWORD, PASSWORD);

    lifecycle.destroy();

    const publications = publish.mock.calls.length;

    mutation.error(new HttpErrorResponse({ status: 0 }));

    await pending;

    expect(lifecycle.state).toBe('DESTROYED');
    expect(publish).toHaveBeenCalledTimes(publications);

    expect(
      restriction.hasUnresolvedReset(
        state.getSessionLifecycleId(),
      ),
    ).toBe(true);

    expect(await session.getValidAccessToken()).toBeNull();

    expect(await reconciliation.reconcileCurrentSession())
      .toBe('RESTRICTED');

    expect(api.resetPassword).toHaveBeenCalledTimes(1);
  });

  it('continues pending validation after page destruction', async () => {
    authenticate();

    const validation = new Subject<OwnAccountResponse>();
    const publish = vi.fn();

    api.me.mockReturnValue(validation);

    const lifecycle = new ResetPasswordLifecycle(
      workflow,
      publish,
    );

    lifecycle.initialize(TOKEN);

    const pending = lifecycle.submit(PASSWORD, PASSWORD);

    await vi.waitFor(() => {
      expect(api.me).toHaveBeenCalledTimes(1);
    });

    lifecycle.destroy();

    const publications = publish.mock.calls.length;

    expect(session.isExclusiveOperationPending()).toBe(true);
    expect(await session.getValidAccessToken()).toBeNull();

    validation.next(ACCOUNT);
    validation.complete();

    await pending;

    expect(lifecycle.state).toBe('DESTROYED');
    expect(publish).toHaveBeenCalledTimes(publications);

    expect(session.isExclusiveOperationPending()).toBe(false);
    expect(isRestricted()).toBe(false);

    expect(await session.getValidAccessToken())
      .toBe(CREDENTIALS.accessToken);
  });

  it('does not dispatch or retry after abandonment before submission', async () => {
    authenticate();

    const lifecycle = new ResetPasswordLifecycle(
      workflow,
      vi.fn(),
    );

    lifecycle.initialize(TOKEN);
    lifecycle.destroy();

    await lifecycle.submit(PASSWORD, PASSWORD);
    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(lifecycle.state).toBe('DESTROYED');
    expect(api.resetPassword).not.toHaveBeenCalled();
    expect(api.me).not.toHaveBeenCalled();
    expect(isRestricted()).toBe(false);
  });

});
