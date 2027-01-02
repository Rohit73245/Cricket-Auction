import { Routes } from '@angular/router';
import { authEntryGuard } from './auth/navigation/auth-entry.guard';
import { Home } from './pages/home/home';
import { auctionSetupGuard } from './guards/auction-setup.guard';

export const routes: Routes = [
  {
    path: 'login',
    canActivate: [authEntryGuard],
    loadComponent: () =>
      import('./pages/login/login').then(m => m.Login)
  },
  {
    path: 'auth/verify-email',
    loadComponent: () =>
      import('./pages/email-verification/email-verification')
        .then(m => m.EmailVerification)
  },
  {
    path: 'auth/resend-verification',
    loadComponent: () =>
      import('./pages/email-verification/resend-verification-page')
        .then(m => m.ResendVerificationPage)
  },
  {
    path: 'auth/forgot-password',
    loadComponent: () =>
      import('./pages/forgot-password/forgot-password')
        .then(m => m.ForgotPassword)
  },
  {
    path: 'auth/reset-password',
    loadComponent: () =>
      import('./pages/reset-password/reset-password')
        .then(m => m.ResetPassword)
  },
  {
    path: 'register',
    canActivate: [authEntryGuard],
    loadComponent: () =>
      import('./pages/register/register').then(m => m.Register)
  },
  {
    path: '',
    component: Home
  },
  {
    path: 'auctions/:id/fresh-squad',
    loadComponent: () =>
      import('./pages/fresh-squad-setup/fresh-squad-setup')
        .then(m => m.FreshSquadSetup),
  },
  {
    path: 'auctions/:id/official-retention',
    loadComponent: () =>
      import('./pages/official-retention-setup/official-retention-setup')
        .then(m => m.OfficialRetentionSetup),
  },
  {
    path: 'auctions/:id/existing-league-custom-retention',
    loadComponent: () =>
      import('./pages/existing-league-retention-setup/existing-league-retention-setup')
        .then(m => m.ExistingLeagueRetentionSetup),
  },
  {
    path: 'auctions/custom-retention/new',
    loadComponent: () =>
      import('./pages/custom-retention-create/custom-retention-create')
        .then(m => m.CustomRetentionCreate),
  },
  {
    path: 'auctions/:id/custom-retention',
    loadComponent: () =>
      import('./pages/custom-retention-setup/custom-retention-setup')
        .then(m => m.CustomRetentionSetup),
  },
  {
    path: 'auctions/:id/league',
    loadComponent: () => import('./pages/league-selection/league-selection').then(m => m.LeagueSelection),
    canActivate: [auctionSetupGuard]
  },
  {
    path: 'auctions/:id/team-setup',
    loadComponent: () => import('./pages/team-setup/team-setup').then(m => m.TeamSetup),
    canActivate: [auctionSetupGuard]
  },
  {
    path: 'auctions/:id/player-pool',
    loadComponent: () => import('./pages/player-pool/player-pool').then(m => m.PlayerPool),
    canActivate: [auctionSetupGuard]
  },
  {
    path: 'auctions/:id/review',
    loadComponent: () => import('./pages/auction-review/auction-review').then(m => m.AuctionReview),
    canActivate: [auctionSetupGuard]
  },
  {
    path: 'auctions/:id',
    loadComponent: () => import('./pages/auction-details/auction-details').then(m => m.AuctionDetails)
  },
  {
    path: 'player-stats',
    loadComponent: () => import('./pages/player-stats/player-stats').then(m => m.PlayerStats)
  },
  {
    path: '**',
    redirectTo: ''
  }
];
