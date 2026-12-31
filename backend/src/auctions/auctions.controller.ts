
import {
  Body,
  ForbiddenException,
  UnauthorizedException,
  Req,
  Header,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';

import type { Request } from 'express';
import type { AuthenticatedSession } from '../auth/http/authenticated-session.service.js';
import {
  lockAndValidateAuctionActor,
  type LockedAuctionActor,
} from './auction-locked-session.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../prisma.service.js';
import { AuctionAccessService } from './auction-access.service.js';

import type { AuctionPermission } from './auction-authorization.policy.js';
import { AuctionsService } from './auctions.service.js';
import { CreateAuctionDto } from './dto/create-auction.dto.js';

@Controller('auctions')
export class AuctionsController {
  constructor(
    private readonly auctionsService: AuctionsService,
    private readonly prisma: PrismaService,
    private readonly access: AuctionAccessService,
  ) {}

  private async authorizedRead<T>(
    request: Request,
    requestedId: string,
    operation: (
      tx: Prisma.TransactionClient,
      id: string,
    ) => Promise<T>,
  ): Promise<T> {
    const authenticated =
      await this.access.authenticateOptional(request);

    const id = this.access.normalizeAuctionId(requestedId);

    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

      await this.access.authorizeLegacyWatch(
        tx,
        authenticated,
        id,
      );

      return operation(tx, id);
    }, {
      isolationLevel: 'Serializable',
      maxWait: 5000,
      timeout: 10000,
    });
  }

  private async authorizedMutation<T>(
    request: Request,
    requestedId: string,
    permission: Exclude<AuctionPermission, 'WATCH'>,
    operation: (
      tx: Prisma.TransactionClient,
      id: string,
      events: Array<() => void>,
    ) => Promise<T>,
    teamId?: string,
  ): Promise<T> {
    const authenticated =
      await this.access.authenticateRequired(request);

    const id = this.access.normalizeAuctionId(requestedId);
    const events: Array<() => void> = [];

    const result = await this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

      const actor = await this.access.authorizeLegacyMutation(
        tx, authenticated, id, permission, teamId,
      );

      this.assertActorCurrent(authenticated, actor);

      const value = await operation(tx, id, events);

      this.assertActorCurrent(authenticated, actor);

      return value;
    }, {
      isolationLevel: 'Serializable',
      maxWait: 5000,
      timeout: 10000,
    });

    for (const emit of events) {
      try {
        emit();
      } catch {
        // A committed mutation must not be reported as rolled back.
      }
    }

    return result;
  }

  private assertActorCurrent(
    authenticated: AuthenticatedSession,
    actor: LockedAuctionActor,
  ): void {
    if (
      !Number.isSafeInteger(authenticated.identity.expiresAt) ||
      authenticated.identity.expiresAt <= Math.floor(Date.now() / 1000) ||
      !Number.isSafeInteger(actor.sessionExpiresAt) ||
      actor.sessionExpiresAt <= Date.now()
    ) {
      throw new UnauthorizedException(
        'Invalid authentication credentials.',
      );
    }
  }

  // Create a new auction draft.
  @Post()
  @Header('Cache-Control', 'no-store')
  async create(
    @Body() dto: CreateAuctionDto,
    @Req() request: Request,
  ) {
    const authenticated =
      await this.access.authenticateRequired(request);

    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

      const actor = await lockAndValidateAuctionActor(
        tx,
        authenticated,
      );

      if (!actor.emailVerified) {
        throw new ForbiddenException(
          'Verified email required to create an auction.',
        );
      }

      this.assertActorCurrent(authenticated, actor);

      const auction = await this.auctionsService.create(
        dto,
        tx,
        actor.userId,
      );

      if (auction.hostUserId !== actor.userId) {
        throw new ForbiddenException(
          'Auction ownership could not be established.',
        );
      }

      this.assertActorCurrent(authenticated, actor);

      return auction;
    }, {
      isolationLevel: 'Serializable',
      maxWait: 5000,
      timeout: 10000,
    });
  }

  // Get all auctions.
  @Get()
  @Header('Cache-Control', 'no-store')
  async findAll(@Req() request: Request) {
    const authenticated =
      await this.access.authenticateOptional(request);

    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

      const actor = authenticated === null
        ? null
        : await lockAndValidateAuctionActor(
            tx,
            authenticated,
          );

      const auctions =
        await this.auctionsService.findAuthorizedAuctions(
          tx,
          actor?.userId ?? null,
        );

      if (authenticated !== null && actor !== null) {
        this.assertActorCurrent(authenticated, actor);
      }

      return auctions;
    }, {
      isolationLevel: 'Serializable',
      maxWait: 5000,
      timeout: 10000,
    });
  }

  // Get one auction with its rules.
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  findOne(
    @Param('id') id: string,
    @Req() request: Request,
  ) {
    return this.authorizedRead(
      request,
      id,
      (tx, authorizedId) =>
        this.auctionsService.findOne(authorizedId, tx),
    );
  }

  // Save participating teams.
  @Patch(':id/league-selection')
  @Header('Cache-Control', 'no-store')
  updateLeagueSelection(
    @Param('id') id: string,
    @Body()
    body: {
      leagueId: string;
      season: string;
      selectedTeams: string[];
    },
    @Req() request: Request,
  ) {
    return this.authorizedMutation(request, id, 'CONFIGURE',
      (tx, authorizedId, events) => this.auctionsService.updateLeagueSelection(authorizedId, body, tx, events));
  }

  // Attach verified league rules.
  @Post(':id/attach-league-rules')
  @Header('Cache-Control', 'no-store')
  attachLeagueRules(@Param('id') id: string, @Req() request: Request,
  ) {
    return this.authorizedMutation(request, id, 'CONFIGURE',
      (tx, authorizedId, events) => this.auctionsService.attachLeagueRules(authorizedId, tx, events));
  }

  // Start the auction.
  @Post(':id/start')
  @Header('Cache-Control', 'no-store')
  startAuction(@Param('id') id: string, @Req() request: Request,
  ) {
    return this.authorizedMutation(request, id, 'START',
      (tx, authorizedId, events) => this.auctionsService.startAuction(authorizedId, tx, events));
  }

  // Start bidding on the next queued player.
  @Post(':id/start-bidding')
  @Header('Cache-Control', 'no-store')
  startBidding(@Param('id') id: string, @Req() request: Request,
  ) {
    return this.authorizedMutation(request, id, 'CONTROL',
      (tx, authorizedId, events) => this.auctionsService.startBidding(authorizedId, tx, events));
  }

  @Post(':id/restart-bidding')
  @Header('Cache-Control', 'no-store')
restartBiddingTimer(@Param('id') id: string, @Req() request: Request,
  ) {
    return this.authorizedMutation(request, id, 'CONTROL',
      (tx, authorizedId, events) => this.auctionsService.restartBiddingTimer(authorizedId, tx, events));
}

  // Place a bid on the LIVE player.
  @Post(':id/bids')
  @Header('Cache-Control', 'no-store')
  placeBid(
    @Param('id') id: string,
    @Body()
    body: {
      teamId: string;
      amount: number;
    },
    @Req() request: Request,
  ) {
    return this.authorizedMutation(request, id, 'BID',
      (tx, authorizedId, events) => this.auctionsService.placeBid(authorizedId, { ...body, teamId: body.teamId.toLowerCase() }, tx, events), body?.teamId);
  }

  // Sell the current LIVE player to the highest bidder.
@Post(':id/sell')
  @Header('Cache-Control', 'no-store')
sellPlayer(@Param('id') id: string, @Req() request: Request,
  ) {
    return this.authorizedMutation(request, id, 'CONTROL',
      (tx, authorizedId, events) => this.auctionsService.sellPlayer(authorizedId, tx, events));
}
// Mark the current LIVE player as UNSOLD.
@Post(':id/unsold')
  @Header('Cache-Control', 'no-store')
markPlayerUnsold(@Param('id') id: string, @Req() request: Request,
  ) {
    return this.authorizedMutation(request, id, 'CONTROL',
      (tx, authorizedId, events) => this.auctionsService.markPlayerUnsold(authorizedId, tx, events));
}

  // Initialize participating teams and their purses.
  @Post(':id/initialize-teams')
  @Header('Cache-Control', 'no-store')
  initializeTeams(@Param('id') id: string, @Req() request: Request,
  ) {
    return this.authorizedMutation(request, id, 'INITIALIZE',
      (tx, authorizedId, events) => this.auctionsService.initializeTeams(authorizedId, tx, events));
  }

  // Get participating teams and their purse details.
  @Get(':id/teams')
  @Header('Cache-Control', 'no-store')
  getAuctionTeams(
    @Param('id') id: string,
    @Req() request: Request,
  ) {
    return this.authorizedRead(
      request,
      id,
      (tx, authorizedId) =>
        this.auctionsService.getAuctionTeams(authorizedId, tx),
    );
  }

  // Add a player to the auction queue.
  @Post(':id/players')
  @Header('Cache-Control', 'no-store')
  addPlayerToAuction(
    @Param('id') id: string,
    @Body() body: { playerId: string },
    @Req() request: Request,
  ) {
    return this.authorizedMutation(request, id, 'CONFIGURE',
      (tx, authorizedId, events) => this.auctionsService.addPlayerToAuction(authorizedId, body.playerId, tx, events));
  }

  // Get auction players in queue order.
  @Put(':id/player-pool')
  @Header('Cache-Control', 'no-store')
  savePlayerPool(
    @Param('id') id: string,
    @Body() body: { playerIds: string[] },
    @Req() request: Request,
  ) {
    return this.authorizedMutation(request, id, 'CONFIGURE',
      (tx, authorizedId, events) => this.auctionsService.savePlayerPool(authorizedId, body?.playerIds, tx, events));
  }

  @Get(':id/eligible-players')
  @Header('Cache-Control', 'no-store')
  getEligiblePlayers(
    @Param('id') id: string,
    @Req() request: Request,
  ) {
    return this.authorizedRead(
      request,
      id,
      (tx, authorizedId) =>
        this.auctionsService.getEligiblePlayers(authorizedId, tx),
    );
  }

  @Get(':id/players')
  @Header('Cache-Control', 'no-store')
  getAuctionPlayers(
    @Param('id') id: string,
    @Req() request: Request,
  ) {
    return this.authorizedRead(
      request,
      id,
      (tx, authorizedId) =>
        this.auctionsService.getAuctionPlayers(authorizedId, tx),
    );
  }
}
