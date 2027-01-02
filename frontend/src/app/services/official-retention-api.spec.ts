import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { AUTH_REQUIRED } from '../auth/http/auth-request.context';
import { OfficialRetentionApiService } from './official-retention-api';

describe('Official Retention API', () => {
  let service: OfficialRetentionApiService;
  let http: HttpTestingController;

  const base =
    'http://localhost:3000/api/v1/auctions/official-retention/drafts';
  const id = 'aaaaaaaa-1111-4111-8111-111111111111';
  const player1 = 'bbbbbbbb-1111-4111-8111-111111111111';

  const validDraft = () => ({
    auctionId: id,
    name: 'Retention Auction',
    format: 'OFFICIAL_RETENTION',
    status: 'DRAFT',
    snapshots: {
      format: 'OFFICIAL_RETENTION',
      leagueId: 'IPL',
      season: '2026',
      rulebookId: 'rulebook-1',
      datasetId: 'dataset-1',
      rulebookVersion: 1,
      datasetVersion: 1,
      rulebookDigest: 'a'.repeat(64),
      datasetDigest: 'b'.repeat(64),
    },
  });

  const validSetup = () => ({
    auctionId: id,
    name: 'Retention Auction',
    snapshots: validDraft().snapshots,
    configuration: null,
    rulebook: {
      currency: 'INR',
      teamPurse: '1200000000.00',
      minimumSquadSize: 18,
      maximumSquadSize: 25,
      maximumOverseasPlayers: 8,
    },
    teams: [
      {
        teamCode: 'MI',
        teamName: 'Mumbai Indians',
        officialTotalSpent: '0.00',
        officialRemainingPurse: '1200000000.00',
        officialRetainedCount: 0,
      },
      {
        teamCode: 'CSK',
        teamName: 'Chennai Super Kings',
        officialTotalSpent: '0.00',
        officialRemainingPurse: '1200000000.00',
        officialRetainedCount: 0,
      },
    ],
    players: [
      {
        playerId: player1,
        playerName: 'Listed Player',
        role: 'BATTER',
        nationality: 'India',
        classification: 'CAPPED',
        isOverseas: false,
        officialRetainedTeamCode: null,
        officialSalary: null,
        officialRetentionDeduction: null,
        basePrice: '20000000.00',
        isOfficialAuctionListed: true,
        officialSerial: 1,
        officialSetNumber: 1,
        officialSetCode: 'M1',
      },
    ],
  });

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    service = TestBed.inject(OfficialRetentionApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('creates authenticated drafts without privileged fields', () => {
    const input = {
      name: 'Retention Auction',
      leagueId: 'IPL',
      season: '2026',
      status: 'ACTIVE',
    };
    let received: unknown;
    service.createDraft(input).subscribe(
      result => received = result,
    );
    const req = http.expectOne(base);
    expect(req.request.method).toBe('POST');
    expect(req.request.context.get(AUTH_REQUIRED)).toBe(true);
    expect(req.request.body).toEqual({
      name: input.name,
      leagueId: input.leagueId,
      season: input.season,
    });
    req.flush(validDraft());
    expect(received).toEqual(validDraft());
  });

  it('rejects malformed draft responses', () => {
    let rejected = false;
    service.createDraft({
      name: 'Retention Auction',
      leagueId: 'IPL',
      season: '2026',
    }).subscribe({
      next: () => {
        throw new Error('Invalid response was accepted');
      },
      error: () => rejected = true,
    });
    http.expectOne(base).flush({
      ...validDraft(),
      format: 'FRESH_SQUAD',
    });
    expect(rejected).toBe(true);
  });

  it('reads and validates authenticated drafts', () => {
    let received: unknown;
    service.readDraft(id.toUpperCase()).subscribe(
      result => received = result,
    );
    const req = http.expectOne(`${base}/${id}`);
    expect(req.request.method).toBe('GET');
    expect(req.request.context.get(AUTH_REQUIRED)).toBe(true);
    req.flush(validSetup());
    expect(received).toEqual(validSetup());
  });

  it('rejects malformed draft retrieval responses', () => {
    let rejected = false;
    service.readDraft(id).subscribe({
      next: () => {
        throw new Error('Invalid setup response was accepted');
      },
      error: () => rejected = true,
    });
    http.expectOne(`${base}/${id}`).flush({});
    expect(rejected).toBe(true);
  });

  it('saves only approved configuration fields and validates response', () => {
    const input = {
      selectedTeamCodes: ['MI', 'CSK'],
      excludedPlayerIds: [],
      queueMode: 'SET_WISE' as const,
      remainingPurse: '100',
    };
    let received: unknown;
    service.saveConfiguration(id, input).subscribe(
      result => received = result,
    );
    const req = http.expectOne(`${base}/${id}/configuration`);
    expect(req.request.method).toBe('PUT');
    expect(req.request.context.get(AUTH_REQUIRED)).toBe(true);
    expect(req.request.body).toEqual({
      selectedTeamCodes: ['MI', 'CSK'],
      excludedPlayerIds: [],
      queueMode: 'SET_WISE',
    });
    req.flush({
      selectedTeamCodes: ['MI', 'CSK'],
      excludedPlayerIds: [],
      queueMode: 'SET_WISE',
    });
    expect(received).toEqual({
      selectedTeamCodes: ['MI', 'CSK'],
      excludedPlayerIds: [],
      queueMode: 'SET_WISE',
    });
  });

  it('rejects non-empty exclusions before sending configuration request', () => {
    expect(() => service.saveConfiguration(id, {
      selectedTeamCodes: ['MI', 'CSK'],
      excludedPlayerIds: [player1],
      queueMode: 'ALL_PLAYERS',
    })).toThrow();
    http.expectNone(() => true);
  });

  it('rejects mismatched configuration responses', () => {
    let rejected = false;
    service.saveConfiguration(id, {
      selectedTeamCodes: ['MI', 'CSK'],
      excludedPlayerIds: [],
      queueMode: 'SET_WISE',
    }).subscribe({
      next: () => {
        throw new Error('Mismatched configuration was accepted');
      },
      error: () => rejected = true,
    });
    http.expectOne(`${base}/${id}/configuration`).flush({});
    expect(rejected).toBe(true);
  });

  it('initializes using an authenticated empty body and validates confirmation', () => {
    let received: unknown;
    service.initializeDraft(id).subscribe(
      result => received = result,
    );
    const req = http.expectOne(`${base}/${id}/initialize`);
    expect(req.request.method).toBe('POST');
    expect(req.request.context.get(AUTH_REQUIRED)).toBe(true);
    expect(req.request.body).toEqual({});
    req.flush({ auctionId: id, initialized: true });
    expect(received).toEqual({ auctionId: id, initialized: true });
  });

  it('rejects malformed initialize confirmation', () => {
    let rejected = false;
    service.initializeDraft(id).subscribe({
      next: () => {
        throw new Error('Malformed initialize response was accepted');
      },
      error: () => rejected = true,
    });
    http.expectOne(`${base}/${id}/initialize`).flush({
      auctionId: id,
      initialized: false,
    });
    expect(rejected).toBe(true);
  });

  it('rejects invalid and nil IDs before sending requests', () => {
    expect(() => service.readDraft('../legacy')).toThrow();
    expect(() => service.initializeDraft('invalid')).toThrow();
    expect(() => service.readDraft('00000000-0000-0000-0000-000000000000')).toThrow();
    http.expectNone(() => true);
  });

  it('propagates authorization denial and 409 conflict without fallback', () => {
    let status = 0;
    service.readDraft(id).subscribe({
      error: error => status = error.status,
    });
    http.expectOne(`${base}/${id}`).flush({}, {
      status: 403,
      statusText: 'Forbidden',
    });
    expect(status).toBe(403);

    service.readDraft(id).subscribe({
      error: error => status = error.status,
    });
    http.expectOne(`${base}/${id}`).flush({}, {
      status: 409,
      statusText: 'Conflict',
    });
    expect(status).toBe(409);
    http.expectNone(() => true);
  });

  it('reads and validates authenticated initialized recovery state', () => {
    const initializedPayload = {
      auctionId: id,
      name: 'Retention Auction',
      format: 'OFFICIAL_RETENTION',
      status: 'DRAFT',
      phase: 'IDLE',
      initialized: true,
      configurationLockedAt: '2027-01-01T12:00:00.000Z',
      queueFinalized: false,
      snapshots: validDraft().snapshots,
      configuration: {
        selectedTeamCodes: ['MI', 'CSK'],
        excludedPlayerIds: [],
        queueMode: 'SET_WISE',
      },
      rulebook: validSetup().rulebook,
      teams: [
        {
          teamCode: 'MI',
          teamName: 'Mumbai Indians',
          officialTotalSpent: '0.00',
          officialRemainingPurse: '1200000000.00',
          officialRetainedCount: 0,
          retainedPlayers: [],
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
      retainedPlayerCount: 0,
      excludedNonParticipatingRetainedCount: 0,
      eligiblePoolCount: 1,
    };

    let received: unknown;
    service.readInitialized(id.toUpperCase()).subscribe(
      result => received = result,
    );
    const req = http.expectOne(`${base}/${id}/initialized`);
    expect(req.request.method).toBe('GET');
    expect(req.request.context.get(AUTH_REQUIRED)).toBe(true);
    req.flush(initializedPayload);
    expect(received).toEqual(initializedPayload);
  });

  it('rejects malformed initialized recovery responses', () => {
    let rejected = false;
    service.readInitialized(id).subscribe({
      next: () => {
        throw new Error('Invalid recovery response was accepted');
      },
      error: () => rejected = true,
    });
    http.expectOne(`${base}/${id}/initialized`).flush({
      auctionId: id,
      initialized: true,
    });
    expect(rejected).toBe(true);
  });
});
