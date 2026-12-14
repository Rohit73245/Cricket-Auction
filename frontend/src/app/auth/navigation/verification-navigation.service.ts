import { DOCUMENT } from '@angular/common';

import {
  DestroyRef,
  Injectable,
  inject,
} from '@angular/core';

import {
  NavigationStart,
  NavigationCancel,
  NavigationError,
  NavigationSkipped,
  RoutesRecognized,
  Router,
} from '@angular/router';

import {
  VERIFICATION_TOKEN_HANDOFF,
} from './verification-bootstrap';

import {
  VerificationNavigationPolicy,
} from './verification-navigation.policy';

@Injectable({
  providedIn: 'root',
})
export class VerificationNavigationService {
  readonly #router = inject(Router);

  readonly #document = inject(DOCUMENT);

  readonly #destroyRef = inject(DestroyRef);

  readonly #handoff = inject(
    VERIFICATION_TOKEN_HANDOFF,
  );

  readonly #policy =
    new VerificationNavigationPolicy(
      this.#handoff,
      this.#handoff.initialRoute,
    );

  #started = false;

  start(): void {
    if (this.#started) {
      return;
    }

    this.#started = true;

    if (this.#destroyRef.destroyed) {
      this.#policy.destroy();
      return;
    }

    const subscription =
      this.#router.events.subscribe({
        next: event => {
          if (event instanceof NavigationStart) {
            this.#policy.navigationStarted(
              event.url,
            );
            return;
          }

          if (event instanceof RoutesRecognized) {
            if (event.urlAfterRedirects !== event.url) {
              this.#policy.navigationInterrupted();
            }

            return;
          }

          if (
            event instanceof NavigationCancel ||
            event instanceof NavigationError ||
            event instanceof NavigationSkipped
          ) {
            this.#policy.navigationInterrupted();
          }
        },

        error: () => {
          this.#policy.navigationInterrupted();
        },

        complete: () => {
          this.#policy.navigationInterrupted();
        },
      });

    const browser = this.#document.defaultView;

    const onPageHide = () => {
      this.#policy.destroy();
    };

    browser?.addEventListener(
      'pagehide',
      onPageHide,
    );

    this.#destroyRef.onDestroy(() => {
      subscription.unsubscribe();

      browser?.removeEventListener(
        'pagehide',
        onPageHide,
      );

      this.#policy.destroy();
    });
  }
}
