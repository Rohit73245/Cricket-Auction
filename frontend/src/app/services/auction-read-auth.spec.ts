import type { Observable } from 'rxjs';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';

import { AuctionService } from './auction';
import { AuthStateService } from '../auth/state/auth-state.service';
import { AUTH_REQUIRED } from '../auth/http/auth-request.context';

describe('Auction HTTP read authentication context', () => {
  const base = 'http://localhost:3000/api/v1/auctions';
  const id = '11111111-1111-4111-8111-111111111111';

  let service: AuctionService;
  let http: HttpTestingController;

  const status = signal<string>('ANONYMOUS');

  beforeEach(() => {
    status.set('ANONYMOUS');

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: AuthStateService,
          useValue: { status },
        },
      ],
    });

    service = TestBed.inject(AuctionService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
  });

  const reads: Array<{
    name: string;
    path: string;
    invoke: (service: AuctionService) => Observable<unknown>;
  }> = [
    {
      name: 'auction list',
      path: '',
      invoke: (s: AuctionService) => s.getAuctions(),
    },
    {
      name: 'auction details',
      path: `/${id}`,
      invoke: (s: AuctionService) => s.getAuction(id),
    },
    {
      name: 'auction teams',
      path: `/${id}/teams`,
      invoke: (s: AuctionService) => s.getAuctionTeams(id),
    },
    {
      name: 'auction players',
      path: `/${id}/players`,
      invoke: (s: AuctionService) => s.getAuctionPlayers(id),
    },
    {
      name: 'eligible players',
      path: `/${id}/eligible-players`,
      invoke: (s: AuctionService) => s.getEligiblePlayers(id),
    },
  ];

  for (const read of reads) {

    it(`evaluates authentication at subscription for ${read.name}`, () => {
      status.set('ANONYMOUS');

      const pending = read.invoke(service);

      http.expectNone(base + read.path);

      status.set('AUTHENTICATED');

      pending.subscribe();

      const request = http.expectOne(base + read.path);

      expect(request.request.context.get(AUTH_REQUIRED))
        .toBe(true);

      request.flush({});
    });

    it(`recalculates context on resubscription for ${read.name}`, () => {
      status.set('AUTHENTICATED');

      const pending = read.invoke(service);

      pending.subscribe();

      const first = http.expectOne(base + read.path);

      expect(first.request.context.get(AUTH_REQUIRED))
        .toBe(true);

      first.flush({});

      status.set('ANONYMOUS');

      pending.subscribe();

      const second = http.expectOne(base + read.path);

      expect(second.request.context.get(AUTH_REQUIRED))
        .toBe(false);

      second.flush({});
    });

    it(`requires authentication when subscription state is unresolved for ${read.name}`, () => {
      status.set('ANONYMOUS');

      const pending = read.invoke(service);

      status.set('INITIALIZING');

      pending.subscribe();

      const request = http.expectOne(base + read.path);

      expect(request.request.context.get(AUTH_REQUIRED))
        .toBe(true);

      request.flush({});
    });

    it(`preserves anonymous context for ${read.name}`, () => {
      status.set('ANONYMOUS');

      read.invoke(service).subscribe();

      const request = http.expectOne(base + read.path);

      expect(request.request.method).toBe('GET');
      expect(request.request.context.get(AUTH_REQUIRED))
        .toBe(false);

      request.flush({});
    });

    it(`requires authentication for ${read.name}`, () => {
      status.set('AUTHENTICATED');

      read.invoke(service).subscribe();

      const request = http.expectOne(base + read.path);

      expect(request.request.method).toBe('GET');
      expect(request.request.context.get(AUTH_REQUIRED))
        .toBe(true);

      request.flush({});
    });
  }

  it('updates context after authentication state changes', () => {
    status.set('ANONYMOUS');

    service.getAuction(id).subscribe();

    const anonymous = http.expectOne(`${base}/${id}`);

    expect(anonymous.request.context.get(AUTH_REQUIRED))
      .toBe(false);

    anonymous.flush({});

    status.set('AUTHENTICATED');

    service.getAuction(id).subscribe();

    const authenticated = http.expectOne(`${base}/${id}`);

    expect(authenticated.request.context.get(AUTH_REQUIRED))
      .toBe(true);

    authenticated.flush({});
  });

  it('does not request anonymous context for an unresolved state', () => {
    status.set('INITIALIZING');

    service.getAuction(id).subscribe();

    const request = http.expectOne(`${base}/${id}`);

    expect(request.request.context.get(AUTH_REQUIRED))
      .toBe(true);

    request.flush({});
  });
});
