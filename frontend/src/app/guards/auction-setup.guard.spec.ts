import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, RouterStateSnapshot, Router, provideRouter, convertToParamMap } from '@angular/router';
import { firstValueFrom, Observable, of, throwError } from 'rxjs';
import { AuctionService } from '../services/auction';
import { auctionSetupGuard } from './auction-setup.guard';

describe('auctionSetupGuard', () => {
  let response: Observable<any>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: AuctionService,
          useValue: { getAuction: () => response }
        }
      ]
    });
  });

  async function check(id: string | null = 'test-id') {
    const route = {
      paramMap: convertToParamMap(id ? { id } : {})
    } as ActivatedRouteSnapshot;

    const result = TestBed.runInInjectionContext(() =>
      auctionSetupGuard(route, {} as RouterStateSnapshot)
    );

    return result instanceof Observable
      ? firstValueFrom(result)
      : result;
  }

  it('allows DRAFT auctions', async () => {
    response = of({ status: 'DRAFT' });
    expect(await check()).toBe(true);
  });

  for (const status of ['ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELLED']) {
    it(`redirects ${status} auctions`, async () => {
      response = of({ status });
      expect(String(await check())).toBe('/auctions/test-id');
    });
  }

  it('redirects to home when ID is missing', async () => {
    expect(String(await check(null))).toBe('/');
  });

  it('redirects to home on API failure', async () => {
    response = throwError(() => new Error('API unavailable'));
    expect(String(await check())).toBe('/');
  });
});
