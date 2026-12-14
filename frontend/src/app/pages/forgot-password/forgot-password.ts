import {
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';

import { RouterLink } from '@angular/router';

import {
  ForgotPasswordWorkflowService,
  FORGOT_PASSWORD_MESSAGE,
  type ForgotPasswordOutcome,
} from '../../auth/services/forgot-password-workflow.service';

import {
  isValidRegistrationEmail,
} from '../../auth/validation/registration-validation.policy';

@Component({
  selector: 'app-forgot-password',
  imports: [RouterLink],
  templateUrl: './forgot-password.html',
  styleUrls: [
    '../email-verification/email-verification.css',
    './forgot-password.css',
  ],
})
export class ForgotPassword {
  readonly #workflow = inject(
    ForgotPasswordWorkflowService,
  );

  readonly #destroyRef = inject(DestroyRef);

  #submitting = false;

  readonly email = signal('');

  readonly pending = signal(
    this.#workflow.isPending(),
  );

  readonly cooldown = signal(
    this.#workflow.remainingCooldownSeconds(),
  );

  readonly outcome =
    signal<ForgotPasswordOutcome | null>(null);

  readonly accepted = signal(false);

  readonly invalidEmail = computed(
    () => this.outcome() === 'INVALID_EMAIL',
  );

  readonly genericMessage = FORGOT_PASSWORD_MESSAGE;

  readonly message = computed(() => {
    switch (this.outcome()) {
      case 'INVALID_EMAIL':
        return 'Please enter a valid email address.';

      case 'RATE_LIMITED':
        return 'Too many requests. Please try again later.';

      case 'BUSY':
        return 'A reset request is already in progress.';

      case 'COOLDOWN':
        return 'Please wait before requesting another email.';

      case 'UNAVAILABLE':
      case 'INVALID_RESPONSE':
      case 'UNCONFIRMED':
        return 'Your request could not be confirmed. Please try again later.';

      default:
        return '';
    }
  });

  constructor() {
    const timer = setInterval(
      () => this.syncStatus(),
      250,
    );

    this.#destroyRef.onDestroy(() => {
      clearInterval(timer);
      this.email.set('');
    });
  }

  private syncStatus(): void {
    if (this.#destroyRef.destroyed) {
      return;
    }

    this.pending.set(
      this.#submitting ||
      this.#workflow.isPending(),
    );

    this.cooldown.set(
      this.#workflow.remainingCooldownSeconds(),
    );
  }

  updateEmail(event: Event): void {
    if (
      this.#destroyRef.destroyed ||
      this.pending() ||
      this.accepted()
    ) {
      return;
    }

    const target = event.target;

    if (!(target instanceof HTMLInputElement)) {
      return;
    }

    this.email.set(target.value);
    this.outcome.set(null);
  }

  async submit(event: Event): Promise<void> {
    event.preventDefault();

    if (this.#destroyRef.destroyed) {
      return;
    }

    this.syncStatus();

    if (this.pending() || this.cooldown() > 0) {
      return;
    }

    if (!isValidRegistrationEmail(this.email())) {
      this.outcome.set('INVALID_EMAIL');
      return;
    }

    this.#submitting = true;
    this.pending.set(true);
    this.outcome.set(null);

    try {
      const result = await this.#workflow.requestReset(
        this.email(),
      );

      if (this.#destroyRef.destroyed) {
        return;
      }

      this.outcome.set(result.kind);

      if (result.kind === 'ACCEPTED') {
        this.accepted.set(true);
      }
    } catch {
      if (!this.#destroyRef.destroyed) {
        this.outcome.set('UNCONFIRMED');
      }
    } finally {
      this.#submitting = false;
      this.syncStatus();
    }
  }
}
