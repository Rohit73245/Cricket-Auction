import {
  inject,
  Injectable,
} from '@angular/core';

import {
  HttpErrorResponse,
} from '@angular/common/http';

import {
  firstValueFrom,
} from 'rxjs';

import {
  AuthApiService,
} from './auth-api.service';

import {
  AuthStateService,
} from '../state/auth-state.service';

import {
  AuthResponseValidationError,
  parseAccessCredentialsResponse,
} from '../models/auth-response.validation';

import {
  SessionValidationRestrictionService,
} from './session-validation-restriction.service';

export type SessionOperationResult =
  | Readonly<{ kind: 'AUTHENTICATED' }>
  | Readonly<{ kind: 'ANONYMOUS' }>
  | Readonly<{ kind: 'SUPERSEDED' }>
  | Readonly<{ kind: 'CONFLICT' }>
  | Readonly<{ kind: 'RATE_LIMITED' }>
  | Readonly<{ kind: 'UNAVAILABLE' }>
  | Readonly<{ kind: 'INVALID_RESPONSE' }>;

const AUTHENTICATED = Object.freeze({
  kind: 'AUTHENTICATED',
} as const);

const ANONYMOUS = Object.freeze({
  kind: 'ANONYMOUS',
} as const);

const SUPERSEDED = Object.freeze({
  kind: 'SUPERSEDED',
} as const);

const CONFLICT = Object.freeze({
  kind: 'CONFLICT',
} as const);

const RATE_LIMITED = Object.freeze({
  kind: 'RATE_LIMITED',
} as const);

const UNAVAILABLE = Object.freeze({
  kind: 'UNAVAILABLE',
} as const);

const INVALID_RESPONSE = Object.freeze({
  kind: 'INVALID_RESPONSE',
} as const);

interface SessionOperation {
  readonly generation: number;
  readonly promise: Promise<SessionOperationResult>;
}

/**
 * Coordinates initial restoration and access-token refresh
 * within one application instance.
 *
 * No browser credential storage.
 * No automatic retry of refresh requests.
 * No raw HTTP errors exposed through operation results.
 *
 * Login, logout, cross-tab coordination and application
 * bootstrap integration are separate responsibilities.
 */
@Injectable({
  providedIn: 'root',
})
export class AuthSessionService {
  #exclusiveOperation = false;

  /**
   * Runs one explicitly requested session-changing workflow.
   *
   * Requests are rejected while another session operation is
   * pending. They are never queued or automatically retried.
   *
   * The callback must use the HTTP transport directly and must
   * not recursively invoke session coordination methods.
   */
  async runExclusiveSessionOperation<T>(
    operation: () => Promise<T>,
  ): Promise<
    | Readonly<{ kind: 'COMPLETED'; value: T }>
    | Readonly<{ kind: 'BUSY' }>
  > {
    if (
      this.#exclusiveOperation ||
      this.isOperationPending()
    ) {
      return Object.freeze({ kind: 'BUSY' as const });
    }

    this.#exclusiveOperation = true;

    try {
      const value = await operation();

      return Object.freeze({
        kind: 'COMPLETED' as const,
        value,
      });
    } finally {
      this.#exclusiveOperation = false;
    }
  }

  isExclusiveOperationPending(): boolean {
    return this.#exclusiveOperation;
  }

  readonly #api = inject(AuthApiService);

  readonly #state = inject(AuthStateService);

  readonly #validationRestriction = inject(
    SessionValidationRestrictionService,
  );

  private isValidationRestricted(): boolean {
    return this.#validationRestriction.isRestricted(
      this.#state.getSessionLifecycleId(),
    );
  }


  #operation: SessionOperation | null = null;

  // A failed refresh may already have rotated the server
  // cookie. Never automatically repeat that request for
  // the same authenticated session lifecycle.
  #refreshBarrier: Readonly<{
    lifecycleId: number;
    result: SessionOperationResult;
  }> | null = null;

  /**
   * Restore an existing browser session once.
   *
   * Repeated calls share an active restoration operation.
   */
  restoreSession(): Promise<SessionOperationResult> {
    if (this.isValidationRestricted()) {
      return Promise.resolve(UNAVAILABLE);
    }

    if (this.#exclusiveOperation) {
      return Promise.resolve(
        Object.freeze({ kind: 'UNAVAILABLE' as const }),
      );
    }

    if (this.#operation !== null) {
      return this.joinOperation();
    }

    const status = this.#state.status();

    if (status === 'AUTHENTICATED') {
      if (this.#state.getAccessToken() !== null) {
        return Promise.resolve(AUTHENTICATED);
      }

      return this.refreshSession();
    }

    if (status === 'ANONYMOUS') {
      return Promise.resolve(ANONYMOUS);
    }

    if (status !== 'UNINITIALIZED') {
      return Promise.resolve(UNAVAILABLE);
    }

    const generation =
      this.#state.beginRestoration();

    return this.startOperation(
      generation,
      'RESTORE',
    );
  }

  /**
   * Refresh credentials for the currently authenticated
   * account, including when its access token has expired.
   */
  refreshSession(): Promise<SessionOperationResult> {
    if (this.isValidationRestricted()) {
      return Promise.resolve(UNAVAILABLE);
    }

    if (this.#exclusiveOperation) {
      return Promise.resolve(
        Object.freeze({ kind: 'UNAVAILABLE' as const }),
      );
    }

    if (this.#operation !== null) {
      return this.joinOperation();
    }

    if (this.#state.status() !== 'AUTHENTICATED') {
      return Promise.resolve(ANONYMOUS);
    }

    const generation = this.#state.getGeneration();

    const lifecycleId =
      this.#state.getSessionLifecycleId();

    if (lifecycleId === null) {
      return Promise.resolve(UNAVAILABLE);
    }

    if (this.#refreshBarrier !== null) {
      if (this.#refreshBarrier.lifecycleId === lifecycleId) {
        return Promise.resolve(
          this.#refreshBarrier.result,
        );
      }

      this.#refreshBarrier = null;
    }

    return this.startOperation(
      generation,
      'REFRESH',
    );
  }

  /**
   * Obtain usable access credentials.
   *
   * Wait for an active operation before reading the token.
   * Do not return credentials from a superseded operation.
   */
  async getValidAccessToken(): Promise<string | null> {
    if (this.isValidationRestricted()) {
      return null;
    }

    if (this.#exclusiveOperation) {
      return null;
    }

    const activeOperation = this.#operation;

    if (activeOperation !== null) {
      return this.readOperationAccessToken(
        activeOperation,
      );
    }

    const existing = this.#state.getAccessToken();

    if (existing !== null) {
      return existing;
    }

    const status = this.#state.status();

    if (status === 'ANONYMOUS') {
      return null;
    }

    if (status === 'AUTHENTICATED') {
      this.refreshSession();
    } else {
      this.restoreSession();
    }

    const startedOperation = this.#operation;

    if (startedOperation === null) {
      return null;
    }

    return this.readOperationAccessToken(
      startedOperation,
    );
  }

  /**
   * Bind token retrieval to the exact operation that
   * established or refreshed the authenticated session.
   *
   * Successful state transitions advance the generation
   * exactly once. Any additional transition supersedes
   * this credential retrieval, even for the same account.
   */
  private async readOperationAccessToken(
    operation: SessionOperation,
  ): Promise<string | null> {
    if (
      !this.#state.isCurrentGeneration(
        operation.generation,
      )
    ) {
      return null;
    }

    const result = await operation.promise;

    if (this.isValidationRestricted()) {
      return null;
    }

    if (result.kind !== 'AUTHENTICATED') {
      return null;
    }

    const expectedGeneration =
      operation.generation + 1;

    if (
      !this.#state.isCurrentGeneration(
        expectedGeneration,
      )
    ) {
      return null;
    }

    return this.#state.getAccessToken();
  }

  /**
   * Allows later authentication workflows to wait until
   * this coordinator has finished its current HTTP work.
   *
   * Waiting alone is not a global authentication lock.
   */
  async waitForIdle(): Promise<void> {
    while (this.#operation !== null) {
      await this.#operation.promise;
    }
  }

  isOperationPending(): boolean {
    return this.#operation !== null;
  }

  private joinOperation(): Promise<SessionOperationResult> {
    const operation = this.#operation;

    if (operation === null) {
      return Promise.resolve(UNAVAILABLE);
    }

    if (
      !this.#state.isCurrentGeneration(
        operation.generation,
      )
    ) {
      return Promise.resolve(SUPERSEDED);
    }

    return operation.promise;
  }

  private startOperation(
    generation: number,
    mode: 'RESTORE' | 'REFRESH',
  ): Promise<SessionOperationResult> {
    // Defer execution until the shared operation has
    // been registered, including for synchronous mocks.
    const promise = Promise.resolve()
      .then(() => this.execute(
        generation,
        mode,
      ))
      .finally(() => {
        if (this.#operation?.promise === promise) {
          this.#operation = null;
        }
      });

    this.#operation = {
      generation,
      promise,
    };

    return promise;
  }

  private async execute(
    generation: number,
    mode: 'RESTORE' | 'REFRESH',
  ): Promise<SessionOperationResult> {
    if (!this.#state.isCurrentGeneration(generation)) {
      return SUPERSEDED;
    }

    const lifecycleId =
      this.#state.getSessionLifecycleId();

    try {
      let response;

      if (mode === 'RESTORE') {
        response = await firstValueFrom(
          this.#api.refresh(),
        );
      } else {
        const signedEvidence =
          this.#state.getAccessTokenForRefresh();

        if (signedEvidence === null) {
          throw new AuthResponseValidationError();
        }

        response = await firstValueFrom(
          this.#api.refreshBound(signedEvidence),
        );
      }

      const receivedAt = Date.now();

      if (!this.#state.isCurrentGeneration(generation)) {
        this.blockSupersededRefresh(mode, lifecycleId);
        return SUPERSEDED;
      }

      const credentials =
        parseAccessCredentialsResponse(response);

      if (credentials.accessToken.length > 4096) {
        throw new AuthResponseValidationError();
      }

      if (mode === 'RESTORE') {
        const account = await firstValueFrom(
          this.#api.me(credentials.accessToken),
        );

        if (!this.#state.isCurrentGeneration(generation)) {
          return SUPERSEDED;
        }

        if (account.id !== credentials.userId) {
          throw new AuthResponseValidationError();
        }

        return this.#state.establishSession(
          generation,
          credentials,
          account,
          receivedAt,
        )
          ? AUTHENTICATED
          : SUPERSEDED;
      }

      const account = this.#state.account();

      if (
        account === null ||
        account.id !== credentials.userId
      ) {
        throw new AuthResponseValidationError();
      }

      return this.#state.replaceCredentials(
        generation,
        credentials,
        receivedAt,
      )
        ? AUTHENTICATED
        : SUPERSEDED;
    } catch (error: unknown) {
      if (!this.#state.isCurrentGeneration(generation)) {
        this.blockSupersededRefresh(mode, lifecycleId);
        return SUPERSEDED;
      }

      const result = this.classifyFailure(error);

      if (
        mode === 'REFRESH' &&
        (
          result.kind === 'UNAVAILABLE' ||
          result.kind === 'CONFLICT' ||
          result.kind === 'RATE_LIMITED'
        )
      ) {
        if (lifecycleId !== null) {
          this.#refreshBarrier = Object.freeze({
            lifecycleId,
            result,
          });
        }
      }

      // Initial restoration cannot leave the application
      // permanently in the RESTORING state.
      //
      // During refresh, authentication rejection and
      // invalid responses invalidate local authentication.
      //
      // Transient failures preserve the existing state.
      // Expired credentials remain inaccessible.
      if (
        mode === 'RESTORE' ||
        result.kind === 'ANONYMOUS' ||
        result.kind === 'INVALID_RESPONSE'
      ) {
        this.#state.finishAsAnonymous(generation);
      }

      return result;
    }
  }

  private blockSupersededRefresh(
    mode: 'RESTORE' | 'REFRESH',
    lifecycleId: number | null,
  ): void {
    // A superseded request may have rotated the cookie.
    // Block further refreshes only for the same lifecycle.
    if (
      mode === 'REFRESH' &&
      lifecycleId !== null &&
      this.#state.getSessionLifecycleId() === lifecycleId
    ) {
      this.#refreshBarrier = Object.freeze({
        lifecycleId,
        result: UNAVAILABLE,
      });
    }
  }

  private classifyFailure(
    error: unknown,
  ): SessionOperationResult {
    if (error instanceof AuthResponseValidationError) {
      return INVALID_RESPONSE;
    }

    if (error instanceof HttpErrorResponse) {
      switch (error.status) {
        case 401:
          return ANONYMOUS;

        case 409:
          return CONFLICT;

        case 429:
          return RATE_LIMITED;

        default:
          return UNAVAILABLE;
      }
    }

    return UNAVAILABLE;
  }
}
