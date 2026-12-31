import { FreshSquadController } from './fresh-squad.controller.js';
import { Module } from '@nestjs/common';
import { AuthHttpModule } from '../auth/http/auth-http.module.js';
import { AuctionAccessService } from './auction-access.service.js';
import { AuctionsController } from './auctions.controller.js';
import { AuctionsGateway } from './auctions.gateway.js';
import { AuctionsService } from './auctions.service.js';

@Module({
  imports: [AuthHttpModule],
  controllers: [AuctionsController, FreshSquadController],
  providers: [AuctionsService, AuctionsGateway, AuctionAccessService],
})
export class AuctionsModule {}