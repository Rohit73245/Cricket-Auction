import {
  inject,
  Injectable,
  Injector,
} from '@angular/core';

import { firstValueFrom } from 'rxjs';

import { AuthApiService } from './auth-api.service';

import {
  AuthSessionService,
} from './auth-session.service';

import {
  AuthStateService,
} from '../state/auth-state.service';

import {
  PRODUCTION_COORDINATED_AUTH,
} from '../config/production-coordinated-auth.config';

import {
  ProductionLogoutWorkflowService,
} from './production-logout-workflow.service';

export type LogoutWorkflowKind =
  | 'LOGGED_OUT'
  | 'ALREADY_ANONYMOUS'
  | 'NOT_INITIALIZED'
  | 'BUSY'
  | 'REVOCATION_UNCONFIRMED'
  | 'SUPERSEDED';

export type LogoutWorkflowResult = Readonly<{
  kind: LogoutWorkflowKind;
}>;

function outcome(
  kind: LogoutWorkflowKind,
): LogoutWorkflowResult {
  return Object.freeze({ kind });
}

@Injectable({
  providedIn: 'root',
})
export class AuthLogoutService {
  readonly #injector = inject(Injector);

  readonly #productionCoordinated = inject(
    PRODUCTION_COORDINATED_AUTH,
  );

  readonly #api = inject(AuthApiService);

  readonly #session = inject(AuthSessionService);

  readonly #state = inject(AuthStateService);

  /**
   * Revoke only the session identified by the current
   * retained signed access credentials.
   *
   * Never report confirmed logout after an ambiguous
   * transport failure.
   *
   * Expired credentials are submitted exclusively for
   * restricted logout. The backend requires a matching
   * current refresh credential. Never refresh here.
   */
  async logout(): Promise<LogoutWorkflowResult> {
    const result =
      await this.#session.runExclusiveSessionOperation(
        async (): Promise<LogoutWorkflowResult> => {
          const status = this.#state.status();

          if (status === 'UNINITIALIZED') {
            return outcome('NOT_INITIALIZED');
          }

          if (status === 'RESTORING') {
            return outcome('BUSY');
          }

          if (status === 'ANONYMOUS') {
            return outcome('ALREADY_ANONYMOUS');
          }

          const generation =
            this.#state.getGeneration();

          const lifecycleId =
            this.#state.getSessionLifecycleId();

          if (lifecycleId === null) {
            return outcome('REVOCATION_UNCONFIRMED');
          }

          const accessToken =
            this.#state.getAccessTokenForLogout();

          if (accessToken === null) {
            return outcome('REVOCATION_UNCONFIRMED');
          }

          if (this.#productionCoordinated) {
            return this.#injector.get(
              ProductionLogoutWorkflowService,
            ).run();
          }

          try {
            await firstValueFrom(
              this.#api.logout(accessToken),
            );
          } catch {
            if (
              !this.#state.isCurrentGeneration(
                generation,
              ) ||
              this.#state.getSessionLifecycleId()
                !== lifecycleId
            ) {
              return outcome('SUPERSEDED');
            }

            return outcome('REVOCATION_UNCONFIRMED');
          }

          if (
            !this.#state.isCurrentGeneration(
              generation,
            ) ||
            this.#state.getSessionLifecycleId()
              !== lifecycleId
          ) {
            return outcome('SUPERSEDED');
          }

          return this.#state.finishAsAnonymous(
            generation,
          )
            ? outcome('LOGGED_OUT')
            : outcome('SUPERSEDED');
        },
      );

    return result.kind === 'BUSY'
      ? outcome('BUSY')
      : result.value;
  }
}
