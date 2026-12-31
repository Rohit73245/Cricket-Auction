import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { AUTH_REQUIRED } from '../auth/http/auth-request.context';
import {
  FreshSquadApiService,
  validateFreshSquadDraftResponse,
  validateFreshSquadSetupResponse,
} from './fresh-squad-api';

describe('FreshSquadApiService', () => {
  let service: FreshSquadApiService;
  let http: HttpTestingController;

  const base = 'http://localhost:3000/api/v1/auctions';
  const id = '11111111-1111-4111-8111-111111111111';

  const draft = {
    name: 'Test Fresh Squad',
    leagueId: 'IPL',
    season: '2026',
  };

  const configuration = {
    selectedTeamCodes: ['MI', 'CSK'],
    excludedPlayerIds: [],
    queueMode: 'ALL_PLAYERS' as const,
  };

  function validDraftResponse() {
    return {
      auction: {
        id,
        hostUserId: '22222222-2222-4222-8222-222222222222',
        name: draft.name,
        leagueId: draft.leagueId,
        season: draft.season,
        mode: 'EXISTING_LEAGUE',
        format: 'FRESH_SQUAD',
        status: 'DRAFT',
        phase: 'IDLE',
        visibility: 'PRIVATE',
        rulebookId: 'rulebook-1',
        datasetId: 'dataset-1',
        leagueRulesId: null,
        queueMode: null,
        excludedPlayerIds: null,
        configurationLockedAt: null,
      },
      snapshots: {
        format: 'FRESH_SQUAD',
        leagueId: draft.leagueId,
        season: draft.season,
        rulebookId: 'rulebook-1',
        datasetId: 'dataset-1',
        rulebookVersion: 1,
        datasetVersion: 1,
        rulebookDigest: 'a'.repeat(64),
        datasetDigest: 'b'.repeat(64),
      },
    };
  }

  function validSetupResponse(auctionId = id) {
    const draftResponse = validDraftResponse();

    return {
      auction: {
        id: auctionId,
        name: 'Test Fresh Squad',
        hostUserId: '22222222-2222-4222-8222-222222222222',
        mode: 'EXISTING_LEAGUE',
        format: 'FRESH_SQUAD',
        status: 'DRAFT',
        phase: 'IDLE',
        visibility: 'PRIVATE',
        leagueId: 'IPL',
        season: '2026',
        rulebookId: draftResponse.snapshots.rulebookId,
        datasetId: draftResponse.snapshots.datasetId,
        selectedTeams: [],
        excludedPlayerIds: null,
        queueMode: null,
        configurationLockedAt: null,
        queueFinalizedAt: null,
      },
      rulebook: {
        id: draftResponse.snapshots.rulebookId,
        version: 1,
        contentDigest: 'a'.repeat(64),
        currency: 'INR',
        teamPurse: '1200000000.00',
        minimumSquadSize: 18,
        maximumSquadSize: 25,
        maximumOverseasPlayers: 8,
        minimumLocalPlayers: null,
        minimumUnder22Players: null,
        bidIncrements: [],
        eligibilityPolicy: {},
      },
      dataset: {
        id: draftResponse.snapshots.datasetId,
        version: 1,
        contentDigest: 'b'.repeat(64),
      },
      officialTeams: [{
        teamCode: 'MI',
        teamName: 'Mumbai Indians',
      }],
      officialPlayers: [{
        playerId: 'player-1',
        playerName: 'Synthetic Player',
        nationality: 'India',
        role: 'BATTER',
        classification: 'UNCAPPED',
        isOverseas: false,
        isIndianUncapped: true,
        historicalTeamCode: null,
        officialRetainedTeamCode: null,
        isOfficialAuctionListed: true,
        isEligibleReleasedPlayer: true,
        basePrice: '2000000.00',
        priceSource: 'OFFICIAL',
        officialSerial: 1,
        officialSetNumber: 1,
        officialSetCode: 'BAT1',
      }],
      initializedTeams: [],
      initializedPlayerCount: 0,
    };
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });

    service = TestBed.inject(FreshSquadApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
  });

  it('creates an authenticated Fresh Squad draft', () => {
    service.createDraft(draft).subscribe();

    const req = http.expectOne(`${base}/fresh-squad`);

    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual(draft);
    expect(req.request.context.get(AUTH_REQUIRED)).toBe(true);

    req.flush(validDraftResponse());
  });

  it('returns the nested bound draft response', () => {
    const response = validDraftResponse();

    let receivedId = '';
    let receivedDataset = '';

    service.createDraft(draft).subscribe(result => {
      receivedId = result.auction.id;
      receivedDataset = result.snapshots.datasetId;

      expect(result.auction.status).toBe('DRAFT');
      expect(result.auction.format).toBe('FRESH_SQUAD');
      expect(result.auction.datasetId).toBe(
        result.snapshots.datasetId,
      );
    });

    const req = http.expectOne(`${base}/fresh-squad`);
    req.flush(response);

    expect(receivedId).toBe(id);
    expect(receivedDataset).toBe('dataset-1');
  });

  it('rejects a missing nested draft response', () => {
    expect(() =>
      validateFreshSquadDraftResponse({ id }, draft),
    ).toThrow();
  });

  it('rejects mismatched dataset identities', () => {
    const response = validDraftResponse();
    response.snapshots.datasetId = 'different-dataset';

    expect(() =>
      validateFreshSquadDraftResponse(response, draft),
    ).toThrow();
  });

  it('rejects mismatched rulebook identities', () => {
    const response = validDraftResponse();
    response.snapshots.rulebookId = 'different-rulebook';

    expect(() =>
      validateFreshSquadDraftResponse(response, draft),
    ).toThrow();
  });

  it('rejects an active auction response', () => {
    const response = validDraftResponse();
    response.auction.status = 'ACTIVE';

    expect(() =>
      validateFreshSquadDraftResponse(response, draft),
    ).toThrow();
  });

  it('rejects an incorrect auction format', () => {
    const response = validDraftResponse();
    response.auction.format = 'OFFICIAL_RETENTION';

    expect(() =>
      validateFreshSquadDraftResponse(response, draft),
    ).toThrow();
  });

  it('rejects an incorrect season', () => {
    const response = validDraftResponse();
    response.snapshots.season = '2025';

    expect(() =>
      validateFreshSquadDraftResponse(response, draft),
    ).toThrow();
  });

  it('rejects invalid snapshot versions', () => {
    const response = validDraftResponse();
    response.snapshots.datasetVersion = 0;

    expect(() =>
      validateFreshSquadDraftResponse(response, draft),
    ).toThrow();
  });

  it('rejects missing snapshot digests', () => {
    const response = validDraftResponse();
    response.snapshots.rulebookDigest = '';

    expect(() =>
      validateFreshSquadDraftResponse(response, draft),
    ).toThrow();
  });

  it('rejects malformed HTTP responses before delivery', () => {
    let received = false;
    let rejected = false;

    service.createDraft(draft).subscribe({
      next: () => {
        received = true;
      },
      error: () => {
        rejected = true;
      },
    });

    http.expectOne(`${base}/fresh-squad`).flush({ id });

    expect(received).toBe(false);
    expect(rejected).toBe(true);
  });

  it('requests authenticated Fresh Squad setup', () => {
    let delivered = false;
    let failure: unknown;

    service.getSetup(id).subscribe({
      next: () => { delivered = true; },
      error: error => { failure = error; },
    });

    const req = http.expectOne(
      `${base}/${id}/fresh-squad/setup`,
    );

    expect(req.request.method).toBe('GET');
    expect(req.request.context.get(AUTH_REQUIRED)).toBe(true);
    expect(req.request.body).toBeNull();

    req.flush(validSetupResponse());

    expect(failure).toBeUndefined();
    expect(delivered).toBe(true);
  });

  it('normalizes uppercase setup auction IDs', () => {
    const upper =
      'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';

    let delivered = false;
    let failure: unknown;

    service.getSetup(upper).subscribe({
      next: () => { delivered = true; },
      error: error => { failure = error; },
    });

    const req = http.expectOne(
      `${base}/${upper.toLowerCase()}/fresh-squad/setup`,
    );

    expect(req.request.method).toBe('GET');
    req.flush(validSetupResponse(upper.toLowerCase()));

    expect(failure).toBeUndefined();
    expect(delivered).toBe(true);
  });

  it('rejects invalid setup auction IDs', () => {
    expect(() => service.getSetup('../legacy'))
      .toThrow();

    http.expectNone(
      req => req.url.includes('fresh-squad/setup'),
    );
  });

  it('does not fall back to legacy reads after denial', () => {
    let status = 0;

    service.getSetup(id).subscribe({
      error: error => {
        status = error.status;
      },
    });

    http.expectOne(
      `${base}/${id}/fresh-squad/setup`,
    ).flush(
      { message: 'Setup unavailable.' },
      { status: 403, statusText: 'Forbidden' },
    );

    expect(status).toBe(403);
    http.expectNone(`${base}/${id}`);
  });

  it('preserves exact setup purse values', () => {
    let purse = '';

    let failure: unknown;

    service.getSetup(id).subscribe({
      next: result => {
        purse = result.rulebook.teamPurse;
      },
      error: error => {
        failure = error;
      },
    });

    http.expectOne(
      `${base}/${id}/fresh-squad/setup`,
    ).flush(validSetupResponse());

    expect(failure).toBeUndefined();
    expect(purse).toBe('1200000000.00');
  });

  it('accepts a complete bound setup response', () => {
    const response = validSetupResponse();

    expect(
      validateFreshSquadSetupResponse(response, id),
    ).toEqual(response);
  });

  it('rejects an empty setup response', () => {
    expect(() =>
      validateFreshSquadSetupResponse({}, id),
    ).toThrow();
  });

  it('rejects a different setup auction identity', () => {
    const response = validSetupResponse();
    response.auction.id = 'different-auction';

    expect(() =>
      validateFreshSquadSetupResponse(response, id),
    ).toThrow();
  });

  it('rejects a mismatched setup rulebook', () => {
    const response = validSetupResponse();
    response.rulebook.id = 'different-rulebook';

    expect(() =>
      validateFreshSquadSetupResponse(response, id),
    ).toThrow();
  });

  it('rejects a mismatched setup dataset', () => {
    const response = validSetupResponse();
    response.dataset.id = 'different-dataset';

    expect(() =>
      validateFreshSquadSetupResponse(response, id),
    ).toThrow();
  });

  it('rejects invalid setup purse values', () => {
    const response = validSetupResponse();
    response.rulebook.teamPurse = '-100';

    expect(() =>
      validateFreshSquadSetupResponse(response, id),
    ).toThrow();
  });

  it.each([
    '1200000000.00',
    '2000000.00',
    '100',
    '100.5',
    '0.00',
  ])('accepts exact decimal money: %s', value => {
    const response = validSetupResponse();

    response.rulebook.teamPurse = value;
    response.officialPlayers[0]!.basePrice = value;

    const result =
      validateFreshSquadSetupResponse(response, id);

    expect(result.rulebook.teamPurse).toBe(value);
    expect(result.officialPlayers[0]?.basePrice)
      .toBe(value);
  });

  it.each([
    '-100',
    '100.001',
    '100x50',
    '1e9',
    '',
    '100.',
    ' 100.00',
  ])('rejects malformed decimal money: %s', value => {
    const response = validSetupResponse();
    response.rulebook.teamPurse = value;

    expect(() =>
      validateFreshSquadSetupResponse(response, id),
    ).toThrow();
  });

  it('rejects malformed official player base prices', () => {
    const response = validSetupResponse();

    response.officialPlayers[0]!.basePrice = '100x50';

    expect(() =>
      validateFreshSquadSetupResponse(response, id),
    ).toThrow();
  });

  it('rejects duplicate official teams', () => {
    const response = validSetupResponse();
    response.officialTeams.push(response.officialTeams[0]!);

    expect(() =>
      validateFreshSquadSetupResponse(response, id),
    ).toThrow();
  });

  it('rejects duplicate official players', () => {
    const response = validSetupResponse();
    response.officialPlayers.push(response.officialPlayers[0]!);

    expect(() =>
      validateFreshSquadSetupResponse(response, id),
    ).toThrow();
  });

  it('rejects negative initialized player counts', () => {
    const response = validSetupResponse();
    response.initializedPlayerCount = -1;

    expect(() =>
      validateFreshSquadSetupResponse(response, id),
    ).toThrow();
  });

  it('rejects invalid setup responses before delivery', () => {
    let delivered = false;
    let rejected = false;

    service.getSetup(id).subscribe({
      next: () => { delivered = true; },
      error: () => { rejected = true; },
    });

    http.expectOne(
      `${base}/${id}/fresh-squad/setup`,
    ).flush({});

    expect(delivered).toBe(false);
    expect(rejected).toBe(true);
  });

  it('does not forward privileged draft properties', () => {
    const input = {
      ...draft,
      hostUserId: 'untrusted',
      datasetId: 'untrusted',
      status: 'ACTIVE',
    };

    service.createDraft(input).subscribe();

    const req = http.expectOne(`${base}/fresh-squad`);
    expect(req.request.body).toEqual(draft);

    req.flush(validDraftResponse());
  });

  it('saves authenticated configuration', () => {
    service.saveConfiguration(id, configuration).subscribe();

    const req = http.expectOne(`${base}/${id}/configuration`);

    expect(req.request.method).toBe('PUT');
    expect(req.request.body).toEqual(configuration);
    expect(req.request.context.get(AUTH_REQUIRED)).toBe(true);

    req.flush(configuration);
  });

  it('supports Set-wise configuration', () => {
    const input = {
      ...configuration,
      queueMode: 'SET_WISE' as const,
    };

    service.saveConfiguration(id, input).subscribe();

    const req = http.expectOne(`${base}/${id}/configuration`);
    expect(req.request.body.queueMode).toBe('SET_WISE');

    req.flush(input);
  });

  it('initializes with an authenticated empty request body', () => {
    service.initializeDraft(id).subscribe();

    const req = http.expectOne(`${base}/${id}/initialize`);

    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({});
    expect(req.request.context.get(AUTH_REQUIRED)).toBe(true);

    req.flush({});
  });

  it('finalizes with an authenticated empty request body', () => {
    service.finalizeQueue(id).subscribe();

    const req = http.expectOne(`${base}/${id}/finalize-queue`);

    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({});
    expect(req.request.context.get(AUTH_REQUIRED)).toBe(true);

    req.flush({
      auctionId: id,
      status: 'DRAFT',
      phase: 'IDLE',
    });
  });

  it('rejects invalid configuration auction IDs', () => {
    expect(() =>
      service.saveConfiguration('../legacy', configuration),
    ).toThrow();

    http.expectNone(() => true);
  });

  it('rejects invalid initialization auction IDs', () => {
    expect(() =>
      service.initializeDraft('invalid'),
    ).toThrow();

    http.expectNone(() => true);
  });

  it('rejects invalid finalization auction IDs', () => {
    expect(() =>
      service.finalizeQueue('invalid'),
    ).toThrow();

    http.expectNone(() => true);
  });

  it('normalizes uppercase UUIDs', () => {
    const upper = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';

    service.initializeDraft(upper).subscribe();

    const req = http.expectOne(
      `${base}/${upper.toLowerCase()}/initialize`,
    );

    req.flush({});
  });

  it('propagates authorization failures without fallback', () => {
    let receivedStatus = 0;

    service.createDraft(draft).subscribe({
      next: () => {
        throw new Error('Unexpected successful response');
      },
      error: error => {
        receivedStatus = error.status;
      },
    });

    const req = http.expectOne(`${base}/fresh-squad`);

    req.flush(
      { message: 'Forbidden' },
      { status: 403, statusText: 'Forbidden' },
    );

    expect(receivedStatus).toBe(403);
    http.expectNone(() => true);
  });

  it('propagates configuration conflicts without fallback', () => {
    let receivedStatus = 0;

    service.saveConfiguration(id, configuration).subscribe({
      next: () => {
        throw new Error('Unexpected successful response');
      },
      error: error => {
        receivedStatus = error.status;
      },
    });

    const req = http.expectOne(`${base}/${id}/configuration`);

    req.flush(
      { message: 'Configuration locked' },
      { status: 409, statusText: 'Conflict' },
    );

    expect(receivedStatus).toBe(409);
    http.expectNone(() => true);
  });
});
