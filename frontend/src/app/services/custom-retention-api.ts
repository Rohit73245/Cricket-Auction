import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpContext } from '@angular/common/http';
import { map, type Observable } from 'rxjs';
import { AUTH_REQUIRED } from '../auth/http/auth-request.context';
import {
  type CustomRetentionCurrency,
  type CustomRetentionDecisionConfigReadResult,
  type CustomRetentionDecisionSettings,
  type CustomRetentionDraftResult,
  type CustomRetentionFinalizeResult,
  type CustomRetentionInitializedState,
  type CustomRetentionTeamDecisionReadResult,
  type CustomRetentionTeamDecisionSelection,
  validateCustomRetentionDecisionConfigRead,
  validateCustomRetentionDraft,
  validateCustomRetentionFinalize,
  validateCustomRetentionInitialized,
  validateCustomRetentionTeamDecisionRead,
} from './custom-retention-response';
import {
  type RetentionQueueFinalizationResult,
  validateRetentionQueueFinalization,
} from './existing-league-retention-response';

export interface CustomRetentionDraftSaveConfiguration {
  readonly teams: readonly {
    readonly teamCode: string;
    readonly teamName: string;
    readonly logoUrl?: string | null;
  }[];
  readonly teamPurse: string;
  readonly currency: CustomRetentionCurrency;
  readonly previousPlayers: readonly {
    readonly playerId: string | null;
    readonly name: string;
    readonly role: string;
    readonly nationality?: string | null;
    readonly basePrice: string;
    readonly previousTeam: string;
  }[];
}

@Injectable({ providedIn: 'root' })
export class CustomRetentionApiService {
  private readonly http = inject(HttpClient);
  private readonly base = 'http://localhost:3000/api/v1/auctions/custom-retention/drafts';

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

  createDraft(input: {
    name: string;
    visibility: 'PRIVATE' | 'PUBLIC';
    configuration: CustomRetentionDraftSaveConfiguration;
  }): Observable<CustomRetentionDraftResult> {
    return this.http.post<unknown>(
      this.base,
      {
        name: input.name,
        visibility: input.visibility,
        configuration: input.configuration,
      },
      { context: this.context() },
    ).pipe(
      map(res => validateCustomRetentionDraft(res)),
    );
  }

  readDraft(id: string): Observable<CustomRetentionDraftResult> {
    const normalized = this.normalizeId(id);
    return this.http.get<unknown>(
      `${this.base}/${normalized}`,
      { context: this.context() },
    ).pipe(
      map(res => validateCustomRetentionDraft(res, normalized)),
    );
  }

  saveDraft(
    id: string,
    expectedRevision: number,
    configuration: CustomRetentionDraftSaveConfiguration,
  ): Observable<CustomRetentionDraftResult> {
    const normalized = this.normalizeId(id);
    return this.http.put<unknown>(
      `${this.base}/${normalized}`,
      {
        expectedRevision,
        configuration,
      },
      { context: this.context() },
    ).pipe(
      map(res => validateCustomRetentionDraft(res, normalized)),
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
      `${this.base}/${this.normalizeId(id)}/invitations`,
      {
        teamCode: input.teamCode,
        recipientId: this.normalizeId(input.recipientId),
        draftRevision: input.draftRevision,
        draftDigest: input.draftDigest,
      },
      { context: this.context() },
    );
  }

  revokeInvitation(id: string, invitationId: string): Observable<unknown> {
    return this.http.post<unknown>(
      `${this.base}/${this.normalizeId(id)}/invitations/${this.normalizeId(invitationId)}/revoke`,
      {},
      { context: this.context() },
    );
  }

  acceptInvitation(id: string, invitationId: string): Observable<unknown> {
    return this.http.post<unknown>(
      `${this.base}/${this.normalizeId(id)}/invitations/${this.normalizeId(invitationId)}/accept`,
      {},
      { context: this.context() },
    );
  }

  saveRetentionConfiguration(
    id: string,
    input: {
      draftRevision: number;
      draftDigest: string;
      settings: CustomRetentionDecisionSettings;
    },
  ): Observable<unknown> {
    return this.http.post<unknown>(
      `${this.base}/${this.normalizeId(id)}/retention-configuration`,
      {
        draftRevision: input.draftRevision,
        draftDigest: input.draftDigest,
        settings: input.settings,
      },
      { context: this.context() },
    );
  }

  readRetentionConfiguration(
    id: string,
  ): Observable<CustomRetentionDecisionConfigReadResult> {
    const normalized = this.normalizeId(id);
    return this.http.get<unknown>(
      `${this.base}/${normalized}/retention-configuration`,
      { context: this.context() },
    ).pipe(
      map(res => validateCustomRetentionDecisionConfigRead(res, normalized)),
    );
  }

  readTeamDecision(
    id: string,
    teamCode: string,
  ): Observable<CustomRetentionTeamDecisionReadResult> {
    const normalized = this.normalizeId(id);
    return this.http.get<unknown>(
      `${this.base}/${normalized}/retention-decisions/${encodeURIComponent(teamCode)}`,
      { context: this.context() },
    ).pipe(
      map(res =>
        validateCustomRetentionTeamDecisionRead(res, normalized, teamCode),
      ),
    );
  }

  submitTeamDecision(
    id: string,
    input: {
      draftRevision: number;
      draftDigest: string;
      teamCode: string;
      selections: readonly CustomRetentionTeamDecisionSelection[];
    },
  ): Observable<unknown> {
    return this.http.post<unknown>(
      `${this.base}/${this.normalizeId(id)}/retention-decisions`,
      {
        draftRevision: input.draftRevision,
        draftDigest: input.draftDigest,
        teamCode: input.teamCode,
        selections: input.selections.map(s => ({
          playerKey: s.playerKey,
          retentionPrice: s.retentionPrice,
        })),
      },
      { context: this.context() },
    );
  }

  finalizeDraft(id: string): Observable<CustomRetentionFinalizeResult> {
    const normalized = this.normalizeId(id);
    return this.http.post<unknown>(
      `${this.base}/${normalized}/finalize`,
      {},
      { context: this.context() },
    ).pipe(
      map(res => validateCustomRetentionFinalize(res, normalized)),
    );
  }

  readInitialized(id: string): Observable<CustomRetentionInitializedState> {
    const normalized = this.normalizeId(id);
    return this.http.get<unknown>(
      `${this.base}/${normalized}/initialized`,
      { context: this.context() },
    ).pipe(
      map(res => validateCustomRetentionInitialized(res, normalized)),
    );
  }

  finalizeQueue(id: string): Observable<RetentionQueueFinalizationResult> {
    const normalized = this.normalizeId(id);
    return this.http.post<unknown>(
      `${this.base}/${normalized}/finalize-queue`,
      {},
      { context: this.context() },
    ).pipe(
      map(res => validateRetentionQueueFinalization(res, normalized)),
    );
  }

  importPreviousSquadFile(
    fileName: string,
    contentBase64: string,
  ): Observable<{
    readonly fileName: string;
    readonly format: 'XLSX' | 'CSV';
    readonly count: number;
    readonly players: readonly {
      readonly playerId: string | null;
      readonly name: string;
      readonly role: string;
      readonly nationality?: string | null;
      readonly basePrice: string;
      readonly previousTeam: string;
    }[];
  }> {
    return this.http.post<{
      readonly fileName: string;
      readonly format: 'XLSX' | 'CSV';
      readonly count: number;
      readonly players: readonly {
        readonly playerId: string | null;
        readonly name: string;
        readonly role: string;
        readonly nationality?: string | null;
        readonly basePrice: string;
        readonly previousTeam: string;
      }[];
    }>(
      'http://localhost:3000/api/v1/auctions/custom-retention/import-previous-squad',
      { fileName, contentBase64 },
      { context: this.context() },
    );
  }
}
