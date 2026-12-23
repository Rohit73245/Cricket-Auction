import { AuthRecoveryService } from '../../auth/services/auth-recovery.service';
import {
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
} from '@angular/core';

import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { GoogleButtonDirective } from '../../auth/directives/google-button.directive';
import { GoogleButtonCoordinatorService } from '../../auth/services/google-button-coordinator.service';
import { GoogleAuthWorkflowService } from '../../auth/services/google-auth-workflow.service';
import type { GoogleAuthenticationResult } from '../../auth/services/google-auth-workflow.service';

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
  resolveAuthDestination,
} from '../../auth/navigation/auth-destination.policy';

import {
  validateLogin,
  loginFailureMessage,
  type LoginField,
  type LoginValidationErrors,
} from '../../auth/validation/login-validation.policy';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [GoogleButtonDirective, RouterLink],
  templateUrl: './login.html',
  styleUrl: './login.css',
})
export class Login {
  readonly #workflow = inject(AuthWorkflowService);
  readonly #startup = inject(AuthStartupService);
  readonly #state = inject(AuthStateService);
  readonly #navigation = inject(AuthNavigationService);
  readonly #route = inject(ActivatedRoute);
  readonly #router = inject(Router);
  readonly #googleCoordinator = inject(GoogleButtonCoordinatorService);
  readonly #googleWorkflow = inject(GoogleAuthWorkflowService);

  readonly googleStatus = this.#googleCoordinator.status;

  readonly googleAuthenticating = computed(
    () => this.googleStatus() === 'AUTHENTICATING',
  );

  readonly googleCompletionPending = computed(
    () =>
      this.googleStatus() === 'AUTHENTICATING' ||
      this.googleStatus() === 'COMPLETED',
  );

  readonly googleButtonAllowed = computed(() =>
    this.startupReady() &&
    !this.submitting() &&
    !this.recoveryRequired() &&
    (
      !this.authenticated() ||
      this.googleCompletionPending()
    ),
  );

  readonly googleButtonMountAllowed = computed(() =>
    this.googleButtonAllowed() ||
    (
      this.startupReady() &&
      !this.submitting() &&
      !this.authenticated() &&
      !this.#localRecoveryRequired() &&
      (this.#googleCoordinator.canRetainPendingChallengeMount?.() ?? false)
    ),
  );

  #googleCompletionAccepted = false;
  readonly #destroyRef = inject(DestroyRef);

  #destroyed = false;

  #authenticatedLifecycleId: number | null = null;

  readonly identifier = signal('');
  readonly password = signal('');
  readonly passwordVisible = signal(false);

  readonly submitting = signal(false);
  readonly #recovery = inject(AuthRecoveryService);

  readonly #localRecoveryRequired = signal(false);

  readonly recoveryRetrying = this.#recovery.retrying;
  readonly hasRecoveryCredential =
    this.#recovery.hasRecoveryCredential;

  readonly hasRecoveryAction =
    this.#recovery.hasRecoveryAction ??
    this.#recovery.hasRecoveryCredential;

  readonly recoveryFeedback = signal('');

  async retrySessionRecovery(): Promise<void> {
    if (this.#destroyed || this.recoveryRetrying()) {
      return;
    }

    const result = await this.#recovery.retryRecovery();

    if (this.#destroyed) {
      return;
    }

    if (result === 'RECOVERED') {
      this.#localRecoveryRequired.set(false);
      this.errorMessage.set(null);
      this.recoveryFeedback.set(
        'Session recovery completed. You can sign in again.',
      );
    } else {
      this.recoveryFeedback.set(
        'Session recovery could not be confirmed.',
      );
    }
  }

  readonly recoveryRequired = computed(
    () =>
      (this.#recovery.recoveryActionRequired?.() ?? this.#recovery.required()) ||
      this.#localRecoveryRequired(),
  );

  readonly recoveryMessage = computed(() =>
    this.recoveryRequired()
      ? 'Session cleanup could not be confirmed. Authentication is temporarily restricted.'
      : '',
  );

  readonly fieldErrors =
    signal<LoginValidationErrors>({});

  readonly errorMessage = signal<string | null>(null);

  readonly startupReady = computed(
    () => this.#startup.status() === 'COMPLETED',
  );

  readonly authenticated = computed(
    () => this.#state.isAuthenticated(),
  );

  readonly canSubmit = computed(
    () =>
      this.startupReady() &&
      !this.authenticated() &&
      !this.submitting() &&
      !this.googleAuthenticating() &&
      !this.recoveryRequired(),
  );

  readonly intendedDestination =
    resolveAuthDestination(
      this.#route.snapshot.queryParamMap.get('returnUrl'),
    );

  constructor() {
    this.#destroyRef.onDestroy(() => {
      this.#destroyed = true;
      this.#authenticatedLifecycleId = null;
      this.password.set('');
      this.passwordVisible.set(false);
    });
  }

  setIdentifier(value: string): void {
    if (this.#destroyed || !this.canSubmit()) {
      return;
    }

    this.identifier.set(value);
    this.clearFieldError('identifier');
    this.errorMessage.set(null);
  }

  setPassword(value: string): void {
    if (this.#destroyed || !this.canSubmit()) {
      return;
    }

    this.password.set(value);
    this.clearFieldError('password');
    this.errorMessage.set(null);
  }

  togglePasswordVisibility(): void {
    if (this.#destroyed || !this.canSubmit()) {
      return;
    }

    this.passwordVisible.update(value => !value);
  }

  async submit(): Promise<void> {
    if (this.#destroyed || !this.canSubmit()) {
      return;
    }

    this.errorMessage.set(null);
    this.#authenticatedLifecycleId = null;

    const request = {
      identifier: this.identifier(),
      password: this.password(),
    };

    const errors = validateLogin(request);

    this.fieldErrors.set(errors);

    if (Object.keys(errors).length !== 0) {
      return;
    }

    this.submitting.set(true);
    this.passwordVisible.set(false);

    try {
      const result = await this.#workflow.login(request);

      if (this.#destroyed) {
        return;
      }

      if (result.kind === 'AUTHENTICATED') {
        this.password.set('');

        if (
          !Number.isSafeInteger(result.sessionLifecycleId)
        ) {
          this.errorMessage.set(
            loginFailureMessage('SUPERSEDED'),
          );

          return;
        }

        this.#authenticatedLifecycleId =
          result.sessionLifecycleId;

        await this.continueAuthenticatedSession();

        return;
      }

      if (
        result.kind === 'SESSION_CLEANUP_UNCONFIRMED'
      ) {
        this.#localRecoveryRequired.set(true);
        this.password.set('');
      }

      this.errorMessage.set(
        loginFailureMessage(result.kind),
      );
    } catch {
      if (!this.#destroyed) {
        this.password.set('');

        this.errorMessage.set(
          loginFailureMessage('UNAVAILABLE'),
        );
      }
    } finally {
      if (!this.#destroyed) {
        this.submitting.set(false);
      }
    }
  }

  async continueAuthenticatedSession(): Promise<void> {
    if (this.#destroyed) {
      return;
    }

    if (this.recoveryRequired()) {
      return;
    }

    const lifecycleId =
      this.#authenticatedLifecycleId;

    if (
      lifecycleId === null ||
      !Number.isSafeInteger(lifecycleId) ||
      !this.#state.isAuthenticated() ||
      this.#state.getSessionLifecycleId() !== lifecycleId
    ) {
      this.#authenticatedLifecycleId = null;
      this.errorMessage.set(
        loginFailureMessage('SUPERSEDED'),
      );

      return;
    }

    const result =
      await this.#navigation.navigateAfterAuthentication(
        this.intendedDestination,
        lifecycleId,
      );

    if (this.#destroyed) {
      return;
    }

    switch (result) {
      case 'NAVIGATED':
        this.errorMessage.set(null);
        return;

      case 'IN_PROGRESS':
        return;

      case 'STALE_SESSION':
      case 'NOT_AUTHENTICATED':
        this.#authenticatedLifecycleId = null;

        this.errorMessage.set(
          loginFailureMessage('SUPERSEDED'),
        );
        return;

      case 'NOT_READY':
        this.errorMessage.set(
          loginFailureMessage('NOT_INITIALIZED'),
        );
        return;

      case 'FAILED':
        this.errorMessage.set(
          'You are signed in, but navigation failed. Please try continuing again.',
        );
        return;
    }
  }

  async openRegistration(): Promise<void> {
    if (
      this.#destroyed ||
      this.submitting() ||
      this.googleAuthenticating() ||
      this.recoveryRetrying()
    ) {
      return;
    }

    try {
      await this.#router.navigate(['/register'], {
        queryParams: {
          returnUrl: this.intendedDestination,
        },
      });
    } catch {
      if (!this.#destroyed) {
        this.errorMessage.set(
          'Unable to open registration.',
        );
      }
    }
  }

  async handleGoogleResult(
    result: GoogleAuthenticationResult,
  ): Promise<void> {
    if (
      this.#destroyed ||
      this.submitting() ||
      this.#googleCompletionAccepted
    ) {
      return;
    }

    if (result.kind === 'AUTHENTICATED') {
      if (
        this.googleStatus() !== 'COMPLETED' ||
        !Number.isSafeInteger(result.sessionLifecycleId) ||
        !this.#state.isAuthenticated() ||
        this.#state.getSessionLifecycleId() !==
          result.sessionLifecycleId
      ) {
        return;
      }

      this.#googleCompletionAccepted = true;

      this.password.set('');
      this.passwordVisible.set(false);

      this.#authenticatedLifecycleId =
        result.sessionLifecycleId;

      await this.continueAuthenticatedSession();

      return;
    }

    if (result.kind === 'REGISTRATION_REQUIRED') {
      const identity =
        this.#googleWorkflow.getPendingEnrollmentIdentity();

      const enrollment =
        this.#googleWorkflow.getPendingEnrollment();

      if (
        this.googleStatus() !== 'COMPLETED' ||
        !this.startupReady() ||
        this.authenticated() ||
        this.recoveryRequired() ||
        identity === null ||
        typeof result.enrollmentIdentity !== 'symbol' ||
        identity !== result.enrollmentIdentity ||
        enrollment === null ||
        enrollment.fullName !== result.fullName ||
        enrollment.expiresAt !== result.expiresAt ||
        !Number.isFinite(
          Date.parse(enrollment.expiresAt),
        ) ||
        Date.parse(enrollment.expiresAt) <= Date.now() ||
        this.#googleWorkflow.getPendingEnrollmentIdentity() !==
          identity
      ) {
        this.errorMessage.set(
          'Google registration has expired. Please try again.',
        );

        return;
      }

      this.#googleCompletionAccepted = true;

      this.password.set('');
      this.passwordVisible.set(false);

      try {
        const navigated = await this.#router.navigate(
          ['/register'],
          {
            queryParams: {
              returnUrl: this.intendedDestination,
            },
          },
        );

        if (!navigated && !this.#destroyed) {
          this.#googleCompletionAccepted = false;

          this.errorMessage.set(
            'Unable to open registration.',
          );
        }
      } catch {
        if (!this.#destroyed) {
          this.#googleCompletionAccepted = false;

          this.errorMessage.set(
            'Unable to open registration.',
          );
        }
      }

      return;
    }

    if (result.kind === 'SUPERSEDED') {
      return;
    }

    if (result.kind === 'SESSION_CLEANUP_UNCONFIRMED') {
      this.password.set('');
      this.passwordVisible.set(false);
    }

    this.errorMessage.set(
      result.kind === 'RATE_LIMITED'
        ? 'Too many attempts. Please try again later.'
        : result.kind === 'SESSION_CLEANUP_UNCONFIRMED'
          ? 'Google sign-in failed and session cleanup could not be confirmed.'
          : 'Google sign-in could not be completed. Please try again.',
    );
  }

  private clearFieldError(field: LoginField): void {
    this.fieldErrors.update(current => {
      const next = { ...current };

      delete next[field];

      return Object.freeze(next);
    });
  }
}
