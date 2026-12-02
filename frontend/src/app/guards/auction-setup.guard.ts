import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { catchError, map, of } from 'rxjs';
import { AuctionService } from '../services/auction';

export const auctionSetupGuard: CanActivateFn = (route) => {
  const router = inject(Router);
  const service = inject(AuctionService);
  const id = route.paramMap.get('id');

  if (!id) {
    return router.createUrlTree(['/']);
  }

  return service.getAuction(id).pipe(
    map(auction =>
      auction.status === 'DRAFT'
        ? true
        : router.createUrlTree(['/auctions', id])
    ),
    catchError(() => of(router.createUrlTree(['/'])))
  );
};
