import {
  APP_BASE_HREF,
  DOCUMENT,
  PathLocationStrategy,
  PlatformLocation,
  type LocationChangeListener,
} from '@angular/common';

import {
  Injectable,
  inject,
} from '@angular/core';

import {
  VERIFICATION_TOKEN_HANDOFF,
} from './verification-bootstrap';

import {
  sanitizeVerificationHistory,
} from './verification-history-adapter';

@Injectable()
export class VerificationLocationStrategy
  extends PathLocationStrategy {

  readonly #document = inject(DOCUMENT);

  readonly #handoff = inject(
    VERIFICATION_TOKEN_HANDOFF,
  );

  constructor() {
    super(
      inject(PlatformLocation),
      inject(APP_BASE_HREF, {
        optional: true,
      }) ?? undefined,
    );
  }

  override onPopState(
    listener: LocationChangeListener,
  ): void {
    super.onPopState(event => {
      const browser = this.#document.defaultView;

      if (browser === null) {
        this.#handoff.discard();
        return;
      }

      const result = sanitizeVerificationHistory(
        browser,
        this.#handoff,
        event.state,
      );

      switch (result.kind) {
        case 'FAILED':
          return;

        case 'SANITIZED':
          listener({
            type: event.type,
            state: result.state,
            hasUAVisualTransition:
              event.hasUAVisualTransition,
          });
          return;

        case 'UNCHANGED':
          listener(event);
          return;
      }
    });
  }
}
