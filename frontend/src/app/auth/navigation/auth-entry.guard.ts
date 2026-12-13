import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';

import { AuthStartupService } from '../services/auth-startup.service';
import { AuthStateService } from '../state/auth-state.service';

/**
 * Authentication pages are intended for anonymous users.
 * Public auction navigation is unaffected.
 */
export const authEntryGuard: CanActivateFn = async () => {
  const startup = inject(AuthStartupService);
  const state = inject(AuthStateService);
  const router = inject(Router);

  await startup.initialize();

  return state.isAuthenticated()
    ? router.parseUrl('/')
    : true;
};
