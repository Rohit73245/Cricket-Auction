import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Home } from './home';
import { AuctionService } from '../../services/auction';
import { FreshSquadApiService } from '../../services/fresh-squad-api';
import { OfficialRetentionApiService } from '../../services/official-retention-api';
import { ExistingLeagueRetentionApiService } from '../../services/existing-league-retention-api';

describe('Home Fresh Squad creation', () => {
  const id = '11111111-1111-4111-8111-111111111111';

  const legacy = {
    getAuctions: vi.fn(),
    createAuction: vi.fn(),
  };

  const fresh = {
    createDraft: vi.fn(),
  };

  const official = {
    createDraft: vi.fn(),
  };

  const existingLeagueCustom = {
    createDraft: vi.fn(),
  };

  const draft = {
    auction: { id },
  };

  const officialDraft = {
    auctionId: id,
  };

  const existingLeagueCustomDraft = {
    auctionId: id,
  };

  let navigate: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.resetAllMocks();

    legacy.getAuctions.mockReturnValue(of([]));
    legacy.createAuction.mockReturnValue(of({ id }));
    fresh.createDraft.mockReturnValue(of(draft));
    official.createDraft.mockReturnValue(of(officialDraft));
    existingLeagueCustom.createDraft.mockReturnValue(of(existingLeagueCustomDraft));

    await TestBed.configureTestingModule({
      imports: [Home],
      providers: [
        provideRouter([]),
        {
          provide: AuctionService,
          useValue: legacy,
        },
        {
          provide: FreshSquadApiService,
          useValue: fresh,
        },
        {
          provide: OfficialRetentionApiService,
          useValue: official,
        },
        {
          provide: ExistingLeagueRetentionApiService,
          useValue: existingLeagueCustom,
        },
      ],
    }).compileComponents();

    navigate = vi.spyOn(
      TestBed.inject(Router),
      'navigate',
    ).mockResolvedValue(true);
  });

  function create(): Home {
    const fixture = TestBed.createComponent(Home);
    const component = fixture.componentInstance;

    component.name = 'Test Fresh Squad';
    component.mode = 'EXISTING_LEAGUE';
    component.visibility = 'PRIVATE';
    component.auctionFormat = 'FRESH_SQUAD';
    component.selectedLeagueId.set('IPL');
    component.selectedSeason.set('2026');

    return component;
  }

  it('uses the dedicated Fresh Squad creation endpoint', () => {
    const component = create();

    component.createAuction();

    expect(fresh.createDraft).toHaveBeenCalledWith({
      name: 'Test Fresh Squad',
      leagueId: 'IPL',
      season: '2026',
    });

    expect(legacy.createAuction).not.toHaveBeenCalled();
  });

  it('navigates to the dedicated setup route', () => {
    const component = create();

    component.createAuction();

    expect(navigate).toHaveBeenCalledWith([
      '/auctions', id, 'fresh-squad',
    ]);
  });

  it('trims the submitted auction name', () => {
    const component = create();
    component.name = '  Test Fresh Squad  ';

    component.createAuction();

    expect(fresh.createDraft).toHaveBeenCalledWith({
      name: 'Test Fresh Squad',
      leagueId: 'IPL',
      season: '2026',
    });
  });

  it('rejects invalid auction names', () => {
    const component = create();
    component.name = 'ab';

    component.createAuction();

    expect(fresh.createDraft).not.toHaveBeenCalled();
    expect(legacy.createAuction).not.toHaveBeenCalled();
    expect(component.error()).toContain('3–40');
  });

  it('rejects missing league selection', () => {
    const component = create();
    component.selectedLeagueId.set('');

    component.createAuction();

    expect(fresh.createDraft).not.toHaveBeenCalled();
    expect(component.error()).toContain('select a league');
  });

  it('rejects missing season selection', () => {
    const component = create();
    component.selectedSeason.set('');

    component.createAuction();

    expect(fresh.createDraft).not.toHaveBeenCalled();
    expect(component.error()).toContain('select a season');
  });

  it('creates Official Retention drafts via dedicated authenticated endpoint and navigates', () => {
    const component = create();
    component.auctionFormat = 'OFFICIAL_RETENTION';

    component.createAuction();

    expect(official.createDraft).toHaveBeenCalledWith({
      name: 'Test Fresh Squad',
      leagueId: 'IPL',
      season: '2026',
    });
    expect(fresh.createDraft).not.toHaveBeenCalled();
    expect(legacy.createAuction).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith([
      '/auctions', id, 'official-retention',
    ]);
    expect(component.name).toBe('');
    expect(component.saving()).toBe(false);
  });

  it('rejects public Official Retention drafts without calling APIs', () => {
    const component = create();
    component.auctionFormat = 'OFFICIAL_RETENTION';
    component.visibility = 'PUBLIC';

    component.createAuction();

    expect(official.createDraft).not.toHaveBeenCalled();
    expect(legacy.createAuction).not.toHaveBeenCalled();
    expect(component.error()).toContain('must be private');
  });

  it('does not fall back or navigate when Official Retention creation fails', () => {
    const component = create();
    component.auctionFormat = 'OFFICIAL_RETENTION';
    official.createDraft.mockReturnValue(
      throwError(() => new Error('Invalid Official Retention draft response.')),
    );

    component.createAuction();

    expect(legacy.createAuction).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(component.name).toBe('Test Fresh Squad');
    expect(component.saving()).toBe(false);
    expect(component.error()).toContain('Unable to create Official Retention draft');
  });

  it('prevents duplicate pending Official Retention creation requests', () => {
    const component = create();
    component.auctionFormat = 'OFFICIAL_RETENTION';
    const pending = new Subject<unknown>();
    official.createDraft.mockReturnValue(pending);

    component.createAuction();
    component.createAuction();

    expect(official.createDraft).toHaveBeenCalledTimes(1);
    pending.next(officialDraft);
    pending.complete();
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('creates Existing League Custom Retention drafts via dedicated authenticated endpoint and navigates', () => {
    const component = create();
    component.auctionFormat = 'CUSTOM_RETENTION';

    component.createAuction();

    expect(existingLeagueCustom.createDraft).toHaveBeenCalledWith({
      name: 'Test Fresh Squad',
      leagueId: 'IPL',
      season: '2026',
    });
    expect(official.createDraft).not.toHaveBeenCalled();
    expect(fresh.createDraft).not.toHaveBeenCalled();
    expect(legacy.createAuction).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith([
      '/auctions', id, 'existing-league-custom-retention',
    ]);
  });

  it('rejects public Existing League Custom Retention drafts without calling APIs', () => {
    const component = create();
    component.auctionFormat = 'CUSTOM_RETENTION';
    component.visibility = 'PUBLIC';

    component.createAuction();

    expect(existingLeagueCustom.createDraft).not.toHaveBeenCalled();
    expect(legacy.createAuction).not.toHaveBeenCalled();
    expect(component.error()).toContain('must be private');
  });

  it('routes Fully Customised mode to custom retention creation wizard without calling legacy API', () => {
    const component = create();
    component.mode = 'CUSTOM';
    component.visibility = 'PRIVATE';

    component.createAuction();

    expect(legacy.createAuction).not.toHaveBeenCalled();
    expect(fresh.createDraft).not.toHaveBeenCalled();
    expect(official.createDraft).not.toHaveBeenCalled();
    expect(existingLeagueCustom.createDraft).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(
      ['/auctions', 'custom-retention', 'new'],
      { queryParams: { name: 'Test Fresh Squad', visibility: 'PRIVATE' } },
    );
  });

  it('rejects public Fresh Squad drafts', () => {
    const component = create();
    component.visibility = 'PUBLIC';

    component.createAuction();

    expect(fresh.createDraft).not.toHaveBeenCalled();
    expect(legacy.createAuction).not.toHaveBeenCalled();
    expect(component.saving()).toBe(false);
    expect(component.error()).toContain('must be private');
  });

  it('does not fall back to legacy creation when denied', () => {
    const component = create();

    fresh.createDraft.mockReturnValue(
      throwError(() => ({ status: 403 })),
    );

    component.createAuction();

    expect(legacy.createAuction).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(component.saving()).toBe(false);
    expect(component.error()).toContain('Unable to create');
  });

  it('does not fall back when verified snapshots are unavailable', () => {
    const component = create();

    fresh.createDraft.mockReturnValue(
      throwError(() => ({ status: 409 })),
    );

    component.createAuction();

    expect(legacy.createAuction).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(component.error()).toContain('verified rulebook');
  });

  it('prevents duplicate pending creation requests', () => {
    const component = create();
    const pending = new Subject<unknown>();

    fresh.createDraft.mockReturnValue(pending);

    component.createAuction();
    component.createAuction();

    expect(component.saving()).toBe(true);
    expect(fresh.createDraft).toHaveBeenCalledTimes(1);

    pending.next(draft);
    pending.complete();

    expect(component.saving()).toBe(false);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('clears the auction name after successful creation', () => {
    const component = create();

    component.createAuction();

    expect(component.name).toBe('');
    expect(component.saving()).toBe(false);
  });

  it('preserves the entered name after failed creation', () => {
    const component = create();

    fresh.createDraft.mockReturnValue(
      throwError(() => ({ status: 503 })),
    );

    component.createAuction();

    expect(component.name).toBe('Test Fresh Squad');
    expect(component.saving()).toBe(false);
  });

  it('does not insert Fresh Squad drafts into the legacy list', () => {
    const component = create();

    component.createAuction();

    expect(component.auctions()).toEqual([]);
  });

  it('preserves existing legacy auction listing behavior', () => {
    const component = create();

    component.loadAuctions();

    expect(legacy.getAuctions).toHaveBeenCalledTimes(1);
    expect(component.loading()).toBe(false);
    expect(component.auctions()).toEqual([]);
  });
});
