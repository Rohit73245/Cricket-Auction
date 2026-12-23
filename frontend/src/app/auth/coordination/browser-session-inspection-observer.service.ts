import { DOCUMENT } from '@angular/common';
import { AuthStateService } from '../state/auth-state.service';
import { DestroyRef, Injectable, Injector, effect, inject, untracked } from '@angular/core';

import { PRODUCTION_COORDINATED_AUTH } from '../config/production-coordinated-auth.config';

import { AutomaticSessionInspectionService } from '../services/automatic-session-inspection.service';

import { BrowserAuthRuntimeService } from './browser-auth-runtime.service';

import { BrowserSessionInspectionQueue } from './browser-session-inspection-queue';

/**
 * Observes runtime invalidation and bounded visible-browser probes.
 *
 * No credential access, storage writes, session restoration,
 * logout execution or mutation replay.
 */
@Injectable({ providedIn: 'root' })
export class BrowserSessionInspectionObserver {
  readonly #enabled = inject(PRODUCTION_COORDINATED_AUTH);

  readonly #runtime = inject(BrowserAuthRuntimeService);

  readonly #inspection = inject(AutomaticSessionInspectionService);

  readonly #injector = inject(Injector);
  readonly #destroyRef = inject(DestroyRef);

  readonly #document = inject(DOCUMENT);
  readonly #state = inject(AuthStateService);
  #interval: ReturnType<typeof setInterval> | null = null;

  readonly #probe = () => {
    if (
      !this.#closed &&
      this.#document.visibilityState === 'visible' &&
      this.#state.status() === 'AUTHENTICATED'
    ) {
      this.#queue.probe(this.#runtime.invalidationRevision());
    }
  };

  readonly #visibility = () => {
    this.stopPeriodic();
    if (!this.#closed && this.#document.visibilityState === 'visible') {
      this.#probe();
      this.#interval = setInterval(this.#probe, 15000);
    }
  };

  private stopPeriodic(): void {
    if (this.#interval !== null) {
      clearInterval(this.#interval);
      this.#interval = null;
    }
  }

  #started = false;
  #closed = false;

  readonly #queue = new BrowserSessionInspectionQueue(async (revision, scheduled) => {
    if (this.#closed || !this.#runtime.isCurrent(revision)) {
      return 'SUPERSEDED';
    }

    if (scheduled) {
      if (this.#document.visibilityState !== 'visible' || this.#state.status() !== 'AUTHENTICATED')
        return 'NOT_ELIGIBLE';
      return this.#inspection.inspect(revision, true);
    }
    return this.#inspection.inspect(revision);
  });

  constructor() {
    this.#destroyRef.onDestroy(() => {
      this.#closed = true;
      this.#queue.dispose();
      this.stopPeriodic();
      this.#document.removeEventListener('visibilitychange', this.#visibility);
      this.#document.defaultView?.removeEventListener('focus', this.#probe);
    });
  }

  start(): void {
    if (!this.#enabled || this.#started || this.#closed) {
      return;
    }

    this.#started = true;
    const browser = this.#document.defaultView;
    if (browser !== null) {
      this.#document.addEventListener('visibilitychange', this.#visibility);
      browser.addEventListener('focus', this.#probe);
      this.#visibility();
    }

    effect(
      () => {
        const revision = this.#runtime.invalidationRevision();

        untracked(() => {
          if (!this.#closed && revision > 0n) {
            this.#queue.notify(revision);
          }
        });
      },
      {
        injector: this.#injector,
      },
    );
  }
}
