import {
  inject,
  Injectable,
  signal,
} from '@angular/core';

import {
  AuthSessionService,
  type SessionOperationResult,
} from './auth-session.service';

export type AuthStartupStatus =
  | 'NOT_STARTED'
  | 'RUNNING'
  | 'COMPLETED';

const UNAVAILABLE: SessionOperationResult =
  Object.freeze({
    kind: 'UNAVAILABLE',
  });

/**
 * Coordinates the initial authentication restoration
 * attempt for one application instance.
 *
 * Startup does not block public application rendering.
 * Repeated calls share the same operation.
 *
 * Session state, credential validation and generation
 * protection remain owned by AuthSessionService.
 */
@Injectable({
  providedIn: 'root',
})
export class AuthStartupService {
  readonly #session = inject(AuthSessionService);

  readonly #status =
    signal<AuthStartupStatus>('NOT_STARTED');

  readonly status = this.#status.asReadonly();

  readonly #result =
    signal<SessionOperationResult | null>(null);

  readonly result = this.#result.asReadonly();

  #operation: Promise<SessionOperationResult> | null =
    null;

  initialize(): Promise<SessionOperationResult> {
    if (this.#operation !== null) {
      return this.#operation;
    }

    this.#status.set('RUNNING');

    const operation = Promise.resolve()
      .then(() => this.#session.restoreSession())
      .then((result): SessionOperationResult => {
        switch (result?.kind) {
          case 'AUTHENTICATED':
          case 'ANONYMOUS':
          case 'SUPERSEDED':
          case 'CONFLICT':
          case 'RATE_LIMITED':
          case 'UNAVAILABLE':
          case 'INVALID_RESPONSE':
            return Object.freeze({
              kind: result.kind,
            });

          default:
            return UNAVAILABLE;
        }
      })
      .catch(() => UNAVAILABLE)
      .then((outcome) => {
        this.#result.set(outcome);
        this.#status.set('COMPLETED');

        return outcome;
      });

    this.#operation = operation;

    return operation;
  }

  /**
   * Starts restoration without delaying application
   * bootstrap or public guest navigation.
   */
  start(): void {
    void this.initialize();
  }
}
