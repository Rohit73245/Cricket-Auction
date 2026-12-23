import { AuthRecoveryService } from '../../auth/services/auth-recovery.service';
import {
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  OnInit,
  output,
  signal,
} from '@angular/core';

import { FormsModule } from '@angular/forms';

import {
  GoogleAuthWorkflowService,
  type GoogleEnrollmentIdentity,
} from '../../auth/services/google-auth-workflow.service';

import {
  UsernameAvailabilityService,
} from '../../auth/services/username-availability.service';

import {
  isValidRegistrationFullName,
  isValidRegistrationUsername,
} from '../../auth/validation/registration-validation.policy';

@Component({
  selector: 'app-google-username-completion',
  imports: [FormsModule],
  providers: [UsernameAvailabilityService],
  templateUrl: './google-username-completion.html',
  styleUrl: './google-username-completion.css',
})
export class GoogleUsernameCompletion implements OnInit {
  private readonly workflow =
    inject(GoogleAuthWorkflowService);

  private readonly availability =
    inject(UsernameAvailabilityService);

  private readonly destroyRef = inject(DestroyRef);

  private destroyed = false;

  private readonly recovery = inject(AuthRecoveryService);

  readonly recoveryRequired =
    this.recovery.recoveryActionRequired ??
    this.recovery.required;

  readonly recoveryRetrying = this.recovery.retrying;
  readonly hasRecoveryCredential =
    this.recovery.hasRecoveryCredential;

  readonly hasRecoveryAction =
    this.recovery.hasRecoveryAction ??
    this.recovery.hasRecoveryCredential;

  readonly recoveryFeedback = signal('');

  async retrySessionRecovery(): Promise<void> {
    if (this.recoveryRetrying()) {
      return;
    }

    const result = await this.recovery.retryRecovery();

    this.recoveryFeedback.set(
      result === 'RECOVERED'
        ? 'Session recovery completed.'
        : 'Session recovery could not be confirmed.',
    );
  }


  readonly recoveryMessage = computed(() =>
    this.recoveryRequired()
      ? 'Session cleanup could not be confirmed. Authentication is temporarily restricted.'
      : '',
  );

  readonly expectedEnrollmentIdentity =
    input.required<GoogleEnrollmentIdentity | null>();

  private enrollmentIdentity:
    GoogleEnrollmentIdentity | null = null;

  private expiryTimer: ReturnType<typeof setTimeout> | null = null;

  readonly enrollment = signal<
    ReturnType<GoogleAuthWorkflowService['getPendingEnrollment']>
  >(null);

  readonly username = signal('');
  readonly fallbackFullName = signal('');
  readonly attempted = signal(false);
  readonly submitting = signal(false);
  readonly completed = signal(false);
  readonly message = signal('');

  readonly authenticated = output<number>();
  readonly restartRequested = output<void>();

  readonly usernameAvailability =
    this.availability.state;

  readonly requiresFullName = computed(() =>
    this.enrollment() !== null &&
    this.enrollment()?.fullName === null,
  );

  readonly locked = computed(() =>
    this.recoveryRequired() ||
    this.submitting() ||
    this.completed() ||
    this.enrollment() === null,
  );

  readonly usernameError = computed(() => {
    if (!this.attempted()) return '';

    if (!isValidRegistrationUsername(this.username())) {
      return 'Enter a valid username of 3–20 characters.';
    }

    const availability = this.usernameAvailability();

    if (
      availability.username.toLowerCase() ===
        this.username().toLowerCase() &&
      availability.status === 'UNAVAILABLE'
    ) {
      return 'This username is already taken.';
    }

    return '';
  });

  readonly fullNameError = computed(() =>
    this.attempted() &&
    this.requiresFullName() &&
    !isValidRegistrationFullName(this.fallbackFullName())
      ? 'Enter a valid full name.'
      : '',
  );

  ngOnInit(): void {
    this.enrollmentIdentity =
      this.expectedEnrollmentIdentity();

    const enrollment = this.readOriginalEnrollment();

    this.enrollment.set(enrollment);

    if (enrollment === null) {
      this.message.set(
        'Google registration has expired. Please sign in again.',
      );
      return;
    }

    this.scheduleExpiry();
  }

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.clearExpiryTimer();
      this.username.set('');
      this.fallbackFullName.set('');
      this.enrollment.set(null);
    });
  }

  private clearExpiryTimer(): void {
    if (this.expiryTimer !== null) {
      clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
  }

  private readOriginalEnrollment() {
    if (
      this.enrollmentIdentity === null ||
      this.workflow.getPendingEnrollmentIdentity() !==
        this.enrollmentIdentity
    ) {
      return null;
    }

    const enrollment =
      this.workflow.getPendingEnrollment();

    if (
      enrollment === null ||
      this.workflow.getPendingEnrollmentIdentity() !==
        this.enrollmentIdentity ||
      !Number.isFinite(Date.parse(enrollment.expiresAt)) ||
      Date.parse(enrollment.expiresAt) <= Date.now()
    ) {
      return null;
    }

    return enrollment;
  }

  private scheduleExpiry(): void {
    this.clearExpiryTimer();

    if (this.destroyed || this.completed()) return;

    const enrollment = this.enrollment();

    if (enrollment === null) return;

    const remaining =
      Date.parse(enrollment.expiresAt) - Date.now();

    if (!Number.isFinite(remaining) || remaining <= 0) {
      this.enrollment.set(null);
      this.message.set(
        'Google registration has expired. Please sign in again.',
      );
      return;
    }

    this.expiryTimer = setTimeout(() => {
      this.expiryTimer = null;

      if (
        this.destroyed ||
        this.completed() ||
        this.submitting()
      ) {
        return;
      }

      const current = this.readOriginalEnrollment();

      this.enrollment.set(current);

      if (current === null) {
        this.message.set(
          'Google registration has expired. Please sign in again.',
        );
        return;
      }

      this.scheduleExpiry();
    }, Math.min(remaining, 2147483647));
  }

  updateUsername(value: string): void {
    if (this.destroyed || this.locked()) return;

    this.username.set(value);
    this.message.set('');
    this.availability.setUsername(value);
  }

  updateFullName(value: string): void {
    if (
      this.destroyed ||
      this.locked() ||
      !this.requiresFullName()
    ) {
      return;
    }

    this.fallbackFullName.set(value);
    this.message.set('');
  }

  async submit(): Promise<void> {
    if (this.destroyed || this.locked()) return;

    this.attempted.set(true);
    this.message.set('');

    if (this.usernameError() || this.fullNameError()) {
      return;
    }

    const pending = this.readOriginalEnrollment();
    const expected = this.enrollment();

    if (
      this.enrollmentIdentity === null ||
      pending === null ||
      expected === null ||
      pending.expiresAt !== expected.expiresAt ||
      pending.fullName !== expected.fullName
    ) {
      this.enrollment.set(null);
      this.message.set(
        'Google registration has expired. Please sign in again.',
      );
      return;
    }

    this.submitting.set(true);
    this.clearExpiryTimer();

    try {
      const result = await this.workflow.completeEnrollment(
        this.username(),
        this.requiresFullName()
          ? this.fallbackFullName()
          : undefined,
        this.enrollmentIdentity,
      );

      if (this.destroyed) return;

      if (result.kind === 'AUTHENTICATED') {
        this.completed.set(true);
        this.username.set('');
        this.fallbackFullName.set('');
        this.availability.reset();
        this.enrollment.set(null);
        this.authenticated.emit(result.sessionLifecycleId);
        return;
      }

      this.enrollment.set(
        this.readOriginalEnrollment(),
      );

      switch (result.kind) {
        case 'CONFLICT':
          this.availability.reset();
          this.availability.setUsername(this.username());
          this.message.set(
            'Registration could not be completed because of an account conflict.',
          );
          break;

        case 'RATE_LIMITED':
          this.message.set(
            'Too many attempts. Please try again later.',
          );
          break;

        case 'EXPIRED':
        case 'SUPERSEDED':
          this.message.set(
            'Google registration has expired. Please sign in again.',
          );
          break;

        case 'SESSION_CLEANUP_UNCONFIRMED':
        case 'INVALID_RESPONSE':
          this.message.set(
            'Registration failed and session cleanup could not be confirmed.',
          );
          break;

        default:
          this.message.set(
            'Registration could not be completed. Please try again.',
          );
          break;
      }
    } catch {
      if (!this.destroyed) {
        this.enrollment.set(
          this.readOriginalEnrollment(),
        );
        this.message.set(
          'Registration could not be completed. Please try again.',
        );
      }
    } finally {
      if (!this.destroyed) {
        this.submitting.set(false);
        this.scheduleExpiry();
      }
    }
  }

  requestRestart(): void {
    if (
      this.recoveryRequired() ||
      this.destroyed ||
      this.submitting() ||
      this.completed() ||
      this.enrollment() !== null ||
      this.workflow.getPendingEnrollmentIdentity() !== null
    ) {
      return;
    }

    this.restartRequested.emit();
  }
}
