import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import {
  ActivatedRoute,
  convertToParamMap,
  provideRouter,
} from '@angular/router';
import {
  BehaviorSubject,
  Subject,
  of,
  throwError,
} from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OfficialRetentionSetup } from './official-retention-setup';
import { OfficialRetentionApiService } from '../../services/official-retention-api';
import type { OfficialRetentionSetupResult } from '../../services/official-retention-response';

describe('OfficialRetentionSetup', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const otherId = '99999999-9999-4999-8999-999999999999';

  const makePlayerId = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  let currentId: string;
  let routeParams: BehaviorSubject<ReturnType<typeof convertToParamMap>>;

  const api = {
    readDraft: vi.fn(),
    readInitialized: vi.fn(),
    saveConfiguration: vi.fn(),
    initializeDraft: vi.fn(),
  };

  function initializedResponse(auctionId = id) {
    return {
      auctionId,
      name: 'IPL 2026 Official Retention',
      format: 'OFFICIAL_RETENTION' as const,
      status: 'DRAFT' as const,
      phase: 'IDLE' as const,
      initialized: true as const,
      configurationLockedAt: '2027-01-01T12:00:00.000Z',
      queueFinalized: false as const,
      snapshots: setupResponse({ auctionId }).snapshots,
      configuration: {
        selectedTeamCodes: ['MI', 'CSK'],
        excludedPlayerIds: [] as const,
        queueMode: 'SET_WISE' as const,
      },
      rulebook: setupResponse({ auctionId }).rulebook,
      teams: [
        {
          teamCode: 'MI',
          teamName: 'Mumbai Indians',
          officialTotalSpent: '180000000.00',
          officialRemainingPurse: '1020000000.00',
          officialRetainedCount: 1,
          retainedPlayers: [
            {
              playerId: makePlayerId(1),
              playerName: 'MI Retained 1',
              role: 'BATTER' as const,
              nationality: 'India',
              classification: 'CAPPED' as const,
              isOverseas: false,
              officialSalary: '180000000.00',
              officialRetentionDeduction: '180000000.00',
            },
          ],
        },
        {
          teamCode: 'CSK',
          teamName: 'Chennai Super Kings',
          officialTotalSpent: '0.00',
          officialRemainingPurse: '1200000000.00',
          officialRetainedCount: 0,
          retainedPlayers: [],
        },
      ],
      retainedPlayerCount: 1,
      excludedNonParticipatingRetainedCount: 1,
      eligiblePoolCount: 1,
    };
  }

  function setupResponse(
    overrides: Partial<OfficialRetentionSetupResult> = {},
  ): OfficialRetentionSetupResult {
    // 7 mandatory retained players for MI verifies no artificial 6-player cap.
    const miRetained = Array.from({ length: 7 }, (_, i) => ({
      playerId: makePlayerId(i + 1),
      playerName: `MI Retained ${i + 1}`,
      role: 'BATTER' as const,
      nationality: 'India',
      classification: 'CAPPED' as const,
      isOverseas: false,
      officialRetainedTeamCode: 'MI',
      officialSalary: '10000000.00',
      officialRetentionDeduction: '10000000.00',
      basePrice: null,
      isOfficialAuctionListed: false,
      officialSerial: null,
      officialSetNumber: null,
      officialSetCode: null,
    }));

    const rcbRetained = {
      playerId: makePlayerId(20),
      playerName: 'RCB Retained Player',
      role: 'ALL_ROUNDER' as const,
      nationality: 'India',
      classification: 'CAPPED' as const,
      isOverseas: false,
      officialRetainedTeamCode: 'RCB',
      officialSalary: '150000000.00',
      officialRetentionDeduction: '150000000.00',
      basePrice: null,
      isOfficialAuctionListed: false,
      officialSerial: null,
      officialSetNumber: null,
      officialSetCode: null,
    };

    const listedPlayer = {
      playerId: makePlayerId(30),
      playerName: 'Listed Auction Star',
      role: 'BOWLER' as const,
      nationality: 'Australia',
      classification: 'CAPPED' as const,
      isOverseas: true,
      officialRetainedTeamCode: null,
      officialSalary: null,
      officialRetentionDeduction: null,
      basePrice: '20000000.00',
      isOfficialAuctionListed: true,
      officialSerial: 1,
      officialSetNumber: 1,
      officialSetCode: 'M1',
    };

    return {
      auctionId: id,
      name: 'IPL 2026 Official Retention',
      snapshots: {
        format: 'OFFICIAL_RETENTION',
        leagueId: 'IPL',
        season: '2026',
        rulebookId: 'rb-1',
        datasetId: 'ds-1',
        rulebookVersion: 2,
        datasetVersion: 3,
        rulebookDigest: 'a'.repeat(64),
        datasetDigest: 'b'.repeat(64),
      },
      configuration: null,
      rulebook: {
        currency: 'INR',
        teamPurse: '1200000000.00',
        minimumSquadSize: 18,
        maximumSquadSize: 25,
        maximumOverseasPlayers: null,
      },
      teams: [
        {
          teamCode: 'MI',
          teamName: 'Mumbai Indians',
          officialTotalSpent: '70000000.00',
          officialRemainingPurse: '1130000000.00',
          officialRetainedCount: 7,
        },
        {
          teamCode: 'CSK',
          teamName: 'Chennai Super Kings',
          officialTotalSpent: '0.00',
          officialRemainingPurse: '1200000000.00',
          officialRetainedCount: 0,
        },
        {
          teamCode: 'RCB',
          teamName: 'Royal Challengers Bengaluru',
          officialTotalSpent: '150000000.00',
          officialRemainingPurse: '1050000000.00',
          officialRetainedCount: 1,
        },
      ],
      players: [...miRetained, rcbRetained, listedPlayer],
      ...overrides,
    };
  }

  function navigateTo(nextId: string): void {
    currentId = nextId;
    routeParams.next(convertToParamMap({ id: nextId }));
  }

  beforeEach(async () => {
    vi.resetAllMocks();
    currentId = id;
    routeParams = new BehaviorSubject(convertToParamMap({ id }));
    api.readDraft.mockReturnValue(of(setupResponse()));
    api.saveConfiguration.mockReturnValue(of({
      selectedTeamCodes: ['MI', 'CSK'],
      excludedPlayerIds: [],
      queueMode: 'SET_WISE',
    }));
    api.initializeDraft.mockReturnValue(of({
      auctionId: id,
      initialized: true,
    }));

    await TestBed.configureTestingModule({
      imports: [OfficialRetentionSetup],
      providers: [
        provideRouter([]),
        { provide: OfficialRetentionApiService, useValue: api },
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: routeParams.asObservable(),
            snapshot: { paramMap: { get: () => currentId } },
          },
        },
      ],
    }).compileComponents();
  });

  function create() {
    const fixture = TestBed.createComponent(OfficialRetentionSetup);
    fixture.detectChanges();
    return fixture;
  }

  it('loads bound setup metadata, purses, mandatory retained players without 6-player limit, and no exclusions', () => {
    const fixture = create();
    const component = fixture.componentInstance;

    expect(api.readDraft).toHaveBeenCalledWith(id);
    expect(component.setup()?.name).toBe('IPL 2026 Official Retention');

    component.toggleTeam('MI');
    component.toggleTeam('CSK');
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain('IPL');
    expect(text).toContain('2026');
    expect(text).toContain('INR 1130000000.00');
    expect(text).toContain('INR 70000000.00');
    expect(text).toContain('7 locked');
    expect(text).toContain('Excluded retained players from nonparticipating teams: 1');
    expect(text).toContain('Listed Auction Star');
    expect(text).not.toContain('RCB Retained Player');
    expect(text).not.toContain('Additional Released Players');
    expect(text).toContain('N/A');

    // No checkboxes/exclusion/release controls rendered anywhere.
    expect(fixture.nativeElement.querySelectorAll('input[type="checkbox"]').length).toBe(0);
  });

  it('blocks saving until at least two teams and a queue mode are selected', () => {
    const fixture = create();
    const component = fixture.componentInstance;

    expect(component.canSaveConfiguration()).toBe(false);
    component.toggleTeam('MI');
    expect(component.canSaveConfiguration()).toBe(false);
    component.toggleTeam('CSK');
    expect(component.canSaveConfiguration()).toBe(false);
    component.setQueueMode('SET_WISE');
    expect(component.canSaveConfiguration()).toBe(true);
  });

  it('saves configuration with empty excludedPlayerIds and verifies via readDraft', () => {
    const savedSetup = setupResponse({
      configuration: {
        selectedTeamCodes: ['MI', 'CSK'],
        excludedPlayerIds: [],
        queueMode: 'SET_WISE',
      },
    });
    api.readDraft
      .mockReturnValueOnce(of(setupResponse()))
      .mockReturnValueOnce(of(savedSetup));

    const fixture = create();
    const component = fixture.componentInstance;

    component.toggleTeam('MI');
    component.toggleTeam('CSK');
    component.setQueueMode('SET_WISE');
    component.saveConfiguration();

    expect(api.saveConfiguration).toHaveBeenCalledWith(id, {
      selectedTeamCodes: ['MI', 'CSK'],
      excludedPlayerIds: [],
      queueMode: 'SET_WISE',
    });
    expect(api.readDraft).toHaveBeenCalledTimes(2);
    expect(component.saveMessage()).toContain('saved and verified');
    expect(component.canInitialize()).toBe(true);
  });

  it('prevents duplicate configuration save requests', () => {
    const pending = new Subject<unknown>();
    api.saveConfiguration.mockReturnValue(pending);

    const fixture = create();
    const component = fixture.componentInstance;
    component.toggleTeam('MI');
    component.toggleTeam('CSK');
    component.setQueueMode('ALL_PLAYERS');

    component.saveConfiguration();
    component.saveConfiguration();

    expect(api.saveConfiguration).toHaveBeenCalledTimes(1);
    expect(component.saving()).toBe(true);
  });

  it('rejects configuration verification if snapshot digest changes', () => {
    const tampered = setupResponse({
      snapshots: {
        ...setupResponse().snapshots,
        datasetDigest: 'f'.repeat(64),
      },
      configuration: {
        selectedTeamCodes: ['MI', 'CSK'],
        excludedPlayerIds: [],
        queueMode: 'SET_WISE',
      },
    });
    api.readDraft
      .mockReturnValueOnce(of(setupResponse()))
      .mockReturnValueOnce(of(tampered));

    const fixture = create();
    const component = fixture.componentInstance;
    component.toggleTeam('MI');
    component.toggleTeam('CSK');
    component.setQueueMode('SET_WISE');
    component.saveConfiguration();

    expect(component.setup()).toBeNull();
    expect(component.error()).toContain('could not be verified');
  });

  it('initializes once, does not re-fetch draft, and displays truthful locked confirmation without activation actions', () => {
    api.readDraft.mockReturnValue(of(setupResponse({
      configuration: {
        selectedTeamCodes: ['MI', 'CSK'],
        excludedPlayerIds: [],
        queueMode: 'SET_WISE',
      },
    })));

    const fixture = create();
    const component = fixture.componentInstance;

    expect(component.canInitialize()).toBe(true);
    component.initializeDraft();
    component.initializeDraft();

    expect(api.initializeDraft).toHaveBeenCalledTimes(1);
    expect(api.initializeDraft).toHaveBeenCalledWith(id);
    // Crucial: must NOT call readDraft again post-initialization (backend returns 409).
    expect(api.readDraft).toHaveBeenCalledTimes(1);
    expect(component.setup()).toBeNull();
    expect(component.initialized()?.auctionId).toBe(id);
    expect(component.initialized()?.retainedPlayerCount).toBe(7);
    expect(component.initialized()?.excludedNonParticipatingRetainedCount).toBe(1);
    expect(component.initialized()?.eligiblePoolCount).toBe(1);

    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('initialized and locked');
    expect(text).toContain('Editable setup retrieval is unavailable after initialization');
    expect(text).toContain('Finalize & Lock Auction Queue');
    expect(fixture.nativeElement.querySelectorAll('button').length).toBe(1);
  });

  it('handles initialization error without retrying', () => {
    api.readDraft.mockReturnValue(of(setupResponse({
      configuration: {
        selectedTeamCodes: ['MI', 'CSK'],
        excludedPlayerIds: [],
        queueMode: 'SET_WISE',
      },
    })));
    api.initializeDraft.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 409 })),
    );

    const fixture = create();
    const component = fixture.componentInstance;

    component.initializeDraft();

    expect(api.initializeDraft).toHaveBeenCalledTimes(1);
    expect(component.initialized()).toBeNull();
    expect(component.initializeError()).toContain('Initialization was rejected');
  });

  it('recovers initialized read-only state when readDraft returns 409', () => {
    api.readDraft.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 409 })),
    );
    api.readInitialized.mockReturnValue(of(initializedResponse(id)));

    const fixture = create();
    fixture.detectChanges();

    expect(api.readInitialized).toHaveBeenCalledWith(id);
    expect(fixture.componentInstance.setup()).toBeNull();
    expect(fixture.componentInstance.initialized()?.recoveredFromServer).toBe(true);
    expect(fixture.componentInstance.initialized()?.retainedPlayerCount).toBe(1);
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('DRAFT INITIALIZED (READ-ONLY)');
    expect(text).toContain('MI Retained 1');
    expect(text).toContain('Finalize & Lock Auction Queue');
    expect(fixture.nativeElement.querySelectorAll('button').length).toBe(1);
  });

  it('handles failed 409 recovery and 403 draft load failures truthfully without retrying', () => {
    api.readDraft.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 409 })),
    );
    api.readInitialized.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 409 })),
    );

    const fixture = create();
    fixture.detectChanges();
    expect(api.readInitialized).toHaveBeenCalledWith(id);
    expect(fixture.componentInstance.initialized()).toBeNull();
    expect(fixture.componentInstance.error()).toContain('could not be recovered');

    api.readInitialized.mockClear();
    api.readDraft.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 403 })),
    );
    navigateTo(otherId);
    fixture.detectChanges();
    expect(api.readInitialized).not.toHaveBeenCalled();
    expect(fixture.componentInstance.error()).toContain('not authorized');
  });

  it('rejects recovered response when auction ID mismatches', () => {
    api.readDraft.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 409 })),
    );
    api.readInitialized.mockReturnValue(of(initializedResponse(otherId)));

    const fixture = create();
    fixture.detectChanges();

    expect(fixture.componentInstance.initialized()).toBeNull();
    expect(fixture.componentInstance.error()).toContain('could not be verified');
  });

  it('ignores stale asynchronous responses after route change', () => {
    const firstLoad = new Subject<OfficialRetentionSetupResult>();
    const secondLoad = new Subject<OfficialRetentionSetupResult>();

    api.readDraft
      .mockReturnValueOnce(firstLoad)
      .mockReturnValueOnce(secondLoad);

    const fixture = create();
    const component = fixture.componentInstance;

    navigateTo(otherId);
    firstLoad.next(setupResponse({ auctionId: id }));
    firstLoad.complete();

    expect(component.setup()).toBeNull();
    expect(component.loading()).toBe(true);

    secondLoad.next(setupResponse({ auctionId: otherId, name: 'Second Draft' }));
    secondLoad.complete();

    expect(component.setup()?.auctionId).toBe(otherId);
    expect(component.setup()?.name).toBe('Second Draft');
    expect(component.loading()).toBe(false);
  });

  it('blocks saving when selected team official purse data is incomplete', () => {
    const incomplete = setupResponse({
      teams: [
        ...setupResponse().teams.slice(0, 2),
        {
          teamCode: 'RCB',
          teamName: 'Royal Challengers Bengaluru',
          officialTotalSpent: null,
          officialRemainingPurse: null,
          officialRetainedCount: null,
        },
      ],
    });
    api.readDraft.mockReturnValue(of(incomplete));

    const fixture = create();
    const component = fixture.componentInstance;

    component.toggleTeam('MI');
    component.toggleTeam('RCB');
    component.setQueueMode('ALL_PLAYERS');

    expect(component.selectedTeamFinancesComplete()).toBe(false);
    expect(component.canSaveConfiguration()).toBe(false);
  });
});
