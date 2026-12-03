import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { BehaviorSubject, Subject, of } from 'rxjs';
import { AuctionDetails } from './auction-details';
import { Auction, AuctionPlayer, AuctionService, AuctionTeam } from '../../services/auction';
import {
  AuctionRealtimeService,
  AuctionRealtimeState,
  AuctionPlayerSoldEvent,
  AuctionPlayerUnsoldEvent,
} from '../../services/auction-realtime';
import { PlayerService } from '../../services/player';

describe('AuctionDetails recent results integration', () => {
  let component: AuctionDetails;
  let fixture: ComponentFixture<AuctionDetails>;
  let connection: BehaviorSubject<boolean>;
  let state: Subject<AuctionRealtimeState>;
  let sold: Subject<AuctionPlayerSoldEvent>;
  let unsold: Subject<AuctionPlayerUnsoldEvent>;
  let players: AuctionPlayer[];

  const auction = {
    id: 'test-auction',
    name: 'Results Test',
    status: 'ACTIVE',
    mode: 'EXISTING_LEAGUE',
    visibility: 'PRIVATE',
    leagueId: 'IPL',
    season: '2026',
  } as Auction;

  const team = {
    id: 'team-1',
    teamCode: 'MI',
    teamName: 'Mumbai Indians',
    totalPurse: 1250000000,
    remainingPurse: 1230000000,
  } as AuctionTeam;

  function result(
    n: number,
    status: AuctionPlayer['status'] = 'SOLD',
  ): AuctionPlayer {
    return {
      id: `auction-player-${n}`,
      status,
      queueOrder: n,
      basePrice: 20000000,
      biddingEndsAt: null,
      completedAt: new Date(Date.UTC(2026, 11, 3, 10, n)).toISOString(),
      soldPrice: status === 'SOLD' ? 22000000 : null,
      team: status === 'SOLD' ? team : null,
      player: {
        id: `player-${n}`,
        name: `Player ${n}`,
        role: 'BATTER',
        nationality: 'India',
        basePrice: 20000000,
      },
    };
  }

  function emitSold(player: AuctionPlayer) {
    sold.next({
      player: player.player,
      team,
      soldPrice: player.soldPrice!,
      result: player,
    });
  }

  function emitState(records: AuctionPlayer[]) {
    state.next({
      auction,
      currentPlayer: null,
      biddingEndsAt: null,
      players: records,
      teams: [team],
    });
  }

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });

    players = [];
    connection = new BehaviorSubject(false);
    state = new Subject();
    sold = new Subject();
    unsold = new Subject();

    TestBed.configureTestingModule({
      imports: [AuctionDetails],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { paramMap: { get: () => auction.id } },
          },
        },
        {
          provide: AuctionService,
          useValue: {
            getAuction: () => of(auction),
            getAuctionTeams: () => of([team]),
            getAuctionPlayers: () => of(players),
          },
        },
        {
          provide: AuctionRealtimeService,
          useValue: {
            connection$: connection,
            state$: state,
            playerSold$: sold,
            playerUnsold$: unsold,
            bid$: new Subject(),
            playerLive$: new Subject(),
            teamUpdated$: new Subject(),
            status$: new Subject(),
            error$: new Subject(),
            connectToAuction: () => connection.next(true),
            leaveAuction: () => {},
          },
        },
        { provide: PlayerService, useValue: {} },
      ],
    });

    fixture = TestBed.createComponent(AuctionDetails);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  it('restores completed results during initial loading', () => {
    players = [result(1), result(2, 'UNSOLD')];
    component.ngOnInit();

    expect(component.completedResults().map(p => p.id))
      .toEqual([result(2).id, result(1).id]);
  });

  it('adds a SOLD event immediately', () => {
    component.ngOnInit();
    emitSold(result(1));

    expect(component.recentResults()[0].status).toBe('SOLD');
  });

  it('adds an UNSOLD event immediately', () => {
    component.ngOnInit();
    unsold.next({ player: result(1, 'UNSOLD') });

    expect(component.recentResults()[0].status).toBe('UNSOLD');
  });

  it('prevents duplicate settlement results', () => {
    component.ngOnInit();
    emitSold(result(1));
    emitSold(result(1));
    emitState([result(1)]);

    expect(component.completedResults()).toHaveLength(1);
  });

  it('displays only the latest five completed players', () => {
    players = Array.from({ length: 7 }, (_, i) => result(i + 1));
    component.ngOnInit();

    expect(component.completedResults()).toHaveLength(7);
    expect(component.recentResults().map(p => p.queueOrder))
      .toEqual([7, 6, 5, 4, 3]);
  });

  it('preserves newer results against older REST snapshots', () => {
    players = [result(1)];
    component.ngOnInit();
    emitSold(result(2));

    connection.next(false);
    connection.next(true);

    expect(component.completedResults()).toHaveLength(2);
    expect(component.recentResults()[0].id).toBe(result(2).id);
  });

  it('restores missed results from Socket.IO state', () => {
    component.ngOnInit();
    emitState([result(1), result(2, 'UNSOLD')]);

    expect(component.completedResults()).toHaveLength(2);
  });

  it('restores missed results after reconnecting', () => {
    players = [result(1)];
    component.ngOnInit();

    connection.next(false);
    players = [result(1), result(2), result(3, 'UNSOLD')];
    connection.next(true);

    expect(component.completedResults()).toHaveLength(3);
    expect(component.recentResults()[0].id).toBe(result(3).id);
  });

  it('switches between recent five and all results', () => {
    players = Array.from({ length: 7 }, (_, i) => result(i + 1));
    component.ngOnInit();

    expect(component.displayedResults()).toHaveLength(5);

    component.toggleResults();
    expect(component.showAllResults()).toBe(true);
    expect(component.displayedResults()).toHaveLength(7);

    component.toggleResults();
    expect(component.showAllResults()).toBe(false);
    expect(component.displayedResults()).toHaveLength(5);
  });

  it('searches by partial player name', () => {
    players = [result(1), result(2), result(12)];
    component.ngOnInit();
    component.toggleResults();
    component.updateResultSearch('2');

    expect(component.displayedResults().map(p => p.queueOrder))
      .toEqual([12, 2]);
  });

  it('supports case-insensitive search and surrounding spaces', () => {
    players = [result(1), result(2)];
    component.ngOnInit();
    component.toggleResults();
    component.updateResultSearch('  PLAYER 2  ');

    expect(component.displayedResults().map(p => p.queueOrder))
      .toEqual([2]);
  });

  it('returns no results for an unmatched name', () => {
    players = [result(1)];
    component.ngOnInit();
    component.toggleResults();
    component.updateResultSearch('Unknown Player');

    expect(component.displayedResults()).toHaveLength(0);
  });

  it('restores all results when search is cleared', () => {
    players = Array.from({ length: 7 }, (_, i) => result(i + 1));
    component.ngOnInit();
    component.toggleResults();
    component.updateResultSearch('Player 2');

    expect(component.displayedResults()).toHaveLength(1);

    component.updateResultSearch('');
    expect(component.displayedResults()).toHaveLength(7);
  });

  it('clears search when returning to recent results', () => {
    players = Array.from({ length: 7 }, (_, i) => result(i + 1));
    component.ngOnInit();
    component.toggleResults();
    component.updateResultSearch('Player 1');

    component.toggleResults();

    expect(component.resultSearch()).toBe('');
    expect(component.displayedResults().map(p => p.queueOrder))
      .toEqual([7, 6, 5, 4, 3]);

    component.toggleResults();
    expect(component.displayedResults()).toHaveLength(7);
  });

  it('includes new matching SOLD and UNSOLD results during search', () => {
    component.ngOnInit();
    component.toggleResults();
    component.updateResultSearch('Player 1');

    emitSold(result(10));
    unsold.next({ player: result(11, 'UNSOLD') });

    expect(component.displayedResults().map(p => p.queueOrder))
      .toEqual([11, 10]);
  });

  it('keeps nonmatching incoming results filtered without losing them', () => {
    players = [result(1)];
    component.ngOnInit();
    component.toggleResults();
    component.updateResultSearch('Player 1');

    emitSold(result(2));

    expect(component.displayedResults()).toHaveLength(1);
    expect(component.completedResults()).toHaveLength(2);

    component.updateResultSearch('');
    expect(component.displayedResults()).toHaveLength(2);
  });

  it('renders only five results and hides search initially', () => {
    players = Array.from({ length: 7 }, (_, i) => result(i + 1));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;

    expect(root.querySelectorAll('.history-item')).toHaveLength(5);
    expect(root.querySelector('.results-search')).toBeNull();
    expect(root.querySelector('.results-toggle')).not.toBeNull();
  });

  it('hides View All when five or fewer results exist', () => {
    players = Array.from({ length: 5 }, (_, i) => result(i + 1));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;

    expect(root.querySelectorAll('.history-item')).toHaveLength(5);
    expect(root.querySelector('.results-toggle')).toBeNull();
  });

  it('renders all results and search after clicking View All', () => {
    players = Array.from({ length: 7 }, (_, i) => result(i + 1));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('.results-toggle')!.click();
    fixture.detectChanges();

    expect(root.querySelectorAll('.history-item')).toHaveLength(7);
    expect(root.querySelector('.results-search input')).not.toBeNull();
    expect(root.querySelector('.results-toggle')!
      .getAttribute('aria-expanded')).toBe('true');
  });

  it('renders unmatched search feedback and clears it', () => {
    players = Array.from({ length: 7 }, (_, i) => result(i + 1));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('.results-toggle')!.click();
    fixture.detectChanges();

    const input = root.querySelector<HTMLInputElement>('.results-search input')!;
    input.value = 'Unknown Player';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();

    expect(root.querySelectorAll('.history-item')).toHaveLength(0);
    expect(root.querySelector('.empty-history')?.textContent)
      .toContain('No matching players');

    root.querySelector<HTMLButtonElement>('.results-search button')!.click();
    fixture.detectChanges();

    expect(root.querySelectorAll('.history-item')).toHaveLength(7);
    expect(input.value).toBe('');
  });

  it('resets scroll position when searching or switching modes', () => {
    players = Array.from({ length: 10 }, (_, i) => result(i + 1));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('.results-toggle')!.click();
    fixture.detectChanges();

    const list = root.querySelector<HTMLElement>('.bid-history-list')!;

    list.scrollTop = 150;
    component.updateResultSearch('Player');
    expect(list.scrollTop).toBe(0);

    list.scrollTop = 150;
    component.updateResultSearch('');
    expect(list.scrollTop).toBe(0);

    list.scrollTop = 150;
    component.toggleResults();
    expect(list.scrollTop).toBe(0);

    fixture.detectChanges();
    expect(root.querySelector('.results-search')).toBeNull();
    expect(root.querySelectorAll('.history-item')).toHaveLength(5);
  });

  it('displays the historical full team name', () => {
    component.ngOnInit();

    expect(component.teamCardDetails().get(team.id)?.name)
      .toBe('Mumbai Indians');
  });

  it('calculates the remaining purse percentage', () => {
    component.ngOnInit();

    expect(component.teamCardDetails().get(team.id)?.pursePercentage)
      .toBeCloseTo(98.4);
  });

  it('counts only purchased players in the squad', () => {
    players = [
      result(1),
      result(2, 'UNSOLD'),
      result(3, 'QUEUED'),
    ];

    component.ngOnInit();

    expect(component.teamCardDetails().get(team.id)?.squadSize)
      .toBe(1);
  });

  it('updates squad size immediately after a purchase', () => {
    component.ngOnInit();

    expect(component.teamCardDetails().get(team.id)?.squadSize)
      .toBe(0);

    emitSold(result(1));

    expect(component.teamCardDetails().get(team.id)?.squadSize)
      .toBe(1);
  });

  it('counts overseas purchases for IPL teams', () => {
    const overseas = result(2);
    overseas.player.nationality = 'Australia';

    players = [result(1), overseas];

    component.ngOnInit();

    expect(component.teamCardDetails().get(team.id)?.overseasLabel)
      .toBe('1');
  });

  it('does not increase squad size for unsold players', () => {
    component.ngOnInit();

    emitSold(result(1));
    unsold.next({ player: result(2, 'UNSOLD') });

    expect(component.teamCardDetails().get(team.id)?.squadSize)
      .toBe(1);
  });

  it('restores squad purchases after reconnecting', () => {
    players = [result(1)];
    component.ngOnInit();

    connection.next(false);

    players = [result(1), result(2), result(3, 'UNSOLD')];

    connection.next(true);

    expect(component.teamCardDetails().get(team.id)?.squadSize)
      .toBe(2);
  });

  it('does not count duplicate SOLD events twice', () => {
    component.ngOnInit();

    emitSold(result(1));
    emitSold(result(1));

    expect(component.teamCardDetails().get(team.id)?.squadSize)
      .toBe(1);
  });

  it('renders the squad summary and View Full Squad button', () => {
    players = [result(1)];
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;

    expect(root.querySelector('.team-details strong')?.textContent)
      .toContain('Mumbai Indians');

    expect(root.querySelector('.team-squad-summary')?.textContent)
      .toContain('Squad Size');

    expect(root.querySelector('.view-squad-button')?.textContent)
      .toContain('View Full Squad');

    expect(root.querySelector('.purse-progress'))
      .not.toBeNull();
  });

  it('opens the squad without changing bidding team selection', () => {
    fixture.detectChanges();

    component.selectedTeamId.set('another-team');

    const open = vi.spyOn(component, 'openTeamSquad');
    const root = fixture.nativeElement as HTMLElement;

    root.querySelector<HTMLButtonElement>('.view-squad-button')!.click();

    expect(open).toHaveBeenCalledWith(team.id, expect.any(Event));

    expect(component.selectedTeamId()).toBe('another-team');
  });


  it('opens the actual squad dialog', () => {
    players = [result(1)];
    fixture.detectChanges();

    component.openTeamSquad(team.id, new Event('click'));
    fixture.detectChanges();

    expect(document.querySelectorAll('.squad-dialog').length)
      .toBe(1);
  });

  it('prevents duplicate squad dialogs', () => {
    fixture.detectChanges();

    component.openTeamSquad(team.id, new Event('click'));
    component.openTeamSquad(team.id, new Event('click'));
    fixture.detectChanges();

    expect(document.querySelectorAll('.squad-dialog').length)
      .toBe(1);
  });

  it('updates the open squad after a SOLD event', () => {
    fixture.detectChanges();

    component.openTeamSquad(team.id, new Event('click'));
    fixture.detectChanges();

    emitSold(result(1));
    TestBed.tick();

    expect(document.querySelectorAll('.squad-player-row').length)
      .toBe(1);
  });

  it('excludes unsold players from the open squad', () => {
    players = [result(1)];
    fixture.detectChanges();

    component.openTeamSquad(team.id, new Event('click'));
    fixture.detectChanges();

    unsold.next({ player: result(2, 'UNSOLD') });
    TestBed.tick();

    expect(document.querySelectorAll('.squad-player-row').length)
      .toBe(1);
  });

  it('closes and reopens the squad dialog', () => {
    fixture.detectChanges();

    component.openTeamSquad(team.id, new Event('click'));
    fixture.detectChanges();

    document.querySelector<HTMLButtonElement>(
      '.squad-dialog .close-icon'
    )!.click();

    expect(document.querySelector('.squad-dialog')).toBeNull();

    component.openTeamSquad(team.id, new Event('click'));
    fixture.detectChanges();

    expect(document.querySelectorAll('.squad-dialog').length)
      .toBe(1);
  });

  it('closes the squad when leaving the auction room', () => {
    fixture.detectChanges();

    component.openTeamSquad(team.id, new Event('click'));
    fixture.detectChanges();

    fixture.destroy();

    expect(document.querySelector('.squad-dialog')).toBeNull();
  });

});
