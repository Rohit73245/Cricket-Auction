import {
  DestroyRef,
  inject,
  Injectable,
  signal,
} from '@angular/core';

import {
  HttpErrorResponse,
} from '@angular/common/http';

import {
  Subscription,
  timer,
} from 'rxjs';

import {
  AuthApiService,
} from './auth-api.service';

export const USERNAME_AVAILABILITY_DEBOUNCE_MS = 500;

export type UsernameAvailabilityStatus =
  | 'EMPTY'
  | 'INVALID'
  | 'WAITING'
  | 'CHECKING'
  | 'AVAILABLE'
  | 'UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'ERROR';

export interface UsernameAvailabilityState {
  readonly username: string;
  readonly status: UsernameAvailabilityStatus;
}

/**
 * Advisory username availability for one form instance.
 *
 * Provide this service at component level.
 * It does not reserve usernames, submit registration,
 * persist data, or retry requests automatically.
 */
@Injectable()
export class UsernameAvailabilityService {
  private readonly api = inject(AuthApiService);

  private readonly destroyRef = inject(DestroyRef);

  private readonly currentState =
    signal<UsernameAvailabilityState>(
      Object.freeze({
        username: '',
        status: 'EMPTY',
      }),
    );

  readonly state = this.currentState.asReadonly();

  private generation = 0;

  private normalizedUsername: string | null = null;

  private pending: Subscription | null = null;

  private destroyed = false;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.invalidatePending();
      this.normalizedUsername = null;

      this.publish('', 'EMPTY');
    });
  }

  private publish(
    username: string,
    status: UsernameAvailabilityStatus,
  ): void {
    this.currentState.set(
      Object.freeze({
        username,
        status,
      }),
    );
  }

  private invalidatePending(): void {
    this.generation += 1;

    const previous = this.pending;

    this.pending = null;

    previous?.unsubscribe();
  }

  private isCurrent(
    generation: number,
    normalized: string,
  ): boolean {
    return (
      !this.destroyed &&
      this.generation === generation &&
      this.normalizedUsername === normalized
    );
  }

  private isValid(username: string): boolean {
    return (
      username.length >= 3 &&
      username.length <= 20 &&
      !/[^A-Za-z0-9_.-]/u.test(username)
    );
  }

  setUsername(value: string): void {
    if (this.destroyed) {
      return;
    }

    if (typeof value !== 'string') {
      this.invalidatePending();
      this.normalizedUsername = null;
      this.publish('', 'INVALID');
      return;
    }

    if (value.length === 0) {
      this.invalidatePending();
      this.normalizedUsername = null;
      this.publish('', 'EMPTY');
      return;
    }

    if (!this.isValid(value)) {
      this.invalidatePending();
      this.normalizedUsername = null;
      this.publish(value, 'INVALID');
      return;
    }

    const normalized = value.toLowerCase();

    if (this.normalizedUsername === normalized) {
      const current = this.currentState();

      if (current.username !== value) {
        this.publish(value, current.status);
      }

      return;
    }

    this.invalidatePending();

    this.normalizedUsername = normalized;

    const generation = this.generation;

    this.publish(value, 'WAITING');

    const operation = new Subscription();

    this.pending = operation;

    operation.add(
      timer(USERNAME_AVAILABILITY_DEBOUNCE_MS)
        .subscribe(() => {
          if (!this.isCurrent(generation, normalized)) {
            return;
          }

          this.publish(
            this.currentState().username,
            'CHECKING',
          );

          this.execute(
            generation,
            normalized,
            operation,
          );
        }),
    );
  }

  private execute(
    generation: number,
    normalized: string,
    operation: Subscription,
  ): void {
    try {
      const request = this.api.checkUsernameAvailability({
        username: normalized,
      });

      let received = false;

      operation.add(
        request.subscribe({
          next: (response) => {
            if (
              received ||
              !this.isCurrent(generation, normalized)
            ) {
              return;
            }

            received = true;

            this.publish(
              this.currentState().username,
              response.available
                ? 'AVAILABLE'
                : 'UNAVAILABLE',
            );
          },

          error: (error: unknown) => {
            if (!received) {
              this.handleError(
                generation,
                normalized,
                error,
              );
            }

            this.finish(operation);
          },

          complete: () => {
            if (!received) {
              this.handleError(
                generation,
                normalized,
                undefined,
              );
            }

            this.finish(operation);
          },
        }),
      );
    } catch (error: unknown) {
      this.handleError(
        generation,
        normalized,
        error,
      );

      this.finish(operation);
    }
  }

  private handleError(
    generation: number,
    normalized: string,
    error: unknown,
  ): void {
    if (!this.isCurrent(generation, normalized)) {
      return;
    }

    const status =
      error instanceof HttpErrorResponse &&
      error.status === 429
        ? 'RATE_LIMITED'
        : 'ERROR';

    this.publish(
      this.currentState().username,
      status,
    );
  }

  private finish(operation: Subscription): void {
    if (this.pending === operation) {
      this.pending = null;
    }

    operation.unsubscribe();
  }

  reset(): void {
    if (this.destroyed) {
      return;
    }

    this.invalidatePending();

    this.normalizedUsername = null;

    this.publish('', 'EMPTY');
  }
}
