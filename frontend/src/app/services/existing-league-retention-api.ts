import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpContext } from '@angular/common/http';
import { map, type Observable } from 'rxjs';
import { AUTH_REQUIRED } from '../auth/http/auth-request.context';
import type { FreshSquadDraftInput } from './fresh-squad-api';
import {
  type ExistingLeagueRetentionConfigSaveResult,
  type ExistingLeagueRetentionConfiguration,
  type ExistingLeagueRetentionDraftCreated,
  type ExistingLeagueRetentionFinalizeResult,
  type ExistingLeagueRetentionInvitationListResult,
  type ExistingLeagueRetentionReadinessResult,
  type ExistingLeagueRetentionSelection,
  type ExistingLeagueRetentionSetupResult,
  type ExistingLeagueRetentionTeamDecisionResult,
  validateExistingLeagueRetentionDraftCreated,
  validateExistingLeagueRetentionFinalize,
  validateExistingLeagueRetentionInitialized,
  validateExistingLeagueRetentionInvitations,
  validateExistingLeagueRetentionReadiness,
  validateExistingLeagueRetentionSetup,
  validateExistingLeagueRetentionTeamDecision,
  validateRetentionQueueFinalization,
  type ExistingLeagueRetentionInitializedState,
  type RetentionQueueFinalizationResult,
} from './existing-league-retention-response';

@Injectable({ providedIn: 'root' })
export class ExistingLeagueRetentionApiService {
  private readonly http = inject(HttpClient);
  private readonly root = 'http://localhost:3000/api/v1/auctions';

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
      throw new Error('Invalid auction or invitation ID.');
    }
    return id.toLowerCase();
  }

  private base(id: string): string {
    return `${this.root}/${this.normalizeId(id)}/existing-league-custom-retention`;
  }

  createDraft(input: FreshSquadDraftInput): Observable<ExistingLeagueRetentionDraftCreated> {
    return this.http.post<unknown>(
      `${this.root}/existing-league-custom-retention`,
      {
        name: input.name,
        leagueId: input.leagueId,
        season: input.season,
      },
      { context: this.context() },
    ).pipe(
      map(res => validateExistingLeagueRetentionDraftCreated(res, input.name)),
    );
  }

  readSetup(id: string): Observable<ExistingLeagueRetentionSetupResult> {
    const normalized = this.normalizeId(id);
    return this.http.get<unknown>(
      `${this.base(normalized)}/setup`,
      { context: this.context() },
    ).pipe(
      map(res => validateExistingLeagueRetentionSetup(res, normalized)),
    );
  }

  saveConfiguration(
    id: string,
    expectedRevision: number,
    configuration: ExistingLeagueRetentionConfiguration,
  ): Observable<ExistingLeagueRetentionConfigSaveResult> {
    return this.http.put<ExistingLeagueRetentionConfigSaveResult>(
      `${this.base(id)}/configuration`,
      {
        expectedRevision,
        configuration: {
          selectedTeamCodes: [...configuration.selectedTeamCodes],
          excludedPlayerIds: [...configuration.excludedPlayerIds],
          queueMode: configuration.queueMode,
        },
      },
      { context: this.context() },
    );
  }

  createInvitation(
    id: string,
    input: {
      teamCode: string;
      recipientId: string;
      draftRevision: number;
      draftDigest: string;
    },
  ): Observable<unknown> {
    return this.http.post<unknown>(
      `${this.base(id)}/invitations`,
      {
        teamCode: input.teamCode,
        recipientId: this.normalizeId(input.recipientId),
        draftRevision: input.draftRevision,
        draftDigest: input.draftDigest,
      },
      { context: this.context() },
    );
  }

  listInvitations(id: string): Observable<ExistingLeagueRetentionInvitationListResult> {
    const normalized = this.normalizeId(id);
    return this.http.get<unknown>(
      `${this.base(normalized)}/invitations`,
      { context: this.context() },
    ).pipe(
      map(res => validateExistingLeagueRetentionInvitations(res, normalized)),
    );
  }

  revokeInvitation(id: string, invitationId: string): Observable<unknown> {
    return this.http.post<unknown>(
      `${this.base(id)}/invitations/${this.normalizeId(invitationId)}/revoke`,
      {},
      { context: this.context() },
    );
  }

  acceptInvitation(id: string, invitationId: string): Observable<unknown> {
    return this.http.post<unknown>(
      `${this.base(id)}/invitations/${this.normalizeId(invitationId)}/accept`,
      {},
      { context: this.context() },
    );
  }

  readReadiness(id: string): Observable<ExistingLeagueRetentionReadinessResult> {
    const normalized = this.normalizeId(id);
    return this.http.get<unknown>(
      `${this.base(normalized)}/retention-configuration`,
      { context: this.context() },
    ).pipe(
      map(res => validateExistingLeagueRetentionReadiness(res, normalized)),
    );
  }

  readTeamDecision(
    id: string,
    teamCode: string,
  ): Observable<ExistingLeagueRetentionTeamDecisionResult> {
    const normalized = this.normalizeId(id);
    return this.http.get<unknown>(
      `${this.base(normalized)}/retention-decisions/${encodeURIComponent(teamCode)}`,
      { context: this.context() },
    ).pipe(
      map(res =>
        validateExistingLeagueRetentionTeamDecision(res, normalized, teamCode),
      ),
    );
  }

  submitTeamDecision(
    id: string,
    input: {
      draftRevision: number;
      draftDigest: string;
      teamCode: string;
      selections: readonly ExistingLeagueRetentionSelection[];
    },
  ): Observable<unknown> {
    return this.http.post<unknown>(
      `${this.base(id)}/retention-decisions`,
      {
        draftRevision: input.draftRevision,
        draftDigest: input.draftDigest,
        teamCode: input.teamCode,
        selections: input.selections.map(s => ({
          playerId: s.playerId,
          salary: s.salary,
        })),
      },
      { context: this.context() },
    );
  }

  finalizeDraft(id: string): Observable<ExistingLeagueRetentionFinalizeResult> {
    const normalized = this.normalizeId(id);
    return this.http.post<unknown>(
      `${this.base(normalized)}/finalize`,
      {},
      { context: this.context() },
    ).pipe(
      map(res => validateExistingLeagueRetentionFinalize(res, normalized)),
    );
  }

  readInitialized(id: string): Observable<ExistingLeagueRetentionInitializedState> {
    const normalized = this.normalizeId(id);
    return this.http.get<unknown>(
      `${this.base(normalized)}/initialized`,
      { context: this.context() },
    ).pipe(
      map(res => validateExistingLeagueRetentionInitialized(res, normalized)),
    );
  }

  finalizeQueue(id: string): Observable<RetentionQueueFinalizationResult> {
    const normalized = this.normalizeId(id);
    return this.http.post<unknown>(
      `${this.base(normalized)}/finalize-queue`,
      {},
      { context: this.context() },
    ).pipe(
      map(res => validateRetentionQueueFinalization(res, normalized)),
    );
  }
}
