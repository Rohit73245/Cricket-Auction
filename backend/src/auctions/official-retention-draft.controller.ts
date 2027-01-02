import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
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
  createAuthorizedOfficialRetentionDraft,
  readAuthorizedInitializedOfficialRetentionState,
  readAuthorizedOfficialRetentionDraft,
  saveAuthorizedOfficialRetentionConfiguration,
} from './official-retention-draft-api.service.js';

import {
  initializePersistentOfficialRetentionDraft,
} from './official-retention-persistent-initialization.js';

import {
  finalizeAuthorizedOfficialRetentionQueue,
} from './retention-queue-finalization.service.js';

function idValue(id: unknown): string {
  if (
    typeof id !== 'string' ||
    id.length !== 36 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  ) {
    throw new BadRequestException('Invalid auction ID.');
  }

  return id.toLowerCase();
}

function exactFields(body: unknown, keys: string[]): void {
  if (
    !body || typeof body !== 'object' || Array.isArray(body) ||
    Object.keys(body).sort().join(',') !== keys.sort().join(',')
  ) {
    throw new BadRequestException('Unexpected request fields.');
  }
}

@Controller('auctions/official-retention')
export class OfficialRetentionDraftController {
  constructor(
    @Inject(PrismaService)
    private readonly prisma: PrismaService,

    @Inject(AuthenticatedSessionService)
    private readonly authentication: AuthenticatedSessionService,
  ) {}

  @Post('drafts')
  @Header('Cache-Control', 'no-store')
  async createDraft(@Req() request: Request, @Body() body: unknown) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    exactFields(body, ['name', 'leagueId', 'season']);

    return createAuthorizedOfficialRetentionDraft(
      this.prisma, authenticated, body,
    );
  }

  @Get('drafts/:id')
  @Header('Cache-Control', 'no-store')
  async readDraft(@Req() request: Request, @Param('id') id: string) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    return readAuthorizedOfficialRetentionDraft(
      this.prisma, authenticated, idValue(id),
    );
  }

  @Get('drafts/:id/initialized')
  @Header('Cache-Control', 'no-store')
  async readInitialized(@Req() request: Request, @Param('id') id: string) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    return readAuthorizedInitializedOfficialRetentionState(
      this.prisma, authenticated, idValue(id),
    );
  }

  @Put('drafts/:id/configuration')
  @Header('Cache-Control', 'no-store')
  async saveConfiguration(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    exactFields(body, [
      'selectedTeamCodes', 'excludedPlayerIds', 'queueMode',
    ]);

    return saveAuthorizedOfficialRetentionConfiguration(
      this.prisma, authenticated, idValue(id), body,
    );
  }

  @Post('drafts/:id/initialize')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async initialize(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    if (body !== undefined) exactFields(body, []);

    const auctionId = idValue(id);

    try {
      await initializePersistentOfficialRetentionDraft(
        this.prisma, authenticated, auctionId,
      );
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.startsWith(
          'Official Retention initialization rejected:'
        )
      ) {
        throw new ConflictException(
          'Official Retention initialization unavailable.'
        );
      }

      throw error;
    }

    return { auctionId, initialized: true };
  }

  @Post('drafts/:id/finalize-queue')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async finalizeQueue(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    if (body !== undefined) exactFields(body, []);

    return finalizeAuthorizedOfficialRetentionQueue(
      this.prisma,
      authenticated,
      idValue(id),
    );
  }
}
