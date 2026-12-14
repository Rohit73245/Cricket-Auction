import {
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';

import {
  isValidRegistrationEmail,
} from '../../auth/validation/registration-validation.policy';

import {
  ResendVerificationWorkflowService,
  RESEND_VERIFICATION_MESSAGE,
  type ResendVerificationOutcome,
} from '../../auth/services/resend-verification-workflow.service';

@Component({
  selector: 'app-resend-verification-form',
  template: `
    <form (submit)="submit($event)" novalidate>
      <h2>Request a new verification email</h2>

      <label for="resend-email">Email address</label>

      <input
        id="resend-email"
        type="email"
        autocomplete="email"
        maxlength="254"
        required
        [value]="email()"
        [disabled]="pending()"
        [attr.aria-invalid]="invalidEmail()"
        aria-describedby="resend-feedback"
        (input)="updateEmail($event)"
      />

      <div
        id="resend-feedback"
        [class.resend-confirmation]="outcome() === 'ACCEPTED'"
        [class.resend-feedback-visible]="message() !== ''"
        role="status"
        aria-live="polite"
      >
        @if (outcome() === 'ACCEPTED') {
          <strong class="confirmation-heading">
            Request received
          </strong>
        }

        {{ message() }}

        @if (outcome() === 'ACCEPTED') {
          <p class="confirmation-guidance">
            Check your inbox and spam folder.
          </p>
        }
      </div>

      <button
        type="submit"
        [disabled]="pending() || cooldown() > 0"
      >
        @if (pending()) {
          Requesting...
        } @else if (cooldown() > 0) {
          Resend in {{ cooldown() }}s
        } @else {
          Resend verification email
        }
      </button>
    </form>
  `,
  styles: [`
    :host {
      display: block;
      margin-top: 24px;
    }

    form {
      display: grid;
      gap: 12px;
      text-align: left;
    }

    h2 {
      margin: 0 0 8px;
      font-size: 1.1rem;
    }

    label {
      font-weight: 600;
    }

    input, button {
      box-sizing: border-box;
      width: 100%;
      padding: 12px;
      border: 1px solid var(--border);
      border-radius: 10px;
      min-height: 44px;
      font: inherit;
      color: var(--text-primary);
      background: var(--input-bg, var(--surface));
    }

    button {
      cursor: pointer;
      font-weight: 600;
      background: var(--primary);
      border-color: var(--primary);
      color: #ffffff;
    }

    button:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }

    #resend-feedback {
      line-height: 1.5;
      overflow-wrap: anywhere;
    }

    .resend-feedback-visible {
      padding: 12px;
      border-radius: 10px;
      background: var(--surface-alt);
      color: var(--text-primary);
    }

    .resend-confirmation {
      background: var(--primary-soft);
      border: 1px solid var(--border);
    }

    .confirmation-heading {
      display: block;
      margin-bottom: 8px;
      font-weight: 700;
    }

    .confirmation-guidance {
      margin: 8px 0 0;
      color: var(--text-secondary);
      font-size: 0.9rem;
    }

    button:not(:disabled):hover {
      background: var(--primary-hover);
    }

    input:focus-visible, button:focus-visible {
      outline: 2px solid var(--primary);
      outline-offset: 3px;
    }
  `],
})
export class ResendVerificationForm {
  readonly #workflow = inject(
    ResendVerificationWorkflowService,
  );

  readonly #destroyRef = inject(DestroyRef);

  readonly email = signal('');

  readonly pending = signal(
    this.#workflow.isPending(),
  );

  readonly cooldown = signal(
    this.#workflow.remainingCooldownSeconds(),
  );

  readonly outcome =
    signal<ResendVerificationOutcome | null>(null);

  readonly invalidEmail = computed(
    () => this.outcome() === 'INVALID_EMAIL',
  );

  readonly message = computed(() => {
    switch (this.outcome()) {
      case 'ACCEPTED':
        return RESEND_VERIFICATION_MESSAGE;

      case 'INVALID_EMAIL':
        return 'Please enter a valid email address.';

      case 'RATE_LIMITED':
        return 'Too many requests. Please try again later.';

      case 'BUSY':
        return 'A verification request is already in progress.';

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
    });
  }

  private syncStatus(): void {
    if (this.#destroyRef.destroyed) {
      return;
    }

    this.pending.set(
      this.#workflow.isPending(),
    );

    this.cooldown.set(
      this.#workflow.remainingCooldownSeconds(),
    );
  }

  updateEmail(event: Event): void {
    if (
      this.#destroyRef.destroyed ||
      this.pending()
    ) {
      return;
    }

    const target = event.target;

    if (!(target instanceof HTMLInputElement)) {
      return;
    }

    this.email.set(target.value);

    if (this.invalidEmail()) {
      this.outcome.set(null);
    }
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

    const email = this.email();

    if (!isValidRegistrationEmail(email)) {
      this.outcome.set('INVALID_EMAIL');
      return;
    }

    this.pending.set(true);
    this.outcome.set(null);

    try {
      const result = await this.#workflow.resend(email);

      if (!this.#destroyRef.destroyed) {
        this.outcome.set(result.kind);
      }
    } catch {
      if (!this.#destroyRef.destroyed) {
        this.outcome.set('UNCONFIRMED');
      }
    } finally {
      this.syncStatus();
    }
  }
}
