import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  AuthenticatedSessionService,
} from '../auth/http/authenticated-session.service.js';

import { PrismaService } from '../prisma.service.js';

import { AuctionsGateway } from './auctions.gateway.js';

import {
  controlAuthorizedRtmPause,
  executeAuthorizedRtmHttpCommand,
  parseRtmHttpCommand,
  readAuthorizedRtmState,
} from './custom-retention-rtm-api.service.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function auctionId(value: unknown): string {
  if (typeof value !== 'string' || value.length !== 36 || !UUID.test(value)) {
    throw new BadRequestException('Invalid auction ID.');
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
    throw new BadRequestException('This operation does not accept request fields.');
  }
}

/**
 * Authenticated RTM live lifecycle endpoints for both Custom Retention modes.
 *
 * `EXPIRE` is intentionally rejected on HTTP and processed exclusively by
 * `CustomRetentionRtmSchedulerService`. Realtime notifications fire only
 * after PostgreSQL transaction commit.
 */
@Controller('auctions')
export class CustomRetentionRtmController {
  constructor(
    @Inject(PrismaService)
    private readonly prisma: PrismaService,
    @Inject(AuthenticatedSessionService)
    private readonly authentication: AuthenticatedSessionService,
    @Inject(AuctionsGateway)
    private readonly gateway: AuctionsGateway,
  ) {}

  @Get(':id/rtm/state')
  @Header('Cache-Control', 'no-store')
  async readState(@Req() request: Request, @Param('id') id: string) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    return readAuthorizedRtmState(
      this.prisma,
      authenticated,
      auctionId(id),
    );
  }

  @Post(':id/rtm/decisions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async submitDecision(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    const parsed = parseRtmHttpCommand(body);

    return executeAuthorizedRtmHttpCommand(
      this.prisma,
      authenticated,
      auctionId(id),
      parsed,
      event => this.gateway.emitRtmEvent(event.auctionId, event),
    );
  }

  @Post(':id/rtm/pause')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async pauseRtm(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    requireEmptyBody(body);

    const result = await controlAuthorizedRtmPause(
      this.prisma,
      authenticated,
      auctionId(id),
      'PAUSE',
    );

    this.gateway.emitRtmEvent(result.auctionId, {
      kind: 'RTM_PAUSED',
      ...result,
    });

    return result;
  }

  @Post(':id/rtm/resume')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async resumeRtm(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    requireEmptyBody(body);

    const result = await controlAuthorizedRtmPause(
      this.prisma,
      authenticated,
      auctionId(id),
      'RESUME',
    );

    this.gateway.emitRtmEvent(result.auctionId, {
      kind: 'RTM_RESUMED',
      ...result,
    });

    return result;
  }
}
