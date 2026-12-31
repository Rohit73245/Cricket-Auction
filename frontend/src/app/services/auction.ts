import { AuthStateService } from '../auth/state/auth-state.service';
import { inject as injectAuctionAuth } from '@angular/core';
import { AUTH_REQUIRED } from '../auth/http/auth-request.context';

import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpContext } from '@angular/common/http';
import { defer, Observable } from 'rxjs';

export interface BidIncrements {
  source?: string;
  mode?: string;
  tiers?: {
    upTo?: number;
    below?: number;
    increment: number;
  }[];
  aboveLastTier?: {
    mode: string;
    minimumIncrement?: number;
    increment?: number;
  };
}

export interface LeagueRules {
  id: string;
  leagueId: string;
  rulesSourceSeason: string;
  currency: string;
  teamPurse: number | string;
  minimumSquadSize: number;
  maximumSquadSize: number | null;
  maximumOverseasPlayers: number | null;
  maximumOverseasInXI: number | null;
  minimumLocalPlayers: number | null;
  minimumUnder22Players: number | null;
  rulesSource: string | null;
  verified: boolean;
  bidIncrements?: BidIncrements | null;
}

export type AuctionPhase =
  | 'IDLE'
  | 'SET_PREPARATION'
  | 'BIDDING'
  | 'UNSOLD_NOMINATION'
  | 'FINISHED';

export interface Auction {
  phase?: AuctionPhase;
  currentSetNumber?: number | null;
  preparationEndsAt?: string | null;
  id: string;
  name: string;
  mode: 'EXISTING_LEAGUE' | 'CUSTOM';
  status: string;
  visibility: 'PRIVATE' | 'PUBLIC';
  leagueId?: string | null;
  season?: string | null;
  selectedTeams?: string[] | null;
  leagueRulesId?: string | null;
  leagueRules?: LeagueRules | null;
  bidIncrements?: BidIncrements | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuctionTeam {
  id: string;
  teamCode: string;
  teamName: string;
  totalPurse: number | string;
  remainingPurse: number | string;
}

export type AuctionSetAssignmentSource =
  | 'OFFICIAL'
  | 'MOCK_RETAINED'
  | 'MOCK_ADJUSTMENT';

export interface AuctionPlayer {
  setNumber?: number | null;
  setCode?: string | null;
  setAssignmentSource?: AuctionSetAssignmentSource | null;
  id: string;
  status: 'QUEUED' | 'LIVE' | 'SOLD' | 'UNSOLD' | 'NOT_AUCTIONED';
  queueOrder: number;
  basePrice: number | string;
  biddingEndsAt: string | null;
  completedAt: string | null;
  soldPrice: number | string | null;
  player: {
    id: string;
    name: string;
    role: string;
    nationality: string;
    basePrice: number | string;
  };
  team: AuctionTeam | null;
  bids?: {
    id: string;
    amount: number | string;
    team: AuctionTeam;
  }[];
}

export interface EligiblePlayer {
  setNumber?: number | null;
  setCode?: string | null;
  setAssignmentSource?: AuctionSetAssignmentSource | null;
  id: string;
  playerId: string;
  basePrice: number | string;
  classification: string;
  isCapped: boolean;
  isRetained: boolean;
  priceSource: string;
  verified: boolean;
  player: {
    id: string;
    name: string;
    role: string;
    nationality: string;
  };
}

export interface PlayerPoolResponse {
  auctionId: string;
  selectedCount: number;
}

export interface CreateAuctionRequest {
  name: string;
  mode: 'EXISTING_LEAGUE' | 'CUSTOM';
  visibility: 'PRIVATE' | 'PUBLIC';
  leagueId?: string;
  season?: string;
}

export interface LeagueSelectionRequest {
  leagueId: string;
  season: string;
  selectedTeams: string[];
}

@Injectable({
  providedIn: 'root',
})
export class AuctionService {
  private readonly http = inject(HttpClient);

  private readonly apiUrl =
    'http://localhost:3000/api/v1/auctions';

  private readonly auctionAuthState =
    injectAuctionAuth(AuthStateService);

  private auctionReadContext(): HttpContext {
    return new HttpContext().set(
      AUTH_REQUIRED,
      this.auctionAuthState.status() !== 'ANONYMOUS',
    );
  }

  getAuctions(): Observable<Auction[]> {
    return defer(() => this.http.get<Auction[]>(this.apiUrl, { context: this.auctionReadContext() }));
  }

  getAuction(id: string): Observable<Auction> {
    return defer(() => this.http.get<Auction>(`${this.apiUrl}/${id}`, { context: this.auctionReadContext() }));
  }

  getAuctionTeams(id: string): Observable<AuctionTeam[]> {
    return defer(() => this.http.get<AuctionTeam[]>(`${this.apiUrl}/${id}/teams`, { context: this.auctionReadContext() }));
  }

  getAuctionPlayers(id: string): Observable<AuctionPlayer[]> {
    return defer(() => this.http.get<AuctionPlayer[]>(`${this.apiUrl}/${id}/players`, { context: this.auctionReadContext() }));
  }

  getEligiblePlayers(id: string): Observable<EligiblePlayer[]> {
    return defer(() => this.http.get<EligiblePlayer[]>(
      `${this.apiUrl}/${id}/eligible-players`,
      { context: this.auctionReadContext() }
    ));
  }

  savePlayerPool(
    id: string,
    playerIds: string[]
  ): Observable<PlayerPoolResponse> {
    return this.http.put<PlayerPoolResponse>(
      `${this.apiUrl}/${id}/player-pool`,
      { playerIds },
      { context: new HttpContext().set(AUTH_REQUIRED, true) }
    );
  }

  attachLeagueRules(id: string): Observable<Auction> {
    return this.http.post<Auction>(
      `${this.apiUrl}/${id}/attach-league-rules`, {},
      { context: new HttpContext().set(AUTH_REQUIRED, true) }
    );
  }

  initializeTeams(id: string): Observable<AuctionTeam[]> {
    return this.http.post<AuctionTeam[]>(
      `${this.apiUrl}/${id}/initialize-teams`, {},
      { context: new HttpContext().set(AUTH_REQUIRED, true) }
    );
  }

  createAuction(data: CreateAuctionRequest): Observable<Auction> {
    return this.http.post<Auction>(this.apiUrl, data,
      { context: new HttpContext().set(AUTH_REQUIRED, true) }
    );
  }

  saveLeagueSelection(
    id: string,
    data: LeagueSelectionRequest
  ): Observable<Auction> {
    return this.http.patch<Auction>(
      `${this.apiUrl}/${id}/league-selection`,
      data,
      { context: new HttpContext().set(AUTH_REQUIRED, true) }
    );
  }

  startAuction(id: string): Observable<Auction> {
    return this.http.post<Auction>(
      `${this.apiUrl}/${id}/start`,
      {},
      { context: new HttpContext().set(AUTH_REQUIRED, true) }
    );
  }

  placeBid(
    id: string,
    data: { teamId: string; amount: number }
  ): Observable<unknown> {
    return this.http.post(
      `${this.apiUrl}/${id}/bids`,
      data,
      { context: new HttpContext().set(AUTH_REQUIRED, true) }
    );
  }
}
