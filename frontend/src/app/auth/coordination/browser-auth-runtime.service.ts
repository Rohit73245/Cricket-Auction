import {
  DOCUMENT,
  DestroyRef,
  Injectable,
  PLATFORM_ID,
  inject,
  signal,
} from '@angular/core';

import {
  isPlatformBrowser,
} from '@angular/common';

import {
  createBrowserAuthRuntime,
  type BrowserAuthRuntimeResult,
} from './browser-auth-runtime';

const UNAVAILABLE = Object.freeze({
  kind: 'UNAVAILABLE' as const,
});

@Injectable({ providedIn: 'root' })
export class BrowserAuthRuntimeService {
  readonly #document = inject(DOCUMENT);
  readonly #platform = inject(PLATFORM_ID);
  readonly #destroyRef = inject(DestroyRef);

  readonly #revision = signal(0n);

  readonly invalidationRevision =
    this.#revision.asReadonly();

  #result: BrowserAuthRuntimeResult | null = null;
  #closed = false;

  constructor() {
    this.#destroyRef.onDestroy(() => this.close());
  }

  initialize(): BrowserAuthRuntimeResult {
    if (this.#closed) {
      return UNAVAILABLE;
    }

    if (this.#result !== null) {
      return this.#result;
    }

    if (!isPlatformBrowser(this.#platform)) {
      this.#result = UNAVAILABLE;
      return this.#result;
    }

    try {
      this.#result = createBrowserAuthRuntime(
        this.#document.defaultView,
        () => {
          if (!this.#closed) {
            this.#revision.update(value => value + 1n);
          }
        },
      );
    } catch {
      this.#result = UNAVAILABLE;
    }

    return this.#result;
  }

  isCurrent(revision: bigint): boolean {
    return (
      !this.#closed &&
      this.#result?.kind === 'AVAILABLE' &&
      this.#revision() === revision
    );
  }

  close(): void {
    if (this.#closed) {
      return;
    }

    this.#closed = true;

    const previous = this.#result;
    this.#result = UNAVAILABLE;

    this.#revision.update(value => value + 1n);

    if (previous?.kind === 'AVAILABLE') {
      previous.runtime.close();
    }
  }
}
