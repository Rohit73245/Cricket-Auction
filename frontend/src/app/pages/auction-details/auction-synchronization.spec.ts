import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { BehaviorSubject, Subject, of } from 'rxjs';

import { AuctionDetails } from './auction-details';

import {
  Auction,
  AuctionPlayer,
  AuctionService,
  AuctionTeam,
} from '../../services/auction';

import {
  AuctionRealtimeService,
  AuctionRealtimeState,
  AuctionStatusEvent,
  AuctionBidEvent,
  AuctionPlayerLiveEvent,
  AuctionPlayerSoldEvent,
  AuctionPlayerUnsoldEvent,
  AuctionTeamUpdatedEvent,
} from '../../services/auction-realtime';

import { PlayerService } from '../../services/player';

describe('AuctionDetails synchronization', () => {
  let fixture: ComponentFixture<AuctionDetails>;
  let component: AuctionDetails;

  let connection: BehaviorSubject<boolean>;
  let state: Subject<AuctionRealtimeState>;
  let status: Subject<AuctionStatusEvent>;
  let bid: Subject<AuctionBidEvent>;
  let live: Subject<AuctionPlayerLiveEvent>;
  let sold: Subject<AuctionPlayerSoldEvent>;
  let unsold: Subject<AuctionPlayerUnsoldEvent>;
  let teamUpdated: Subject<AuctionTeamUpdatedEvent>;

  let api: {
    getAuction: ReturnType<typeof vi.fn>;
    getAuctionTeams: ReturnType<typeof vi.fn>;
    getAuctionPlayers: ReturnType<typeof vi.fn>;
    placeBid: ReturnType<typeof vi.fn>;
  };

  const auction: Auction = {
    id: 'sync-auction',
    name: 'Synchronization Test',
    mode: 'EXISTING_LEAGUE',
    status: 'ACTIVE',
    phase: 'SET_PREPARATION',
    currentSetNumber: 4,
    preparationEndsAt: '2026-12-04T10:01:00.000Z',
    visibility: 'PRIVATE',
    leagueId: 'IPL',
    season: '2026',
    selectedTeams: ['MI', 'CSK'],
    createdAt: '2026-12-04T09:00:00.000Z',
    updatedAt: '2026-12-04T10:00:00.000Z',
    bidIncrements: {
      mode: 'FIXED_EXACT',
      tiers: [{ below: 10000000, increment: 500000 }],
    },
  };

  const team: AuctionTeam = {
    id: 'team-mi',
    teamCode: 'MI',
    teamName: 'Mumbai Indians',
    totalPurse: 1250000000,
    remainingPurse: 1250000000,
  };

  const secondTeam: AuctionTeam = {
    id: 'team-csk',
    teamCode: 'CSK',
    teamName: 'Chennai Super Kings',
    totalPurse: 1250000000,
    remainingPurse: 1250000000,
  };

  function makePlayer(
    patch: Partial<AuctionPlayer> = {},
  ): AuctionPlayer {
    return {
      id: 'auction-player-1',
      status: 'LIVE',
      queueOrder: 1,
      setNumber: 4,
      setCode: 'BA1',
      basePrice: 20000000,
      biddingEndsAt: new Date(Date.now() + 30000).toISOString(),
      completedAt: null,
      soldPrice: null,
      team: null,
      player: {
        id: 'master-player-1',
        name: 'Test Player',
        role: 'BATTER',
        nationality: 'India',
        basePrice: 20000000,
      },
      ...patch,
    };
  }

  function emitState(
    patch: Partial<AuctionRealtimeState> = {},
  ): void {
    state.next({
      auction,
      currentPlayer: null,
      biddingEndsAt: null,
      players: [],
      teams: [team, secondTeam],
      ...patch,
    });
  }

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });

    connection = new BehaviorSubject(false);
    state = new Subject();
    status = new Subject();
    bid = new Subject();
    live = new Subject();
    sold = new Subject();
    unsold = new Subject();
    teamUpdated = new Subject();

    api = {
      getAuction: vi.fn().mockImplementation(() => of(auction)),
      getAuctionTeams: vi.fn().mockImplementation(
        () => of([team, secondTeam]),
      ),
      getAuctionPlayers: vi.fn().mockImplementation(() => of([])),
      placeBid: vi.fn().mockImplementation(() => of({})),
    };

    TestBed.configureTestingModule({
      imports: [AuctionDetails],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              paramMap: { get: () => auction.id },
            },
          },
        },
        {
          provide: AuctionService,
          useValue: api,
        },
        {
          provide: AuctionRealtimeService,
          useValue: {
            connection$: connection,
            state$: state,
            status$: status,
            bid$: bid,
            playerLive$: live,
            playerSold$: sold,
            playerUnsold$: unsold,
            teamUpdated$: teamUpdated,
            error$: new Subject(),
            connectToAuction: () => connection.next(true),
            leaveAuction: () => {},
          },
        },
        {
          provide: PlayerService,
          useValue: {
            getSeasonStats: () => of(null),
          },
        },
      ],
    });

    fixture = TestBed.createComponent(AuctionDetails);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('retains realtime metadata before initial REST loading', () => {
    const refreshResponse = new Subject<Auction>();
    const initialResponse = new Subject<Auction>();

    api.getAuction
      .mockReturnValueOnce(refreshResponse)
      .mockReturnValueOnce(initialResponse);

    component.ngOnInit();

    expect(component.auction()).toBeNull();

    status.next({
      status: 'ACTIVE',
      phase: 'BIDDING',
      auction: {
        currentSetNumber: 4,
        preparationEndsAt: null,
      },
    });

    initialResponse.next(auction);
    initialResponse.complete();

    expect(component.auction()?.phase).toBe('BIDDING');
    expect(component.auction()?.currentSetNumber).toBe(4);
    expect(component.auction()?.preparationEndsAt).toBeNull();
    expect(component.auction()?.selectedTeams)
      .toEqual(['MI', 'CSK']);

    refreshResponse.next(auction);
    refreshResponse.complete();

    expect(component.auction()?.phase).toBe('BIDDING');
    expect(component.auction()?.preparationEndsAt).toBeNull();
  });

  it('protects newer preparation metadata against delayed REST refresh', () => {
    component.ngOnInit();

    const delayed = new Subject<Auction>();

    api.getAuction.mockReturnValueOnce(delayed);

    connection.next(false);
    connection.next(true);

    status.next({
      status: 'ACTIVE',
      phase: 'SET_PREPARATION',
      auction: {
        currentSetNumber: 5,
        preparationEndsAt: '2026-12-04T10:05:00.000Z',
      },
    });

    delayed.next(auction);
    delayed.complete();

    expect(component.auction()?.currentSetNumber).toBe(5);
    expect(component.auction()?.preparationEndsAt)
      .toBe('2026-12-04T10:05:00.000Z');
  });

  it('protects explicit null against an older preparation deadline', () => {
    component.ngOnInit();

    const delayed = new Subject<Auction>();

    api.getAuction.mockReturnValueOnce(delayed);

    connection.next(false);
    connection.next(true);

    status.next({
      status: 'ACTIVE',
      phase: 'BIDDING',
      auction: { preparationEndsAt: null },
    });

    delayed.next(auction);
    delayed.complete();

    expect(component.auction()?.phase).toBe('BIDDING');
    expect(component.auction()?.preparationEndsAt).toBeNull();
  });

  it('allows REST to update fields not changed by intervening events', () => {
    component.ngOnInit();

    const delayed = new Subject<Auction>();

    api.getAuction.mockReturnValueOnce(delayed);

    connection.next(false);
    connection.next(true);

    status.next({
      status: 'ACTIVE',
      auction: { currentSetNumber: 6 },
    });

    delayed.next({
      ...auction,
      name: 'Updated Auction Name',
      currentSetNumber: 5,
      preparationEndsAt: '2026-12-04T10:06:00.000Z',
    });

    delayed.complete();

    expect(component.auction()?.currentSetNumber).toBe(6);
    expect(component.auction()?.name).toBe('Updated Auction Name');
    expect(component.auction()?.preparationEndsAt)
      .toBe('2026-12-04T10:06:00.000Z');
  });

  it('protects a newer live player against delayed REST players', () => {
    component.ngOnInit();

    const delayed = new Subject<AuctionPlayer[]>();

    api.getAuctionPlayers.mockReturnValueOnce(delayed);

    connection.next(false);
    connection.next(true);

    const player = makePlayer({
      id: 'new-live-player',
    });

    live.next({
      phase: 'BIDDING',
      player,
      biddingEndsAt: player.biddingEndsAt,
    });

    delayed.next([
      makePlayer({ id: 'old-live-player' }),
    ]);

    delayed.complete();

    expect(component.livePlayer()?.id).toBe('new-live-player');
    expect(component.auction()?.phase).toBe('BIDDING');
    expect(component.auction()?.preparationEndsAt).toBeNull();
  });

  it('protects the server bidding deadline against delayed REST', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T10:00:00.000Z'));

    component.ngOnInit();

    const delayed = new Subject<AuctionPlayer[]>();

    api.getAuctionPlayers.mockReturnValueOnce(delayed);

    connection.next(false);
    connection.next(true);

    const player = makePlayer({
      biddingEndsAt: '2026-12-04T10:00:30.000Z',
    });

    live.next({
      phase: 'BIDDING',
      player,
      biddingEndsAt: player.biddingEndsAt,
    });

    vi.advanceTimersByTime(5000);

    delayed.next([
      makePlayer({
        biddingEndsAt: '2026-12-04T10:00:10.000Z',
      }),
    ]);

    delayed.complete();

    expect(component.secondsRemaining()).toBe(25);

    vi.advanceTimersByTime(3000);

    expect(component.secondsRemaining()).toBe(22);
  });

  it('protects a newer team purse against delayed REST teams', () => {
    component.ngOnInit();

    const delayed = new Subject<AuctionTeam[]>();

    api.getAuctionTeams.mockReturnValueOnce(delayed);

    connection.next(false);
    connection.next(true);

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1230000000,
      team: {
        ...team,
        remainingPurse: 1230000000,
      },
    });

    delayed.next([team, secondTeam]);
    delayed.complete();

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1230000000);

    expect(component.teams()).toHaveLength(2);
  });

  it('recovers authoritative preparation metadata on a later reconnect', () => {
    component.ngOnInit();

    status.next({
      status: 'ACTIVE',
      phase: 'BIDDING',
      auction: { preparationEndsAt: null },
    });

    api.getAuction.mockReturnValueOnce(of({
      ...auction,
      phase: 'SET_PREPARATION',
      currentSetNumber: 5,
      preparationEndsAt: '2026-12-04T10:10:00.000Z',
    }));

    connection.next(false);
    connection.next(true);

    expect(component.auction()?.phase).toBe('SET_PREPARATION');
    expect(component.auction()?.currentSetNumber).toBe(5);
    expect(component.auction()?.preparationEndsAt)
      .toBe('2026-12-04T10:10:00.000Z');
  });

  it('cancels a superseded REST refresh', () => {
    component.ngOnInit();

    const older = new Subject<Auction>();
    const newer = new Subject<Auction>();

    api.getAuction
      .mockReturnValueOnce(older)
      .mockReturnValueOnce(newer);

    connection.next(false);
    connection.next(true);

    expect(older.observed).toBe(true);

    connection.next(false);
    connection.next(true);

    expect(older.observed).toBe(false);
    expect(newer.observed).toBe(true);

    newer.next({
      ...auction,
      currentSetNumber: 6,
      preparationEndsAt: '2026-12-04T10:06:00.000Z',
    });

    newer.complete();

    older.next({
      ...auction,
      currentSetNumber: 5,
    });

    older.complete();

    expect(component.auction()?.currentSetNumber).toBe(6);
    expect(component.auction()?.preparationEndsAt)
      .toBe('2026-12-04T10:06:00.000Z');
  });

  it('cancels all pending requests in a superseded refresh', () => {
    component.ngOnInit();

    const pendingAuction = new Subject<Auction>();
    const pendingTeams = new Subject<AuctionTeam[]>();
    const pendingPlayers = new Subject<AuctionPlayer[]>();

    api.getAuction.mockReturnValueOnce(pendingAuction);
    api.getAuctionTeams.mockReturnValueOnce(pendingTeams);
    api.getAuctionPlayers.mockReturnValueOnce(pendingPlayers);

    connection.next(false);
    connection.next(true);

    expect(pendingAuction.observed).toBe(true);
    expect(pendingTeams.observed).toBe(true);
    expect(pendingPlayers.observed).toBe(true);

    connection.next(false);
    connection.next(true);

    expect(pendingAuction.observed).toBe(false);
    expect(pendingTeams.observed).toBe(false);
    expect(pendingPlayers.observed).toBe(false);
  });

  it('prevents an older initial response from replacing a newer refresh', () => {
    const initial = new Subject<Auction>();

    api.getAuction
      .mockReturnValueOnce(of(auction))
      .mockReturnValueOnce(initial);

    component.ngOnInit();

    api.getAuction.mockReturnValueOnce(of({
      ...auction,
      phase: 'BIDDING',
      currentSetNumber: 5,
      preparationEndsAt: null,
    }));

    connection.next(false);
    connection.next(true);

    expect(component.auction()?.phase).toBe('BIDDING');
    expect(component.auction()?.currentSetNumber).toBe(5);

    initial.next(auction);
    initial.complete();

    expect(component.auction()?.phase).toBe('BIDDING');
    expect(component.auction()?.currentSetNumber).toBe(5);
    expect(component.auction()?.preparationEndsAt).toBeNull();
  });

  it('cancels the pending initial request on component destruction', () => {
    const initial = new Subject<Auction>();

    api.getAuction
      .mockReturnValueOnce(of(auction))
      .mockReturnValueOnce(initial);

    component.ngOnInit();

    expect(initial.observed).toBe(true);

    component.ngOnDestroy();

    expect(initial.observed).toBe(false);

    initial.next({
      ...auction,
      currentSetNumber: 99,
    });

    initial.complete();

    expect(component.auction()?.currentSetNumber).toBe(4);
  });

  it('cancels pending refresh requests on component destruction', () => {
    component.ngOnInit();

    const pendingAuction = new Subject<Auction>();
    const pendingTeams = new Subject<AuctionTeam[]>();
    const pendingPlayers = new Subject<AuctionPlayer[]>();

    api.getAuction.mockReturnValueOnce(pendingAuction);
    api.getAuctionTeams.mockReturnValueOnce(pendingTeams);
    api.getAuctionPlayers.mockReturnValueOnce(pendingPlayers);

    connection.next(false);
    connection.next(true);

    expect(pendingAuction.observed).toBe(true);
    expect(pendingTeams.observed).toBe(true);
    expect(pendingPlayers.observed).toBe(true);

    component.ngOnDestroy();

    expect(pendingAuction.observed).toBe(false);
    expect(pendingTeams.observed).toBe(false);
    expect(pendingPlayers.observed).toBe(false);

    pendingAuction.next({
      ...auction,
      currentSetNumber: 99,
    });

    pendingTeams.next([]);
    pendingPlayers.next([makePlayer()]);

    pendingAuction.complete();
    pendingTeams.complete();
    pendingPlayers.complete();

    expect(component.auction()?.currentSetNumber).toBe(4);
    expect(component.teams()).toHaveLength(2);
    expect(component.livePlayer()).toBeNull();
  });

  it('ignores realtime events after component destruction', () => {
    component.ngOnInit();

    component.ngOnDestroy();

    status.next({
      status: 'COMPLETED',
      phase: 'FINISHED',
    });

    const player = makePlayer();

    live.next({
      phase: 'BIDDING',
      player,
      biddingEndsAt: player.biddingEndsAt,
    });

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1000000000,
      team: {
        ...team,
        remainingPurse: 1000000000,
      },
    });

    expect(component.auction()?.status).toBe('ACTIVE');
    expect(component.auction()?.phase).toBe('SET_PREPARATION');
    expect(component.livePlayer()).toBeNull();

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(team.remainingPurse);
  });

  it('recovers through a later refresh after a request fails', () => {
    component.ngOnInit();

    const failed = new Subject<Auction>();

    api.getAuction.mockReturnValueOnce(failed);

    connection.next(false);
    connection.next(true);

    failed.error(new Error('Simulated network failure'));

    api.getAuction.mockReturnValueOnce(of({
      ...auction,
      currentSetNumber: 7,
      preparationEndsAt: '2026-12-04T10:07:00.000Z',
    }));

    connection.next(false);
    connection.next(true);

    expect(component.auction()?.currentSetNumber).toBe(7);
    expect(component.auction()?.preparationEndsAt)
      .toBe('2026-12-04T10:07:00.000Z');
  });

  it('recovers missing teams after an early full team update', () => {
    const delayed = new Subject<AuctionTeam[]>();

    api.getAuctionTeams.mockReturnValueOnce(delayed);

    component.ngOnInit();

    expect(component.teams()).toHaveLength(0);

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1230000000,
      team: {
        ...team,
        remainingPurse: 1230000000,
      },
    });

    delayed.next([team, secondTeam]);
    delayed.complete();

    expect(component.teams()).toHaveLength(2);

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1230000000);

    expect(component.teams().find(t => t.id === secondTeam.id)
      ?.remainingPurse).toBe(1250000000);
  });

  it('retains an early partial purse update until teams are loaded', () => {
    const delayed = new Subject<AuctionTeam[]>();

    api.getAuctionTeams.mockReturnValueOnce(delayed);

    component.ngOnInit();

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1230000000,
    });

    delayed.next([team, secondTeam]);
    delayed.complete();

    expect(component.teams()).toHaveLength(2);

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1230000000);
  });

  it('refreshes unaffected teams while preserving a newer team update', () => {
    component.ngOnInit();

    const delayed = new Subject<AuctionTeam[]>();

    api.getAuctionTeams.mockReturnValueOnce(delayed);

    connection.next(false);
    connection.next(true);

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1230000000,
      team: {
        ...team,
        remainingPurse: 1230000000,
      },
    });

    delayed.next([
      team,
      {
        ...secondTeam,
        remainingPurse: 1210000000,
      },
    ]);

    delayed.complete();

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1230000000);

    expect(component.teams().find(t => t.id === secondTeam.id)
      ?.remainingPurse).toBe(1210000000);
  });

  it('preserves the latest of multiple early purse updates', () => {
    const delayed = new Subject<AuctionTeam[]>();

    api.getAuctionTeams.mockReturnValueOnce(delayed);

    component.ngOnInit();

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1230000000,
    });

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1200000000,
    });

    delayed.next([team, secondTeam]);
    delayed.complete();

    expect(component.teams()).toHaveLength(2);

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1200000000);
  });

  it('preserves independent early updates for multiple teams', () => {
    const delayed = new Subject<AuctionTeam[]>();

    api.getAuctionTeams.mockReturnValueOnce(delayed);

    component.ngOnInit();

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1230000000,
    });

    teamUpdated.next({
      teamName: secondTeam.teamName,
      remainingPurse: 1210000000,
    });

    delayed.next([team, secondTeam]);
    delayed.complete();

    expect(component.teams()).toHaveLength(2);

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1230000000);

    expect(component.teams().find(t => t.id === secondTeam.id)
      ?.remainingPurse).toBe(1210000000);
  });

  it('protects a complete realtime team snapshot against delayed REST', () => {
    component.ngOnInit();

    const delayed = new Subject<AuctionTeam[]>();

    api.getAuctionTeams.mockReturnValueOnce(delayed);

    connection.next(false);
    connection.next(true);

    emitState({
      teams: [
        { ...team, remainingPurse: 1230000000 },
        { ...secondTeam, remainingPurse: 1210000000 },
      ],
    });

    delayed.next([team, secondTeam]);
    delayed.complete();

    expect(component.teams()).toHaveLength(2);

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1230000000);

    expect(component.teams().find(t => t.id === secondTeam.id)
      ?.remainingPurse).toBe(1210000000);
  });

  it('preserves a partial purse event following a full team event', () => {
    const delayed = new Subject<AuctionTeam[]>();

    api.getAuctionTeams.mockReturnValueOnce(delayed);

    component.ngOnInit();

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1230000000,
      team: { ...team, remainingPurse: 1230000000 },
    });

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1200000000,
    });

    delayed.next([team, secondTeam]);
    delayed.complete();

    expect(component.teams()).toHaveLength(2);

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1200000000);
  });

  it('preserves a full team event following an early partial event', () => {
    const delayed = new Subject<AuctionTeam[]>();

    api.getAuctionTeams.mockReturnValueOnce(delayed);

    component.ngOnInit();

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1230000000,
    });

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1190000000,
      team: { ...team, remainingPurse: 1190000000 },
    });

    delayed.next([team, secondTeam]);
    delayed.complete();

    expect(component.teams()).toHaveLength(2);

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1190000000);
  });

  it('does not duplicate teams after repeated full team events', () => {
    const delayed = new Subject<AuctionTeam[]>();

    api.getAuctionTeams.mockReturnValueOnce(delayed);

    component.ngOnInit();

    for (const remainingPurse of [
      1230000000,
      1210000000,
      1180000000,
    ]) {
      teamUpdated.next({
        teamName: team.teamName,
        remainingPurse,
        team: { ...team, remainingPurse },
      });
    }

    expect(component.teams()).toHaveLength(1);

    delayed.next([team, secondTeam]);
    delayed.complete();

    expect(component.teams()).toHaveLength(2);

    expect(component.teams().filter(t => t.id === team.id))
      .toHaveLength(1);

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1180000000);
  });

  it('accepts authoritative team purse information on a later reconnect', () => {
    component.ngOnInit();

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1230000000,
      team: { ...team, remainingPurse: 1230000000 },
    });

    api.getAuctionTeams.mockReturnValueOnce(of([
      { ...team, remainingPurse: 1170000000 },
      secondTeam,
    ]));

    connection.next(false);
    connection.next(true);

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1170000000);
  });

  it('preserves a valid selected team during team reconciliation', () => {
    component.ngOnInit();

    component.selectedTeamId.set(secondTeam.id);

    const delayed = new Subject<AuctionTeam[]>();

    api.getAuctionTeams.mockReturnValueOnce(delayed);

    connection.next(false);
    connection.next(true);

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1230000000,
      team: { ...team, remainingPurse: 1230000000 },
    });

    delayed.next([team, secondTeam]);
    delayed.complete();

    expect(component.selectedTeamId()).toBe(secondTeam.id);
    expect(component.teams()).toHaveLength(2);
  });

  it('does not apply an ambiguous partial purse update to multiple teams', () => {
    component.ngOnInit();

    emitState({
      teams: [
        team,
        { ...secondTeam, teamName: team.teamName },
      ],
    });

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1000000000,
    });

    expect(component.teams()).toHaveLength(2);

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1250000000);

    expect(component.teams().find(t => t.id === secondTeam.id)
      ?.remainingPurse).toBe(1250000000);
  });

  it('clears superseded pending team updates after a complete snapshot', () => {
    const delayed = new Subject<AuctionTeam[]>();

    api.getAuctionTeams.mockReturnValueOnce(delayed);

    component.ngOnInit();

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1230000000,
    });

    emitState({
      teams: [
        { ...team, remainingPurse: 1190000000 },
        secondTeam,
      ],
    });

    delayed.next([team, secondTeam]);
    delayed.complete();

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1190000000);

    api.getAuctionTeams.mockReturnValueOnce(of([
      { ...team, remainingPurse: 1150000000 },
      secondTeam,
    ]));

    connection.next(false);
    connection.next(true);

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1150000000);
  });

  it('preserves a partial update during a replacement refresh', () => {
    const older = new Subject<AuctionTeam[]>();
    const newer = new Subject<AuctionTeam[]>();

    api.getAuctionTeams
      .mockReturnValueOnce(older)
      .mockReturnValueOnce(newer);

    component.ngOnInit();

    expect(older.observed).toBe(true);

    connection.next(false);
    connection.next(true);

    expect(older.observed).toBe(false);
    expect(newer.observed).toBe(true);

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1230000000,
    });

    newer.next([team, secondTeam]);
    newer.complete();

    expect(component.teams()).toHaveLength(2);

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1230000000);
  });

  it('accepts fresh authoritative teams after cancelling an older request', () => {
    const older = new Subject<AuctionTeam[]>();

    api.getAuctionTeams.mockReturnValueOnce(older);

    component.ngOnInit();

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1230000000,
    });

    api.getAuctionTeams.mockReturnValueOnce(of([
      { ...team, remainingPurse: 1190000000 },
      secondTeam,
    ]));

    connection.next(false);
    connection.next(true);

    expect(older.observed).toBe(false);
    expect(component.teams()).toHaveLength(2);

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1190000000);
  });

  it('preserves independent updates during a replacement refresh', () => {
    const older = new Subject<AuctionTeam[]>();
    const newer = new Subject<AuctionTeam[]>();

    api.getAuctionTeams
      .mockReturnValueOnce(older)
      .mockReturnValueOnce(newer);

    component.ngOnInit();

    connection.next(false);
    connection.next(true);

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1230000000,
    });

    teamUpdated.next({
      teamName: secondTeam.teamName,
      remainingPurse: 1210000000,
    });

    newer.next([team, secondTeam]);
    newer.complete();

    expect(component.teams()).toHaveLength(2);

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1230000000);

    expect(component.teams().find(t => t.id === secondTeam.id)
      ?.remainingPurse).toBe(1210000000);
  });

  it('ignores cancelled team responses after successful reconciliation', () => {
    const older = new Subject<AuctionTeam[]>();

    api.getAuctionTeams.mockReturnValueOnce(older);

    component.ngOnInit();

    api.getAuctionTeams.mockReturnValueOnce(of([
      { ...team, remainingPurse: 1180000000 },
      secondTeam,
    ]));

    connection.next(false);
    connection.next(true);

    expect(older.observed).toBe(false);

    older.next([team]);
    older.complete();

    expect(component.teams()).toHaveLength(2);

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1180000000);
  });

  it('recovers missing teams after a failed initial team request', () => {
    const failed = new Subject<AuctionTeam[]>();

    api.getAuctionTeams.mockReturnValueOnce(failed);

    component.ngOnInit();

    teamUpdated.next({
      teamName: team.teamName,
      remainingPurse: 1230000000,
    });

    failed.error(new Error('Simulated team request failure'));

    api.getAuctionTeams.mockReturnValueOnce(of([
      { ...team, remainingPurse: 1200000000 },
      secondTeam,
    ]));

    connection.next(false);
    connection.next(true);

    expect(component.teams()).toHaveLength(2);

    expect(component.teams().find(t => t.id === team.id)
      ?.remainingPurse).toBe(1200000000);
  });

  it('does not restore a sold player from delayed REST', () => {
    component.ngOnInit();

    const player = makePlayer();

    live.next({
      player,
      phase: 'BIDDING',
      biddingEndsAt: player.biddingEndsAt,
    });

    const delayed = new Subject<AuctionPlayer[]>();

    api.getAuctionPlayers.mockReturnValueOnce(delayed);

    connection.next(false);
    connection.next(true);

    sold.next({
      player: player.player,
      team,
      soldPrice: 20000000,
      phase: 'IDLE',
      result: {
        ...player,
        status: 'SOLD',
        soldPrice: 20000000,
        team,
        completedAt: new Date().toISOString(),
      },
    });

    delayed.next([player]);
    delayed.complete();

    expect(component.livePlayer()).toBeNull();
    expect(component.currentBid()).toBeNull();
    expect(component.secondsRemaining()).toBe(0);
    expect(component.completedResults()).toHaveLength(1);
  });

  it('does not restore an unsold player from delayed REST', () => {
    component.ngOnInit();

    const player = makePlayer();

    live.next({
      player,
      phase: 'BIDDING',
      biddingEndsAt: player.biddingEndsAt,
    });

    const delayed = new Subject<AuctionPlayer[]>();

    api.getAuctionPlayers.mockReturnValueOnce(delayed);

    connection.next(false);
    connection.next(true);

    unsold.next({
      phase: 'IDLE',
      player: {
        ...player,
        status: 'UNSOLD',
        biddingEndsAt: null,
        completedAt: new Date().toISOString(),
      },
    });

    delayed.next([player]);
    delayed.complete();

    expect(component.livePlayer()).toBeNull();
    expect(component.currentBid()).toBeNull();
    expect(component.secondsRemaining()).toBe(0);
    expect(component.completedResults()).toHaveLength(1);
  });

  it('preserves the next live player after a duplicate sold event', () => {
    component.ngOnInit();

    const first = makePlayer();

    const next = makePlayer({
      id: 'auction-player-2',
      queueOrder: 2,
      player: {
        ...first.player,
        id: 'master-player-2',
        name: 'Next Player',
      },
    });

    const event: AuctionPlayerSoldEvent = {
      player: first.player,
      team,
      soldPrice: 20000000,
      phase: 'IDLE',
      result: {
        ...first,
        status: 'SOLD',
        soldPrice: 20000000,
        team,
        completedAt: new Date().toISOString(),
      },
    };

    live.next({
      player: first,
      phase: 'BIDDING',
      biddingEndsAt: first.biddingEndsAt,
    });

    sold.next(event);

    live.next({
      player: next,
      phase: 'BIDDING',
      biddingEndsAt: next.biddingEndsAt,
    });

    sold.next(event);

    expect(component.livePlayer()?.id).toBe(next.id);
    expect(component.auction()?.phase).toBe('BIDDING');
    expect(component.secondsRemaining()).toBeGreaterThan(0);
    expect(component.completedResults()).toHaveLength(1);
  });

  it('preserves the next live player after a duplicate unsold event', () => {
    component.ngOnInit();

    const first = makePlayer();

    const next = makePlayer({
      id: 'auction-player-2',
      queueOrder: 2,
      player: {
        ...first.player,
        id: 'master-player-2',
        name: 'Next Player',
      },
    });

    const event: AuctionPlayerUnsoldEvent = {
      phase: 'IDLE',
      player: {
        ...first,
        status: 'UNSOLD',
        biddingEndsAt: null,
        completedAt: new Date().toISOString(),
      },
    };

    live.next({
      player: first,
      phase: 'BIDDING',
      biddingEndsAt: first.biddingEndsAt,
    });

    unsold.next(event);

    live.next({
      player: next,
      phase: 'BIDDING',
      biddingEndsAt: next.biddingEndsAt,
    });

    unsold.next(event);

    expect(component.livePlayer()?.id).toBe(next.id);
    expect(component.auction()?.phase).toBe('BIDDING');
    expect(component.secondsRemaining()).toBeGreaterThan(0);
    expect(component.completedResults()).toHaveLength(1);
  });

  it('ignores a bid belonging to a previously settled player', () => {
    component.ngOnInit();

    const first = makePlayer();

    const next = makePlayer({
      id: 'auction-player-2',
      queueOrder: 2,
      player: {
        ...first.player,
        id: 'master-player-2',
        name: 'Next Player',
      },
    });

    live.next({
      player: first,
      phase: 'BIDDING',
      biddingEndsAt: first.biddingEndsAt,
    });

    unsold.next({
      phase: 'IDLE',
      player: {
        ...first,
        status: 'UNSOLD',
        biddingEndsAt: null,
        completedAt: new Date().toISOString(),
      },
    });

    live.next({
      player: next,
      phase: 'BIDDING',
      biddingEndsAt: next.biddingEndsAt,
    });

    const requestsBefore = api.getAuctionPlayers.mock.calls.length;

    bid.next({
      amount: 20000000,
      team,
      player: first.player,
      biddingEndsAt: new Date(Date.now() + 30000).toISOString(),
    });

    expect(component.livePlayer()?.id).toBe(next.id);
    expect(component.currentBid()).toBeNull();

    expect(api.getAuctionPlayers.mock.calls.length)
      .toBe(requestsBefore);
  });

  it('clears stale bidding state when the auction completes', () => {
    component.ngOnInit();

    const player = makePlayer();

    live.next({
      player,
      phase: 'BIDDING',
      biddingEndsAt: player.biddingEndsAt,
    });

    status.next({
      status: 'COMPLETED',
      phase: 'FINISHED',
      auction: {
        preparationEndsAt: null,
      },
    });

    expect(component.auction()?.status).toBe('COMPLETED');
    expect(component.auction()?.phase).toBe('FINISHED');
    expect(component.livePlayer()).toBeNull();
    expect(component.currentBid()).toBeNull();
    expect(component.secondsRemaining()).toBe(0);
  });

  it('clears bidding state when the auction is cancelled', () => {
    component.ngOnInit();

    const player = makePlayer();

    live.next({
      player,
      phase: 'BIDDING',
      biddingEndsAt: player.biddingEndsAt,
    });

    status.next({
      status: 'CANCELLED',
    });

    expect(component.auction()?.status).toBe('CANCELLED');
    expect(component.livePlayer()).toBeNull();
    expect(component.currentBid()).toBeNull();
    expect(component.secondsRemaining()).toBe(0);
  });

  it('ignores a delayed live event after auction completion', () => {
    component.ngOnInit();

    status.next({
      status: 'COMPLETED',
      phase: 'FINISHED',
    });

    const player = makePlayer();

    live.next({
      player,
      phase: 'BIDDING',
      biddingEndsAt: player.biddingEndsAt,
    });

    expect(component.auction()?.status).toBe('COMPLETED');
    expect(component.auction()?.phase).toBe('FINISHED');
    expect(component.livePlayer()).toBeNull();
    expect(component.secondsRemaining()).toBe(0);
  });

  it('ignores a delayed bid after auction completion', () => {
    component.ngOnInit();

    status.next({
      status: 'COMPLETED',
      phase: 'FINISHED',
    });

    const player = makePlayer();
    const requestsBefore = api.getAuctionPlayers.mock.calls.length;

    bid.next({
      amount: 20000000,
      team,
      player: player.player,
      biddingEndsAt: new Date(Date.now() + 30_000).toISOString(),
    });

    expect(component.currentBid()).toBeNull();
    expect(component.secondsRemaining()).toBe(0);

    expect(api.getAuctionPlayers.mock.calls.length)
      .toBe(requestsBefore);
  });

  it('retains settlement history after auction completion', () => {
    component.ngOnInit();

    status.next({
      status: 'COMPLETED',
      phase: 'FINISHED',
    });

    const player = makePlayer();

    sold.next({
      player: player.player,
      team,
      soldPrice: 20000000,
      phase: 'IDLE',
      result: {
        ...player,
        status: 'SOLD',
        soldPrice: 20000000,
        team,
        completedAt: new Date().toISOString(),
      },
    });

    expect(component.completedResults()).toHaveLength(1);
    expect(component.auction()?.phase).toBe('FINISHED');
    expect(component.livePlayer()).toBeNull();
    expect(component.secondsRemaining()).toBe(0);
  });

  it('does not restore live bidding from a delayed terminal REST response', () => {
    component.ngOnInit();

    const player = makePlayer();
    const delayed = new Subject<AuctionPlayer[]>();

    api.getAuctionPlayers.mockReturnValueOnce(delayed);

    connection.next(false);
    connection.next(true);

    status.next({
      status: 'COMPLETED',
      phase: 'FINISHED',
    });

    delayed.next([player]);
    delayed.complete();

    expect(component.auction()?.status).toBe('COMPLETED');
    expect(component.auction()?.phase).toBe('FINISHED');
    expect(component.livePlayer()).toBeNull();
    expect(component.currentBid()).toBeNull();
    expect(component.secondsRemaining()).toBe(0);
  });

  it('clears inconsistent live players when REST reports a completed auction', () => {
    component.ngOnInit();

    api.getAuction.mockReturnValueOnce(of({
      ...auction,
      status: 'COMPLETED',
      phase: 'FINISHED',
      preparationEndsAt: null,
    }));

    api.getAuctionPlayers.mockReturnValueOnce(of([
      makePlayer(),
    ]));

    connection.next(false);
    connection.next(true);

    expect(component.auction()?.status).toBe('COMPLETED');
    expect(component.livePlayer()).toBeNull();
    expect(component.currentBid()).toBeNull();
    expect(component.secondsRemaining()).toBe(0);
  });

  it('preserves a terminal auction phase after a delayed unsold event', () => {
    component.ngOnInit();

    status.next({
      status: 'COMPLETED',
      phase: 'FINISHED',
    });

    const player = makePlayer();

    unsold.next({
      phase: 'IDLE',
      player: {
        ...player,
        status: 'UNSOLD',
        biddingEndsAt: null,
        completedAt: new Date().toISOString(),
      },
    });

    expect(component.completedResults()).toHaveLength(1);
    expect(component.auction()?.status).toBe('COMPLETED');
    expect(component.auction()?.phase).toBe('FINISHED');
    expect(component.livePlayer()).toBeNull();
    expect(component.secondsRemaining()).toBe(0);
  });

  function setupPendingBid() {
    component.ngOnInit();

    const deadline = new Date(Date.now() + 30_000).toISOString();

    const player = makePlayer({
      biddingEndsAt: deadline,
    });

    const activeAuction: Auction = {
      ...auction,
      phase: 'BIDDING',
      preparationEndsAt: null,
    };

    api.getAuction.mockReturnValue(of(activeAuction));
    api.getAuctionPlayers.mockReturnValue(of([player]));

    emitState({
      auction: activeAuction,
      currentPlayer: player,
      biddingEndsAt: deadline,
      players: [player],
    });

    component.selectTeam(team.id);

    const response = new Subject<unknown>();

    api.placeBid.mockReturnValueOnce(response);

    expect(component.canPlaceBid()).toBe(true);

    component.placeBid();

    expect(api.placeBid).toHaveBeenCalledWith(
      auction.id,
      {
        teamId: team.id,
        amount: 20000000,
      },
    );

    expect(component.bidSubmitting()).toBe(true);

    return { player, deadline, response };
  }

  it('shows waiting feedback when HTTP succeeds before realtime confirmation', () => {
    const { response } = setupPendingBid();

    response.next({});
    response.complete();

    expect(component.bidMessage()).toBe(
      'Bid submitted. Waiting for live confirmation.',
    );

    expect(component.bidSubmitting()).toBe(false);
    expect(component.bidError()).toBe('');
  });

  it('preserves realtime confirmation after delayed HTTP success', () => {
    const { player, deadline, response } = setupPendingBid();

    bid.next({
      amount: 20000000,
      team,
      player: player.player,
      biddingEndsAt: deadline,
    });

    expect(component.bidMessage()).toBe(
      'Bid accepted successfully.',
    );

    response.next({});
    response.complete();

    expect(component.bidMessage()).toBe(
      'Bid accepted successfully.',
    );

    expect(component.bidSubmitting()).toBe(false);
  });

  it('preserves realtime confirmation after delayed HTTP error', () => {
    const { player, deadline, response } = setupPendingBid();

    bid.next({
      amount: 20000000,
      team,
      player: player.player,
      biddingEndsAt: deadline,
    });

    response.error({
      error: { message: 'Obsolete response' },
    });

    expect(component.bidMessage()).toBe(
      'Bid accepted successfully.',
    );

    expect(component.bidError()).toBe('');
    expect(component.bidSubmitting()).toBe(false);
  });

  it('displays a current HTTP bid rejection', () => {
    const { response } = setupPendingBid();

    response.error({
      error: { message: 'Insufficient purse.' },
    });

    expect(component.bidError()).toBe('Insufficient purse.');
    expect(component.bidSubmitting()).toBe(false);
  });

  it('ignores HTTP success after the submitted player is settled', () => {
    const { player, response } = setupPendingBid();

    unsold.next({
      phase: 'IDLE',
      player: {
        ...player,
        status: 'UNSOLD',
        biddingEndsAt: null,
        completedAt: new Date().toISOString(),
      },
    });

    response.next({});
    response.complete();

    expect(component.livePlayer()).toBeNull();
    expect(component.bidMessage()).toBe('');
    expect(component.bidError()).toBe('');
    expect(component.bidSubmitting()).toBe(false);
  });

  it('ignores HTTP error after the next player becomes live', () => {
    const { player, response } = setupPendingBid();

    const next = makePlayer({
      id: 'auction-player-2',
      queueOrder: 2,
      player: {
        ...player.player,
        id: 'master-player-2',
        name: 'Next Player',
      },
    });

    live.next({
      player: next,
      phase: 'BIDDING',
      biddingEndsAt: next.biddingEndsAt,
    });

    response.error({
      error: { message: 'Previous player error' },
    });

    expect(component.livePlayer()?.id).toBe(next.id);
    expect(component.bidError()).toBe('');
    expect(component.bidMessage()).toBe('');
    expect(component.bidSubmitting()).toBe(false);
  });

  it('ignores HTTP feedback after selecting a different team', () => {
    const { response } = setupPendingBid();

    component.selectTeam(secondTeam.id);

    response.error({
      error: { message: 'Previous team error' },
    });

    expect(component.selectedTeamId()).toBe(secondTeam.id);
    expect(component.bidError()).toBe('');
    expect(component.bidSubmitting()).toBe(false);
  });

  it('cancels a pending HTTP bid subscription on destruction', () => {
    const { response } = setupPendingBid();

    expect(response.observed).toBe(true);

    component.ngOnDestroy();

    expect(response.observed).toBe(false);
    expect(component.bidSubmitting()).toBe(false);

    response.next({});
    response.complete();

    expect(component.bidMessage()).toBe('');
  });

  it('ignores delayed HTTP feedback after auction completion', () => {
    const { response } = setupPendingBid();

    status.next({
      status: 'COMPLETED',
      phase: 'FINISHED',
    });

    response.next({});
    response.complete();

    expect(component.auction()?.status).toBe('COMPLETED');
    expect(component.livePlayer()).toBeNull();
    expect(component.bidMessage()).toBe('');
    expect(component.bidSubmitting()).toBe(false);
  });

  it('rejects inconsistent live bidding in a terminal realtime snapshot', () => {
    component.ngOnInit();

    const player = makePlayer();

    emitState({
      auction: {
        ...auction,
        status: 'COMPLETED',
        phase: 'FINISHED',
        preparationEndsAt: null,
      },
      currentPlayer: player,
      biddingEndsAt: player.biddingEndsAt,
      players: [player],
    });

    expect(component.auction()?.status).toBe('COMPLETED');
    expect(component.livePlayer()).toBeNull();
    expect(component.currentBid()).toBeNull();
    expect(component.secondsRemaining()).toBe(0);
  });

  it('recovers the live player without losing an early accepted bid', () => {
    component.ngOnInit();

    const deadline = new Date(Date.now() + 30_000).toISOString();

    const player = makePlayer({
      biddingEndsAt: new Date(Date.now() + 10_000).toISOString(),
    });

    const delayed = new Subject<AuctionPlayer[]>();

    api.getAuctionPlayers.mockReturnValueOnce(delayed);

    expect(component.livePlayer()).toBeNull();

    bid.next({
      amount: 22000000,
      team,
      player: player.player,
      biddingEndsAt: deadline,
    });

    expect(Number(component.currentBid()?.amount))
      .toBe(22000000);

    delayed.next([player]);
    delayed.complete();

    expect(component.livePlayer()?.id).toBe(player.id);

    expect(Number(component.currentBid()?.amount))
      .toBe(22000000);

    expect(component.currentBid()?.teamId).toBe(team.id);
  });

  it('preserves the accepted bid deadline during early player recovery', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T10:00:00.000Z'));

    component.ngOnInit();

    const player = makePlayer({
      biddingEndsAt: '2026-12-04T10:00:10.000Z',
    });

    const delayed = new Subject<AuctionPlayer[]>();

    api.getAuctionPlayers.mockReturnValueOnce(delayed);

    bid.next({
      amount: 22000000,
      team,
      player: player.player,
      biddingEndsAt: '2026-12-04T10:00:30.000Z',
    });

    expect(component.secondsRemaining()).toBe(30);

    vi.advanceTimersByTime(3000);

    delayed.next([player]);
    delayed.complete();

    expect(component.livePlayer()?.id).toBe(player.id);
    expect(component.secondsRemaining()).toBe(27);

    expect(Number(component.currentBid()?.amount))
      .toBe(22000000);
  });

  it('preserves the latest early bid when another accepted bid arrives', () => {
    component.ngOnInit();

    const player = makePlayer();

    const firstResponse = new Subject<AuctionPlayer[]>();
    const secondResponse = new Subject<AuctionPlayer[]>();

    api.getAuctionPlayers
      .mockReturnValueOnce(firstResponse)
      .mockReturnValueOnce(secondResponse);

    bid.next({
      amount: 20000000,
      team,
      player: player.player,
      biddingEndsAt: new Date(Date.now() + 30_000).toISOString(),
    });

    bid.next({
      amount: 22000000,
      team: secondTeam,
      player: player.player,
      biddingEndsAt: new Date(Date.now() + 30_000).toISOString(),
    });

    expect(firstResponse.observed).toBe(false);

    firstResponse.next([player]);
    firstResponse.complete();

    secondResponse.next([player]);
    secondResponse.complete();

    expect(component.livePlayer()?.id).toBe(player.id);

    expect(Number(component.currentBid()?.amount))
      .toBe(22000000);

    expect(component.currentBid()?.teamId)
      .toBe(secondTeam.id);
  });

  it('does not restore an early bidding session after settlement', () => {
    component.ngOnInit();

    const player = makePlayer();
    const delayed = new Subject<AuctionPlayer[]>();

    api.getAuctionPlayers.mockReturnValueOnce(delayed);

    bid.next({
      amount: 20000000,
      team,
      player: player.player,
      biddingEndsAt: new Date(Date.now() + 30_000).toISOString(),
    });

    sold.next({
      player: player.player,
      team,
      soldPrice: 20000000,
      phase: 'IDLE',
      result: {
        ...player,
        status: 'SOLD',
        team,
        soldPrice: 20000000,
        completedAt: new Date().toISOString(),
      },
    });

    delayed.next([player]);
    delayed.complete();

    expect(component.livePlayer()).toBeNull();
    expect(component.currentBid()).toBeNull();
    expect(component.secondsRemaining()).toBe(0);
    expect(component.completedResults()).toHaveLength(1);
  });

  it('does not restore an early bid after auction completion', () => {
    component.ngOnInit();

    const player = makePlayer();
    const delayed = new Subject<AuctionPlayer[]>();

    api.getAuctionPlayers.mockReturnValueOnce(delayed);

    bid.next({
      amount: 20000000,
      team,
      player: player.player,
      biddingEndsAt: new Date(Date.now() + 30_000).toISOString(),
    });

    status.next({
      status: 'COMPLETED',
      phase: 'FINISHED',
    });

    delayed.next([player]);
    delayed.complete();

    expect(component.auction()?.status).toBe('COMPLETED');
    expect(component.livePlayer()).toBeNull();
    expect(component.currentBid()).toBeNull();
    expect(component.secondsRemaining()).toBe(0);
  });

  it('accepts a newer REST bid during early player recovery', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T10:00:00.000Z'));

    component.ngOnInit();

    const player = makePlayer({
      biddingEndsAt: '2026-12-04T10:00:35.000Z',
      bids: [{
        id: 'newer-rest-bid',
        amount: 24000000,
        team: secondTeam,
      }],
    });

    const delayed = new Subject<AuctionPlayer[]>();

    api.getAuctionPlayers.mockReturnValueOnce(delayed);

    bid.next({
      amount: 22000000,
      team,
      player: player.player,
      biddingEndsAt: '2026-12-04T10:00:30.000Z',
    });

    delayed.next([player]);
    delayed.complete();

    expect(component.livePlayer()?.id).toBe(player.id);
    expect(Number(component.currentBid()?.amount)).toBe(24000000);
    expect(component.currentBid()?.teamId).toBe(secondTeam.id);
    expect(component.secondsRemaining()).toBe(35);
  });

  it('reconciles an identical REST bid without resetting its deadline', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T10:00:00.000Z'));

    component.ngOnInit();

    const deadline = '2026-12-04T10:00:30.000Z';

    const player = makePlayer({
      biddingEndsAt: deadline,
      bids: [{
        id: 'matching-rest-bid',
        amount: 22000000,
        team,
      }],
    });

    const delayed = new Subject<AuctionPlayer[]>();

    api.getAuctionPlayers.mockReturnValueOnce(delayed);

    bid.next({
      amount: 22000000,
      team,
      player: player.player,
      biddingEndsAt: deadline,
    });

    vi.advanceTimersByTime(5000);

    delayed.next([player]);
    delayed.complete();

    expect(component.livePlayer()?.id).toBe(player.id);
    expect(Number(component.currentBid()?.amount)).toBe(22000000);
    expect(component.currentBid()?.teamId).toBe(team.id);
    expect(component.secondsRemaining()).toBe(25);
  });

  it('does not transfer a pending bid to a different live player', () => {
    component.ngOnInit();

    const previous = makePlayer();

    const next = makePlayer({
      id: 'auction-player-2',
      queueOrder: 2,
      player: {
        ...previous.player,
        id: 'master-player-2',
        name: 'Next Player',
      },
    });

    const delayed = new Subject<AuctionPlayer[]>();

    api.getAuctionPlayers.mockReturnValueOnce(delayed);

    bid.next({
      amount: 22000000,
      team,
      player: previous.player,
      biddingEndsAt: new Date(Date.now() + 30_000).toISOString(),
    });

    delayed.next([next]);
    delayed.complete();

    expect(component.livePlayer()?.id).toBe(next.id);
    expect(component.currentBid()).toBeNull();
  });

  it('retains a pending early bid across a temporarily empty REST response', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T10:00:00.000Z'));

    component.ngOnInit();

    const player = makePlayer({
      biddingEndsAt: '2026-12-04T10:00:10.000Z',
    });

    api.getAuction.mockReturnValue(of({
      ...auction,
      phase: 'BIDDING',
      preparationEndsAt: null,
    }));

    api.getAuctionPlayers.mockReturnValueOnce(of([]));

    bid.next({
      amount: 22000000,
      team,
      player: player.player,
      biddingEndsAt: '2026-12-04T10:00:30.000Z',
    });

    expect(component.livePlayer()).toBeNull();

    vi.advanceTimersByTime(3000);

    api.getAuctionPlayers.mockReturnValueOnce(of([player]));

    connection.next(false);
    connection.next(true);

    expect(component.livePlayer()?.id).toBe(player.id);
    expect(Number(component.currentBid()?.amount)).toBe(22000000);
    expect(component.currentBid()?.teamId).toBe(team.id);
    expect(component.secondsRemaining()).toBe(27);
  });

  it('preserves a newer realtime snapshot during pending bid recovery', () => {
    component.ngOnInit();

    const player = makePlayer();

    const delayed = new Subject<AuctionPlayer[]>();

    api.getAuctionPlayers.mockReturnValueOnce(delayed);

    bid.next({
      amount: 22000000,
      team,
      player: player.player,
      biddingEndsAt: new Date(Date.now() + 30_000).toISOString(),
    });

    const newerPlayer = {
      ...player,
      bids: [{
        id: 'newer-snapshot-bid',
        amount: 24000000,
        team: secondTeam,
      }],
    };

    emitState({
      auction: {
        ...auction,
        phase: 'BIDDING',
        preparationEndsAt: null,
      },
      currentPlayer: newerPlayer,
      biddingEndsAt: newerPlayer.biddingEndsAt,
      players: [newerPlayer],
    });

    delayed.next([player]);
    delayed.complete();

    expect(component.livePlayer()?.id).toBe(player.id);
    expect(Number(component.currentBid()?.amount)).toBe(24000000);
    expect(component.currentBid()?.teamId).toBe(secondTeam.id);
  });

  it('loads preparation metadata from REST', () => {
    component.ngOnInit();

    expect(component.auction()?.phase).toBe('SET_PREPARATION');
    expect(component.auction()?.currentSetNumber).toBe(4);
    expect(component.auction()?.preparationEndsAt)
      .toBe(auction.preparationEndsAt);
  });

  it('synchronizes preparation metadata from Socket.IO state', () => {
    component.ngOnInit();

    emitState({
      auction: {
        ...auction,
        currentSetNumber: 5,
        preparationEndsAt: '2026-12-04T10:05:00.000Z',
      },
    });

    expect(component.auction()?.currentSetNumber).toBe(5);
    expect(component.auction()?.preparationEndsAt)
      .toBe('2026-12-04T10:05:00.000Z');
  });

  it('preserves auction configuration during partial status updates', () => {
    component.ngOnInit();

    status.next({
      status: 'ACTIVE',
      auction: { currentSetNumber: 5 },
    });

    expect(component.auction()?.currentSetNumber).toBe(5);
    expect(component.auction()?.selectedTeams)
      .toEqual(['MI', 'CSK']);
    expect(component.auction()?.bidIncrements)
      .toEqual(auction.bidIncrements);
    expect(component.auction()?.leagueId).toBe('IPL');
    expect(component.auction()?.season).toBe('2026');
  });

  it('preserves omitted preparation metadata', () => {
    component.ngOnInit();

    status.next({ status: 'ACTIVE' });

    expect(component.auction()?.phase).toBe('SET_PREPARATION');
    expect(component.auction()?.currentSetNumber).toBe(4);
    expect(component.auction()?.preparationEndsAt)
      .toBe(auction.preparationEndsAt);
  });

  it('clears preparation metadata when explicit null is received', () => {
    component.ngOnInit();

    status.next({
      status: 'COMPLETED',
      phase: 'FINISHED',
      auction: {
        currentSetNumber: null,
        preparationEndsAt: null,
      },
    });

    expect(component.auction()?.status).toBe('COMPLETED');
    expect(component.auction()?.phase).toBe('FINISHED');
    expect(component.auction()?.currentSetNumber).toBeNull();
    expect(component.auction()?.preparationEndsAt).toBeNull();
  });

  it('supports phase supplied inside the partial auction object', () => {
    component.ngOnInit();

    status.next({
      status: 'ACTIVE',
      auction: { phase: 'BIDDING' },
    });

    expect(component.auction()?.phase).toBe('BIDDING');
  });

  it('clears preparation deadline when a player becomes live', () => {
    component.ngOnInit();

    const player = makePlayer();

    live.next({
      phase: 'BIDDING',
      player,
      biddingEndsAt: player.biddingEndsAt,
    });

    expect(component.auction()?.phase).toBe('BIDDING');
    expect(component.auction()?.preparationEndsAt).toBeNull();
    expect(component.livePlayer()?.id).toBe(player.id);
    expect(component.currentBid()).toBeNull();
  });

  it('uses the server bidding deadline instead of restarting locally', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T10:00:00.000Z'));

    component.ngOnInit();

    const player = makePlayer({
      biddingEndsAt: '2026-12-04T10:00:12.000Z',
    });

    live.next({
      phase: 'BIDDING',
      player,
      biddingEndsAt: player.biddingEndsAt,
    });

    expect(component.secondsRemaining()).toBe(12);

    vi.advanceTimersByTime(3000);

    expect(component.secondsRemaining()).toBe(9);
  });
});
