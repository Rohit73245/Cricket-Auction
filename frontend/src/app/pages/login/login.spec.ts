import { AuthRecoveryService } from '../../auth/services/auth-recovery.service';
import { signal } from '@angular/core';
import {
  ComponentFixture,
  TestBed,
} from '@angular/core/testing';

import {
  ActivatedRoute,
  convertToParamMap,
  Router,
} from '@angular/router';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  AuthWorkflowService,
} from '../../auth/services/auth-workflow.service';

import {
  AuthStartupService,
} from '../../auth/services/auth-startup.service';

import {
  AuthStateService,
} from '../../auth/state/auth-state.service';

import {
  AuthNavigationService,
} from '../../auth/navigation/auth-navigation.service';

import {
  loginFailureMessage,
} from '../../auth/validation/login-validation.policy';

import { Login } from './login';
import { GoogleButtonCoordinatorService } from '../../auth/services/google-button-coordinator.service';
import { GoogleAuthWorkflowService } from '../../auth/services/google-auth-workflow.service';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

describe('Login component', () => {
  let fixture: ComponentFixture<Login>;
  let component: Login;

  const startupStatus = signal('COMPLETED');
  const authenticated = signal(false);
  const lifecycleId = signal<number | null>(null);

  const googleStatus = signal('NOT_CONFIGURED');
  const openRoute = vi.fn();
  const login = vi.fn();
  const navigate = vi.fn();

  let returnUrl: string | null;

  function createComponent(): void {
    fixture = TestBed.createComponent(Login);
    component = fixture.componentInstance;
    fixture.detectChanges();
  }

  function validCredentials(): void {
    component.setIdentifier('validUser');
    component.setPassword('password123');
  }

  function establishSession(id = 7): void {
    lifecycleId.set(id);
    authenticated.set(true);
  }

  function prepareSuccessfulLogin(id = 7): void {
    validCredentials();

    login.mockImplementationOnce(async () => {
      establishSession(id);

      return {
        kind: 'AUTHENTICATED',
        sessionLifecycleId: id,
      };
    });
  }

  beforeEach(() => {
    googleStatus.set('NOT_CONFIGURED');
    openRoute.mockReset();
    openRoute.mockResolvedValue(true);

    startupStatus.set('COMPLETED');
    authenticated.set(false);
    lifecycleId.set(null);

    returnUrl = '/player-stats';

    login.mockReset();
    login.mockResolvedValue({
      kind: 'INVALID_CREDENTIALS',
    });

    navigate.mockReset();
    navigate.mockResolvedValue('NAVIGATED');

    TestBed.configureTestingModule({
      imports: [Login],
      providers: [
        {
          provide: Router,
          useValue: {
            navigate: openRoute,
          },
        },
        {
          provide: GoogleButtonCoordinatorService,
          useValue: {
            status: googleStatus,
            mount: vi.fn().mockResolvedValue(false),
            unmount: vi.fn(),
            rerender: vi.fn().mockReturnValue(false),
          },
        },
        {
          provide: GoogleAuthWorkflowService,
          useValue: {
            getPendingEnrollmentIdentity: () => null,
            getPendingEnrollment: () => null,
          },
        },
        {
          provide: AuthWorkflowService,
          useValue: { login },
        },
        {
          provide: AuthStartupService,
          useValue: {
            status: startupStatus,
          },
        },
        {
          provide: AuthStateService,
          useValue: {
            isAuthenticated: authenticated,
            getSessionLifecycleId: lifecycleId,
          },
        },
        {
          provide: AuthNavigationService,
          useValue: {
            navigateAfterAuthentication: navigate,
          },
        },
        {
          provide: ActivatedRoute,
          useValue: {
            get snapshot() {
              return {
                queryParamMap: convertToParamMap(
                  returnUrl === null
                    ? {}
                    : { returnUrl },
                ),
              };
            },
          },
        },
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  describe('initial state and form controls', () => {
    it('starts with empty credentials', () => {
      createComponent();

      expect(component.identifier()).toBe('');
      expect(component.password()).toBe('');
      expect(component.passwordVisible()).toBe(false);
      expect(component.submitting()).toBe(false);
      expect(component.recoveryRequired()).toBe(false);
      expect(component.fieldErrors()).toEqual({});
      expect(component.errorMessage()).toBeNull();
      expect(component.canSubmit()).toBe(true);
    });

    it('updates the identifier', () => {
      createComponent();

      component.setIdentifier('ValidUser');

      expect(component.identifier()).toBe('ValidUser');
    });

    it('preserves password whitespace', () => {
      createComponent();

      component.setPassword(' password123 ');

      expect(component.password()).toBe(
        ' password123 ',
      );
    });

    it('toggles password visibility', () => {
      createComponent();

      component.togglePasswordVisibility();

      expect(component.passwordVisible()).toBe(true);

      component.togglePasswordVisibility();

      expect(component.passwordVisible()).toBe(false);
    });

    it.each(['NOT_STARTED', 'RUNNING'])(
      'blocks submission before startup completes: %s',
      async status => {
        createComponent();

        validCredentials();
        startupStatus.set(status);

        expect(component.canSubmit()).toBe(false);

        await component.submit();

        expect(login).not.toHaveBeenCalled();
      },
    );

    it('allows submission after startup completes', () => {
      startupStatus.set('RUNNING');

      createComponent();

      expect(component.canSubmit()).toBe(false);

      startupStatus.set('COMPLETED');

      expect(component.canSubmit()).toBe(true);
    });

    it('blocks submission for authenticated users', async () => {
      createComponent();

      validCredentials();
      establishSession();

      expect(component.canSubmit()).toBe(false);

      await component.submit();

      expect(login).not.toHaveBeenCalled();
    });

    it('blocks form changes during startup', () => {
      startupStatus.set('RUNNING');

      createComponent();

      component.setIdentifier('validUser');
      component.setPassword('password123');
      component.togglePasswordVisibility();

      expect(component.identifier()).toBe('');
      expect(component.password()).toBe('');
      expect(component.passwordVisible()).toBe(false);
    });
  });

  describe('form validation', () => {
    it('rejects empty credentials', async () => {
      createComponent();

      await component.submit();

      expect(component.fieldErrors()).toEqual({
        identifier:
          'Enter your username or email address.',
        password: 'Enter your password.',
      });

      expect(login).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
    });

    it('rejects an invalid identifier', async () => {
      createComponent();

      component.setIdentifier('ab');
      component.setPassword('password123');

      await component.submit();

      expect(component.fieldErrors().identifier)
        .toBeDefined();

      expect(login).not.toHaveBeenCalled();
    });

    it('rejects an invalid password', async () => {
      createComponent();

      component.setIdentifier('validUser');
      component.setPassword('short');

      await component.submit();

      expect(component.fieldErrors().password)
        .toBeDefined();

      expect(login).not.toHaveBeenCalled();
    });

    it('clears only the edited field error', async () => {
      createComponent();

      await component.submit();

      component.setIdentifier('validUser');

      expect(component.fieldErrors().identifier)
        .toBeUndefined();

      expect(component.fieldErrors().password)
        .toBeDefined();
    });

    it('clears the password error after editing', async () => {
      createComponent();

      await component.submit();

      component.setPassword('password123');

      expect(component.fieldErrors().password)
        .toBeUndefined();

      expect(component.fieldErrors().identifier)
        .toBeDefined();
    });

    it('submits credentials without modification', async () => {
      createComponent();

      component.setIdentifier('  ValidUser  ');
      component.setPassword(' password123 ');

      await component.submit();

      expect(login).toHaveBeenCalledExactlyOnceWith({
        identifier: '  ValidUser  ',
        password: ' password123 ',
      });
    });

    it('accepts an email identifier', async () => {
      createComponent();

      component.setIdentifier('person@example.com');
      component.setPassword('password123');

      await component.submit();

      expect(login).toHaveBeenCalledExactlyOnceWith({
        identifier: 'person@example.com',
        password: 'password123',
      });
    });
  });

  describe('submission concurrency', () => {
    it('blocks overlapping submissions', async () => {
      createComponent();

      validCredentials();

      const pending = deferred<{ kind: string; sessionLifecycleId?: number }>();

      login.mockReturnValueOnce(pending.promise);

      const first = component.submit();

      expect(component.submitting()).toBe(true);

      await component.submit();

      expect(login).toHaveBeenCalledTimes(1);

      pending.resolve({
        kind: 'INVALID_CREDENTIALS',
      });

      await first;

      expect(component.submitting()).toBe(false);
    });

    it('hides the password during submission', async () => {
      createComponent();

      validCredentials();
      component.togglePasswordVisibility();

      const pending = deferred<{ kind: string; sessionLifecycleId?: number }>();

      login.mockReturnValueOnce(pending.promise);

      const operation = component.submit();

      expect(component.passwordVisible()).toBe(false);

      pending.resolve({
        kind: 'INVALID_CREDENTIALS',
      });

      await operation;
    });

    it('blocks credential changes during submission', async () => {
      createComponent();

      validCredentials();

      const pending = deferred<{ kind: string; sessionLifecycleId?: number }>();

      login.mockReturnValueOnce(pending.promise);

      const operation = component.submit();

      component.setIdentifier('differentUser');
      component.setPassword('differentPassword');
      component.togglePasswordVisibility();

      expect(component.identifier()).toBe('validUser');
      expect(component.password()).toBe('password123');
      expect(component.passwordVisible()).toBe(false);

      pending.resolve({
        kind: 'INVALID_CREDENTIALS',
      });

      await operation;
    });

    it('allows retry after an ordinary login failure', async () => {
      createComponent();

      validCredentials();

      await component.submit();
      await component.submit();

      expect(login).toHaveBeenCalledTimes(2);
      expect(component.submitting()).toBe(false);
    });
  });

  describe('authentication failure handling', () => {
    it.each([
      'BUSY',
      'ALREADY_AUTHENTICATED',
      'NOT_INITIALIZED',
      'INVALID_REQUEST',
      'INVALID_CREDENTIALS',
      'FORBIDDEN',
      'CONFLICT',
      'RATE_LIMITED',
      'INVALID_RESPONSE',
      'SUPERSEDED',
      'UNAVAILABLE',
    ])('maps failure safely: %s', async kind => {
      createComponent();

      validCredentials();

      login.mockResolvedValueOnce({
        kind,
        message: 'Private backend exception',
      });

      await component.submit();

      expect(component.errorMessage()).toBe(
        loginFailureMessage(kind),
      );

      expect(component.errorMessage())
        .not.toContain('Private backend exception');

      expect(component.submitting()).toBe(false);
      expect(navigate).not.toHaveBeenCalled();
    });

    it('blocks retry after uncertain session cleanup', async () => {
      createComponent();

      validCredentials();

      login.mockResolvedValueOnce({
        kind: 'SESSION_CLEANUP_UNCONFIRMED',
      });

      await component.submit();

      expect(component.recoveryRequired()).toBe(true);
      expect(component.password()).toBe('');
      expect(component.canSubmit()).toBe(false);

      expect(component.errorMessage()).toBe(
        loginFailureMessage(
          'SESSION_CLEANUP_UNCONFIRMED',
        ),
      );

      await component.submit();

      expect(login).toHaveBeenCalledTimes(1);
      expect(navigate).not.toHaveBeenCalled();
    });

    it('blocks editing after uncertain cleanup', async () => {
      createComponent();

      validCredentials();

      login.mockResolvedValueOnce({
        kind: 'SESSION_CLEANUP_UNCONFIRMED',
      });

      await component.submit();

      component.setIdentifier('differentUser');
      component.setPassword('newPassword123');
      component.togglePasswordVisibility();

      expect(component.identifier()).toBe('validUser');
      expect(component.password()).toBe('');
      expect(component.passwordVisible()).toBe(false);
    });

    it('handles unexpected workflow rejection safely', async () => {
      createComponent();

      validCredentials();

      login.mockRejectedValueOnce(
        new Error('Private backend exception'),
      );

      await component.submit();

      expect(component.password()).toBe('');
      expect(component.submitting()).toBe(false);

      expect(component.errorMessage()).toBe(
        loginFailureMessage('UNAVAILABLE'),
      );

      expect(navigate).not.toHaveBeenCalled();
    });

    it('clears an ordinary error when the identifier changes', async () => {
      createComponent();

      validCredentials();

      await component.submit();

      expect(component.errorMessage()).not.toBeNull();

      component.setIdentifier('anotherUser');

      expect(component.errorMessage()).toBeNull();
    });

    it('clears an ordinary error when the password changes', async () => {
      createComponent();

      validCredentials();

      await component.submit();

      component.setPassword('differentPassword');

      expect(component.errorMessage()).toBeNull();
    });
  });

  describe('successful authentication and navigation', () => {
    it('clears password and navigates after authentication', async () => {
      createComponent();

      validCredentials();

      login.mockImplementationOnce(async () => {
        establishSession();

        return { kind: 'AUTHENTICATED', sessionLifecycleId: 7 };
      });

      await component.submit();

      expect(component.password()).toBe('');

      expect(navigate).toHaveBeenCalledExactlyOnceWith(
        '/player-stats',
        7,
      );

      expect(component.errorMessage()).toBeNull();
      expect(component.submitting()).toBe(false);
    });

    it('uses home when the intended destination is absent', async () => {
      returnUrl = null;

      createComponent();

      prepareSuccessfulLogin();

      await component.submit();

      expect(navigate).toHaveBeenCalledExactlyOnceWith(
        '/',
        7,
      );
    });

    it.each([
      'https://example.invalid',
      '//example.invalid',
      'javascript:alert(1)',
      '/login',
      '/register',
      '/%2f%2fexample.invalid',
      '/player-stats?unsafe=true',
    ])('rejects unsafe destination %s', async destination => {
      returnUrl = destination;

      createComponent();

      prepareSuccessfulLogin();

      await component.submit();

      expect(navigate).toHaveBeenCalledExactlyOnceWith(
        '/',
        7,
      );
    });

    it('rejects authentication success without an active session', async () => {
      createComponent();

      validCredentials();

      login.mockResolvedValueOnce({
        kind: 'AUTHENTICATED',
        sessionLifecycleId: 7,
      });

      await component.submit();

      expect(navigate).not.toHaveBeenCalled();
      expect(component.password()).toBe('');

      expect(component.errorMessage()).toBe(
        loginFailureMessage('SUPERSEDED'),
      );
    });

    it('rejects navigation without a lifecycle ID', async () => {
      createComponent();

      authenticated.set(true);

      await component.continueAuthenticatedSession();

      expect(navigate).not.toHaveBeenCalled();
    });

    it('rejects navigation for anonymous state', async () => {
      createComponent();

      lifecycleId.set(7);

      await component.continueAuthenticatedSession();

      expect(navigate).not.toHaveBeenCalled();
    });

    it.each([
      'STALE_SESSION',
      'NOT_AUTHENTICATED',
    ])('handles navigation failure: %s', async result => {
      createComponent();

      prepareSuccessfulLogin();

      navigate.mockResolvedValueOnce(result);

      await component.submit();

      expect(component.errorMessage()).toBe(
        loginFailureMessage('SUPERSEDED'),
      );
    });

    it('handles navigation before startup readiness', async () => {
      createComponent();

      prepareSuccessfulLogin();

      navigate.mockResolvedValueOnce('NOT_READY');

      await component.submit();

      expect(component.errorMessage()).toBe(
        loginFailureMessage('NOT_INITIALIZED'),
      );
    });

    it('does not treat pending navigation as a failure', async () => {
      createComponent();

      prepareSuccessfulLogin();

      navigate.mockResolvedValueOnce('IN_PROGRESS');

      await component.submit();

      expect(component.errorMessage()).toBeNull();
    });

    it('preserves authentication when navigation fails', async () => {
      createComponent();

      prepareSuccessfulLogin();

      navigate.mockResolvedValueOnce('FAILED');

      await component.submit();

      expect(authenticated()).toBe(true);
      expect(lifecycleId()).toBe(7);

      expect(component.errorMessage()).toContain(
        'You are signed in',
      );
    });

    it('allows navigation retry without repeating login', async () => {
      createComponent();

      prepareSuccessfulLogin();

      navigate.mockResolvedValueOnce('FAILED');

      await component.submit();
      await component.continueAuthenticatedSession();

      expect(navigate).toHaveBeenCalledTimes(2);
      expect(login).toHaveBeenCalledTimes(1);
      expect(component.errorMessage()).toBeNull();

      expect(navigate).toHaveBeenNthCalledWith(
        1, '/player-stats', 7,
      );

      expect(navigate).toHaveBeenNthCalledWith(
        2, '/player-stats', 7,
      );
    });
  });

  describe('authenticated lifecycle binding', () => {
    it('rejects navigation without a successful local login', async () => {
      createComponent();

      establishSession(7);

      await component.continueAuthenticatedSession();

      expect(navigate).not.toHaveBeenCalled();
      expect(login).not.toHaveBeenCalled();
      expect(component.errorMessage()).toBe(
        loginFailureMessage('SUPERSEDED'),
      );
    });

    it('rejects a delayed result after session replacement', async () => {
      createComponent();
      validCredentials();

      const pending = deferred<{
        kind: string;
        sessionLifecycleId: number;
      }>();

      login.mockReturnValueOnce(pending.promise);

      const operation = component.submit();

      establishSession(7);
      establishSession(8);

      pending.resolve({
        kind: 'AUTHENTICATED',
        sessionLifecycleId: 7,
      });

      await operation;

      expect(navigate).not.toHaveBeenCalled();
      expect(lifecycleId()).toBe(8);
      expect(authenticated()).toBe(true);
      expect(component.password()).toBe('');
      expect(component.errorMessage()).toBe(
        loginFailureMessage('SUPERSEDED'),
      );
    });

    it('rejects a delayed result after session clearing', async () => {
      createComponent();
      validCredentials();

      const pending = deferred<{
        kind: string;
        sessionLifecycleId: number;
      }>();

      login.mockReturnValueOnce(pending.promise);

      const operation = component.submit();

      establishSession(7);

      authenticated.set(false);
      lifecycleId.set(null);

      pending.resolve({
        kind: 'AUTHENTICATED',
        sessionLifecycleId: 7,
      });

      await operation;

      expect(navigate).not.toHaveBeenCalled();
      expect(authenticated()).toBe(false);
      expect(component.errorMessage()).toBe(
        loginFailureMessage('SUPERSEDED'),
      );
    });

    it.each([NaN, Infinity, 1.5, undefined])(
      'rejects an invalid workflow lifecycle ID: %s',
      async id => {
        createComponent();
        validCredentials();

        login.mockImplementationOnce(async () => {
          establishSession(7);

          return {
            kind: 'AUTHENTICATED',
            sessionLifecycleId: id,
          };
        });

        await component.submit();

        expect(navigate).not.toHaveBeenCalled();
        expect(component.password()).toBe('');
        expect(component.errorMessage()).toBe(
          loginFailureMessage('SUPERSEDED'),
        );
      },
    );

    it('rejects navigation retry for a replacement session', async () => {
      createComponent();

      prepareSuccessfulLogin(7);

      navigate.mockResolvedValueOnce('FAILED');

      await component.submit();

      establishSession(8);

      await component.continueAuthenticatedSession();

      expect(navigate).toHaveBeenCalledTimes(1);
      expect(login).toHaveBeenCalledTimes(1);
      expect(lifecycleId()).toBe(8);
      expect(component.errorMessage()).toBe(
        loginFailureMessage('SUPERSEDED'),
      );
    });

    it('rejects navigation retry after session clearing', async () => {
      createComponent();

      prepareSuccessfulLogin(7);

      navigate.mockResolvedValueOnce('FAILED');

      await component.submit();

      authenticated.set(false);
      lifecycleId.set(null);

      await component.continueAuthenticatedSession();

      expect(navigate).toHaveBeenCalledTimes(1);
      expect(component.errorMessage()).toBe(
        loginFailureMessage('SUPERSEDED'),
      );
    });

    it('does not adopt a replacement session after stale navigation', async () => {
      createComponent();

      prepareSuccessfulLogin(7);

      navigate.mockResolvedValueOnce('STALE_SESSION');

      await component.submit();

      establishSession(8);

      await component.continueAuthenticatedSession();

      expect(navigate).toHaveBeenCalledTimes(1);
      expect(lifecycleId()).toBe(8);
    });

    it('preserves cleanup recovery restriction during navigation', async () => {
      createComponent();
      validCredentials();

      login.mockResolvedValueOnce({
        kind: 'SESSION_CLEANUP_UNCONFIRMED',
      });

      await component.submit();

      establishSession(8);

      await component.continueAuthenticatedSession();

      expect(navigate).not.toHaveBeenCalled();
      expect(component.recoveryRequired()).toBe(true);
      expect(component.errorMessage()).toBe(
        loginFailureMessage('SESSION_CLEANUP_UNCONFIRMED'),
      );
    });

    it('blocks form mutations after destruction', () => {
      createComponent();

      fixture.destroy();

      component.setIdentifier('unexpectedUser');
      component.setPassword('unexpectedPassword');
      component.togglePasswordVisibility();

      expect(component.identifier()).toBe('');
      expect(component.password()).toBe('');
      expect(component.passwordVisible()).toBe(false);
    });
  });

  describe('component destruction', () => {
    it('clears the password and visibility on destruction', () => {
      createComponent();

      validCredentials();
      component.togglePasswordVisibility();

      fixture.destroy();

      expect(component.password()).toBe('');
      expect(component.passwordVisible()).toBe(false);
    });

    it('blocks submission after destruction', async () => {
      createComponent();

      validCredentials();

      fixture.destroy();

      await component.submit();

      expect(login).not.toHaveBeenCalled();
    });

    it('ignores successful login completion after destruction', async () => {
      createComponent();

      validCredentials();

      const pending = deferred<{ kind: string; sessionLifecycleId?: number }>();

      login.mockReturnValueOnce(pending.promise);

      const operation = component.submit();

      fixture.destroy();

      establishSession();

      pending.resolve({
        kind: 'AUTHENTICATED',
        sessionLifecycleId: 7,
      });

      await operation;

      expect(navigate).not.toHaveBeenCalled();
      expect(component.password()).toBe('');
    });

    it('ignores login failure after destruction', async () => {
      createComponent();

      validCredentials();

      const pending = deferred<{ kind: string; sessionLifecycleId?: number }>();

      login.mockReturnValueOnce(pending.promise);

      const operation = component.submit();

      fixture.destroy();

      pending.resolve({
        kind: 'INVALID_CREDENTIALS',
      });

      await operation;

      expect(component.errorMessage()).toBeNull();
    });

    it('ignores workflow rejection after destruction', async () => {
      createComponent();

      validCredentials();

      const pending = deferred<{ kind: string; sessionLifecycleId?: number }>();

      login.mockReturnValueOnce(pending.promise);

      const operation = component.submit();

      fixture.destroy();

      pending.reject(new Error('Synthetic failure'));

      await operation;

      expect(component.errorMessage()).toBeNull();
    });

    it('ignores navigation completion after destruction', async () => {
      createComponent();

      prepareSuccessfulLogin();

      const pending = deferred<string>();

      navigate.mockReturnValueOnce(pending.promise);

      const operation = component.submit();

      await Promise.resolve();

      expect(navigate).toHaveBeenCalledExactlyOnceWith(
        '/player-stats', 7,
      );

      fixture.destroy();

      pending.resolve('FAILED');

      await operation;

      expect(component.errorMessage()).toBeNull();
    });
  });

  describe('Shared recovery restriction', () => {
    it('immediately disables login when shared recovery is required', () => {
      createComponent();
      const recovery = TestBed.inject(AuthRecoveryService);

      expect(component.recoveryRequired()).toBe(false);

      recovery.requireRecovery();

      expect(component.recoveryRequired()).toBe(true);
      expect(component.canSubmit()).toBe(false);
    });

    it('preserves the restriction when Login is recreated', () => {
      createComponent();
      const recovery = TestBed.inject(AuthRecoveryService);

      recovery.requireRecovery();
      fixture.destroy();

      fixture = TestBed.createComponent(Login);
      component = fixture.componentInstance;

      expect(component.recoveryRequired()).toBe(true);
      expect(component.canSubmit()).toBe(false);
    });

    it('prevents password entry while recovery is required', () => {
      createComponent();
      TestBed.inject(AuthRecoveryService).requireRecovery();

      const previous = component.password();

      component.setPassword('BlockedPassword123!');

      expect(component.password()).toBe(previous);
      expect(component.canSubmit()).toBe(false);
    });
  });


  describe('Google login security boundaries', () => {
    type GoogleResult =
      Parameters<Login['handleGoogleResult']>[0];

    function success(id: number): GoogleResult {
      return {
        kind: 'AUTHENTICATED',
        sessionLifecycleId: id,
      } as GoogleResult;
    }

    it('navigates using the exact authenticated lifecycle', async () => {
      createComponent();
      establishSession(7);
      googleStatus.set('COMPLETED');

      await component.handleGoogleResult(success(7));

      expect(navigate)
        .toHaveBeenCalledExactlyOnceWith('/player-stats', 7);
    });

    it('rejects a stale Google session lifecycle', async () => {
      createComponent();
      establishSession(8);
      googleStatus.set('COMPLETED');

      await component.handleGoogleResult(success(7));

      expect(navigate).not.toHaveBeenCalled();
    });

    it('rejects a Google result without an authenticated session', async () => {
      createComponent();
      googleStatus.set('COMPLETED');

      await component.handleGoogleResult(success(7));

      expect(navigate).not.toHaveBeenCalled();
    });

    it.each([NaN, Infinity, 1.5])(
      'rejects an invalid lifecycle identifier: %s',
      async id => {
        createComponent();
        establishSession(id);
        googleStatus.set('COMPLETED');

        await component.handleGoogleResult(success(id));

        expect(navigate).not.toHaveBeenCalled();
      },
    );

    it('rejects a callback before Google completion', async () => {
      createComponent();
      establishSession(7);
      googleStatus.set('AUTHENTICATING');

      await component.handleGoogleResult(success(7));

      expect(navigate).not.toHaveBeenCalled();
    });

    it('does not process duplicate successful callbacks', async () => {
      createComponent();
      establishSession(7);
      googleStatus.set('COMPLETED');

      await component.handleGoogleResult(success(7));
      await component.handleGoogleResult(success(7));

      expect(navigate).toHaveBeenCalledTimes(1);
    });

    it('clears password input after successful Google login', async () => {
      createComponent();
      component.setPassword('password123');
      component.togglePasswordVisibility();

      establishSession(7);
      googleStatus.set('COMPLETED');

      await component.handleGoogleResult(success(7));

      expect(component.password()).toBe('');
      expect(component.passwordVisible()).toBe(false);
    });

    it('blocks email login during Google authentication', async () => {
      createComponent();
      validCredentials();
      googleStatus.set('AUTHENTICATING');

      expect(component.canSubmit()).toBe(false);

      await component.submit();

      expect(login).not.toHaveBeenCalled();
    });

    it('keeps the Google completion boundary active', () => {
      createComponent();
      googleStatus.set('AUTHENTICATING');
      establishSession(7);

      expect(component.googleCompletionPending()).toBe(true);
      expect(component.googleButtonAllowed()).toBe(true);

      googleStatus.set('COMPLETED');

      expect(component.googleCompletionPending()).toBe(true);
      expect(component.googleButtonAllowed()).toBe(true);
    });

    it('blocks Google authentication during recovery', () => {
      createComponent();

      TestBed.inject(AuthRecoveryService).requireRecovery();

      expect(component.googleButtonAllowed()).toBe(false);
    });

    it('ignores callbacks after component destruction', async () => {
      createComponent();
      establishSession(7);
      googleStatus.set('COMPLETED');

      fixture.destroy();

      await component.handleGoogleResult(success(7));

      expect(navigate).not.toHaveBeenCalled();
    });

    it('preserves the intended destination when opening registration', async () => {
      createComponent();

      await component.openRegistration();

      expect(openRoute).toHaveBeenCalledExactlyOnceWith(
        ['/register'],
        {
          queryParams: {
            returnUrl: '/player-stats',
          },
        },
      );
    });

    it('does not open registration during Google authentication', async () => {
      createComponent();
      googleStatus.set('AUTHENTICATING');

      await component.openRegistration();

      expect(openRoute).not.toHaveBeenCalled();
    });

    it('allows registration navigation without clearing recovery restrictions', async () => {
      createComponent();

      const recovery = TestBed.inject(AuthRecoveryService);
      recovery.requireRecovery();

      validCredentials();

      expect(component.recoveryRequired()).toBe(true);
      expect(component.canSubmit()).toBe(false);
      expect(component.googleButtonAllowed()).toBe(false);

      await component.openRegistration();

      expect(openRoute).toHaveBeenCalledExactlyOnceWith(
        ['/register'],
        {
          queryParams: {
            returnUrl: '/player-stats',
          },
        },
      );

      expect(recovery.required()).toBe(true);
      expect(component.recoveryRequired()).toBe(true);
      expect(component.canSubmit()).toBe(false);
      expect(component.googleButtonAllowed()).toBe(false);

      await component.submit();

      expect(login).not.toHaveBeenCalled();
    });

    it('does not open registration during an active recovery retry', async () => {
      createComponent();

      const recovery = TestBed.inject(AuthRecoveryService);
      recovery.requireRecovery();

      const retrying = vi
        .spyOn(component, 'recoveryRetrying')
        .mockReturnValue(true);

      try {
        await component.openRegistration();

        expect(openRoute).not.toHaveBeenCalled();
        expect(recovery.required()).toBe(true);
        expect(component.canSubmit()).toBe(false);
        expect(component.googleButtonAllowed()).toBe(false);
      } finally {
        retrying.mockRestore();
      }
    });
  });

});
