import { GoogleAuthWorkflowService } from '../../auth/services/google-auth-workflow.service';
import { AuthStateService } from '../../auth/state/auth-state.service';
import { GoogleUsernameCompletion } from '../google-username-completion/google-username-completion';
import type { GoogleAuthenticationResult, GoogleEnrollmentIdentity } from '../../auth/services/google-auth-workflow.service';
import { GoogleButtonCoordinatorService } from '../../auth/services/google-button-coordinator.service';
import { GoogleButtonDirective } from '../../auth/directives/google-button.directive';
import {
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';

import {
  FormsModule,
} from '@angular/forms';

import {
  AuthWorkflowService,
} from '../../auth/services/auth-workflow.service';

import type {
  AuthWorkflowFailureKind,
} from '../../auth/services/auth-workflow.service';

import {
  UsernameAvailabilityService,
} from '../../auth/services/username-availability.service';

import type {
  RegisterRequest,
} from '../../auth/models/auth.models';

import {
  validateRegistration,
} from '../../auth/validation/registration-validation.policy';

import type {
  RegistrationField,
} from '../../auth/validation/registration-validation.policy';

function emptyRequest(): RegisterRequest {
  return {
    fullName: '',
    username: '',
    email: '',
    password: '',
    confirmPassword: '',
  };
}

@Component({
  selector: 'app-register',
  imports: [FormsModule, GoogleButtonDirective, GoogleUsernameCompletion],
  providers: [UsernameAvailabilityService],
  templateUrl: './register.html',
  styleUrl: './register.css',
})
export class Register {
  private readonly authState = inject(AuthStateService);

  readonly registrationAllowed = computed(() =>
    this.authState.status() === 'ANONYMOUS',
  );

  private readonly workflow =
    inject(AuthWorkflowService);

  private readonly googleCoordinator =
    inject(GoogleButtonCoordinatorService);

  private readonly googleWorkflow =
    inject(GoogleAuthWorkflowService);

  private readonly availability =
    inject(UsernameAvailabilityService);

  private readonly destroyRef =
    inject(DestroyRef);

  private destroyed = false;

  private readonly formState =
    signal<RegisterRequest>(emptyRequest());

  readonly form = this.formState.asReadonly();

  private readonly touched =
    signal<ReadonlySet<RegistrationField>>(
      new Set(),
    );

  readonly attempted = signal(false);

  readonly submitting = signal(false);

  readonly registered = signal(false);

  readonly passwordVisible = signal(false);

  readonly confirmationVisible = signal(false);

  readonly message = signal('');

  readonly usernameAvailability =
    this.availability.state;

  readonly errors = computed(() =>
    validateRegistration(this.form()),
  );

  readonly googleStatus =
    this.googleCoordinator.status;

  readonly googleAuthenticating = computed(() =>
    this.googleStatus() === 'AUTHENTICATING',
  );

  private readonly googleCompletionAccepted =
    signal(false);

  readonly googleCompleted = computed(() =>
    this.googleCompletionAccepted() ||
    this.googleStatus() === 'COMPLETED',
  );

  private readonly acceptedEnrollmentIdentity =
    signal<GoogleEnrollmentIdentity | null>(null);

  readonly enrollmentIdentity =
    this.acceptedEnrollmentIdentity.asReadonly();

  readonly googleResultKind =
    signal<'AUTHENTICATED' | 'REGISTRATION_REQUIRED' | null>(null);

  handleEnrollmentAuthenticated(): void {
    if (
      this.destroyed ||
      this.googleResultKind() !== 'REGISTRATION_REQUIRED'
    ) {
      return;
    }

    this.acceptedEnrollmentIdentity.set(null);
    this.googleResultKind.set('AUTHENTICATED');
    this.message.set('');
  }

  restartGoogleEnrollment(): void {
    if (
      this.destroyed ||
      this.googleResultKind() !== 'REGISTRATION_REQUIRED'
    ) {
      return;
    }

    this.acceptedEnrollmentIdentity.set(null);
    this.googleResultKind.set(null);
    this.googleCompletionAccepted.set(false);
    this.message.set('');
  }

  handleGoogleResult(result: GoogleAuthenticationResult): void {
    if (
      this.destroyed ||
      this.submitting() ||
      this.registered() ||
      this.googleCompletionAccepted()
    ) {
      return;
    }

    if (
      result.kind === 'AUTHENTICATED' ||
      result.kind === 'REGISTRATION_REQUIRED'
    ) {
      let identity: GoogleEnrollmentIdentity | null = null;

      if (result.kind === 'REGISTRATION_REQUIRED') {
        identity =
          this.googleWorkflow.getPendingEnrollmentIdentity();

        const enrollment =
          this.googleWorkflow.getPendingEnrollment();

        if (
          !this.registrationAllowed() ||
          identity === null ||
          typeof result.enrollmentIdentity !== 'symbol' ||
          identity !== result.enrollmentIdentity ||
          enrollment === null ||
          enrollment.fullName !== result.fullName ||
          enrollment.expiresAt !== result.expiresAt ||
          !Number.isFinite(Date.parse(enrollment.expiresAt)) ||
          Date.parse(enrollment.expiresAt) <= Date.now() ||
          this.googleWorkflow.getPendingEnrollmentIdentity() !== identity
        ) {
          this.message.set(
            'Google registration has expired. Please sign in again.',
          );
          return;
        }
      }

      if (!this.acceptGoogleCompletion()) {
        return;
      }

      this.acceptedEnrollmentIdentity.set(identity);
      this.clearRegistrationForm();
      this.googleResultKind.set(result.kind);
      this.message.set('');

      return;
    }

    switch (result.kind) {
      case 'CONFLICT':
        this.message.set(
          'Google sign-in could not be completed because of an account conflict.',
        );
        break;

      case 'RATE_LIMITED':
        this.message.set(
          'Too many attempts. Please try again later.',
        );
        break;

      case 'EXPIRED':
        this.message.set(
          'Google sign-in has expired. Please try again.',
        );
        break;

      case 'SESSION_CLEANUP_UNCONFIRMED':
        this.message.set(
          'Google sign-in failed and session cleanup could not be confirmed.',
        );
        break;

      case 'INVALID_RESPONSE':
        this.message.set(
          'Google sign-in returned an invalid response. Session cleanup could not be confirmed.',
        );
        break;

      case 'SUPERSEDED':
        break;

      default:
        this.message.set(
          'Google sign-in could not be completed. Please try again.',
        );
        break;
    }
  }

  acceptGoogleCompletion(): boolean {
    if (
      this.destroyed ||
      this.submitting() ||
      this.registered() ||
      this.googleStatus() !== 'COMPLETED'
    ) {
      return false;
    }

    this.googleCompletionAccepted.set(true);

    return true;
  }

  readonly googleButtonAllowed = computed(() =>
    !this.submitting() &&
    !this.registered() &&
    !this.googleCompleted() &&
    (
      this.registrationAllowed() ||
      (
        this.googleAuthenticating() &&
        this.authState.status() === 'AUTHENTICATED'
      )
    ),
  );

  readonly locked = computed(() =>
    !this.registrationAllowed() ||
    this.submitting() ||
    this.registered() ||
    this.googleAuthenticating() ||
    this.googleCompleted(),
  );

  readonly usernameFeedback = computed(() => {
    switch (this.usernameAvailability().status) {
      case 'WAITING':
      case 'CHECKING':
        return 'Checking username availability…';

      case 'AVAILABLE':
        return 'Username available';

      case 'UNAVAILABLE':
        return 'Username is already taken.';

      case 'RATE_LIMITED':
        return 'Too many checks. Please try again later.';

      case 'ERROR':
        return 'Unable to check username availability.';

      default:
        return '';
    }
  });

  constructor() {
    this.recoverPendingEnrollment();

    effect(() => {
      const status = this.authState.status();

      if (status === 'ANONYMOUS') {
        untracked(() => this.recoverPendingEnrollment());
      }
    });

    this.destroyRef.onDestroy(() => {
      this.destroyed = true;

      this.acceptedEnrollmentIdentity.set(null);
      this.formState.set(emptyRequest());

      this.passwordVisible.set(false);

      this.confirmationVisible.set(false);
    });
  }

  private recoverPendingEnrollment(): void {
    if (
      this.destroyed ||
      !this.registrationAllowed() ||
      this.submitting() ||
      this.registered() ||
      this.googleAuthenticating() ||
      this.googleResultKind() !== null
    ) {
      return;
    }

    const identity =
      this.googleWorkflow.getPendingEnrollmentIdentity();

    if (identity === null) {
      return;
    }

    const enrollment =
      this.googleWorkflow.getPendingEnrollment();

    if (
      enrollment === null ||
      !Number.isFinite(Date.parse(enrollment.expiresAt)) ||
      Date.parse(enrollment.expiresAt) <= Date.now() ||
      this.googleWorkflow.getPendingEnrollmentIdentity() !== identity
    ) {
      return;
    }

    this.acceptedEnrollmentIdentity.set(identity);
    this.clearRegistrationForm();
    this.googleCompletionAccepted.set(true);
    this.googleResultKind.set('REGISTRATION_REQUIRED');
    this.message.set('');
  }

  update(
    field: RegistrationField,
    value: string,
  ): void {
    if (
      this.destroyed ||
      this.locked() ||
      typeof value !== 'string'
    ) {
      return;
    }

    this.formState.update(current => ({
      ...current,
      [field]: value,
    }));

    this.message.set('');

    if (field === 'username') {
      this.availability.setUsername(value);
    }
  }

  markTouched(field: RegistrationField): void {
    if (this.destroyed) {
      return;
    }

    this.touched.update(current => {
      const next = new Set(current);

      next.add(field);

      return next;
    });
  }

  fieldError(field: RegistrationField): string {
    if (
      !this.attempted() &&
      !this.touched().has(field)
    ) {
      return '';
    }

    return this.errors()[field] ?? '';
  }

  togglePassword(): void {
    if (!this.locked()) {
      this.passwordVisible.update(value => !value);
    }
  }

  toggleConfirmation(): void {
    if (!this.locked()) {
      this.confirmationVisible.update(value => !value);
    }
  }

  private clearRegistrationForm(): void {
    this.formState.set(emptyRequest());
    this.availability.reset();
    this.passwordVisible.set(false);
    this.confirmationVisible.set(false);
    this.attempted.set(false);
    this.touched.set(new Set());
  }

  async submit(): Promise<void> {
    if (this.destroyed || this.locked()) {
      return;
    }

    this.attempted.set(true);

    this.message.set('');

    if (Object.keys(this.errors()).length > 0) {
      return;
    }

    const availability = this.usernameAvailability();

    if (
      availability.username === this.form().username &&
      availability.status === 'UNAVAILABLE'
    ) {
      this.message.set(
        'Please choose a different username.',
      );

      return;
    }

    const request: RegisterRequest = {
      ...this.form(),
    };

    this.submitting.set(true);

    try {
      const result =
        await this.workflow.register(request);

      if (this.destroyed) {
        return;
      }

      if (result.kind === 'REGISTERED') {
        this.clearRegistrationForm();

        this.registered.set(true);

        this.message.set(
          'Account created successfully. Please verify your email address.',
        );

        return;
      }

      this.message.set(
        this.failureMessage(result.kind),
      );

      if (result.kind === 'CONFLICT') {
        const username = this.form().username;

        this.availability.reset();

        this.availability.setUsername(username);
      }
    } catch {
      if (!this.destroyed) {
        this.message.set(
          'Unable to confirm registration. Please try again later.',
        );
      }
    } finally {
      if (!this.destroyed) {
        this.submitting.set(false);
      }
    }
  }

  private failureMessage(
    kind: AuthWorkflowFailureKind,
  ): string {
    switch (kind) {
      case 'BUSY':
        return 'Another account operation is in progress.';

      case 'NOT_INITIALIZED':
        return 'Please wait for account initialization.';

      case 'ALREADY_AUTHENTICATED':
        return 'You are already signed in.';

      case 'INVALID_REQUEST':
        return 'Please check your registration details.';

      case 'CONFLICT':
        return 'Unable to create an account with these details. Please review them.';

      case 'RATE_LIMITED':
        return 'Too many attempts. Please try again later.';

      case 'SUPERSEDED':
        return 'Account state changed. Please try again.';

      default:
        return 'Unable to confirm registration. Please try again later.';
    }
  }
}
