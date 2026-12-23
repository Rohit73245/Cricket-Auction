import { AuthRecoveryService } from './auth-recovery.service';
import { HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable, Injector } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';
import { AuthStateService } from '../state/auth-state.service';

import {
  AuthResponseValidationError,
  parseAccessCredentialsResponse,
} from '../models/auth-response.validation';

import type {
  LoginRequest,
  OwnAccountResponse,
  RegisterRequest,
} from '../models/auth.models';

import {
  PRODUCTION_COORDINATED_AUTH,
} from '../config/production-coordinated-auth.config';

import {
  ProductionAuthContextService,
} from './production-auth-context.service';

import {
  CoordinatedEmailLoginOrchestrationService,
} from './coordinated-email-login-orchestration.service';

export type AuthWorkflowFailureKind =
  | 'BUSY'
  | 'ALREADY_AUTHENTICATED'
  | 'NOT_INITIALIZED'
  | 'INVALID_REQUEST'
  | 'INVALID_CREDENTIALS'
  | 'FORBIDDEN'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'INVALID_RESPONSE'
  | 'SUPERSEDED'
  | 'SESSION_CLEANUP_UNCONFIRMED'
  | 'UNAVAILABLE';

export type AuthWorkflowFailure = Readonly<{
  kind: AuthWorkflowFailureKind;
}>;

export type RegistrationWorkflowResult =
  | Readonly<{
      kind: 'REGISTERED';
      account: OwnAccountResponse;
    }>
  | AuthWorkflowFailure;

export type LoginWorkflowResult =
  | Readonly<{
      kind: 'AUTHENTICATED';
      account: OwnAccountResponse;
      sessionLifecycleId: number;
    }>
  | AuthWorkflowFailure;

function failure(
  kind: AuthWorkflowFailureKind,
): AuthWorkflowFailure {
  return Object.freeze({ kind });
}

function mapWorkflowFailure(
  error: unknown,
  operation: 'register' | 'login' | 'account',
): AuthWorkflowFailure {
  if (error instanceof AuthResponseValidationError) {
    return failure('INVALID_RESPONSE');
  }

  if (!(error instanceof HttpErrorResponse)) {
    return failure('UNAVAILABLE');
  }

  switch (error.status) {
    case 400:
      return failure('INVALID_REQUEST');

    case 401:
      return failure(
        operation === 'login'
          ? 'INVALID_CREDENTIALS'
          : 'UNAVAILABLE',
      );

    case 403:
      return failure('FORBIDDEN');

    case 409:
      return failure('CONFLICT');

    case 429:
      return failure('RATE_LIMITED');

    default:
      return failure('UNAVAILABLE');
  }
}

@Injectable({
  providedIn: 'root',
})
export class AuthWorkflowService {
  readonly #injector = inject(Injector);

  readonly #productionCoordinated = inject(
    PRODUCTION_COORDINATED_AUTH,
  );

  readonly #api = inject(AuthApiService);
  readonly #session = inject(AuthSessionService);
  readonly #state = inject(AuthStateService);
  readonly #recovery = inject(AuthRecoveryService);

  /**
   * Registration creates an account but does not establish
   * an authenticated browser session.
   */
  async register(
    request: RegisterRequest,
  ): Promise<RegistrationWorkflowResult> {
    const result =
      await this.#session.runExclusiveSessionOperation(
        async (): Promise<RegistrationWorkflowResult> => {
          const blocked = this.checkAnonymousState();

          if (blocked !== null) {
            return blocked;
          }

          const generation = this.#state.getGeneration();

          try {
            const account = await firstValueFrom(
              this.#api.register({
                fullName: request.fullName,
                username: request.username,
                email: request.email,
                password: request.password,
                confirmPassword: request.confirmPassword,
              }),
            );

            if (
              this.#state.getGeneration() !== generation
            ) {
              return failure('SUPERSEDED');
            }

            return Object.freeze({
              kind: 'REGISTERED' as const,
              account: Object.freeze({ ...account }),
            });
          } catch (error: unknown) {
            if (
              this.#state.getGeneration() !== generation
            ) {
              return failure('SUPERSEDED');
            }

            return mapWorkflowFailure(error, 'register');
          }
        },
      );

    if (result.kind === 'BUSY') {
      return failure('BUSY');
    }

    return result.value;
  }

  /**
   * Login establishes a session only after the account
   * response has been retrieved and identity-checked.
   */
  async login(
    request: LoginRequest,
  ): Promise<LoginWorkflowResult> {
    const result =
      await this.#session.runExclusiveSessionOperation(
        async (): Promise<LoginWorkflowResult> => {
          const blocked = this.checkAnonymousState();

          if (blocked !== null) {
            return blocked;
          }

          const generation =
            this.#state.beginAuthentication();

          if (this.#productionCoordinated) {
            return this.executeCoordinatedLogin(
              generation,
              request,
            );
          }

          let recoveryToken: string | null = null;

          const executeLogin =
            async (): Promise<LoginWorkflowResult> => {
              try {
                const response = await firstValueFrom(
                  this.#api.login({
                    identifier: request.identifier,
                    password: request.password,
                  }),
                );

                const credentials =
                  parseAccessCredentialsResponse(response);

                recoveryToken = credentials.accessToken;

                const receivedAt = Date.now();

                if (
                  this.#state.getGeneration() !== generation
                ) {
                  return failure('SUPERSEDED');
                }

                const account = await firstValueFrom(
                  this.#api.me(credentials.accessToken),
                );

                if (
                  this.#state.getGeneration() !== generation
                ) {
                  return failure('SUPERSEDED');
                }

                if (account.id !== credentials.userId) {
                  this.#state.finishAsAnonymous(generation);

                  return failure('INVALID_RESPONSE');
                }

                const established =
                  this.#state.establishSession(
                    generation,
                    credentials,
                    account,
                    receivedAt,
                  );

                if (!established) {
                  return failure('SUPERSEDED');
                }

                const sessionLifecycleId =
                  this.#state.getSessionLifecycleId();

                if (
                  sessionLifecycleId === null ||
                  !Number.isSafeInteger(sessionLifecycleId)
                ) {
                  return failure('SUPERSEDED');
                }

                return Object.freeze({
                  kind: 'AUTHENTICATED' as const,
                  account: Object.freeze({ ...account }),
                  sessionLifecycleId,
                });
              } catch (error: unknown) {
                if (
                  this.#state.getGeneration() !== generation
                ) {
                  return failure('SUPERSEDED');
                }

                this.#state.finishAsAnonymous(generation);

                // A failure after credentials were issued
                // must not be presented as a bad password.
                return mapWorkflowFailure(
                  error,
                  recoveryToken === null
                    ? 'login'
                    : 'account',
                );
              }
            };

          const outcome = await executeLogin();

          if (
            outcome.kind !== 'AUTHENTICATED' &&
            recoveryToken !== null
          ) {
            const confirmed =
              await this.compensateFailedLogin(
                recoveryToken,
              );

            if (!confirmed) {
              this.#recovery.requireRecovery(recoveryToken);
              return failure(
                'SESSION_CLEANUP_UNCONFIRMED',
              );
            }
          }

          return outcome;
        },
      );

    if (result.kind === 'BUSY') {
      return failure('BUSY');
    }

    return result.value;
  }

  /**
   * Attempts revocation using only the access token
   * issued by the unsuccessful login workflow.
   *
   * Never retries or modifies local session state.
   */
  private async executeCoordinatedLogin(
    generation: number,
    request: LoginRequest,
  ): Promise<LoginWorkflowResult> {
    const current = (): boolean =>
      this.#state.isCurrentGeneration(generation) &&
      this.#state.status() === 'ANONYMOUS' &&
      this.#state.getSessionLifecycleId() === null;

    try {
      if (!current() || this.#recovery.required()) {
        return failure('SESSION_CLEANUP_UNCONFIRMED');
      }

      const context = this.#injector.get(
        ProductionAuthContextService,
      );

      if (!await context.prepare(generation)) {
        return failure(
          !current()
            ? 'SUPERSEDED'
            : this.#recovery.required()
              ? 'SESSION_CLEANUP_UNCONFIRMED'
              : 'UNAVAILABLE',
        );
      }

      if (!current()) {
        return failure('SUPERSEDED');
      }

      if (this.#recovery.required()) {
        return failure('SESSION_CLEANUP_UNCONFIRMED');
      }

      const orchestration = this.#injector.get(
        CoordinatedEmailLoginOrchestrationService,
      );

      const outcome = await orchestration.execute(
        generation,
        request.identifier,
        request.password,
      );

      switch (outcome.kind) {
        case 'INVALID_CREDENTIALS':
          return failure('INVALID_CREDENTIALS');

        case 'BUSY':
          return failure('BUSY');

        case 'SUPERSEDED':
          return failure('SUPERSEDED');

        case 'BLOCKED':
        case 'RECOVERY_REQUIRED':
        case 'UNCONFIRMED':
          return failure('SESSION_CLEANUP_UNCONFIRMED');

        case 'EXECUTION_RESULT': {
          const result = outcome.result;

          if (
            result.kind === 'COMPLETED' &&
            result.value.kind === 'SESSION_FINALIZED'
          ) {
            const account = this.#state.account();

            const lifecycleId =
              this.#state.getSessionLifecycleId();

            if (
              account !== null &&
              this.#state.status() === 'AUTHENTICATED' &&
              this.#state.getGeneration() === generation + 1 &&
              lifecycleId === generation + 1 &&
              account.id === result.value.session.userId &&
              this.#state.getServerSessionId() ===
                result.value.session.sessionId &&
              !this.#recovery.required()
            ) {
              return Object.freeze({
                kind: 'AUTHENTICATED' as const,
                account: Object.freeze({ ...account }),
                sessionLifecycleId: lifecycleId,
              });
            }

            return failure('SUPERSEDED');
          }

          if (result.kind === 'BUSY') {
            return failure('BUSY');
          }

          return failure(
            current()
              ? 'UNAVAILABLE'
              : 'SUPERSEDED',
          );
        }

        default:
          return failure('UNAVAILABLE');
      }
    } catch {
      // Coordinated execution owns unresolved recovery.
      // Never invoke legacy logout or login compensation.
      return failure(
        this.#recovery.required()
          ? 'SESSION_CLEANUP_UNCONFIRMED'
          : current()
            ? 'UNAVAILABLE'
            : 'SUPERSEDED',
      );
    }
  }

  private async compensateFailedLogin(
    accessToken: string,
  ): Promise<boolean> {
    try {
      await firstValueFrom(
        this.#api.logout(accessToken),
      );

      return true;
    } catch {
      return false;
    }
  }

  private checkAnonymousState():
    AuthWorkflowFailure | null {
    switch (this.#state.status()) {
      case 'AUTHENTICATED':
        return failure('ALREADY_AUTHENTICATED');

      case 'UNINITIALIZED':
        return failure('NOT_INITIALIZED');

      case 'RESTORING':
        return failure('BUSY');

      case 'ANONYMOUS':
        return this.#recovery.required()
          ? failure('SESSION_CLEANUP_UNCONFIRMED')
          : null;
    }
  }
}
