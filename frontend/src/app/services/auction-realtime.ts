import { AuthSessionService } from '../auth/services/auth-session.service';
import { AuthStateService } from '../auth/state/auth-state.service';
import { SessionValidationRestrictionService } from '../auth/services/session-validation-restriction.service';
import { Injectable, InjectionToken, inject, effect } from '@angular/core';
import { BehaviorSubject, Subject } from 'rxjs';
import { io, Socket } from 'socket.io-client';
import {
  Auction,
  AuctionPhase,
  AuctionPlayer,
  AuctionTeam,
} from './auction';

export interface AuctionRealtimeState {
  auction: Pick<
    Auction,
    | 'id'
    | 'name'
    | 'status'
    | 'mode'
    | 'visibility'
    | 'phase'
    | 'currentSetNumber'
    | 'preparationEndsAt'
    | 'leagueId'
    | 'season'
  >;
  currentPlayer: AuctionPlayer | null;
  biddingEndsAt: string | null;
  players: AuctionPlayer[];
  teams: AuctionTeam[];
}

export interface AuctionBidEvent {
  amount: number | string;
  team: AuctionTeam;
  player: AuctionPlayer['player'];
  biddingEndsAt: string;
}

export interface AuctionPlayerLiveEvent {
  phase?: AuctionPhase;
  player: AuctionPlayer;
  biddingEndsAt: string | null;
}

export interface AuctionPlayerSoldEvent {
  phase?: AuctionPhase;
  player: AuctionPlayer['player'];
  team: AuctionTeam;
  soldPrice: number | string;
  result: Omit<AuctionPlayer, 'biddingEndsAt' | 'bids'>;
}

export interface AuctionPlayerUnsoldEvent {
  phase?: AuctionPhase;
  player: AuctionPlayer;
}

export interface AuctionTeamUpdatedEvent {
  teamName: string;
  remainingPurse: number | string;
  team?: AuctionTeam;
}

export interface AuctionStatusEvent {
  phase?: AuctionPhase;
  status: string;
  auction?: Partial<Auction>;
}

export const AUCTION_SOCKET_FACTORY = new InjectionToken<typeof io>(
  'AUCTION_SOCKET_FACTORY',
  {
    providedIn: 'root',
    factory: () => io,
  },
);

@Injectable({ providedIn: 'root' })
export class AuctionRealtimeService {
  private readonly socketFactory = inject(AUCTION_SOCKET_FACTORY);
  private readonly authSession = inject(AuthSessionService);
  private readonly authState = inject(AuthStateService);
  private readonly authRestriction = inject(SessionValidationRestrictionService);

  private connectionGeneration = 0;
  private connectionStatus: string | null = null;
  private connectionLifecycle: number | null = null;

  private readonly authLifecycleEffect = effect(() => {
    this.authState.state();
    const current = this.connectionAuthIsCurrent();

    if (this.socket && !current) {
      this.leaveAuction();
    }
  });

  private connectionAuthIsCurrent(): boolean {
    const status = this.authState.status();

    if (status !== this.connectionStatus) return false;
    if (status === 'ANONYMOUS') return true;
    if (status !== 'AUTHENTICATED') return false;

    const lifecycle = this.authState.getSessionLifecycleId();

    return lifecycle !== null &&
      lifecycle === this.connectionLifecycle &&
      !this.authSession.isExclusiveOperationPending() &&
      !this.authRestriction.isRestricted(lifecycle);
  }

  private async provideSocketAuth(
    generation: number,
    callback: (data: object) => void,
  ): Promise<void> {
    const current = () =>
      generation === this.connectionGeneration &&
      this.connectionAuthIsCurrent();

    try {
      if (!current()) throw new Error('Authentication unavailable');

      if (this.connectionStatus === 'ANONYMOUS') {
        callback({});
        return;
      }

      const token = await this.authSession.getValidAccessToken();

      if (
        !current() ||
        typeof token !== 'string' ||
        token.length > 4096 ||
        !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token) ||
        this.authState.getAccessToken() !== token
      ) {
        throw new Error('Authentication unavailable');
      }

      callback({ token });
    } catch {
      if (generation === this.connectionGeneration) {
        this.leaveAuction();
      }
    }
  }

  private socket: Socket | null = null;
  private activeAuctionId: string | null = null;

  private readonly connectionSubject = new BehaviorSubject(false);
  private readonly stateSubject = new Subject<AuctionRealtimeState>();
  private readonly bidSubject = new Subject<AuctionBidEvent>();
  private readonly playerLiveSubject = new Subject<AuctionPlayerLiveEvent>();
  private readonly playerSoldSubject = new Subject<AuctionPlayerSoldEvent>();
  private readonly playerUnsoldSubject = new Subject<AuctionPlayerUnsoldEvent>();
  private readonly teamUpdatedSubject = new Subject<AuctionTeamUpdatedEvent>();
  private readonly statusSubject = new Subject<AuctionStatusEvent>();
  private readonly rtmUpdatedSubject = new Subject<unknown>();
  private readonly errorSubject = new Subject<string>();

  readonly connection$ = this.connectionSubject.asObservable();
  readonly state$ = this.stateSubject.asObservable();
  readonly bid$ = this.bidSubject.asObservable();
  readonly playerLive$ = this.playerLiveSubject.asObservable();
  readonly playerSold$ = this.playerSoldSubject.asObservable();
  readonly playerUnsold$ = this.playerUnsoldSubject.asObservable();
  readonly teamUpdated$ = this.teamUpdatedSubject.asObservable();
  readonly status$ = this.statusSubject.asObservable();
  readonly rtmUpdated$ = this.rtmUpdatedSubject.asObservable();
  readonly error$ = this.errorSubject.asObservable();

  connectToAuction(auctionId: string): void {
    if (this.activeAuctionId === auctionId && this.socket) {
      return;
    }

    this.leaveAuction();
    this.activeAuctionId = auctionId;
    this.connectionStatus = this.authState.status();
    this.connectionLifecycle = this.authState.getSessionLifecycleId();

    if (!this.connectionAuthIsCurrent()) {
      this.leaveAuction();
      return;
    }

    const generation = ++this.connectionGeneration;

    const socket = this.socketFactory('http://localhost:3000', {
      autoConnect: false,
      forceNew: true,
      auth: (callback) => {
        void this.provideSocketAuth(generation, callback);
      },
    });
    this.socket = socket;

    const current = () =>
      this.socket === socket &&
      generation === this.connectionGeneration &&
      this.connectionAuthIsCurrent();

    socket.on('connect', () => {
      if (!current()) {
        socket.disconnect();
        return;
      }
      this.connectionSubject.next(true);
      socket.emit('auction:join', { auctionId });
    });
    socket.on('disconnect', () => {
      if (this.socket === socket &&
          generation === this.connectionGeneration) {
        this.connectionSubject.next(false);
      }
    });
    socket.on('connect_error', () => {
      if (this.socket === socket &&
          generation === this.connectionGeneration) {
        this.connectionSubject.next(false);
      }
    });
    socket.on('auction:error', (event: { message?: string }) => {
      if (!current()) return;
      this.errorSubject.next(event.message ?? 'Could not join this auction.');
    });
    socket.on('auction:state', (event: AuctionRealtimeState) =>
      current() && this.stateSubject.next(event),
    );
    socket.on('auction:bid', (event: AuctionBidEvent) =>
      current() && this.bidSubject.next(event),
    );
    socket.on('auction:player-live', (event: AuctionPlayerLiveEvent) =>
      current() && this.playerLiveSubject.next(event),
    );
    socket.on('auction:player-sold', (event: AuctionPlayerSoldEvent) =>
      current() && this.playerSoldSubject.next(event),
    );
    socket.on('auction:player-unsold', (event: AuctionPlayerUnsoldEvent) =>
      current() && this.playerUnsoldSubject.next(event),
    );
    socket.on('auction:team-updated', (event: AuctionTeamUpdatedEvent) =>
      current() && this.teamUpdatedSubject.next(event),
    );
    socket.on('auction:status', (event: AuctionStatusEvent) =>
      current() && this.statusSubject.next(event),
    );
    socket.on('auction:rtm-updated', (event: unknown) =>
      current() && this.rtmUpdatedSubject.next(event),
    );

    socket.connect();
  }

  leaveAuction(): void {
    ++this.connectionGeneration;
    this.connectionStatus = null;
    this.connectionLifecycle = null;
    if (this.socket && this.activeAuctionId) {
      this.socket.emit('auction:leave', { auctionId: this.activeAuctionId });
      this.socket.removeAllListeners();
      this.socket.disconnect();
    }
    this.socket = null;
    this.activeAuctionId = null;
    this.connectionSubject.next(false);
  }
}
