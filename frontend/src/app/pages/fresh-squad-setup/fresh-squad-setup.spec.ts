import { TestBed } from '@angular/core/testing';
import {
  ActivatedRoute,
  convertToParamMap,
  provideRouter,
} from '@angular/router';
import {
  BehaviorSubject,
  of,
  Subject,
  throwError,
} from 'rxjs';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FreshSquadSetup } from './fresh-squad-setup';
import {
  FreshSquadApiService,
  FreshSquadSetupResult,
} from '../../services/fresh-squad-api';

describe('Fresh Squad official team selection', () => {
  const id = '11111111-1111-4111-8111-111111111111';

  const otherId = '99999999-9999-4999-8999-999999999999';

  let currentId: string;
  let routeParams: BehaviorSubject<
    ReturnType<typeof convertToParamMap>
  >;

  function navigateTo(auctionId: string): void {
    currentId = auctionId;
    routeParams.next(convertToParamMap({ id: auctionId }));
  }

  const api = {
    getSetup: vi.fn(),
    saveConfiguration: vi.fn(),
    initializeDraft: vi.fn(),
    finalizeQueue: vi.fn(),
  };

  function response(
    selectedTeams: unknown = null,
    locked = false,
  ): FreshSquadSetupResult {
    return {
      auction: {
        id,
        name: 'Test Fresh Squad',
        leagueId: 'IPL',
        season: '2026',
        selectedTeams,
        excludedPlayerIds: locked ? [] : null,
        queueMode: locked ? 'ALL_PLAYERS' : null,
        configurationLockedAt: locked
          ? '2026-12-29T10:00:00.000Z'
          : null,
        queueFinalizedAt: null,
      },
      rulebook: {
        currency: 'INR',
        teamPurse: '1200000000.00',
        version: 1,
      },
      dataset: { version: 1 },
      officialTeams: [
        { teamCode: 'MI', teamName: 'Mumbai Indians' },
        { teamCode: 'CSK', teamName: 'Chennai Super Kings' },
        { teamCode: 'RCB', teamName: 'Royal Challengers Bengaluru' },
      ],
      officialPlayers: [],
      initializedTeams: [],
      initializedPlayerCount: 0,
    } as unknown as FreshSquadSetupResult;
  }

  beforeEach(async () => {
    vi.resetAllMocks();

    currentId = id;
    routeParams = new BehaviorSubject(
      convertToParamMap({ id }),
    );
    api.getSetup.mockReturnValue(of(response()));
    api.saveConfiguration.mockReturnValue(of({}));
    api.initializeDraft.mockReturnValue(of({}));

    await TestBed.configureTestingModule({
      imports: [FreshSquadSetup],
      providers: [
        provideRouter([]),
        {
          provide: FreshSquadApiService,
          useValue: api,
        },
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: routeParams.asObservable(),
            snapshot: {
              paramMap: { get: () => currentId },
            },
          },
        },
      ],
    }).compileComponents();
  });

  function create() {
    const fixture = TestBed.createComponent(FreshSquadSetup);
    fixture.detectChanges();
    return fixture;
  }

  it('loads the permanently bound setup', () => {
    const fixture = create();
    expect(api.getSetup).toHaveBeenCalledWith(id);
    expect(fixture.componentInstance.setup()?.auction.id).toBe(id);
  });

  it('renders only official teams', () => {
    const fixture = create();
    const buttons = fixture.nativeElement.querySelectorAll(
      'button.team-card:has(.team-badge)',
    );
    expect(buttons.length).toBe(3);
    expect(fixture.nativeElement.textContent)
      .toContain('Mumbai Indians');
  });

  it('starts with no selected teams', () => {
    const component = create().componentInstance;
    expect(component.selectedTeams()).toEqual([]);
    expect(component.selectionValid()).toBe(false);
  });

  it('selects official teams', () => {
    const component = create().componentInstance;
    component.toggleTeam('MI');
    expect(component.isSelected('MI')).toBe(true);
  });

  it('requires at least two teams', () => {
    const component = create().componentInstance;
    component.toggleTeam('MI');
    expect(component.selectionValid()).toBe(false);
    component.toggleTeam('CSK');
    expect(component.selectionValid()).toBe(true);
  });

  it('supports deselection without duplicate entries', () => {
    const component = create().componentInstance;
    component.toggleTeam('MI');
    component.toggleTeam('MI');
    expect(component.selectedTeams()).toEqual([]);
  });

  it('rejects teams outside the official dataset', () => {
    const component = create().componentInstance;
    component.toggleTeam('UNOFFICIAL');
    expect(component.selectedTeams()).toEqual([]);
  });

  it('restores saved official team selections', () => {
    api.getSetup.mockReturnValue(of(response(['MI', 'CSK'])));
    const component = create().componentInstance;
    expect(component.selectedTeams()).toEqual(['MI', 'CSK']);
    expect(component.selectionValid()).toBe(true);
  });

  it('rejects invalid saved team selections', () => {
    api.getSetup.mockReturnValue(of(response(['UNKNOWN'])));
    const component = create().componentInstance;
    expect(component.setup()).toBeNull();
    expect(component.error()).toContain('invalid');
  });

  it('rejects duplicate saved team selections', () => {
    api.getSetup.mockReturnValue(of(response(['MI', 'MI'])));
    expect(create().componentInstance.setup()).toBeNull();
  });

  it('prevents changes after configuration locking', () => {
    api.getSetup.mockReturnValue(
      of(response(['MI', 'CSK'], true)),
    );

    const component = create().componentInstance;
    component.toggleTeam('RCB');
    component.toggleTeam('MI');

    expect(component.configurationLocked()).toBe(true);
    expect(component.selectedTeams()).toEqual(['MI', 'CSK']);
  });

  it('fails closed when setup access is denied', () => {
    api.getSetup.mockReturnValue(
      throwError(() => ({ status: 403 })),
    );

    const component = create().componentInstance;
    component.toggleTeam('MI');

    expect(component.setup()).toBeNull();
    expect(component.selectedTeams()).toEqual([]);
    expect(component.error()).toContain('unavailable');
  });

  it('requires explicit queue mode selection', () => {
    const component = create().componentInstance;

    expect(component.queueMode()).toBeNull();
    expect(component.queueModeValid()).toBe(false);
  });

  it('supports All Players queue mode', () => {
    const component = create().componentInstance;

    component.setQueueMode('ALL_PLAYERS');

    expect(component.queueMode()).toBe('ALL_PLAYERS');
    expect(component.queueModeValid()).toBe(true);
  });

  it('supports Set-wise queue mode', () => {
    const component = create().componentInstance;

    component.setQueueMode('SET_WISE');

    expect(component.queueMode()).toBe('SET_WISE');
    expect(component.queueModeValid()).toBe(true);
  });

  it('allows changing an unlocked queue mode', () => {
    const component = create().componentInstance;

    component.setQueueMode('ALL_PLAYERS');
    component.setQueueMode('SET_WISE');

    expect(component.queueMode()).toBe('SET_WISE');
  });

  it('restores the saved queue mode', () => {
    const data = response(['MI', 'CSK']);
    api.getSetup.mockReturnValue(of({
      ...data,
      auction: {
        ...data.auction,
        queueMode: 'SET_WISE',
      },
    }));

    expect(create().componentInstance.queueMode())
      .toBe('SET_WISE');
  });

  it('rejects unsupported queue modes', () => {
    const component = create().componentInstance;

    component.setQueueMode('INVALID' as never);

    expect(component.queueMode()).toBeNull();
  });

  it('rejects invalid persisted queue modes', () => {
    const data = response();
    api.getSetup.mockReturnValue(of({
      ...data,
      auction: {
        ...data.auction,
        queueMode: 'INVALID' as never,
      },
    }));

    expect(create().componentInstance.setup()).toBeNull();
  });

  it('prevents queue changes after configuration locking', () => {
    api.getSetup.mockReturnValue(
      of(response(['MI', 'CSK'], true)),
    );

    const component = create().componentInstance;
    component.setQueueMode('SET_WISE');

    expect(component.queueMode()).toBe('ALL_PLAYERS');
  });

  it('rejects locked configuration without a queue mode', () => {
    const data = response(['MI', 'CSK'], true);
    api.getSetup.mockReturnValue(of({
      ...data,
      auction: {
        ...data.auction,
        queueMode: null,
      },
    }));

    expect(create().componentInstance.setup()).toBeNull();
  });

  it('prevents queue selection when setup access is denied', () => {
    api.getSetup.mockReturnValue(
      throwError(() => ({ status: 403 })),
    );

    const component = create().componentInstance;
    component.setQueueMode('ALL_PLAYERS');

    expect(component.queueMode()).toBeNull();
  });

  const listedId = '33333333-3333-4333-8333-333333333333';
  const releasedId = '44444444-4444-4444-8444-444444444444';
  const retainedId = '55555555-5555-4555-8555-555555555555';
  const ineligibleId = '66666666-6666-4666-8666-666666666666';

  function playerResponse(
    excluded: unknown = null,
    locked = false,
  ): FreshSquadSetupResult {
    const data = response(['MI', 'CSK'], locked);

    const base = {
      playerName: 'Synthetic Player',
      nationality: 'India',
      role: 'BATTER',
      classification: 'CAPPED',
      isOverseas: false,
      isIndianUncapped: false,
      historicalTeamCode: null,
      officialRetainedTeamCode: null,
      isOfficialAuctionListed: false,
      isEligibleReleasedPlayer: false,
      basePrice: '2000000.00',
      priceSource: 'OFFICIAL',
      officialSerial: null,
      officialSetNumber: null,
      officialSetCode: null,
    };

    return {
      ...data,
      auction: {
        ...data.auction,
        excludedPlayerIds: excluded,
      },
      officialPlayers: [
        {
          ...base,
          playerId: listedId,
          playerName: 'Listed Player',
          isOfficialAuctionListed: true,
        },
        {
          ...base,
          playerId: releasedId,
          playerName: 'Released Player',
          isEligibleReleasedPlayer: true,
        },
        {
          ...base,
          playerId: retainedId,
          playerName: 'Retained Player',
          officialRetainedTeamCode: 'MI',
          priceSource: 'RETAINED_FALLBACK',
        },
        {
          ...base,
          playerId: ineligibleId,
          playerName: 'Ineligible Player',
        },
      ],
    } as unknown as FreshSquadSetupResult;
  }

  it('includes all three approved eligibility categories', () => {
    api.getSetup.mockReturnValue(of(playerResponse()));
    const component = create().componentInstance;

    expect(component.eligiblePlayers().map(p => p.playerId))
      .toEqual([listedId, releasedId, retainedId]);
  });

  it('renders only eligible player controls', () => {
    api.getSetup.mockReturnValue(of(playerResponse()));
    const fixture = create();

    expect(fixture.nativeElement.querySelectorAll(
      'input[type="checkbox"]',
    ).length).toBe(3);

    expect(fixture.nativeElement.textContent)
      .not.toContain('Ineligible Player');
  });

  it('starts with eligible players included', () => {
    api.getSetup.mockReturnValue(of(playerResponse()));
    const component = create().componentInstance;

    expect(component.includedPlayerCount()).toBe(3);
    expect(component.playerPoolValid()).toBe(true);
  });

  it('supports excluding an eligible player', () => {
    api.getSetup.mockReturnValue(of(playerResponse()));
    const component = create().componentInstance;

    component.togglePlayerExclusion(listedId);

    expect(component.excludedPlayerIds()).toEqual([listedId]);
    expect(component.includedPlayerCount()).toBe(2);
  });

  it('supports restoring an excluded player', () => {
    api.getSetup.mockReturnValue(of(playerResponse()));
    const component = create().componentInstance;

    component.togglePlayerExclusion(listedId);
    component.togglePlayerExclusion(listedId);

    expect(component.excludedPlayerIds()).toEqual([]);
    expect(component.includedPlayerCount()).toBe(3);
  });

  it('rejects exclusion of an ineligible player', () => {
    api.getSetup.mockReturnValue(of(playerResponse()));
    const component = create().componentInstance;

    component.togglePlayerExclusion(ineligibleId);

    expect(component.excludedPlayerIds()).toEqual([]);
  });

  it('rejects exclusion of an unknown player', () => {
    api.getSetup.mockReturnValue(of(playerResponse()));
    const component = create().componentInstance;

    component.togglePlayerExclusion('unknown');

    expect(component.excludedPlayerIds()).toEqual([]);
  });

  it('detects an empty included player pool', () => {
    api.getSetup.mockReturnValue(of(playerResponse()));
    const component = create().componentInstance;

    component.togglePlayerExclusion(listedId);
    component.togglePlayerExclusion(releasedId);
    component.togglePlayerExclusion(retainedId);

    expect(component.includedPlayerCount()).toBe(0);
    expect(component.playerPoolValid()).toBe(false);
  });

  it('restores persisted eligible exclusions', () => {
    api.getSetup.mockReturnValue(of(playerResponse([listedId])));
    const component = create().componentInstance;

    expect(component.excludedPlayerIds()).toEqual([listedId]);
    expect(component.includedPlayerCount()).toBe(2);
  });

  it('rejects persisted ineligible exclusions', () => {
    api.getSetup.mockReturnValue(of(playerResponse([ineligibleId])));

    expect(create().componentInstance.setup()).toBeNull();
  });

  it('rejects duplicate persisted exclusions', () => {
    api.getSetup.mockReturnValue(
      of(playerResponse([listedId, listedId])),
    );

    expect(create().componentInstance.setup()).toBeNull();
  });

  it('rejects a persisted empty included pool', () => {
    api.getSetup.mockReturnValue(
      of(playerResponse([listedId, releasedId, retainedId])),
    );

    expect(create().componentInstance.setup()).toBeNull();
  });

  it('prevents exclusion changes after locking', () => {
    api.getSetup.mockReturnValue(
      of(playerResponse([listedId], true)),
    );

    const component = create().componentInstance;

    component.togglePlayerExclusion(listedId);
    component.togglePlayerExclusion(releasedId);

    expect(component.excludedPlayerIds()).toEqual([listedId]);
  });

  it('rejects locked configuration without saved exclusions', () => {
    api.getSetup.mockReturnValue(of(playerResponse(null, true)));

    expect(create().componentInstance.setup()).toBeNull();
  });

  it('rejects exclusion changes when access is denied', () => {
    api.getSetup.mockReturnValue(
      throwError(() => ({ status: 403 })),
    );

    const component = create().componentInstance;

    component.togglePlayerExclusion(listedId);

    expect(component.excludedPlayerIds()).toEqual([]);
    expect(component.playerPoolValid()).toBe(false);
  });

  function readyConfiguration() {
    api.getSetup.mockReturnValue(of(playerResponse()));

    const component = create().componentInstance;

    component.setQueueMode('ALL_PLAYERS');
    component.togglePlayerExclusion(listedId);

    return component;
  }

  function confirmedConfiguration(): FreshSquadSetupResult {
    const data = playerResponse([listedId]);

    return {
      ...data,
      auction: {
        ...data.auction,
        queueMode: 'ALL_PLAYERS',
      },
    };
  }

  it('requires a complete configuration before saving', () => {
    const component = create().componentInstance;

    expect(component.canSaveConfiguration()).toBe(false);

    component.saveConfiguration();

    expect(api.saveConfiguration).not.toHaveBeenCalled();
  });

  it('sends the exact configuration payload', () => {
    const component = readyConfiguration();

    api.getSetup.mockReturnValue(of(confirmedConfiguration()));

    component.saveConfiguration();

    expect(api.saveConfiguration).toHaveBeenCalledWith(id, {
      selectedTeamCodes: ['MI', 'CSK'],
      excludedPlayerIds: [listedId],
      queueMode: 'ALL_PLAYERS',
    });
  });

  it('reloads persisted configuration before confirming success', () => {
    const component = readyConfiguration();

    api.getSetup.mockReturnValue(of(confirmedConfiguration()));

    component.saveConfiguration();

    expect(api.getSetup).toHaveBeenCalledTimes(2);
    expect(component.saveMessage())
      .toBe('Configuration saved and verified.');
    expect(component.saving()).toBe(false);
  });

  it('rejects a mismatched persisted configuration', () => {
    const component = readyConfiguration();

    api.getSetup.mockReturnValue(of(playerResponse([])));

    component.saveConfiguration();

    expect(component.setup()).toBeNull();
    expect(component.saveMessage()).toBe('');
    expect(component.error()).toContain('could not be verified');
  });

  it('fails closed when configuration saving is denied', () => {
    const component = readyConfiguration();

    api.saveConfiguration.mockReturnValue(
      throwError(() => ({ status: 403 })),
    );

    component.saveConfiguration();

    expect(component.setup()).toBeNull();
    expect(component.saving()).toBe(false);
    expect(component.saveMessage()).toBe('');
    expect(component.error()).toContain('could not be confirmed');
  });

  it('fails closed when confirmation reload fails', () => {
    const component = readyConfiguration();

    api.getSetup.mockReturnValue(
      throwError(() => ({ status: 503 })),
    );

    component.saveConfiguration();

    expect(component.setup()).toBeNull();
    expect(component.saveMessage()).toBe('');
    expect(component.saving()).toBe(false);
  });

  it('prevents duplicate saves while a request is pending', () => {
    const component = readyConfiguration();

    const pending = new Subject<unknown>();

    api.saveConfiguration.mockReturnValue(pending);

    component.saveConfiguration();
    component.saveConfiguration();

    expect(component.saving()).toBe(true);
    expect(api.saveConfiguration).toHaveBeenCalledTimes(1);

    pending.complete();
  });

  it('prevents configuration edits during saving', () => {
    const component = readyConfiguration();

    const pending = new Subject<unknown>();

    api.saveConfiguration.mockReturnValue(pending);

    component.saveConfiguration();

    component.toggleTeam('RCB');
    component.togglePlayerExclusion(releasedId);
    component.setQueueMode('SET_WISE');

    expect(component.selectedTeams()).toEqual(['MI', 'CSK']);
    expect(component.excludedPlayerIds()).toEqual([listedId]);
    expect(component.queueMode()).toBe('ALL_PLAYERS');

    pending.complete();
  });

  it('does not save a locked configuration', () => {
    api.getSetup.mockReturnValue(
      of(playerResponse([], true)),
    );

    const component = create().componentInstance;

    component.saveConfiguration();

    expect(component.canSaveConfiguration()).toBe(false);
    expect(api.saveConfiguration).not.toHaveBeenCalled();
  });

  it('clears previous confirmation when configuration changes', () => {
    const component = readyConfiguration();

    api.getSetup.mockReturnValue(of(confirmedConfiguration()));

    component.saveConfiguration();
    component.setQueueMode('SET_WISE');

    expect(component.saveMessage()).toBe('');
  });

  function readyInitialization() {
    const component = readyConfiguration();

    api.getSetup.mockReturnValue(of(confirmedConfiguration()));
    component.saveConfiguration();

    return component;
  }

  function initializedResponse(): FreshSquadSetupResult {
    const data = confirmedConfiguration();

    return {
      ...data,
      auction: {
        ...data.auction,
        configurationLockedAt: '2026-12-30T04:00:00.000Z',
      },
      initializedPlayerCount: 2,
      initializedTeams: ['MI', 'CSK'].map((teamCode, index) => ({
        id: index === 0
          ? '77777777-7777-4777-8777-777777777777'
          : '88888888-8888-4888-8888-888888888888',
        teamCode,
        teamName: teamCode,
        totalPurse: data.rulebook.teamPurse,
        remainingPurse: data.rulebook.teamPurse,
        retentionDeduction: '0.00',
      })),
    };
  }

  it('requires saved configuration before initialization', () => {
    const component = readyConfiguration();

    expect(component.canInitialize()).toBe(false);

    component.initializeAuction();

    expect(api.initializeDraft).not.toHaveBeenCalled();
  });

  it('allows initialization after configuration confirmation', () => {
    const component = readyInitialization();

    expect(component.canInitialize()).toBe(true);
  });

  it('requires saving subsequent configuration edits', () => {
    const component = readyInitialization();

    component.setQueueMode('SET_WISE');

    expect(component.canInitialize()).toBe(false);
  });

  it('initializes teams and players through the authenticated API', () => {
    const component = readyInitialization();

    api.getSetup.mockReturnValue(of(initializedResponse()));

    component.initializeAuction();

    expect(api.initializeDraft).toHaveBeenCalledWith(id);
    expect(component.initializationMessage())
      .toContain('Full purse verified');
    expect(component.configurationLocked()).toBe(true);
    expect(component.initializing()).toBe(false);
  });

  it('verifies the initialized player count', () => {
    const component = readyInitialization();
    const data = initializedResponse();

    api.getSetup.mockReturnValue(of({
      ...data,
      initializedPlayerCount: 1,
    }));

    component.initializeAuction();

    expect(component.setup()).toBeNull();
    expect(component.initializationMessage()).toBe('');
  });

  it('rejects incorrect initialized team purses', () => {
    const component = readyInitialization();
    const data = initializedResponse();

    api.getSetup.mockReturnValue(of({
      ...data,
      initializedTeams: data.initializedTeams.map(team => ({
        ...team,
        remainingPurse: '1.00',
      })),
    }));

    component.initializeAuction();

    expect(component.setup()).toBeNull();
  });

  it('rejects nonzero Fresh Squad retention deductions', () => {
    const component = readyInitialization();
    const data = initializedResponse();

    api.getSetup.mockReturnValue(of({
      ...data,
      initializedTeams: data.initializedTeams.map(team => ({
        ...team,
        retentionDeduction: '0.01',
      })),
    }));

    component.initializeAuction();

    expect(component.setup()).toBeNull();
  });

  it('rejects missing initialized teams', () => {
    const component = readyInitialization();
    const data = initializedResponse();

    api.getSetup.mockReturnValue(of({
      ...data,
      initializedTeams: data.initializedTeams.slice(0, 1),
    }));

    component.initializeAuction();

    expect(component.setup()).toBeNull();
  });

  it('requires a persisted configuration lock', () => {
    const component = readyInitialization();
    const data = initializedResponse();

    api.getSetup.mockReturnValue(of({
      ...data,
      auction: {
        ...data.auction,
        configurationLockedAt: null,
      },
    }));

    component.initializeAuction();

    expect(component.setup()).toBeNull();
  });

  it('fails closed when initialization is denied', () => {
    const component = readyInitialization();

    api.initializeDraft.mockReturnValue(
      throwError(() => ({ status: 403 })),
    );

    component.initializeAuction();

    expect(component.setup()).toBeNull();
    expect(component.initializing()).toBe(false);
  });

  it('prevents duplicate initialization requests', () => {
    const component = readyInitialization();
    const pending = new Subject<unknown>();

    api.initializeDraft.mockReturnValue(pending);

    component.initializeAuction();
    component.initializeAuction();

    expect(api.initializeDraft).toHaveBeenCalledTimes(1);
    expect(component.initializing()).toBe(true);

    pending.error(new Error('Synthetic request failure'));
  });

  it('prevents configuration edits during initialization', () => {
    const component = readyInitialization();
    const pending = new Subject<unknown>();

    api.initializeDraft.mockReturnValue(pending);

    component.initializeAuction();
    component.toggleTeam('MI');
    component.togglePlayerExclusion(releasedId);
    component.setQueueMode('SET_WISE');
    component.saveConfiguration();

    expect(component.selectedTeams()).toEqual(['MI', 'CSK']);
    expect(component.excludedPlayerIds()).toEqual([listedId]);
    expect(component.queueMode()).toBe('ALL_PLAYERS');
    expect(api.saveConfiguration).toHaveBeenCalledTimes(1);

    pending.error(new Error('Synthetic request failure'));
  });

  const finalizedAt = '2026-12-30T04:05:00.000Z';

  function readyFinalization() {
    const component = readyInitialization();

    api.getSetup.mockReturnValue(of(initializedResponse()));
    component.initializeAuction();

    return component;
  }

  function finalizedResponse(): FreshSquadSetupResult {
    const data = initializedResponse();

    return {
      ...data,
      auction: {
        ...data.auction,
        status: 'DRAFT',
        phase: 'IDLE',
        queueFinalizedAt: finalizedAt,
      },
    };
  }

  function finalizationResult() {
    const data = initializedResponse();

    return {
      auctionId: id,
      datasetId: data.auction.datasetId,
      queueMode: 'ALL_PLAYERS',
      playerCount: 2,
      firstSetNumber: null,
      queueFinalizedAt: finalizedAt,
      status: 'DRAFT',
      phase: 'IDLE',
    };
  }

  it('requires initialization before finalization', () => {
    const component = readyInitialization();

    expect(component.canFinalize()).toBe(false);

    component.finalizeAuctionQueue();

    expect(api.finalizeQueue).not.toHaveBeenCalled();
  });

  it('allows finalization after verified initialization', () => {
    const component = readyFinalization();

    expect(component.canFinalize()).toBe(true);
  });

  it('finalizes and confirms the persisted queue', () => {
    const component = readyFinalization();

    api.finalizeQueue.mockReturnValue(of(finalizationResult()));
    api.getSetup.mockReturnValue(of(finalizedResponse()));

    component.finalizeAuctionQueue();

    expect(api.finalizeQueue).toHaveBeenCalledWith(id);
    expect(component.setup()?.auction.queueFinalizedAt)
      .toBe(finalizedAt);
    expect(component.finalizationMessage())
      .toContain('finalized and verified');
    expect(component.finalizing()).toBe(false);
  });

  it('keeps the finalized auction in draft state', () => {
    const component = readyFinalization();

    api.finalizeQueue.mockReturnValue(of(finalizationResult()));
    api.getSetup.mockReturnValue(of(finalizedResponse()));

    component.finalizeAuctionQueue();

    expect(component.setup()?.auction.status).toBe('DRAFT');
    expect(component.setup()?.auction.phase).toBe('IDLE');
  });

  it('prevents repeated finalization', () => {
    const component = readyFinalization();

    api.finalizeQueue.mockReturnValue(of(finalizationResult()));
    api.getSetup.mockReturnValue(of(finalizedResponse()));

    component.finalizeAuctionQueue();
    component.finalizeAuctionQueue();

    expect(api.finalizeQueue).toHaveBeenCalledTimes(1);
    expect(component.canFinalize()).toBe(false);
  });

  it('prevents duplicate pending finalization requests', () => {
    const component = readyFinalization();
    const pending = new Subject<unknown>();

    api.finalizeQueue.mockReturnValue(pending);

    component.finalizeAuctionQueue();
    component.finalizeAuctionQueue();

    expect(component.finalizing()).toBe(true);
    expect(api.finalizeQueue).toHaveBeenCalledTimes(1);

    pending.error(new Error('Synthetic failure'));
  });

  it('rejects a mismatched finalization player count', () => {
    const component = readyFinalization();

    api.finalizeQueue.mockReturnValue(of({
      ...finalizationResult(),
      playerCount: 1,
    }));

    component.finalizeAuctionQueue();

    expect(component.setup()).toBeNull();
    expect(component.finalizationMessage()).toBe('');
  });

  it('rejects a mismatched finalization dataset', () => {
    const component = readyFinalization();

    api.finalizeQueue.mockReturnValue(of({
      ...finalizationResult(),
      datasetId: 'different-dataset',
    }));

    component.finalizeAuctionQueue();

    expect(component.setup()).toBeNull();
  });

  it('requires a persisted finalization timestamp', () => {
    const component = readyFinalization();

    api.finalizeQueue.mockReturnValue(of(finalizationResult()));
    api.getSetup.mockReturnValue(of(initializedResponse()));

    component.finalizeAuctionQueue();

    expect(component.setup()).toBeNull();
  });

  it('rejects changed team purse after finalization', () => {
    const component = readyFinalization();
    const data = finalizedResponse();

    api.finalizeQueue.mockReturnValue(of(finalizationResult()));
    api.getSetup.mockReturnValue(of({
      ...data,
      initializedTeams: data.initializedTeams.map(team => ({
        ...team,
        remainingPurse: '1.00',
      })),
    }));

    component.finalizeAuctionQueue();

    expect(component.setup()).toBeNull();
  });

  it('fails closed when finalization is denied', () => {
    const component = readyFinalization();

    api.finalizeQueue.mockReturnValue(
      throwError(() => ({ status: 403 })),
    );

    component.finalizeAuctionQueue();

    expect(component.setup()).toBeNull();
    expect(component.finalizing()).toBe(false);
  });

  it('fails closed when finalization read-back fails', () => {
    const component = readyFinalization();

    api.finalizeQueue.mockReturnValue(of(finalizationResult()));
    api.getSetup.mockReturnValue(
      throwError(() => ({ status: 503 })),
    );

    component.finalizeAuctionQueue();

    expect(component.setup()).toBeNull();
    expect(component.finalizationMessage()).toBe('');
  });

  it('rejects finalization when persisted status is not DRAFT', () => {
    const component = readyFinalization();
    const data = finalizedResponse();

    api.finalizeQueue.mockReturnValue(of(finalizationResult()));
    api.getSetup.mockReturnValue(of({
      ...data,
      auction: {
        ...data.auction,
        status: 'LIVE' as never,
      },
    }));

    component.finalizeAuctionQueue();

    expect(component.setup()).toBeNull();
    expect(component.finalizationMessage()).toBe('');
    expect(component.finalizing()).toBe(false);
  });

  it('rejects finalization when persisted phase is not IDLE', () => {
    const component = readyFinalization();
    const data = finalizedResponse();

    api.finalizeQueue.mockReturnValue(of(finalizationResult()));
    api.getSetup.mockReturnValue(of({
      ...data,
      auction: {
        ...data.auction,
        phase: 'BIDDING' as never,
      },
    }));

    component.finalizeAuctionQueue();

    expect(component.setup()).toBeNull();
    expect(component.finalizationMessage()).toBe('');
    expect(component.finalizing()).toBe(false);
  });

  function otherAuctionResponse(): FreshSquadSetupResult {
    const data = response();

    return {
      ...data,
      auction: {
        ...data.auction,
        id: otherId,
        name: 'Other Fresh Squad',
      },
    };
  }

  it('reloads setup when the auction route changes', () => {
    const component = create().componentInstance;

    api.getSetup.mockReturnValue(of(otherAuctionResponse()));

    navigateTo(otherId);

    expect(api.getSetup).toHaveBeenCalledWith(otherId);
    expect(component.setup()?.auction.id).toBe(otherId);
  });

  it('clears previous selections while loading another auction', () => {
    const component = readyConfiguration();
    const pending = new Subject<FreshSquadSetupResult>();

    api.getSetup.mockReturnValue(pending);

    navigateTo(otherId);

    expect(component.setup()).toBeNull();
    expect(component.selectedTeams()).toEqual([]);
    expect(component.excludedPlayerIds()).toEqual([]);
    expect(component.queueMode()).toBeNull();
    expect(component.loading()).toBe(true);

    pending.next(otherAuctionResponse());
    pending.complete();

    expect(component.setup()?.auction.id).toBe(otherId);
    expect(component.loading()).toBe(false);
  });

  it('ignores a stale setup response from the previous route', () => {
    const pending = new Subject<FreshSquadSetupResult>();

    api.getSetup.mockReturnValue(pending);

    const component = create().componentInstance;

    api.getSetup.mockReturnValue(of(otherAuctionResponse()));

    navigateTo(otherId);

    pending.next(response());
    pending.complete();

    expect(component.setup()?.auction.id).toBe(otherId);
  });

  it('does not reload an unchanged auction ID', () => {
    const component = create().componentInstance;

    navigateTo(id);

    expect(api.getSetup).toHaveBeenCalledTimes(1);
    expect(component.setup()?.auction.id).toBe(id);
  });

  it('clears previous auction data when new access is denied', () => {
    const component = readyConfiguration();

    api.getSetup.mockReturnValue(
      throwError(() => ({ status: 403 })),
    );

    navigateTo(otherId);

    expect(component.setup()).toBeNull();
    expect(component.selectedTeams()).toEqual([]);
    expect(component.excludedPlayerIds()).toEqual([]);
    expect(component.queueMode()).toBeNull();
    expect(component.loading()).toBe(false);
    expect(component.error()).toContain('unavailable');
  });

  it('recovers after a denied route by loading an authorized auction', () => {
    api.getSetup.mockReturnValue(
      throwError(() => ({ status: 403 })),
    );

    const component = create().componentInstance;

    expect(component.setup()).toBeNull();

    api.getSetup.mockReturnValue(of(otherAuctionResponse()));

    navigateTo(otherId);

    expect(component.setup()?.auction.id).toBe(otherId);
    expect(component.error()).toBe('');
  });

  it('rejects a setup response belonging to another auction', () => {
    api.getSetup.mockReturnValue(of(otherAuctionResponse()));

    const component = create().componentInstance;

    expect(component.setup()).toBeNull();
    expect(component.error()).toContain('unavailable');
  });

  it('cancels pending configuration confirmation on route change', () => {
    const component = readyConfiguration();
    const pending = new Subject<unknown>();

    api.saveConfiguration.mockReturnValue(pending);

    component.saveConfiguration();

    expect(component.saving()).toBe(true);

    api.getSetup.mockReturnValue(of(otherAuctionResponse()));

    navigateTo(otherId);

    pending.next({});
    pending.complete();

    expect(component.setup()?.auction.id).toBe(otherId);
    expect(component.saving()).toBe(false);
    expect(component.saveMessage()).toBe('');
    expect(api.getSetup).toHaveBeenCalledTimes(2);
  });

  it('cancels pending initialization confirmation on route change', () => {
    const component = readyInitialization();
    const pending = new Subject<unknown>();

    api.initializeDraft.mockReturnValue(pending);

    component.initializeAuction();

    expect(component.initializing()).toBe(true);

    api.getSetup.mockReturnValue(of(otherAuctionResponse()));

    navigateTo(otherId);

    pending.next({});
    pending.complete();

    expect(component.setup()?.auction.id).toBe(otherId);
    expect(component.initializing()).toBe(false);
    expect(component.initializationMessage()).toBe('');
  });

  it('cancels pending finalization confirmation on route change', () => {
    const component = readyFinalization();
    const pending = new Subject<unknown>();

    api.finalizeQueue.mockReturnValue(pending);

    component.finalizeAuctionQueue();

    expect(component.finalizing()).toBe(true);

    api.getSetup.mockReturnValue(of(otherAuctionResponse()));

    navigateTo(otherId);

    pending.next(finalizationResult());
    pending.complete();

    expect(component.setup()?.auction.id).toBe(otherId);
    expect(component.finalizing()).toBe(false);
    expect(component.finalizationMessage()).toBe('');
  });

  it('restores an initialized draft on direct page load', () => {
    api.getSetup.mockReturnValue(of(initializedResponse()));

    const component = create().componentInstance;

    expect(component.configurationLocked()).toBe(true);
    expect(component.setup()?.initializedPlayerCount).toBe(2);
    expect(component.canFinalize()).toBe(true);
  });

  it('restores a finalized draft without allowing finalization again', () => {
    api.getSetup.mockReturnValue(of(finalizedResponse()));

    const component = create().componentInstance;

    expect(component.setup()?.auction.queueFinalizedAt)
      .toBe(finalizedAt);

    expect(component.canFinalize()).toBe(false);
    expect(component.canInitialize()).toBe(false);

    component.finalizeAuctionQueue();

    expect(api.finalizeQueue).not.toHaveBeenCalled();
  });

  it('preserves exact full purse values', () => {
    const fixture = create();

    expect(fixture.nativeElement.textContent)
      .toContain('1200000000.00');
  });
});
