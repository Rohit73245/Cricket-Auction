import { DOCUMENT } from '@angular/common';

import {
  Component,
  DestroyRef,
  OnInit,
  inject,
  signal,
} from '@angular/core';

import { RouterLink } from '@angular/router';

import {
  ResendVerificationForm,
} from './resend-verification-form';

import {
  VERIFICATION_TOKEN_HANDOFF,
} from '../../auth/navigation/verification-bootstrap';

import {
  EmailVerificationLifecycle,
  type EmailVerificationPageState,
} from '../../auth/services/email-verification-lifecycle';

import {
  EmailVerificationWorkflowService,
} from '../../auth/services/email-verification-workflow.service';

@Component({
  selector: 'app-email-verification',
  imports: [RouterLink, ResendVerificationForm],
  templateUrl: './email-verification.html',
  styleUrl: './email-verification.css',
})
export class EmailVerification implements OnInit {
  readonly #document = inject(DOCUMENT);

  readonly #handoff = inject(
    VERIFICATION_TOKEN_HANDOFF,
  );

  readonly #workflow = inject(
    EmailVerificationWorkflowService,
  );

  readonly #destroyRef = inject(DestroyRef);

  readonly #state =
    signal<EmailVerificationPageState>('IDLE');

  readonly state = this.#state.asReadonly();

  readonly #lifecycle =
    new EmailVerificationLifecycle(
      this.#workflow,
      state => this.#state.set(state),
    );

  constructor() {
    this.#destroyRef.onDestroy(() => {
      this.#lifecycle.destroy();
      this.#handoff.discard();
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
      void this.#lifecycle.start(null);
      return;
    }

    const result = this.#handoff.consume(browser);

    void this.#lifecycle.start(
      result.kind === 'CAPTURED'
        ? result.token
        : null,
    );
  }
}
