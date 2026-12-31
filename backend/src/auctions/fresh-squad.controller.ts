import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  AuthenticatedSessionService,
} from '../auth/http/authenticated-session.service.js';

import { PrismaService } from '../prisma.service.js';

import {
  createAuthorizedFreshSquadDraft,
} from './fresh-squad-secure-draft.js';

import {
  saveAuthorizedFreshSquadConfiguration,
} from './fresh-squad-configuration-prisma.js';

import {
  initializePersistentFreshSquadDraft,
} from './fresh-squad-persistent-initialization.js';

import {
  finalizeAuthorizedFreshSquadQueue,
} from './fresh-squad-finalization-prisma.js';

import {
  readAuthorizedFreshSquadSetup,
} from './fresh-squad-setup-read.js';

import {
  listAuthorizedFreshSquadDrafts,
} from './fresh-squad-draft-list.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseAuctionId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length !== 36 ||
    !UUID.test(value)
  ) {
    throw new BadRequestException('Invalid auction ID.');
  }

  return value.toLowerCase();
}

function parseDraftInput(input: unknown): {
  name: string;
  leagueId: string;
  season: string;
} {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input)
  ) {
    throw new BadRequestException('Invalid auction draft.');
  }

  const row = input as Record<string, unknown>;
  const keys = Object.keys(row).sort();

  if (
    keys.length !== 3 ||
    keys[0] !== 'leagueId' ||
    keys[1] !== 'name' ||
    keys[2] !== 'season' ||
    typeof row.name !== 'string' ||
    typeof row.leagueId !== 'string' ||
    typeof row.season !== 'string'
  ) {
    throw new BadRequestException('Invalid auction draft.');
  }

  return {
    name: row.name,
    leagueId: row.leagueId,
    season: row.season,
  };
}

function requireEmptyBody(body: unknown): void {
  if (body === undefined) {
    return;
  }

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
 * Fresh Squad HTTP boundary.
 *
 * Authentication evidence originates exclusively from
 * the existing active-session authentication service.
 *
 * Authorization and persistence remain within the
 * verified transactional application services.
 *
 * Do not register until legacy route isolation and
 * private auction access protections are verified.
 */
@Controller('auctions')
export class FreshSquadController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authentication: AuthenticatedSessionService,
  ) {}

  @Get('fresh-squad/drafts')
  @Header('Cache-Control', 'no-store')
  async listDrafts(@Req() request: Request) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    return listAuthorizedFreshSquadDrafts(
      this.prisma,
      authenticated,
    );
  }

  @Get(':id/fresh-squad/setup')
  @Header('Cache-Control', 'no-store')
  async readSetup(
    @Req() request: Request,
    @Param('id') id: string,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    return readAuthorizedFreshSquadSetup(
      this.prisma,
      authenticated,
      parseAuctionId(id),
    );
  }

  @Post('fresh-squad')
  @Header('Cache-Control', 'no-store')
  async createDraft(
    @Req() request: Request,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    return createAuthorizedFreshSquadDraft(
      this.prisma,
      authenticated,
      parseDraftInput(body),
    );
  }

  @Put(':id/configuration')
  @Header('Cache-Control', 'no-store')
  async saveConfiguration(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    return saveAuthorizedFreshSquadConfiguration(
      this.prisma,
      authenticated,
      parseAuctionId(id),
      body,
    );
  }

  @Post(':id/initialize')
  @Header('Cache-Control', 'no-store')
  async initializeDraft(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    requireEmptyBody(body);

    return initializePersistentFreshSquadDraft(
      this.prisma,
      authenticated,
      parseAuctionId(id),
    );
  }

  @Post(':id/finalize-queue')
  @Header('Cache-Control', 'no-store')
  async finalizeQueue(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    requireEmptyBody(body);

    return finalizeAuthorizedFreshSquadQueue(
      this.prisma,
      authenticated,
      parseAuctionId(id),
    );
  }
}
