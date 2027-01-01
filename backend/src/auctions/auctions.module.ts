import { ExistingLeagueRetentionDraftController } from './existing-league-retention-draft.controller.js';
import { OfficialRetentionDraftController } from './official-retention-draft.controller.js';
import { CustomRetentionDraftController } from './custom-retention-draft.controller.js';
import { FreshSquadController } from './fresh-squad.controller.js';
import { Module } from '@nestjs/common';
import { AuthHttpModule } from '../auth/http/auth-http.module.js';
import { AuctionAccessService } from './auction-access.service.js';
import { AuctionsController } from './auctions.controller.js';
import { AuctionsGateway } from './auctions.gateway.js';
import { AuctionsService } from './auctions.service.js';

@Module({
  imports: [AuthHttpModule],
  controllers: [
    AuctionsController,
    FreshSquadController,
    CustomRetentionDraftController,
    OfficialRetentionDraftController,
    ExistingLeagueRetentionDraftController,
  ],
  providers: [AuctionsService, AuctionsGateway, AuctionAccessService],
})
export class AuctionsModule {}