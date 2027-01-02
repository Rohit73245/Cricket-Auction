import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpContext } from '@angular/common/http';
import { map, type Observable } from 'rxjs';
import { AUTH_REQUIRED } from '../auth/http/auth-request.context';

export type RtmDecisionPhase =
  | 'FORMER_TEAM_EXERCISE'
  | 'HIGHEST_BIDDER_FINAL_PRICE'
  | 'FORMER_TEAM_MATCH'
  | 'RESOLVED';

export type RtmDecisionOutcome =
  | 'FORMER_TEAM_MATCHED'
  | 'FORMER_TEAM_DECLINED'
  | 'FORMER_TEAM_EXPIRED';

export interface ActiveRtmDecisionView {
  readonly auctionPlayerId: string;
  readonly playerName: string | null;
  readonly phase: RtmDecisionPhase;
  readonly revision: number;
  readonly formerTeamId: string;
  readonly formerTeamCode: string | null;
  readonly formerTeamName: string | null;
  readonly highestBidderTeamId: string;
  readonly highestBidderTeamCode: string | null;
  readonly highestBidderTeamName: string | null;
  readonly initialPrice: string;
  readonly currentPrice: string;
  readonly paused: boolean;
  readonly remainingMs: number;
  readonly deadlineAtMs: number | null;
  readonly deadlineAtUtc: string | null;
  readonly expired: boolean;
  readonly outcome: RtmDecisionOutcome | null;
  readonly winningTeamId: string | null;
  readonly settledAtUtc: string | null;
  readonly canActAsFormerTeam: boolean;
  readonly canActAsHighestBidder: boolean;
}

export interface RtmStateResponse {
  readonly auctionId: string;
  readonly status: string;
  readonly phase: string;
  readonly serverTimeUtc: string;
  readonly activeDecision: ActiveRtmDecisionView | null;
}

export type RtmDecisionCommandPayload =
  | {
      readonly auctionPlayerId: string;
      readonly kind: 'EXERCISE' | 'DECLINE' | 'MATCH';
      readonly actorTeamId: string;
      readonly expectedRevision: number;
    }
  | {
      readonly auctionPlayerId: string;
      readonly kind: 'RAISE_PRICE';
      readonly actorTeamId: string;
      readonly expectedRevision: number;
      readonly finalPrice: string;
    };

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable({ providedIn: 'root' })
export class CustomRetentionRtmApiService {
  private readonly http = inject(HttpClient);
  private readonly root = 'http://localhost:3000/api/v1/auctions';

  private context(): HttpContext {
    return new HttpContext().set(AUTH_REQUIRED, true);
  }

  private normalizeId(id: string): string {
    if (typeof id !== 'string' || id.length !== 36 || !UUID.test(id)) {
      throw new Error('Invalid auction ID.');
    }
    return id.toLowerCase();
  }

  readState(auctionId: string): Observable<RtmStateResponse> {
    const id = this.normalizeId(auctionId);
    return this.http
      .get<unknown>(`${this.root}/${id}/rtm/state`, { context: this.context() })
      .pipe(
        map(res => {
          const row = res as Record<string, unknown>;
          if (!row || typeof row !== 'object' || String(row['auctionId']).toLowerCase() !== id) {
            throw new Error('Invalid RTM state response.');
          }
          return res as RtmStateResponse;
        }),
      );
  }

  submitDecision(
    auctionId: string,
    payload: RtmDecisionCommandPayload,
  ): Observable<unknown> {
    const id = this.normalizeId(auctionId);
    return this.http.post<unknown>(
      `${this.root}/${id}/rtm/decisions`,
      payload,
      { context: this.context() },
    );
  }

  pauseRtm(auctionId: string): Observable<unknown> {
    const id = this.normalizeId(auctionId);
    return this.http.post<unknown>(
      `${this.root}/${id}/rtm/pause`,
      {},
      { context: this.context() },
    );
  }

  resumeRtm(auctionId: string): Observable<unknown> {
    const id = this.normalizeId(auctionId);
    return this.http.post<unknown>(
      `${this.root}/${id}/rtm/resume`,
      {},
      { context: this.context() },
    );
  }
}
