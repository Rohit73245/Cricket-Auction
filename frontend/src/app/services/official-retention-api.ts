import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpContext } from '@angular/common/http';
import { map, type Observable } from 'rxjs';
import { AUTH_REQUIRED } from '../auth/http/auth-request.context';
import type {
  FreshSquadConfigurationInput,
  FreshSquadDraftInput,
} from './fresh-squad-api';
import {
  type OfficialRetentionConfiguration,
  type OfficialRetentionDraftResult,
  type OfficialRetentionInitializeResult,
  type OfficialRetentionInitializedState,
  type OfficialRetentionSetupResult,
  validateOfficialRetentionConfigurationResponse,
  validateOfficialRetentionDraftResponse,
  validateOfficialRetentionInitializeResponse,
  validateOfficialRetentionInitializedResponse,
  validateOfficialRetentionSetupResponse,
} from './official-retention-response';
import {
  type RetentionQueueFinalizationResult,
  validateRetentionQueueFinalization,
} from './existing-league-retention-response';

@Injectable({ providedIn: 'root' })
export class OfficialRetentionApiService {
  private readonly http = inject(HttpClient);
  private readonly base =
    'http://localhost:3000/api/v1/auctions/official-retention/drafts';

  private context(): HttpContext {
    return new HttpContext().set(AUTH_REQUIRED, true);
  }

  private normalizeId(id: string): string {
    if (
      typeof id !== 'string' ||
      id.length !== 36 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ||
      id.toLowerCase() === '00000000-0000-0000-0000-000000000000'
    ) {
      throw new Error('Invalid auction ID.');
    }
    return id.toLowerCase();
  }

  private url(normalizedId: string): string {
    return `${this.base}/${normalizedId}`;
  }

  createDraft(input: FreshSquadDraftInput): Observable<OfficialRetentionDraftResult> {
    return this.http.post<unknown>(this.base, {
      name: input.name,
      leagueId: input.leagueId,
      season: input.season,
    }, { context: this.context() }).pipe(
      map(response =>
        validateOfficialRetentionDraftResponse(response, input),
      ),
    );
  }

  readDraft(id: string): Observable<OfficialRetentionSetupResult> {
    const normalizedId = this.normalizeId(id);

    return this.http.get<unknown>(
      this.url(normalizedId),
      { context: this.context() },
    ).pipe(
      map(response =>
        validateOfficialRetentionSetupResponse(response, normalizedId),
      ),
    );
  }

  readInitialized(id: string): Observable<OfficialRetentionInitializedState> {
    const normalizedId = this.normalizeId(id);

    return this.http.get<unknown>(
      `${this.url(normalizedId)}/initialized`,
      { context: this.context() },
    ).pipe(
      map(response =>
        validateOfficialRetentionInitializedResponse(response, normalizedId),
      ),
    );
  }

  saveConfiguration(
    id: string,
    input: FreshSquadConfigurationInput,
  ): Observable<OfficialRetentionConfiguration> {
    const normalizedId = this.normalizeId(id);

    if (
      !Array.isArray(input.excludedPlayerIds) ||
      input.excludedPlayerIds.length !== 0
    ) {
      throw new Error('Official Retention player exclusions are not supported.');
    }

    if (
      !Array.isArray(input.selectedTeamCodes) ||
      input.selectedTeamCodes.length < 2 ||
      new Set(input.selectedTeamCodes).size !== input.selectedTeamCodes.length
    ) {
      throw new Error('Select at least two unique official teams.');
    }

    if (
      input.queueMode !== 'ALL_PLAYERS' &&
      input.queueMode !== 'SET_WISE'
    ) {
      throw new Error('Invalid queue mode.');
    }

    const payload: FreshSquadConfigurationInput = {
      selectedTeamCodes: [...input.selectedTeamCodes],
      excludedPlayerIds: [],
      queueMode: input.queueMode,
    };

    return this.http.put<unknown>(
      `${this.url(normalizedId)}/configuration`,
      payload,
      { context: this.context() },
    ).pipe(
      map(response =>
        validateOfficialRetentionConfigurationResponse(response, payload),
      ),
    );
  }

  initializeDraft(id: string): Observable<OfficialRetentionInitializeResult> {
    const normalizedId = this.normalizeId(id);

    return this.http.post<unknown>(
      `${this.url(normalizedId)}/initialize`,
      {},
      { context: this.context() },
    ).pipe(
      map(response =>
        validateOfficialRetentionInitializeResponse(response, normalizedId),
      ),
    );
  }

  finalizeQueue(id: string): Observable<RetentionQueueFinalizationResult> {
    const normalizedId = this.normalizeId(id);

    return this.http.post<unknown>(
      `${this.url(normalizedId)}/finalize-queue`,
      {},
      { context: this.context() },
    ).pipe(
      map(response =>
        validateRetentionQueueFinalization(response, normalizedId),
      ),
    );
  }
}
