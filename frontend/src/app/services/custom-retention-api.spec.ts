import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { AUTH_REQUIRED } from '../auth/http/auth-request.context';
import { CustomRetentionApiService } from './custom-retention-api';
import {
  validateCustomRetentionDecisionConfigRead,
  validateCustomRetentionDraft,
  validateCustomRetentionFinalize,
} from './custom-retention-response';

describe('Fully Customised Custom Retention API & validation', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const base = `http://localhost:3000/api/v1/auctions/custom-retention/drafts/${id}`;

  let service: CustomRetentionApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(CustomRetentionApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('reads draft and validates TIERED and FIXED bid increments', () => {
    let result: unknown;
    service.readDraft(id.toUpperCase()).subscribe(res => result = res);

    const req = http.expectOne(base);
    expect(req.request.method).toBe('GET');
    expect(req.request.context.get(AUTH_REQUIRED)).toBe(true);
    const draft = {
      auctionId: id,
      revision: 1,
      contentDigest: 'b'.repeat(64),
      payload: {
        auctionId: id,
        mode: 'CUSTOM',
        format: 'CUSTOM_RETENTION',
        currency: 'INR',
        teamPurse: '100000000.00',
        teams: [],
        previousPlayers: [],
      },
    };
    req.flush(draft);
    expect(result).toEqual(draft);

    expect(() =>
      validateCustomRetentionDecisionConfigRead(
        {
          auctionId: id,
          draftRevision: 1,
          draftDigest: 'b'.repeat(64),
          settings: {
            maximumSquadSize: 25,
            maximumRetentionSlots: 6,
            minimumRetentionPrice: '1000000.00',
            rtmEnabled: true,
            queueMode: 'SET_WISE',
            removedTeamCodes: [],
            minimumSquadSize: 12,
            bidIncrements: {
              mode: 'TIERED',
              tiers: [{ below: '10000000.00', increment: '500000.00' }],
              aboveLastTier: { mode: 'FIXED', increment: '2000000.00' },
            },
          },
          teams: [],
        },
        id,
      ),
    ).not.toThrow();

    expect(() =>
      validateCustomRetentionDecisionConfigRead(
        {
          auctionId: id,
          draftRevision: 1,
          draftDigest: 'b'.repeat(64),
          settings: {
            maximumSquadSize: 25,
            maximumRetentionSlots: 6,
            minimumRetentionPrice: '1000000.00',
            rtmEnabled: true,
            queueMode: 'SET_WISE',
            removedTeamCodes: [],
            bidIncrements: { mode: 'INVALID' },
          },
          teams: [],
        },
        id,
      ),
    ).toThrow();
  });

  it('rejects malformed draft and finalize payloads', () => {
    expect(() => validateCustomRetentionDraft({}, id)).toThrow();
    expect(() =>
      validateCustomRetentionFinalize({ auctionId: id, initialized: false }, id),
    ).toThrow();
  });
});
