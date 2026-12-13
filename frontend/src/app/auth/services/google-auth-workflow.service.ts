import { AuthRecoveryService } from './auth-recovery.service';
import {
  Injectable,
  inject,
} from '@angular/core';

import { HttpErrorResponse } from '@angular/common/http';

import { firstValueFrom } from 'rxjs';

import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';
import { AuthStateService } from '../state/auth-state.service';

import {
  AuthResponseValidationError,
  parseGoogleChallengeResponse,
  parseGoogleAuthenticationResponse,
  parseGoogleEnrollmentResponse,
  takeEnrollmentRecoveryCredential,
  parseOwnAccountResponse,
} from '../models/auth-response.validation';

import type {
  OwnAccountResponse,
} from '../models/auth.models';

import {
  isValidRegistrationFullName,
  isValidRegistrationUsername,
} from '../validation/registration-validation.policy';

export type GoogleWorkflowFailureKind =
  | 'BUSY'
  | 'NOT_INITIALIZED'
  | 'ALREADY_AUTHENTICATED'
  | 'INVALID_REQUEST'
  | 'INVALID_CREDENTIALS'
  | 'FORBIDDEN'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'INVALID_RESPONSE'
  | 'SUPERSEDED'
  | 'EXPIRED'
  | 'SESSION_CLEANUP_UNCONFIRMED'
  | 'UNAVAILABLE';

export type GoogleWorkflowFailure = Readonly<{
  kind: GoogleWorkflowFailureKind;
}>;

export type GoogleChallengeResult =
  | Readonly<{
      kind: 'CHALLENGE_READY';
      nonce: string;
      expiresAt: string;
    }>
  | GoogleWorkflowFailure;

export type GoogleAuthenticationResult =
  | Readonly<{
      kind: 'AUTHENTICATED';
      account: OwnAccountResponse;
      sessionLifecycleId: number;
    }>
  | Readonly<{
      kind: 'REGISTRATION_REQUIRED';
      enrollmentIdentity: GoogleEnrollmentIdentity;
      fullName: string | null;
      expiresAt: string;
    }>
  | GoogleWorkflowFailure;

export type GoogleEnrollmentResult =
  | Readonly<{
      kind: 'AUTHENTICATED';
      account: OwnAccountResponse;
      sessionLifecycleId: number;
    }>
  | GoogleWorkflowFailure;

export type GoogleEnrollmentIdentity = symbol;

interface PendingGoogleEnrollment {
  readonly identity: GoogleEnrollmentIdentity;
  readonly token: string;
  readonly fullName: string | null;
  readonly expiresAt: number;
  readonly generation: number;
  readonly attempt: number;
}

interface PendingGoogleChallenge {
  readonly nonce: string;
  readonly expiresAt: number;
  readonly generation: number;
  readonly attempt: number;
}

function failure(
  kind: GoogleWorkflowFailureKind,
): GoogleWorkflowFailure {
  return Object.freeze({ kind });
}

function mapGoogleFailure(
  error: unknown,
): GoogleWorkflowFailure {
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
      return failure('INVALID_CREDENTIALS');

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

/**
 * Coordinates explicitly requested Google authentication.
 *
 * Challenge and enrollment credentials remain in memory.
 * No automatic retry or browser credential persistence.
 */
@Injectable({
  providedIn: 'root',
})
export class GoogleAuthWorkflowService {
  readonly #api = inject(AuthApiService);
  readonly #session = inject(AuthSessionService);
  readonly #state = inject(AuthStateService);
  readonly #recovery = inject(AuthRecoveryService);

  #attempt = 0;

  #attemptOwner: symbol | null = null;

  #challenge: PendingGoogleChallenge | null = null;

  #enrollment: PendingGoogleEnrollment | null = null;

  cancel(): void {
    this.#attemptOwner = null;
    this.#attempt += 1;
    this.#challenge = null;
    this.#enrollment = null;
  }

  cancelOwnedAttempt(owner: symbol): boolean {
    if (
      typeof owner !== 'symbol' ||
      this.#attemptOwner !== owner
    ) {
      return false;
    }

    this.cancel();

    return true;
  }

  async requestChallenge(
    owner?: symbol,
  ): Promise<GoogleChallengeResult> {
    const operation =
      await this.#session.runExclusiveSessionOperation(
        async (): Promise<GoogleChallengeResult> => {
          const blocked = this.#checkAnonymousState();

          if (blocked) {
            return blocked;
          }

          if (
            owner !== undefined &&
            typeof owner !== 'symbol'
          ) {
            return failure('INVALID_REQUEST');
          }

          if (
            owner !== undefined &&
            this.getPendingEnrollment() !== null
          ) {
            return failure('CONFLICT');
          }

          this.cancel();

          this.#attemptOwner = owner ?? null;

          const attempt = this.#attempt;
          const generation = this.#state.getGeneration();

          try {
            const response = parseGoogleChallengeResponse(
              await firstValueFrom(
                this.#api.googleChallenge(),
              ),
            );

            if (!this.#isCurrent(attempt, generation)) {
              return failure('SUPERSEDED');
            }

            const expiresAt = Date.parse(response.expiresAt);

            if (!Number.isFinite(expiresAt)) {
              return failure('INVALID_RESPONSE');
            }

            if (expiresAt <= Date.now()) {
              return failure('EXPIRED');
            }

            this.#challenge = Object.freeze({
              nonce: response.nonce,
              expiresAt,
              generation,
              attempt,
            });

            return Object.freeze({
              kind: 'CHALLENGE_READY' as const,
              nonce: response.nonce,
              expiresAt: response.expiresAt,
            });
          } catch (error) {
            if (!this.#isCurrent(attempt, generation)) {
              return failure('SUPERSEDED');
            }

            return mapGoogleFailure(error);
          }
        },
      );

    return operation.kind === 'BUSY'
      ? failure('BUSY')
      : operation.value;
  }

  async authenticate(
    credential: string,
    expectedNonce: string,
  ): Promise<GoogleAuthenticationResult> {
    const operation =
      await this.#session.runExclusiveSessionOperation(
        async (): Promise<GoogleAuthenticationResult> => {
          const blocked = this.#checkAnonymousState();

          if (blocked) {
            return blocked;
          }

          const challenge = this.#challenge;

          if (
            challenge === null ||
            !this.#isCurrent(
              challenge.attempt,
              challenge.generation,
            )
          ) {
            this.#challenge = null;
            return failure('SUPERSEDED');
          }

          if (challenge.nonce !== expectedNonce) {
            return failure('SUPERSEDED');
          }

          this.#challenge = null;

          if (challenge.expiresAt <= Date.now()) {
            return failure('EXPIRED');
          }

          if (
            typeof credential !== 'string' ||
            credential.length === 0 ||
            credential.length > 16384 ||
            !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$(?![\s\S])/.test(
              credential,
            )
          ) {
            return failure('INVALID_REQUEST');
          }

          const attempt = challenge.attempt;

          const generation =
            this.#state.beginAuthentication();

          let recoveryToken: string | null = null;

          const execute =
            async (): Promise<GoogleAuthenticationResult> => {
              try {
                const response =
                  parseGoogleAuthenticationResponse(
                    await firstValueFrom(
                      this.#api.googleLogin({
                        credential,
                        nonce: challenge.nonce,
                      }),
                    ),
                  );

                const receivedAt = Date.now();

                if (response.status === 'AUTHENTICATED') {
                  recoveryToken = response.accessToken;
                }

                if (!this.#isCurrent(attempt, generation)) {
                  return failure('SUPERSEDED');
                }

                if (
                  response.status === 'REGISTRATION_REQUIRED'
                ) {
                  const expiresAt = Date.parse(
                    response.expiresAt,
                  );

                  if (!Number.isFinite(expiresAt)) {
                    return failure('INVALID_RESPONSE');
                  }

                  if (expiresAt <= receivedAt) {
                    return failure('EXPIRED');
                  }

                  this.#enrollment = Object.freeze({
                    identity: Symbol('google-enrollment'),
                    token: response.token,
                    fullName: response.fullName,
                    expiresAt,
                    generation,
                    attempt,
                  });

                  this.#attemptOwner = null;

                  return Object.freeze({
                    kind: 'REGISTRATION_REQUIRED' as const,
                    enrollmentIdentity: this.#enrollment.identity,
                    fullName: response.fullName,
                    expiresAt: response.expiresAt,
                  });
                }

                const credentials = Object.freeze({
                  userId: response.userId,
                  accessToken: response.accessToken,
                  tokenType: response.tokenType,
                  expiresIn: response.expiresIn,
                });

                const account = parseOwnAccountResponse(
                  await firstValueFrom(
                    this.#api.me(credentials.accessToken),
                  ),
                );

                if (!this.#isCurrent(attempt, generation)) {
                  return failure('SUPERSEDED');
                }

                if (account.id !== credentials.userId) {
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
              } catch (error) {
                if (!this.#isCurrent(attempt, generation)) {
                  return failure('SUPERSEDED');
                }

                const result = mapGoogleFailure(error);

                if (
                  recoveryToken !== null &&
                  result.kind === 'INVALID_CREDENTIALS'
                ) {
                  return failure('UNAVAILABLE');
                }

                return result;
              }
            };

          const outcome = await execute();

          if (
            outcome.kind !== 'AUTHENTICATED' &&
            outcome.kind !== 'REGISTRATION_REQUIRED'
          ) {
            if (this.#isCurrent(attempt, generation)) {
              this.#state.finishAsAnonymous(generation);
            }

            if (recoveryToken !== null) {
              try {
                await firstValueFrom(
                  this.#api.logout(recoveryToken),
                );
              } catch {
                this.#recovery.requireRecovery(recoveryToken);
                return failure(
                  'SESSION_CLEANUP_UNCONFIRMED',
                );
              }
            }
          }

          return outcome;
        },
      );

    return operation.kind === 'BUSY'
      ? failure('BUSY')
      : operation.value;
  }

  async completeEnrollment(
    username: string,
    fallbackFullName?: string,
    expectedIdentity?: GoogleEnrollmentIdentity,
  ): Promise<GoogleEnrollmentResult> {
    const operation =
      await this.#session.runExclusiveSessionOperation(
        async (): Promise<GoogleEnrollmentResult> => {
          const blocked = this.#checkAnonymousState();

          if (blocked) {
            return blocked;
          }

          const enrollment = this.#enrollment;

          if (
            expectedIdentity !== undefined &&
            (
              typeof expectedIdentity !== 'symbol' ||
              enrollment?.identity !== expectedIdentity
            )
          ) {
            return failure('SUPERSEDED');
          }

          if (
            enrollment === null ||
            !this.#isCurrent(
              enrollment.attempt,
              enrollment.generation,
            )
          ) {
            this.#enrollment = null;
            return failure('SUPERSEDED');
          }

          if (enrollment.expiresAt <= Date.now()) {
            this.#enrollment = null;
            return failure('EXPIRED');
          }

          if (!isValidRegistrationUsername(username)) {
            return failure('INVALID_REQUEST');
          }

          let fullName: string | undefined;

          if (enrollment.fullName === null) {
            if (
              !isValidRegistrationFullName(fallbackFullName)
            ) {
              return failure('INVALID_REQUEST');
            }

            fullName = fallbackFullName.trim();
          }

          const attempt = enrollment.attempt;

          const generation =
            this.#state.beginAuthentication();

          this.#enrollment = null;

          let recoveryToken: string | null = null;
          let retryAllowed = false;

          const execute =
            async (): Promise<GoogleEnrollmentResult> => {
              try {
                const response =
                  parseGoogleEnrollmentResponse(
                    await firstValueFrom(
                      this.#api.googleEnrollment({
                        token: enrollment.token,
                        username,
                        ...(fullName === undefined
                          ? {}
                          : { fullName }),
                      }),
                    ),
                  );

                const receivedAt = Date.now();

                recoveryToken = response.accessToken;

                if (!this.#isCurrent(attempt, generation)) {
                  return failure('SUPERSEDED');
                }

                const credentials = Object.freeze({
                  userId: response.userId,
                  accessToken: response.accessToken,
                  tokenType: response.tokenType,
                  expiresIn: response.expiresIn,
                });

                const account = response.account;

                if (
                  account.id !== credentials.userId ||
                  account.username.toLowerCase() !==
                    username.toLowerCase() ||
                  account.fullName !==
                    (enrollment.fullName ?? fullName)
                ) {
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
              } catch (error) {
                const recoveryCredential =
                  takeEnrollmentRecoveryCredential(error);

                if (
                  recoveryToken === null &&
                  recoveryCredential !== null
                ) {
                  recoveryToken = recoveryCredential;
                }

                if (!this.#isCurrent(attempt, generation)) {
                  return failure('SUPERSEDED');
                }

                const result = mapGoogleFailure(error);

                retryAllowed =
                  recoveryToken === null &&
                  error instanceof HttpErrorResponse &&
                  (
                    error.status === 409 ||
                    error.status === 429
                  );

                if (
                  result.kind === 'INVALID_CREDENTIALS'
                ) {
                  return failure('EXPIRED');
                }

                return result;
              }
            };

          const outcome = await execute();

          if (outcome.kind === 'AUTHENTICATED') {
            return outcome;
          }

          if (
            retryAllowed &&
            this.#isCurrent(attempt, generation) &&
            enrollment.expiresAt > Date.now()
          ) {
            this.#enrollment = Object.freeze({
              ...enrollment,
              generation,
            });
          } else if (
            this.#isCurrent(attempt, generation)
          ) {
            this.#state.finishAsAnonymous(generation);
          }

          if (recoveryToken !== null) {
            try {
              await firstValueFrom(
                this.#api.logout(recoveryToken),
              );
            } catch {
              this.#recovery.requireRecovery(recoveryToken);
              return failure(
                'SESSION_CLEANUP_UNCONFIRMED',
              );
            }
          }

          return outcome;
        },
      );

    return operation.kind === 'BUSY'
      ? failure('BUSY')
      : operation.value;
  }

  getPendingEnrollment(): Readonly<{
    fullName: string | null;
    expiresAt: string;
  }> | null {
    const enrollment = this.#enrollment;

    if (
      enrollment === null ||
      !this.#isCurrent(
        enrollment.attempt,
        enrollment.generation,
      ) ||
      enrollment.expiresAt <= Date.now()
    ) {
      this.#enrollment = null;
      return null;
    }

    return Object.freeze({
      fullName: enrollment.fullName,
      expiresAt: new Date(
        enrollment.expiresAt,
      ).toISOString(),
    });
  }

  getPendingEnrollmentIdentity():
    GoogleEnrollmentIdentity | null {
    if (this.getPendingEnrollment() === null) {
      return null;
    }

    return this.#enrollment?.identity ?? null;
  }

  hasPendingChallenge(): boolean {
    const challenge = this.#challenge;

    if (
      challenge === null ||
      !this.#isCurrent(
        challenge.attempt,
        challenge.generation,
      ) ||
      challenge.expiresAt <= Date.now()
    ) {
      this.#challenge = null;
      return false;
    }

    return true;
  }

  #isCurrent(
    attempt: number,
    generation: number,
  ): boolean {
    return (
      attempt === this.#attempt &&
      this.#state.isCurrentGeneration(generation) &&
      this.#state.status() === 'ANONYMOUS'
    );
  }

  #checkAnonymousState(): GoogleWorkflowFailure | null {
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
