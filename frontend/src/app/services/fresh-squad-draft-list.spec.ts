import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import {
  FreshSquadApiService,
  validateFreshSquadDraftList,
} from './fresh-squad-api';

import {
  AUTH_REQUIRED,
} from '../auth/http/auth-request.context';

describe('Fresh Squad draft discovery API', () => {
  const url =
    'http://localhost:3000/api/v1/auctions/fresh-squad/drafts';

  const draft = {
    id: 'aaaaaaaa-1111-4111-8111-111111111111',
    name: 'Test Fresh Squad',
    leagueId: 'IPL',
    season: '2026',
    status: 'DRAFT',
    stage: 'CONFIGURATION',
  };

  let service: FreshSquadApiService;
  let http: HttpTestingController;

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

  afterEach(() => http.verify());

  it('uses the authenticated draft listing endpoint', () => {
    let received: unknown;

    service.listDrafts().subscribe(value => received = value);

    const request = http.expectOne(url);

    expect(request.request.method).toBe('GET');
    expect(request.request.context.get(AUTH_REQUIRED)).toBe(true);

    request.flush([draft]);

    expect(received).toEqual([draft]);
  });

  it('accepts an empty draft list', () => {
    expect(validateFreshSquadDraftList([])).toEqual([]);
  });

  it.each([
    'CONFIGURATION',
    'INITIALIZED',
    'FINALIZED',
  ])('accepts draft stage %s', stage => {
    expect(
      validateFreshSquadDraftList([{ ...draft, stage }])[0]?.stage,
    ).toBe(stage);
  });

  it('normalizes uppercase auction identifiers', () => {
    expect(
      validateFreshSquadDraftList([{
        ...draft,
        id: draft.id.toUpperCase(),
      }])[0]?.id,
    ).toBe(draft.id);
  });

  it('rejects duplicate auction identifiers', () => {
    expect(() =>
      validateFreshSquadDraftList([
        draft,
        { ...draft, id: draft.id.toUpperCase() },
      ]),
    ).toThrow();
  });

  it.each([
    null,
    {},
    'invalid',
    [null],
    [[]],
    [{ ...draft, id: 'invalid' }],
    [{ ...draft, id: draft.id + '\\n' }],
    [{ ...draft, name: '' }],
    [{ ...draft, leagueId: '' }],
    [{ ...draft, season: '' }],
    [{ ...draft, status: 'LIVE' }],
    [{ ...draft, stage: 'UNKNOWN' }],
  ])('rejects malformed discovery data: %j', value => {
    expect(() =>
      validateFreshSquadDraftList(value),
    ).toThrow();
  });

  it('returns only the approved summary fields', () => {
    expect(
      validateFreshSquadDraftList([{
        ...draft,
        hostUserId: 'private',
        sessionId: 'private',
        contentDigest: 'private',
      }]),
    ).toEqual([draft]);
  });

  it('returns immutable summaries', () => {
    const result = validateFreshSquadDraftList([draft]);

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result[0])).toBe(true);
  });

  it('propagates denied access without fallback', () => {
    let failure: unknown;

    service.listDrafts().subscribe({
      error: error => failure = error,
    });

    http.expectOne(url).flush({}, {
      status: 403,
      statusText: 'Forbidden',
    });

    expect(failure).toMatchObject({ status: 403 });
  });

  it('rejects malformed HTTP responses before delivery', () => {
    let delivered = false;
    let rejected = false;

    service.listDrafts().subscribe({
      next: () => delivered = true,
      error: () => rejected = true,
    });

    http.expectOne(url).flush([{ ...draft, status: 'LIVE' }]);

    expect(delivered).toBe(false);
    expect(rejected).toBe(true);
  });
});
