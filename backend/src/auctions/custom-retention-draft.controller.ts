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
  parseCreateCustomRetentionDraftRequest,
  parseSaveCustomRetentionDraftRequest,
} from './custom-retention-http-input.js';

import {
  createAuthorizedCustomRetentionDraft,
  saveAuthorizedCustomRetentionDraft,
  loadAuthorizedCustomRetentionDraft,
  createCustomRetentionOwnerInvitation,
  revokeCustomRetentionOwnerInvitation,
  acceptCustomRetentionOwnerInvitation,
  saveAuthorizedCustomRetentionDecisionConfig,
  finalizeAuthorizedCustomRetentionTeamDecision,
  readAuthorizedCustomRetentionDecisionConfig,
  readAuthorizedCustomRetentionTeamDecision,
  readAuthorizedInitializedCustomRetentionState,
  initializePersistentFullyCustomisedRetentionDraft,
  storedCustomRetentionSelectionSource,
} from './fully-customised-retention-persistence.js';

import {
  finalizeAuthorizedCustomRetentionQueue,
} from './retention-queue-finalization.service.js';

import type {
  CustomRetentionConfiguration,
  CustomRetentionOwnerInvitationInput,
} from './fully-customised-retention-persistence.js';

import {
  prepareFullyCustomisedRetentionDraft,
} from './fully-customised-retention-draft.js';

import {
  importPreviousSquadExcel,
} from './custom-retention-previous-squad-excel.js';

import {
  importPreviousSquadCsv,
} from './custom-retention-previous-squad-import.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const VALIDATION_AUCTION_ID =
  '00000000-0000-4000-8000-000000000001';

function auctionId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length !== 36 ||
    !UUID.test(value)
  ) {
    throw new BadRequestException('Invalid auction ID.');
  }

  return value.toLowerCase();
}


function invitationUuid(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length !== 36 ||
    !UUID.test(value)
  ) {
    throw new BadRequestException('Invalid invitation or user ID.');
  }

  return value.toLowerCase();
}

function invitationInput(
  body: unknown,
): CustomRetentionOwnerInvitationInput {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body)
  ) {
    throw new BadRequestException('Invalid invitation request.');
  }

  const input = body as Record<string, unknown>;

  const expected = [
    'draftDigest',
    'draftRevision',
    'recipientId',
    'teamCode',
  ];

  const keys = Object.keys(input).sort();

  if (
    keys.length !== expected.length ||
    keys.some((key, i) => key !== expected[i]) ||
    typeof input.teamCode !== 'string' ||
    input.teamCode.length === 0 ||
    input.teamCode.length > 2048 ||
    input.teamCode !== input.teamCode.trim() ||
    input.teamCode.includes('\0') ||
    typeof input.draftRevision !== 'number' ||
    !Number.isSafeInteger(input.draftRevision) ||
    input.draftRevision < 1 ||
    input.draftRevision > 2147483647 ||
    typeof input.draftDigest !== 'string' ||
    input.draftDigest.length !== 64 ||
    !/^[0-9a-f]{64}$/.test(input.draftDigest)
  ) {
    throw new BadRequestException('Invalid invitation request.');
  }

  return {
    teamCode: input.teamCode,
    recipientId: invitationUuid(input.recipientId),
    draftRevision: input.draftRevision,
    draftDigest: input.draftDigest,
  };
}

function requireEmptyInvitationBody(body: unknown): void {
  if (body === undefined) return;

  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).length !== 0
  ) {
    throw new BadRequestException(
      'This invitation operation does not accept request fields.',
    );
  }
}


function decisionHttpObject(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('Invalid retention decision request.');
  }

  const row = value as Record<string, unknown>;

  if (
    Object.keys(row).length !== keys.length ||
    !keys.every(key => Object.hasOwn(row, key))
  ) {
    throw new BadRequestException('Unexpected retention decision fields.');
  }

  return row;
}

function hostDecisionBody(value: unknown): unknown {
  const row = decisionHttpObject(value, [
    'draftRevision', 'draftDigest', 'settings',
  ]);

  const settings = row.settings;
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new BadRequestException('Invalid retention decision request.');
  }

  const extendedKeys = [
    'maximumSquadSize',
    'maximumRetentionSlots',
    'minimumRetentionPrice',
    'rtmEnabled',
    'queueMode',
    'removedTeamCodes',
    'minimumSquadSize',
    'bidIncrements',
  ] as const;

  // New retention-configuration saves MUST include authoritative live rules
  // (`minimumSquadSize` and `bidIncrements`).
  decisionHttpObject(settings, extendedKeys);

  return row;
}

function ownerDecisionBody(value: unknown): unknown {
  const row = decisionHttpObject(value, [
    'draftRevision', 'draftDigest', 'teamCode', 'selections',
  ]);

  if (!Array.isArray(row.selections)) {
    throw new BadRequestException('Invalid retention selections.');
  }

  for (const item of row.selections) {
    decisionHttpObject(item, ['playerKey', 'retentionPrice']);
  }

  return row;
}

function validateConfiguration(
  configuration: CustomRetentionConfiguration,
  id: string,
): void {
  try {
    prepareFullyCustomisedRetentionDraft({
      ...configuration,
      auctionId: id,
    });
  } catch {
    throw new BadRequestException(
      'Invalid custom retention configuration.',
    );
  }
}

/**
 * Bearer-authenticated draft transport.
 * Authorization, transaction locking and persistence remain
 * exclusively within the existing application services.
 *
 * Invitation operations use the verified ownership lifecycle.
 * Retention finalization uses only the authoritative stored source.
 * No activation route.
 */
@Controller('auctions/custom-retention')
export class CustomRetentionDraftController {
  constructor(
    @Inject(PrismaService)
    private readonly prisma: PrismaService,

    @Inject(AuthenticatedSessionService)
    private readonly authentication: AuthenticatedSessionService,
  ) {}

  @Post('drafts')
  @Header('Cache-Control', 'no-store')
  async createDraft(
    @Req() request: Request,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    const input = parseCreateCustomRetentionDraftRequest(body);

    validateConfiguration(
      input.configuration,
      VALIDATION_AUCTION_ID,
    );

    return createAuthorizedCustomRetentionDraft(
      this.prisma,
      authenticated,
      input.name,
      input.visibility,
      input.configuration,
    );
  }

  @Post('import-previous-squad')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async importPreviousSquadFile(
    @Req() request: Request,
    @Body() body: unknown,
  ) {
    await this.authentication.requireActiveSession(request);

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Invalid previous-squad import request.');
    }

    const row = body as Record<string, unknown>;
    if (
      Object.keys(row).length !== 2 ||
      !Object.hasOwn(row, 'fileName') ||
      !Object.hasOwn(row, 'contentBase64') ||
      typeof row.fileName !== 'string' ||
      typeof row.contentBase64 !== 'string'
    ) {
      throw new BadRequestException('Expected fileName and contentBase64.');
    }

    const lowerName = row.fileName.trim().toLowerCase();
    const isXlsx = lowerName.endsWith('.xlsx');
    const isCsv = lowerName.endsWith('.csv');
    if (!isXlsx && !isCsv) {
      throw new BadRequestException('Only .xlsx and .csv files are supported.');
    }

    const maxBytes = 5 * 1024 * 1024;
    if (row.contentBase64.length === 0 || row.contentBase64.length > Math.ceil((maxBytes * 4) / 3) + 8) {
      throw new BadRequestException('Import file exceeds 5 MiB limit.');
    }

    const buffer = Buffer.from(row.contentBase64, 'base64');
    if (buffer.length === 0 || buffer.length > maxBytes) {
      throw new BadRequestException('Invalid import file payload.');
    }

    try {
      const players = isXlsx
        ? await importPreviousSquadExcel(buffer)
        : importPreviousSquadCsv(buffer.toString('utf8'));
      return {
        fileName: row.fileName.trim(),
        format: isXlsx ? 'XLSX' : 'CSV',
        count: players.length,
        players,
      };
    } catch {
      throw new BadRequestException('Unable to parse previous-squad file. Verify format and columns.');
    }
  }

  @Get('drafts/:id')
  @Header('Cache-Control', 'no-store')
  async readDraft(
    @Req() request: Request,
    @Param('id') id: string,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    return loadAuthorizedCustomRetentionDraft(
      this.prisma,
      authenticated,
      auctionId(id),
    );
  }

  @Put('drafts/:id')
  @Header('Cache-Control', 'no-store')
  async saveDraft(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    const normalizedId = auctionId(id);
    const input = parseSaveCustomRetentionDraftRequest(body);

    validateConfiguration(
      input.configuration,
      normalizedId,
    );

    return saveAuthorizedCustomRetentionDraft(
      this.prisma,
      authenticated,
      normalizedId,
      input.expectedRevision,
      input.configuration,
    );
  }


  @Post('drafts/:id/invitations')
  @Header('Cache-Control', 'no-store')
  async createInvitation(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    return createCustomRetentionOwnerInvitation(
      this.prisma,
      authenticated,
      auctionId(id),
      invitationInput(body),
    );
  }

  @Post('drafts/:id/invitations/:invitationId/revoke')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async revokeInvitation(
    @Req() request: Request,
    @Param('id') id: string,
    @Param('invitationId') invitationId: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    requireEmptyInvitationBody(body);

    return revokeCustomRetentionOwnerInvitation(
      this.prisma,
      authenticated,
      auctionId(id),
      invitationUuid(invitationId),
    );
  }

  @Post('drafts/:id/invitations/:invitationId/accept')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async acceptInvitation(
    @Req() request: Request,
    @Param('id') id: string,
    @Param('invitationId') invitationId: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    requireEmptyInvitationBody(body);

    return acceptCustomRetentionOwnerInvitation(
      this.prisma,
      authenticated,
      auctionId(id),
      invitationUuid(invitationId),
    );
  }


  @Post('drafts/:id/retention-configuration')
  @Header('Cache-Control', 'no-store')
  async saveRetentionConfiguration(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    return saveAuthorizedCustomRetentionDecisionConfig(
      this.prisma, authenticated, auctionId(id),
      hostDecisionBody(body),
    );
  }

  @Get('drafts/:id/retention-configuration')
  @Header('Cache-Control', 'no-store')
  async readRetentionConfiguration(
    @Req() request: Request,
    @Param('id') id: string,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    return readAuthorizedCustomRetentionDecisionConfig(
      this.prisma, authenticated, auctionId(id),
    );
  }

  @Get('drafts/:id/retention-decisions/:teamCode')
  @Header('Cache-Control', 'no-store')
  async readTeamRetentionDecision(
    @Req() request: Request,
    @Param('id') id: string,
    @Param('teamCode') teamCode: string,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    return readAuthorizedCustomRetentionTeamDecision(
      this.prisma, authenticated, auctionId(id), teamCode,
    );
  }

  @Post('drafts/:id/retention-decisions')
  @Header('Cache-Control', 'no-store')
  async submitRetentionDecision(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    return finalizeAuthorizedCustomRetentionTeamDecision(
      this.prisma, authenticated, auctionId(id),
      ownerDecisionBody(body),
    );
  }

  @Post('drafts/:id/finalize')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async finalizeRetentionDraft(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    requireEmptyInvitationBody(body);

    const normalizedId = auctionId(id);

    await initializePersistentFullyCustomisedRetentionDraft(
      this.prisma,
      authenticated,
      normalizedId,
      storedCustomRetentionSelectionSource,
    );

    return { auctionId: normalizedId, initialized: true };
  }

  @Get('drafts/:id/initialized')
  @Header('Cache-Control', 'no-store')
  async readInitialized(
    @Req() request: Request,
    @Param('id') id: string,
  ) {
    const authenticated =
      await this.authentication.requireActiveSession(request);

    return readAuthorizedInitializedCustomRetentionState(
      this.prisma,
      authenticated,
      auctionId(id),
    );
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

    requireEmptyInvitationBody(body);

    return finalizeAuthorizedCustomRetentionQueue(
      this.prisma,
      authenticated,
      auctionId(id),
    );
  }
}
