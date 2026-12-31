import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Req,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  AuthenticatedSessionService,
} from '../auth/http/authenticated-session.service.js';

import { AuctionsService } from './auctions.service.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length !== 36 ||
    !UUID.test(value)
  ) {
    throw new BadRequestException('Invalid identifier.');
  }

  return value.toLowerCase();
}

function requireEmptyBody(body: unknown): void {
  if (body === undefined) return;

  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).length !== 0
  ) {
    throw new BadRequestException(
      'This operation does not accept request fields.',
    );
  }
}

/**
 * Dedicated Fresh Squad live HTTP boundary.
 * Not registered until live lifecycle verification is complete.
 */
@Controller('auctions/:id/fresh-squad/live')
export class FreshSquadLiveController {
  constructor(
    private readonly auctions: AuctionsService,
    private readonly authentication: AuthenticatedSessionService,
  ) {}

  @Post('bid')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async bid(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body)
    ) {
      throw new BadRequestException('Invalid bid request.');
    }

    const fields = body as Record<string, unknown>;
    const keys = Object.keys(fields).sort();

    if (
      keys.length !== 3 ||
      keys.join(',') !== 'amount,auctionPlayerId,teamId' ||
      typeof fields.amount !== 'number' ||
      !Number.isFinite(fields.amount) ||
      fields.amount <= 0
    ) {
      throw new BadRequestException('Invalid bid request.');
    }

    return this.auctions.placeAuthorizedFreshSquadBid(
      authenticated,
      {
        auctionId: parseId(id),
        auctionPlayerId: parseId(fields.auctionPlayerId),
        teamId: parseId(fields.teamId),
        amount: fields.amount,
      },
    );
  }

  @Post('activate')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async activate(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    requireEmptyBody(body);

    return this.auctions.activateAuthorizedFreshSquadAuction(
      authenticated,
      parseId(id),
    );
  }

  @Post('pause')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async pause(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    requireEmptyBody(body);

    return this.auctions.controlAuthorizedFreshSquadPause(
      authenticated,
      parseId(id), 'PAUSE',
    );
  }

  @Post('resume')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async resume(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    requireEmptyBody(body);

    return this.auctions.controlAuthorizedFreshSquadPause(
      authenticated,
      parseId(id), 'RESUME',
    );
  }

  @Post('teams/:teamId/declare-complete')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async declare(
    @Req() request: Request,
    @Param('id') id: string,
    @Param('teamId') teamId: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    requireEmptyBody(body);

    return this.auctions.declareAuthorizedFreshSquadComplete(
      authenticated,
      parseId(id), parseId(teamId),
    );
  }

  @Get('snapshot')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async snapshot(
    @Req() request: Request,
    @Param('id') id: string,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    return this.auctions.readAuthorizedFreshSquadSnapshot(
      authenticated,
      parseId(id),
    );
  }

  @Post('close')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async close(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    requireEmptyBody(body);

    return this.auctions.closeAuthorizedFreshSquadAuction(
      authenticated,
      parseId(id),
    );
  }
}
