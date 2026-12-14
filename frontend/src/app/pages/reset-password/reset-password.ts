import { DOCUMENT } from '@angular/common';

import {
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';

import {
  NavigationStart,
  Router,
  RouterLink,
} from '@angular/router';

import {
  VERIFICATION_TOKEN_HANDOFF,
} from '../../auth/navigation/verification-bootstrap';

import {
  ResetPasswordLifecycle,
  type ResetPasswordPageState,
} from '../../auth/services/reset-password-lifecycle';

import {
  ResetPasswordWorkflowService,
} from '../../auth/services/reset-password-workflow.service';

@Component({
  selector: 'app-reset-password',
  imports: [RouterLink],
  templateUrl: './reset-password.html',
  styleUrls: [
    '../email-verification/email-verification.css',
    './reset-password.css',
  ],
})
export class ResetPassword implements OnInit {
  readonly #document = inject(DOCUMENT);
  readonly #router = inject(Router);
  readonly #destroyRef = inject(DestroyRef);

  readonly #handoff = inject(
    VERIFICATION_TOKEN_HANDOFF,
  );

  readonly #workflow = inject(
    ResetPasswordWorkflowService,
  );

  readonly #state =
    signal<ResetPasswordPageState>('IDLE');

  readonly state = this.#state.asReadonly();

  readonly password = signal('');
  readonly confirmation = signal('');

  readonly passwordVisible = signal(false);
  readonly confirmationVisible = signal(false);

  readonly editable = computed(() =>
    this.state() === 'READY' ||
    this.state() === 'INVALID_PASSWORD' ||
    this.state() === 'PASSWORD_MISMATCH',
  );

  readonly showForm = computed(() =>
    this.editable() ||
    this.state() === 'SUBMITTING',
  );

  readonly message = computed(() => {
    switch (this.state()) {
      case 'INVALID_PASSWORD':
        return 'Enter a valid password containing 8–128 characters.';

      case 'PASSWORD_MISMATCH':
        return 'Passwords do not match.';

      case 'INVALID_LINK':
      case 'DESTROYED':
        return 'This reset link is invalid, expired or no longer available.';

      case 'RATE_LIMITED':
        return 'Too many requests. Please try again later.';

      case 'BUSY':
        return 'Another password reset request is in progress.';

      case 'UNAVAILABLE':
      case 'INVALID_RESPONSE':
      case 'UNCONFIRMED':
        return 'The password reset could not be confirmed. Try signing in with your new password or request a new reset link.';

      default:
        return '';
    }
  });

  readonly #lifecycle =
    new ResetPasswordLifecycle(
      this.#workflow,
      state => {
        if (this.#destroyRef.destroyed) {
          return;
        }

        if (
          state !== 'READY' &&
          state !== 'INVALID_PASSWORD' &&
          state !== 'PASSWORD_MISMATCH'
        ) {
          this.clearPasswords();
        }

        this.#state.set(state);
      },
    );

  constructor() {
    const navigation = this.#router.events.subscribe({
      next: event => {
        if (event instanceof NavigationStart) {
          this.abandon();
        }
      },
      error: () => this.abandon(),
      complete: () => this.abandon(),
    });

    const browser = this.#document.defaultView;

    const onPageHide = () => this.abandon();

    browser?.addEventListener(
      'pagehide',
      onPageHide,
    );

    this.#destroyRef.onDestroy(() => {
      navigation.unsubscribe();

      browser?.removeEventListener(
        'pagehide',
        onPageHide,
      );

      this.abandon();
    });
  }

  ngOnInit(): void {
    if (
      this.#destroyRef.destroyed ||
      this.#lifecycle.state !== 'IDLE'
    ) {
      return;
    }

    const browser = this.#document.defaultView;

    if (browser === null) {
      this.#handoff.discard();
      this.#lifecycle.initialize(null);
      return;
    }

    const result = this.#handoff.consume(
      browser,
      '/auth/reset-password',
    );

    this.#lifecycle.initialize(
      result.kind === 'CAPTURED'
        ? result.token
        : null,
    );
  }

  private clearPasswords(): void {
    this.password.set('');
    this.confirmation.set('');

    this.passwordVisible.set(false);
    this.confirmationVisible.set(false);
  }

  private abandon(): void {
    this.#lifecycle.destroy();
    this.#handoff.discard();
    this.clearPasswords();

    if (!this.#destroyRef.destroyed) {
      this.#state.set('DESTROYED');
    }
  }

  updatePassword(
    field: 'password' | 'confirmation',
    event: Event,
  ): void {
    if (!this.editable()) {
      return;
    }

    const target = event.target;

    if (!(target instanceof HTMLInputElement)) {
      return;
    }

    if (field === 'password') {
      this.password.set(target.value);
    } else {
      this.confirmation.set(target.value);
    }
  }

  togglePassword(): void {
    if (this.editable()) {
      this.passwordVisible.update(value => !value);
    }
  }

  toggleConfirmation(): void {
    if (this.editable()) {
      this.confirmationVisible.update(value => !value);
    }
  }

  async submit(event: Event): Promise<void> {
    event.preventDefault();

    if (
      this.#destroyRef.destroyed ||
      !this.editable()
    ) {
      return;
    }

    await this.#lifecycle.submit(
      this.password(),
      this.confirmation(),
    );
  }
}
