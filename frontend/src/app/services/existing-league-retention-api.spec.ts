import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { AUTH_REQUIRED } from '../auth/http/auth-request.context';
import { ExistingLeagueRetentionApiService } from './existing-league-retention-api';
import {
  validateExistingLeagueRetentionFinalize,
  validateExistingLeagueRetentionReadiness,
  validateExistingLeagueRetentionSetup,
} from './existing-league-retention-response';

describe('Existing League Custom Retention API & validation', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const rbId = '22222222-2222-4222-8222-222222222222';
  const dsId = '33333333-3333-4333-8333-333333333333';
  const root = `http://localhost:3000/api/v1/auctions/${id}/existing-league-custom-retention`;

  let service: ExistingLeagueRetentionApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(ExistingLeagueRetentionApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('reads setup with AUTH_REQUIRED and validates payload', () => {
    let result: unknown;
    service.readSetup(id.toUpperCase()).subscribe(res => result = res);

    const req = http.expectOne(`${root}/setup`);
    expect(req.request.method).toBe('GET');
    expect(req.request.context.get(AUTH_REQUIRED)).toBe(true);
    const payload = {
      auctionId: id,
      name: 'IPL Custom Retention',
      revision: 1,
      contentDigest: 'a'.repeat(64),
      configuration: {
        selectedTeamCodes: ['MI', 'CSK'],
        excludedPlayerIds: [],
        queueMode: 'SET_WISE',
      },
      rulebookId: rbId,
      datasetId: dsId,
      teams: [{ teamCode: 'MI', teamName: 'Mumbai Indians' }],
      players: [],
      rulebook: {
        currency: 'INR',
        teamPurse: '1200000000.00',
        maximumSquadSize: 25,
        retentionPolicy: { maximumTotal: 6 },
      },
    };
    req.flush(payload);
    expect(result).toEqual(payload);
  });

  it('rejects malformed setup, readiness, and finalize responses', () => {
    expect(() => validateExistingLeagueRetentionSetup({}, id)).toThrow();
    expect(() =>
      validateExistingLeagueRetentionReadiness(
        { auctionId: id, draftRevision: 0, draftDigest: 'bad', teams: [], readyToInitialize: true },
        id,
      ),
    ).toThrow();
    expect(() =>
      validateExistingLeagueRetentionFinalize(
        { auctionId: id, initialized: false },
        id,
      ),
    ).toThrow();
  });

  it('finalizes with an authenticated empty body', () => {
    let result: unknown;
    service.finalizeDraft(id).subscribe(res => result = res);

    const req = http.expectOne(`${root}/finalize`);
    expect(req.request.method).toBe('POST');
    expect(req.request.context.get(AUTH_REQUIRED)).toBe(true);
    expect(req.request.body).toEqual({});
    req.flush({ auctionId: id, initialized: true });
    expect(result).toEqual({ auctionId: id, initialized: true });
  });
});
