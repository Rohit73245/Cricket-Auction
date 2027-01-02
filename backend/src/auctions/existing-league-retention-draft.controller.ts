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
  Put,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  AuthenticatedSessionService,
} from '../auth/http/authenticated-session.service.js';
import { PrismaService } from '../prisma.service.js';
import {
  createAuthorizedExistingLeagueRetentionDraft,
  readAuthorizedExistingLeagueRetentionDraft,
  saveAuthorizedExistingLeagueRetentionConfiguration,
  createExistingLeagueRetentionInvitation,
  revokeExistingLeagueRetentionInvitation,
  acceptExistingLeagueRetentionInvitation,
  finalizeExistingLeagueRetentionTeamDecision,
  initializeStoredExistingLeagueRetentionDraft,
  readExistingLeagueRetentionReadiness,
  listExistingLeagueRetentionInvitations,
  readExistingLeagueRetentionTeamDecision,
  readAuthorizedInitializedExistingLeagueRetentionState,
} from './existing-league-retention-draft-state.js';

import {
  finalizeAuthorizedExistingLeagueCustomRetentionQueue,
} from './retention-queue-finalization.service.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function auctionId(value: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new BadRequestException('Invalid auction ID.');
  }

  return value.toLowerCase();
}

function exactBody(value: unknown, fields: readonly string[]): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('Invalid retention request.');
  }

  const body = value as Record<string, unknown>;

  if (
    Object.keys(body).length !== fields.length ||
    !fields.every(field => Object.hasOwn(body, field))
  ) {
    throw new BadRequestException('Unexpected retention request fields.');
  }

  return value;
}

function emptyBody(body: unknown): void {
  if (body !== undefined) exactBody(body, []);
}

@Controller('auctions')
export class ExistingLeagueRetentionDraftController {
  constructor(
    @Inject(PrismaService)
    private readonly prisma: PrismaService,
    @Inject(AuthenticatedSessionService)
    private readonly authentication: AuthenticatedSessionService,
  ) {}

  @Post('existing-league-custom-retention')
  @Header('Cache-Control', 'no-store')
  async createDraft(
    @Req() request: Request,
    @Body() body: unknown,
  ) {
    const actor =
      await this.authentication.requireActiveSession(request);

    return createAuthorizedExistingLeagueRetentionDraft(
      this.prisma,
      actor,
      exactBody(body, ['name', 'leagueId', 'season']),
    );
  }

  @Get(':id/existing-league-custom-retention/setup')
  @Header('Cache-Control', 'no-store')
  async readDraft(
    @Req() request: Request,
    @Param('id') id: string,
  ) {
    const actor =
      await this.authentication.requireActiveSession(request);

    return readAuthorizedExistingLeagueRetentionDraft(
      this.prisma,
      actor,
      auctionId(id),
    );
  }

  @Put(':id/existing-league-custom-retention/configuration')
  @Header('Cache-Control', 'no-store')
  async saveConfiguration(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const actor =
      await this.authentication.requireActiveSession(request);

    return saveAuthorizedExistingLeagueRetentionConfiguration(
      this.prisma,
      actor,
      auctionId(id),
      exactBody(body, ['expectedRevision', 'configuration']),
    );
  }


  @Post(':id/existing-league-custom-retention/invitations')
  @Header('Cache-Control', 'no-store')
  async createInvitation(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const actor = await this.authentication.requireActiveSession(request);

    return createExistingLeagueRetentionInvitation(
      this.prisma, actor, auctionId(id),
      exactBody(body, [
        'teamCode', 'recipientId', 'draftRevision', 'draftDigest',
      ]),
    );
  }

  @Get(':id/existing-league-custom-retention/invitations')
  @Header('Cache-Control', 'no-store')
  async listInvitations(
    @Req() request: Request,
    @Param('id') id: string,
  ) {
    const actor = await this.authentication.requireActiveSession(request);

    return listExistingLeagueRetentionInvitations(
      this.prisma, actor, auctionId(id),
    );
  }

  @Post(':id/existing-league-custom-retention/invitations/:invitationId/revoke')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async revokeInvitation(
    @Req() request: Request,
    @Param('id') id: string,
    @Param('invitationId') invitationId: string,
    @Body() body: unknown,
  ) {
    const actor = await this.authentication.requireActiveSession(request);

    emptyBody(body);

    return revokeExistingLeagueRetentionInvitation(
      this.prisma, actor, auctionId(id), auctionId(invitationId),
    );
  }

  @Post(':id/existing-league-custom-retention/invitations/:invitationId/accept')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async acceptInvitation(
    @Req() request: Request,
    @Param('id') id: string,
    @Param('invitationId') invitationId: string,
    @Body() body: unknown,
  ) {
    const actor = await this.authentication.requireActiveSession(request);

    emptyBody(body);

    return acceptExistingLeagueRetentionInvitation(
      this.prisma, actor, auctionId(id), auctionId(invitationId),
    );
  }

  @Get(':id/existing-league-custom-retention/retention-configuration')
  @Header('Cache-Control', 'no-store')
  async readReadiness(
    @Req() request: Request,
    @Param('id') id: string,
  ) {
    const actor = await this.authentication.requireActiveSession(request);

    return readExistingLeagueRetentionReadiness(
      this.prisma, actor, auctionId(id),
    );
  }

  @Get(':id/existing-league-custom-retention/retention-decisions/:teamCode')
  @Header('Cache-Control', 'no-store')
  async readDecision(
    @Req() request: Request,
    @Param('id') id: string,
    @Param('teamCode') teamCode: string,
  ) {
    const actor = await this.authentication.requireActiveSession(request);

    return readExistingLeagueRetentionTeamDecision(
      this.prisma, actor, auctionId(id), teamCode,
    );
  }

  @Post(':id/existing-league-custom-retention/retention-decisions')
  @Header('Cache-Control', 'no-store')
  async submitDecision(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const actor = await this.authentication.requireActiveSession(request);

    return finalizeExistingLeagueRetentionTeamDecision(
      this.prisma, actor, auctionId(id),
      exactBody(body, [
        'draftRevision', 'draftDigest', 'teamCode', 'selections',
      ]),
    );
  }

  @Post(':id/existing-league-custom-retention/finalize')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async finalizeDraft(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const actor = await this.authentication.requireActiveSession(request);

    emptyBody(body);

    const normalizedId = auctionId(id);

    await initializeStoredExistingLeagueRetentionDraft(
      this.prisma, actor, normalizedId,
    );

    return {
      auctionId: normalizedId,
      initialized: true as const,
    };
  }

  @Get(':id/existing-league-custom-retention/initialized')
  @Header('Cache-Control', 'no-store')
  async readInitialized(
    @Req() request: Request,
    @Param('id') id: string,
  ) {
    const actor = await this.authentication.requireActiveSession(request);

    return readAuthorizedInitializedExistingLeagueRetentionState(
      this.prisma, actor, auctionId(id),
    );
  }

  @Post(':id/existing-league-custom-retention/finalize-queue')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async finalizeQueue(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const actor = await this.authentication.requireActiveSession(request);

    emptyBody(body);

    return finalizeAuthorizedExistingLeagueCustomRetentionQueue(
      this.prisma, actor, auctionId(id),
    );
  }

}
