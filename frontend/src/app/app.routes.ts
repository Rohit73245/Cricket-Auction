import { auctionSetupGuard } from './guards/auction-setup.guard';
import { Routes } from '@angular/router';
import { Home } from './pages/home/home';
import { AuctionDetails } from './pages/auction-details/auction-details';
import { LeagueSelection } from './pages/league-selection/league-selection';
import { TeamSetup } from './pages/team-setup/team-setup';
import { PlayerStats } from './pages/player-stats/player-stats';

import { PlayerPool } from './pages/player-pool/player-pool';

import { AuctionReview } from './pages/auction-review/auction-review';

export const routes: Routes = [
  { path: '', component: Home },
  { path: 'auctions/:id/league', component: LeagueSelection, canActivate: [auctionSetupGuard] },
  { path: 'auctions/:id/team-setup', component: TeamSetup, canActivate: [auctionSetupGuard] },
  { path: 'auctions/:id/player-pool', component: PlayerPool, canActivate: [auctionSetupGuard] },
  { path: 'auctions/:id/review', component: AuctionReview, canActivate: [auctionSetupGuard] },
  { path: 'auctions/:id', component: AuctionDetails },
  { path: 'player-stats', component: PlayerStats },
  { path: '**', redirectTo: '' },
];