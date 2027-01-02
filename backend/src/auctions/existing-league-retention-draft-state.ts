import {
  initializePersistentExistingLeagueCustomRetentionDraft,
  type ExistingLeagueRetentionSelectionSource,
  type FinalizedExistingLeagueRetentionSelections,
} from './existing-league-custom-retention-persistent-initialization.js';

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import { createHash } from 'node:crypto';

import type {
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  isValidUserId,
} from '../auth/account/account-id.policy.js';

import {
  lockAndValidateAuctionActor,
  type LockedAuctionActor,
} from './auction-locked-session.js';

import {
  authorizeAuctionTransaction,
} from './auction-transactional-authorization.js';

import {
  canonicalSnapshotJson,
} from './auction-snapshot-digest.js';

import {
  loadBoundCustomRetentionSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  parseFreshSquadConfiguration,
} from './fresh-squad-configuration.policy.js';

import {
  buildExistingLeagueCustomRetentionDraftPlan,
} from './existing-league-custom-retention-initialization-plan.js';

type Tx = Prisma.TransactionClient;
type Client = Pick<PrismaClient, '$transaction'>;

const options = {
  isolationLevel: 'Serializable',
  maxWait: 5000,
  timeout: 15000,
} as const;

function conflict(): never {
  throw new ConflictException(
    'Existing League Custom Retention state unavailable or inconsistent.',
  );
}

function denied(): never {
  throw new ForbiddenException(
    'Existing League Custom Retention permission denied.',
  );
}

function fresh(
  auth: AuthenticatedSession,
  actor: LockedAuctionActor,
): void {
  const now = Date.now();

  if (
    actor.userId !== auth.identity.userId ||
    actor.sessionId !== auth.identity.sessionId ||
    actor.emailVerified !== true ||
    !Number.isSafeInteger(actor.sessionExpiresAt) ||
    actor.sessionExpiresAt <= now ||
    !Number.isSafeInteger(auth.identity.expiresAt) ||
    auth.identity.expiresAt <= Math.floor(now / 1000)
  ) denied();
}

function exact(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (
    !value || typeof value !== 'object' || Array.isArray(value)
  ) {
    throw new BadRequestException('Invalid retention request.');
  }

  const row = value as Record<string, unknown>;

  if (
    Object.keys(row).length !== keys.length ||
    !keys.every(key => Object.hasOwn(row, key))
  ) {
    throw new BadRequestException('Unexpected retention request fields.');
  }

  return row;
}

function digest(
  auctionId: string,
  revision: number,
  payload: unknown,
): string {
  return createHash('sha256')
    .update(canonicalSnapshotJson({
      domain: 'cricket:existing-league-retention-state:v1',
      auctionId,
      revision,
      payload,
    }))
    .digest('hex');
}

type Bound = Awaited<
  ReturnType<typeof loadBoundCustomRetentionSnapshots>
>;

type Configuration = ReturnType<
  typeof parseFreshSquadConfiguration
>;

function payloadFrom(
  bound: Bound,
  configuration: Configuration,
) {
  if (
    typeof bound.rulebook.contentDigest !== 'string' ||
    typeof bound.dataset.contentDigest !== 'string'
  ) conflict();

  return {
    rulebookId: bound.rulebook.id,
    datasetId: bound.dataset.id,
    rulebookDigest: bound.rulebook.contentDigest,
    datasetDigest: bound.dataset.contentDigest,
    selectedTeamCodes: [...configuration.selectedTeamCodes],
    excludedPlayerIds: [...configuration.excludedPlayerIds],
    queueMode: configuration.queueMode,
  };
}

function validatePlan(
  bound: Bound,
  configuration: Configuration,
  selections: readonly LeaguePricedSelection[] = [],
): void {
  if (typeof bound.rulebook.maximumSquadSize !== 'number') conflict();

  try {
    buildExistingLeagueCustomRetentionDraftPlan({
      policy: bound.rulebook.retentionPolicy,
      rulebook: {
        leagueCode: bound.rulebook.leagueId,
        season: bound.rulebook.season,
        currency: bound.rulebook.currency,
        startingPurse: bound.rulebook.teamPurse,
      },
      eligibility: {
        datasetId: bound.dataset.id,
        maximumSquadSize: bound.rulebook.maximumSquadSize,
        datasetTeams: bound.teams,
        datasetPlayers: bound.players,
        participatingTeamCodes: configuration.selectedTeamCodes,
        retentions: selections.map(entry => ({
          playerKey: entry.playerId,
          teamCode: entry.teamCode,
        })),
      },
      salaries: selections.map(entry => ({
        playerId: entry.playerId,
        teamCode: entry.teamCode,
        salary: entry.salary,
      })),
      excludedPlayerIds: configuration.excludedPlayerIds,
      queueMode: configuration.queueMode,
    });
  } catch {
    throw new BadRequestException(
      'Configuration conflicts with the verified league retention policy.',
    );
  }
}

/**
 * No host, owner or snapshot ID is accepted from a client request.
 * The latest verified rulebook and dataset must pass the existing
 * canonical bound-snapshot loader.
 */
export async function createAuthorizedExistingLeagueRetentionDraft(
  prisma: Client,
  auth: AuthenticatedSession,
  input: unknown,
) {
  const row = exact(input, ['name', 'leagueId', 'season']);

  if (
    typeof row.name !== 'string' ||
    typeof row.leagueId !== 'string' ||
    typeof row.season !== 'string'
  ) throw new BadRequestException('Invalid retention draft.');

  const name = row.name.trim();
  const leagueId = row.leagueId.trim();
  const season = row.season.trim();

  if (
    name.length < 3 || name.length > 40 ||
    !leagueId || leagueId.length > 128 ||
    !season || season.length > 64 ||
    [name, leagueId, season].some(value => value.includes('\0'))
  ) throw new BadRequestException('Invalid league scope.');

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await lockAndValidateAuctionActor(tx, auth);
    fresh(auth, actor);

    const rulebook = await tx.auctionRulebook.findFirst({
      where: {
        leagueId,
        season,
        format: 'CUSTOM_RETENTION',
        verifiedAt: { not: null },
      },
      orderBy: { version: 'desc' },
    });

    const dataset = await tx.auctionDataset.findFirst({
      where: {
        leagueId,
        season,
        verifiedAt: { not: null },
      },
      orderBy: { version: 'desc' },
    });

    if (
      !rulebook || !dataset ||
      !rulebook.contentDigest || !dataset.contentDigest ||
      !dataset.customRetentionReady
    ) conflict();

    const auction = await tx.auction.create({
      data: {
        name,
        leagueId,
        season,
        mode: 'EXISTING_LEAGUE',
        format: 'CUSTOM_RETENTION',
        status: 'DRAFT',
        phase: 'IDLE',
        visibility: 'PRIVATE',
        hostUserId: actor.userId,
        rulebookId: rulebook.id,
        datasetId: dataset.id,
      },
    });

    const bound = await loadBoundCustomRetentionSnapshots(tx, auction.id);

    fresh(auth, actor);

    return {
      auctionId: auction.id,
      name,
      rulebookId: bound.rulebook.id,
      datasetId: bound.dataset.id,
      format: 'CUSTOM_RETENTION' as const,
    };
  }, options);
}

/** Caller must already hold the auction parent lock. */
export async function readExistingLeagueRetentionState(
  tx: Tx,
  auctionId: string,
) {
  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  if (
    !auction ||
    auction.mode !== 'EXISTING_LEAGUE' ||
    auction.format !== 'CUSTOM_RETENTION' ||
    auction.status !== 'DRAFT' ||
    auction.phase !== 'IDLE' ||
    auction.configurationLockedAt !== null ||
    auction.queueFinalizedAt !== null ||
    auction.queueMode === null
  ) conflict();

  const bound = await loadBoundCustomRetentionSnapshots(tx, auctionId);

  const configuration = parseFreshSquadConfiguration({
    selectedTeamCodes: auction.selectedTeams,
    excludedPlayerIds: auction.excludedPlayerIds,
    queueMode: auction.queueMode,
  });

  const rows = await tx.$queryRaw<Array<{
    revision: number;
    payload: unknown;
    contentDigest: string;
  }>>`
    SELECT revision, payload, "contentDigest"
    FROM public."AuctionExistingLeagueRetentionState"
    WHERE "auctionId" = ${auctionId}::uuid
    FOR UPDATE
  `;

  if (rows.length !== 1) conflict();

  const state = rows[0]!;
  const payload = payloadFrom(bound, configuration);

  if (
    canonicalSnapshotJson(state.payload) !== canonicalSnapshotJson(payload) ||
    state.contentDigest !== digest(auctionId, state.revision, payload)
  ) conflict();

  return {
    auctionId,
    auction,
    bound,
    configuration,
    revision: state.revision,
    contentDigest: state.contentDigest,
    payload,
  };
}

export async function saveAuthorizedExistingLeagueRetentionConfiguration(
  prisma: Client,
  auth: AuthenticatedSession,
  auctionId: string,
  input: unknown,
) {
  if (!isValidUserId(auctionId)) denied();

  const id = auctionId.toLowerCase();
  const row = exact(input, ['expectedRevision', 'configuration']);

  if (
    typeof row.expectedRevision !== 'number' ||
    !Number.isSafeInteger(row.expectedRevision) ||
    row.expectedRevision < 0 ||
    row.expectedRevision >= 2147483647
  ) conflict();

  const expectedRevision = row.expectedRevision;

  let configuration: Configuration;

  try {
    configuration = parseFreshSquadConfiguration(row.configuration);
  } catch {
    throw new BadRequestException('Invalid league retention configuration.');
  }

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await authorizeAuctionTransaction(
      tx, auth, { auctionId: id, permission: 'CONFIGURE' },
    );

    fresh(auth, actor);

    const auction = await tx.auction.findUnique({
      where: { id },
    });

    if (!auction || auction.hostUserId !== actor.userId) denied();

    if (
      auction.mode !== 'EXISTING_LEAGUE' ||
      auction.format !== 'CUSTOM_RETENTION' ||
      auction.status !== 'DRAFT' ||
      auction.phase !== 'IDLE' ||
      auction.configurationLockedAt !== null ||
      auction.queueFinalizedAt !== null
    ) conflict();

    const where = { auctionId: id };

    if (
      await tx.auctionTeam.count({ where }) !== 0 ||
      await tx.auctionPlayer.count({ where }) !== 0 ||
      await tx.auctionRetainedPlayer.count({ where }) !== 0 ||
      await tx.auctionPlayerAllocation.count({ where }) !== 0 ||
      await tx.bid.count({ where }) !== 0
    ) conflict();

    const rows = await tx.$queryRaw<Array<{ revision: number }>>`
      SELECT revision
      FROM public."AuctionExistingLeagueRetentionState"
      WHERE "auctionId" = ${id}::uuid
      FOR UPDATE
    `;

    if (
      rows.length > 1 ||
      (rows[0]?.revision ?? 0) !== expectedRevision
    ) conflict();

    if (rows.length === 1) {
      await readExistingLeagueRetentionState(tx, id);
    } else if (auction.queueMode !== null) {
      conflict();
    }

    const bound = await loadBoundCustomRetentionSnapshots(tx, id);

    validatePlan(bound, configuration);

    const payload = payloadFrom(bound, configuration);

    const revision = expectedRevision + 1;
    const contentDigest = digest(id, revision, payload);

    const updated = await tx.auction.updateMany({
      where: {
        id,
        hostUserId: actor.userId,
        configurationLockedAt: null,
        queueFinalizedAt: null,
      },
      data: {
        selectedTeams: [...configuration.selectedTeamCodes],
        excludedPlayerIds: [...configuration.excludedPlayerIds],
        queueMode: configuration.queueMode,
      },
    });

    if (updated.count !== 1) conflict();

    const json = canonicalSnapshotJson(payload);

    const written = rows.length === 0
      ? await tx.$executeRaw`
          INSERT INTO public."AuctionExistingLeagueRetentionState"
          ("auctionId", revision, payload, "contentDigest")
          VALUES (${id}::uuid, ${revision}, ${json}::jsonb, ${contentDigest})
        `
      : await tx.$executeRaw`
          UPDATE public."AuctionExistingLeagueRetentionState"
          SET revision = ${revision},
              payload = ${json}::jsonb,
              "contentDigest" = ${contentDigest}
          WHERE "auctionId" = ${id}::uuid
            AND revision = ${expectedRevision}
        `;

    if (written !== 1) conflict();

    fresh(auth, actor);

    return {
      auctionId: id,
      revision,
      contentDigest,
      configuration,
    };
  }, options);
}

export async function readAuthorizedExistingLeagueRetentionDraft(
  prisma: Client,
  auth: AuthenticatedSession,
  auctionId: string,
) {
  if (!isValidUserId(auctionId)) denied();

  const id = auctionId.toLowerCase();

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await authorizeAuctionTransaction(
      tx, auth, { auctionId: id, permission: 'CONFIGURE' },
    );

    fresh(auth, actor);

    const auction = await tx.auction.findUnique({
      where: { id },
    });

    if (!auction || auction.hostUserId !== actor.userId) denied();

    if (
      auction.mode !== 'EXISTING_LEAGUE' ||
      auction.format !== 'CUSTOM_RETENTION' ||
      auction.status !== 'DRAFT' ||
      auction.phase !== 'IDLE' ||
      auction.configurationLockedAt !== null
    ) conflict();

    const bound = await loadBoundCustomRetentionSnapshots(tx, id);

    const state = auction.queueMode === null
      ? null
      : await readExistingLeagueRetentionState(tx, id);

    fresh(auth, actor);

    return {
      auctionId: id,
      name: auction.name,
      revision: state?.revision ?? 0,
      contentDigest: state?.contentDigest ?? null,
      configuration: state?.configuration ?? null,
      rulebookId: bound.rulebook.id,
      datasetId: bound.dataset.id,
      teams: bound.teams.map(team => ({
        teamCode: team.teamCode,
        teamName: team.teamName,
      })),
      players: bound.players.map(player => ({
        playerId: player.playerId,
        playerName: player.playerName,
        role: player.role,
        nationality: player.nationality,
        classification: player.classification,
        isIndianUncapped: player.isIndianUncapped,
        historicalTeamCode: player.historicalTeamCode,
        isEligibleReleasedPlayer: player.isEligibleReleasedPlayer,
        isOfficialAuctionListed: player.isOfficialAuctionListed,
        basePrice: player.basePrice,
      })),
      rulebook: {
        currency: bound.rulebook.currency,
        teamPurse: bound.rulebook.teamPurse,
        maximumSquadSize: bound.rulebook.maximumSquadSize,
        retentionPolicy: bound.rulebook.retentionPolicy,
      },
    };
  }, options);
}


type LeagueSelection = {
  playerId: string;
  salary: string;
};

type LeaguePricedSelection = LeagueSelection & {
  teamCode: string;
};

type LeagueState = Awaited<
  ReturnType<typeof readExistingLeagueRetentionState>
>;

function checkedId(value: unknown): string {
  if (typeof value !== 'string' || !isValidUserId(value)) denied();
  return value.toLowerCase();
}

function checkBinding(
  state: LeagueState,
  row: Record<string, unknown>,
): void {
  if (
    row.draftRevision !== state.revision ||
    row.draftDigest !== state.contentDigest
  ) conflict();
}

function checkedTeam(state: LeagueState, value: unknown): string {
  if (
    typeof value !== 'string' ||
    !state.configuration.selectedTeamCodes.includes(value)
  ) conflict();

  return value;
}

function leagueSelections(value: unknown): LeagueSelection[] {
  if (!Array.isArray(value) || value.length > 6) conflict();

  const result = value.map(item => {
    const row = exact(item, ['playerId', 'salary']);

    if (
      typeof row.playerId !== 'string' ||
      !isValidUserId(row.playerId) ||
      row.playerId !== row.playerId.toLowerCase() ||
      typeof row.salary !== 'string' ||
      !/^(0|[1-9]\d{0,13})\.\d{2}$/.test(row.salary)
    ) conflict();

    return {
      playerId: row.playerId,
      salary: row.salary,
    };
  });

  if (
    new Set(result.map(item => item.playerId)).size !== result.length
  ) conflict();

  return result.sort((a, b) =>
    a.playerId.localeCompare(b.playerId)
  );
}

function leagueDecisionDigest(
  state: LeagueState,
  teamCode: string,
  invitationId: string,
  selections: readonly LeagueSelection[],
): string {
  return createHash('sha256')
    .update(canonicalSnapshotJson({
      domain: 'cricket:existing-league-retention-decision:v1',
      auctionId: state.auctionId,
      draftRevision: state.revision,
      draftDigest: state.contentDigest,
      teamCode,
      invitationId,
      selections,
    }))
    .digest('hex');
}

async function lockLeagueState(
  tx: Tx,
  auth: AuthenticatedSession,
  id: string,
  hostOnly: boolean,
) {
  await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

  const actor = hostOnly
    ? await authorizeAuctionTransaction(
        tx, auth, { auctionId: id, permission: 'CONFIGURE' },
      )
    : await lockAndValidateAuctionActor(tx, auth);

  fresh(auth, actor);

  const parents = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM public."Auction"
    WHERE id = ${id}::uuid
      AND mode::text = 'EXISTING_LEAGUE'
      AND format::text = 'CUSTOM_RETENTION'
      AND status::text = 'DRAFT'
      AND phase::text = 'IDLE'
      AND "configurationLockedAt" IS NULL
      AND "queueFinalizedAt" IS NULL
    FOR UPDATE
  `;

  if (parents.length !== 1) conflict();

  const state = await readExistingLeagueRetentionState(tx, id);

  if (hostOnly && state.auction.hostUserId !== actor.userId) denied();

  return { actor, state };
}

export async function createExistingLeagueRetentionInvitation(
  prisma: Client,
  auth: AuthenticatedSession,
  auctionId: string,
  input: unknown,
) {
  const id = checkedId(auctionId);

  const row = exact(input, [
    'teamCode', 'recipientId', 'draftRevision', 'draftDigest',
  ]);

  const recipientId = checkedId(row.recipientId);

  return prisma.$transaction(async tx => {
    const { actor, state } = await lockLeagueState(tx, auth, id, true);

    checkBinding(state, row);

    const teamCode = checkedTeam(state, row.teamCode);

    const recipient = await tx.user.findUnique({
      where: { id: recipientId },
      select: { emailVerifiedAt: true },
    });

    if (
      !recipient?.emailVerifiedAt ||
      recipient.emailVerifiedAt.getTime() > Date.now()
    ) conflict();

    await tx.$executeRaw`
      UPDATE public."AuctionExistingLeagueRetentionInvite"
      SET "revokedAt" = clock_timestamp() AT TIME ZONE 'UTC'
      WHERE "auctionId" = ${id}::uuid
        AND "teamCode" = ${teamCode}
        AND "consumedAt" IS NULL
        AND "revokedAt" IS NULL
        AND (
          "expiresAt" <= clock_timestamp() AT TIME ZONE 'UTC'
          OR "draftRevision" <> ${state.revision}
          OR "draftDigest" <> ${state.contentDigest}
        )
    `;

    const active = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM public."AuctionExistingLeagueRetentionInvite"
      WHERE "auctionId" = ${id}::uuid
        AND "teamCode" = ${teamCode}
        AND "revokedAt" IS NULL
    `;

    if (active.length !== 0) conflict();

    const invitationId = (await import('node:crypto')).randomUUID();

    fresh(auth, actor);

    const created = await tx.$queryRaw<Array<{
      id: string;
      expiresAt: Date;
    }>>`
      INSERT INTO public."AuctionExistingLeagueRetentionInvite" (
        id, "auctionId", "teamCode", "recipientId", "createdById",
        "draftRevision", "draftDigest", "createdAt", "expiresAt"
      )
      VALUES (
        ${invitationId}::uuid, ${id}::uuid,
        ${teamCode}, ${recipientId}::uuid, ${actor.userId}::uuid,
        ${state.revision}, ${state.contentDigest},
        clock_timestamp() AT TIME ZONE 'UTC',
        (clock_timestamp() AT TIME ZONE 'UTC')
          + INTERVAL '15 minutes'
      )
      RETURNING id, "expiresAt"
    `;

    if (created.length !== 1) conflict();

    fresh(auth, actor);

    return created[0]!;
  }, options);
}

export async function revokeExistingLeagueRetentionInvitation(
  prisma: Client,
  auth: AuthenticatedSession,
  auctionId: string,
  invitationId: string,
) {
  const id = checkedId(auctionId);
  const invitation = checkedId(invitationId);

  return prisma.$transaction(async tx => {
    const { actor } = await lockLeagueState(tx, auth, id, true);

    const affected = await tx.$executeRaw`
      UPDATE public."AuctionExistingLeagueRetentionInvite"
      SET "revokedAt" = clock_timestamp() AT TIME ZONE 'UTC'
      WHERE id = ${invitation}::uuid
        AND "auctionId" = ${id}::uuid
        AND "createdById" = ${actor.userId}::uuid
        AND "consumedAt" IS NULL
        AND "revokedAt" IS NULL
    `;

    if (affected !== 1) conflict();

    fresh(auth, actor);

    return { revoked: true as const };
  }, options);
}

export async function acceptExistingLeagueRetentionInvitation(
  prisma: Client,
  auth: AuthenticatedSession,
  auctionId: string,
  invitationId: string,
) {
  const id = checkedId(auctionId);
  const invitation = checkedId(invitationId);

  return prisma.$transaction(async tx => {
    const { actor, state } = await lockLeagueState(tx, auth, id, false);

    const rows = await tx.$queryRaw<Array<{
      id: string;
      teamCode: string;
      recipientId: string;
      createdById: string;
      draftRevision: number;
      draftDigest: string;
      consumedAt: Date | null;
      revokedAt: Date | null;
      expired: boolean;
    }>>`
      SELECT id, "teamCode", "recipientId", "createdById",
             "draftRevision", "draftDigest",
             "consumedAt", "revokedAt",
             ("expiresAt" <= clock_timestamp() AT TIME ZONE 'UTC')
               AS expired
      FROM public."AuctionExistingLeagueRetentionInvite"
      WHERE id = ${invitation}::uuid
        AND "auctionId" = ${id}::uuid
      FOR UPDATE
    `;

    const invite = rows[0];

    if (
      rows.length !== 1 ||
      !invite ||
      invite.recipientId !== actor.userId
    ) denied();

    if (
      invite.createdById !== state.auction.hostUserId ||
      invite.consumedAt !== null ||
      invite.revokedAt !== null ||
      invite.expired
    ) conflict();

    checkBinding(state, invite);
    checkedTeam(state, invite.teamCode);

    fresh(auth, actor);

    const accepted = await tx.$queryRaw<Array<{
      id: string;
      teamCode: string;
      recipientId: string;
      consumedAt: Date;
    }>>`
      UPDATE public."AuctionExistingLeagueRetentionInvite"
      SET "consumedAt" = clock_timestamp() AT TIME ZONE 'UTC'
      WHERE id = ${invitation}::uuid
        AND "auctionId" = ${id}::uuid
        AND "recipientId" = ${actor.userId}::uuid
        AND "consumedAt" IS NULL
        AND "revokedAt" IS NULL
        AND "expiresAt" > clock_timestamp() AT TIME ZONE 'UTC'
      RETURNING id, "teamCode", "recipientId", "consumedAt"
    `;

    if (accepted.length !== 1) conflict();

    fresh(auth, actor);

    return {
      auctionId: id,
      invitationId: accepted[0]!.id,
      teamCode: accepted[0]!.teamCode,
      ownerUserId: accepted[0]!.recipientId,
      acceptedAt: accepted[0]!.consumedAt,
    };
  }, options);
}

async function acceptedLeagueOwner(
  tx: Tx,
  state: LeagueState,
  teamCode: string,
  ownerId: string,
): Promise<string> {
  const owners = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM public."AuctionExistingLeagueRetentionInvite"
    WHERE "auctionId" = ${state.auctionId}::uuid
      AND "teamCode" = ${teamCode}
      AND "recipientId" = ${ownerId}::uuid
      AND "consumedAt" IS NOT NULL
      AND "revokedAt" IS NULL
      AND "createdById" = ${state.auction.hostUserId}::uuid
  `;

  if (owners.length !== 1) denied();

  return owners[0]!.id;
}

export async function finalizeExistingLeagueRetentionTeamDecision(
  prisma: Client,
  auth: AuthenticatedSession,
  auctionId: string,
  input: unknown,
) {
  const id = checkedId(auctionId);

  const row = exact(input, [
    'draftRevision', 'draftDigest', 'teamCode', 'selections',
  ]);

  const selections = leagueSelections(row.selections);

  return prisma.$transaction(async tx => {
    const { actor, state } = await lockLeagueState(tx, auth, id, false);

    checkBinding(state, row);

    const teamCode = checkedTeam(state, row.teamCode);

    const invitationId = await acceptedLeagueOwner(
      tx, state, teamCode, actor.userId,
    );

    validatePlan(
      state.bound,
      state.configuration,
      selections.map(item => ({
        ...item,
        teamCode,
      })),
    );

    const existing = await tx.$queryRaw<Array<{ teamCode: string }>>`
      SELECT "teamCode"
      FROM public."AuctionExistingLeagueRetentionDecision"
      WHERE "auctionId" = ${id}::uuid
        AND "draftRevision" = ${state.revision}
        AND "teamCode" = ${teamCode}
    `;

    if (existing.length !== 0) conflict();

    const contentDigest = leagueDecisionDigest(
      state, teamCode, invitationId, selections,
    );

    fresh(auth, actor);

    const inserted = await tx.$executeRaw`
      INSERT INTO public."AuctionExistingLeagueRetentionDecision" (
        "auctionId", "draftRevision", "draftDigest", "teamCode",
        "invitationId", selections, "contentDigest", "createdAt"
      )
      VALUES (
        ${id}::uuid, ${state.revision}, ${state.contentDigest},
        ${teamCode}, ${invitationId}::uuid,
        ${canonicalSnapshotJson(selections)}::jsonb,
        ${contentDigest}, clock_timestamp() AT TIME ZONE 'UTC'
      )
    `;

    if (inserted !== 1) conflict();

    fresh(auth, actor);

    return {
      auctionId: id,
      draftRevision: state.revision,
      draftDigest: state.contentDigest,
      teamCode,
      finalized: true as const,
      selections,
      contentDigest,
    };
  }, options);
}

export const storedExistingLeagueRetentionSelectionSource:
  ExistingLeagueRetentionSelectionSource = Object.freeze({

    async loadFinalized(
      tx: Tx,
      binding: Parameters<
        ExistingLeagueRetentionSelectionSource['loadFinalized']
      >[1],
    ): Promise<FinalizedExistingLeagueRetentionSelections> {

      const state = await readExistingLeagueRetentionState(
        tx, binding.auctionId,
      );

      if (
        state.payload.rulebookId !== binding.rulebookId ||
        state.payload.datasetId !== binding.datasetId ||
        state.payload.rulebookDigest !== binding.rulebookDigest ||
        state.payload.datasetDigest !== binding.datasetDigest ||
        canonicalSnapshotJson(state.configuration.selectedTeamCodes)
          !== canonicalSnapshotJson(binding.selectedTeamCodes)
      ) conflict();

      const rows = await tx.$queryRaw<Array<{
        teamCode: string;
        ownerUserId: string;
        invitationId: string;
        draftDigest: string;
        contentDigest: string;
        selections: unknown;
      }>>`
        SELECT d."teamCode",
               i."recipientId" AS "ownerUserId",
               d."invitationId", d."draftDigest",
               d."contentDigest", d.selections
        FROM public."AuctionExistingLeagueRetentionDecision" d
        JOIN public."AuctionExistingLeagueRetentionInvite" i
          ON i.id = d."invitationId"
         AND i."auctionId" = d."auctionId"
         AND i."teamCode" = d."teamCode"
        WHERE d."auctionId" = ${state.auctionId}::uuid
          AND d."draftRevision" = ${state.revision}
          AND i."consumedAt" IS NOT NULL
          AND i."revokedAt" IS NULL
          AND i."createdById" = ${state.auction.hostUserId}::uuid
        ORDER BY d."teamCode"
      `;

      const expected = [...state.configuration.selectedTeamCodes];

      if (
        rows.length !== expected.length ||
        new Set(rows.map(row => row.teamCode)).size !== expected.length ||
        rows.some(row => !expected.includes(row.teamCode))
      ) conflict();

      const teams = rows.map(row => {
        const selections = leagueSelections(row.selections);

        if (
          row.draftDigest !== state.contentDigest ||
          row.contentDigest !== leagueDecisionDigest(
            state, row.teamCode, row.invitationId, selections,
          )
        ) conflict();

        return {
          teamCode: row.teamCode,
          ownerUserId: row.ownerUserId,
          finalized: true as const,
          revision: state.revision,
          selections,
        };
      });

      validatePlan(
        state.bound,
        state.configuration,
        teams.flatMap(team =>
          team.selections.map(item => ({
            ...item,
            teamCode: team.teamCode,
          }))
        ),
      );

      return {
        ...binding,
        teams,
      };
    },
  });

export async function initializeStoredExistingLeagueRetentionDraft(
  prisma: Client,
  auth: AuthenticatedSession,
  auctionId: string,
) {
  return initializePersistentExistingLeagueCustomRetentionDraft(
    prisma,
    auth,
    checkedId(auctionId),
    storedExistingLeagueRetentionSelectionSource,
  );
}


type LeagueInvitationView = {
  draftRevision: number;
  draftDigest: string;
  consumedAt: Date | null;
  revokedAt: Date | null;
  expiresAt: Date;
};

function leagueInvitationStatus(
  invitation: LeagueInvitationView,
  state: LeagueState,
) {
  if (invitation.revokedAt !== null) return 'REVOKED' as const;
  if (invitation.consumedAt !== null) return 'ACCEPTED' as const;

  if (invitation.expiresAt.getTime() <= Date.now()) {
    return 'EXPIRED' as const;
  }

  if (
    invitation.draftRevision !== state.revision ||
    invitation.draftDigest !== state.contentDigest
  ) return 'STALE' as const;

  return 'PENDING' as const;
}

async function readStoredLeagueDecision(
  tx: Tx,
  state: LeagueState,
  teamCode: string,
  invitationId: string,
) {
  const rows = await tx.auctionExistingLeagueRetentionDecision.findMany({
    where: {
      auctionId: state.auctionId,
      draftRevision: state.revision,
      teamCode,
    },
  });

  if (rows.length > 1) conflict();

  const decision = rows[0];

  if (!decision) return null;

  const selections = leagueSelections(decision.selections);

  if (
    decision.invitationId !== invitationId ||
    decision.draftDigest !== state.contentDigest ||
    decision.contentDigest !== leagueDecisionDigest(
      state, teamCode, invitationId, selections,
    )
  ) conflict();

  return {
    selections,
    contentDigest: decision.contentDigest,
    finalized: true as const,
  };
}

export async function readExistingLeagueRetentionReadiness(
  prisma: Client,
  auth: AuthenticatedSession,
  auctionId: string,
) {
  const id = checkedId(auctionId);

  return prisma.$transaction(async tx => {
    const { actor, state } = await lockLeagueState(tx, auth, id, true);

    const invitations =
      await tx.auctionExistingLeagueRetentionInvite.findMany({
        where: { auctionId: id, revokedAt: null },
      });

    const teams = [];

    for (const teamCode of state.configuration.selectedTeamCodes) {
      const matches = invitations.filter(
        invitation => invitation.teamCode === teamCode,
      );

      if (matches.length > 1) conflict();

      const invitation = matches[0];

      const status = invitation
        ? leagueInvitationStatus(invitation, state)
        : null;

      const decision =
        invitation && status === 'ACCEPTED'
          ? await readStoredLeagueDecision(
              tx, state, teamCode, invitation.id,
            )
          : null;

      teams.push({
        teamCode,
        ownerUserId:
          invitation && status === 'ACCEPTED'
            ? invitation.recipientId
            : null,
        invitationId: invitation?.id ?? null,
        invitationStatus: status,
        recipientId: invitation?.recipientId ?? null,
        finalized: decision !== null,
      });
    }

    fresh(auth, actor);

    return {
      auctionId: id,
      draftRevision: state.revision,
      draftDigest: state.contentDigest,
      teams,
      readyToInitialize: teams.every(team => team.finalized),
    };
  }, options);
}

export async function listExistingLeagueRetentionInvitations(
  prisma: Client,
  auth: AuthenticatedSession,
  auctionId: string,
) {
  const id = checkedId(auctionId);

  return prisma.$transaction(async tx => {
    const { actor, state } = await lockLeagueState(tx, auth, id, false);

    const rows = await tx.auctionExistingLeagueRetentionInvite.findMany({
      where: {
        auctionId: id,
        recipientId: actor.userId,
      },
      orderBy: { createdAt: 'desc' },
    });

    fresh(auth, actor);

    return {
      auctionId: id,
      invitations: rows.map(row => ({
        invitationId: row.id,
        teamCode: row.teamCode,
        draftRevision: row.draftRevision,
        draftDigest: row.draftDigest,
        expiresAt: row.expiresAt,
        status: leagueInvitationStatus(row, state),
      })),
    };
  }, options);
}

export async function readExistingLeagueRetentionTeamDecision(
  prisma: Client,
  auth: AuthenticatedSession,
  auctionId: string,
  requestedTeamCode: string,
) {
  const id = checkedId(auctionId);

  return prisma.$transaction(async tx => {
    const { actor, state } = await lockLeagueState(tx, auth, id, false);

    const teamCode = checkedTeam(state, requestedTeamCode);

    const invitationId = await acceptedLeagueOwner(
      tx, state, teamCode, actor.userId,
    );

    const decision = await readStoredLeagueDecision(
      tx, state, teamCode, invitationId,
    );

    const team = state.bound.teams.find(
      row => row.teamCode === teamCode,
    );

    if (!team) conflict();

    const previousPlayers = state.bound.players
      .filter(player => player.historicalTeamCode === teamCode)
      .map(player => ({
        playerId: player.playerId,
        playerName: player.playerName,
        role: player.role,
        nationality: player.nationality,
        classification: player.classification,
        isIndianUncapped: player.isIndianUncapped,
        isOfficialAuctionListed: player.isOfficialAuctionListed,
        isEligibleReleasedPlayer: player.isEligibleReleasedPlayer,
        basePrice: player.basePrice,
        excluded: state.configuration.excludedPlayerIds.includes(
          player.playerId,
        ),
      }));

    fresh(auth, actor);

    return {
      auctionId: id,
      draftRevision: state.revision,
      draftDigest: state.contentDigest,
      team: {
        teamCode: team.teamCode,
        teamName: team.teamName,
      },
      previousPlayers,
      rulebook: {
        currency: state.bound.rulebook.currency,
        teamPurse: state.bound.rulebook.teamPurse,
        maximumSquadSize: state.bound.rulebook.maximumSquadSize,
        retentionPolicy: state.bound.rulebook.retentionPolicy,
      },
      finalized: decision !== null,
      selections: decision?.selections ?? [],
    };
  }, options);
}

/**
 * Read-only authenticated finalized-state recovery for Existing League
 * Custom Retention auctions.
 *
 * Uses canonical lock order (`User -> AuthSession -> Auction`), authorizes
 * only the auction host or an accepted participating team owner, reconciles
 * permanent rulebook/dataset snapshots, retained players, queued players,
 * allocations, and exact remaining purses. Never mutates state.
 */
export async function readAuthorizedInitializedExistingLeagueRetentionState(
  prisma: Client,
  auth: AuthenticatedSession,
  auctionId: string,
) {
  const id = checkedId(auctionId);

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await authorizeAuctionTransaction(tx, auth, {
      auctionId: id,
      permission: 'WATCH',
    });

    fresh(auth, actor);

    const auction = await tx.auction.findUnique({
      where: { id: actor.auctionId },
    });

    if (
      !auction ||
      auction.id !== id ||
      auction.mode !== 'EXISTING_LEAGUE' ||
      auction.format !== 'CUSTOM_RETENTION'
    ) {
      denied();
    }

    if (auction.configurationLockedAt === null) {
      conflict();
    }

    const [teamRows, retainedRows, queueRows, allocationRows] =
      await Promise.all([
        tx.auctionTeam.findMany({
          where: { auctionId: id },
          orderBy: { teamCode: 'asc' },
        }),
        tx.auctionRetainedPlayer.findMany({ where: { auctionId: id } }),
        tx.auctionPlayer.findMany({
          where: { auctionId: id },
          orderBy: { queueOrder: 'asc' },
        }),
        tx.auctionPlayerAllocation.findMany({ where: { auctionId: id } }),
      ]);

    const isHost = auction.hostUserId === actor.userId;
    const isOwner = teamRows.some(team => team.ownerUserId === actor.userId);
    if (!isHost && !isOwner) {
      denied();
    }

    const bound = await loadBoundCustomRetentionSnapshots(tx, id);
    if (
      bound.auction.id !== id ||
      bound.rulebook.id !== auction.rulebookId ||
      bound.dataset.id !== auction.datasetId
    ) {
      conflict();
    }

    const config = parseFreshSquadConfiguration({
      selectedTeamCodes: auction.selectedTeams,
      excludedPlayerIds: auction.excludedPlayerIds,
      queueMode: auction.queueMode,
    });

    const teamById = new Map(teamRows.map(team => [team.id, team]));
    const soldByTeam = new Map<string, bigint>();
    for (const player of queueRows) {
      if (player.status === 'SOLD' && player.teamId && player.soldPrice) {
        const cents = BigInt(player.soldPrice.toFixed(2).replace('.', ''));
        soldByTeam.set(
          player.teamId,
          (soldByTeam.get(player.teamId) ?? 0n) + cents,
        );
      }
    }

    for (const team of teamRows) {
      const totalCents = BigInt(team.totalPurse.toFixed(2).replace('.', ''));
      const retainedCents = BigInt(team.retentionDeduction.toFixed(2).replace('.', ''));
      const soldCents = soldByTeam.get(team.id) ?? 0n;
      const remainingCents = BigInt(team.remainingPurse.toFixed(2).replace('.', ''));
      if (
        !team.ownerUserId ||
        team.retentionInitializedAt === null ||
        remainingCents < 0n ||
        totalCents !== retainedCents + soldCents + remainingCents
      ) {
        conflict();
      }
    }

    const retainedIds = new Set(retainedRows.map(r => r.playerId));
    for (const player of queueRows) {
      if (retainedIds.has(player.playerId)) {
        conflict();
      }
    }

    if (allocationRows.length !== retainedRows.length + queueRows.length) {
      conflict();
    }

    const sourceById = new Map(bound.players.map(p => [p.playerId, p]));
    const retainedByTeam = new Map<string, Array<{
      playerId: string;
      playerName: string;
      role: string;
      nationality: string;
      classification: string | null;
      salary: string;
      purseDeduction: string;
      retentionSlot: number | null;
    }>>();

    for (const row of retainedRows) {
      const team = teamById.get(row.teamId);
      const source = sourceById.get(row.playerId);
      if (!team || !source) conflict();
      const list = retainedByTeam.get(team.teamCode) ?? [];
      list.push({
        playerId: row.playerId,
        playerName: source.playerName,
        role: source.role,
        nationality: source.nationality,
        classification: source.classification,
        salary: row.salary?.toFixed(2) ?? '0.00',
        purseDeduction: row.purseDeduction?.toFixed(2) ?? '0.00',
        retentionSlot: row.retentionSlot,
      });
      retainedByTeam.set(team.teamCode, list);
    }

    fresh(auth, actor);

    return {
      auctionId: id,
      name: auction.name,
      format: 'CUSTOM_RETENTION' as const,
      mode: 'EXISTING_LEAGUE' as const,
      status: auction.status,
      phase: auction.phase,
      initialized: true as const,
      configurationLockedAt: auction.configurationLockedAt.toISOString(),
      queueFinalized: auction.queueFinalizedAt !== null,
      queueFinalizedAt: auction.queueFinalizedAt?.toISOString() ?? null,
      rulebookId: bound.rulebook.id,
      datasetId: bound.dataset.id,
      configuration: config,
      rulebook: {
        currency: bound.rulebook.currency,
        teamPurse: bound.rulebook.teamPurse,
        minimumSquadSize: bound.rulebook.minimumSquadSize,
        maximumSquadSize: bound.rulebook.maximumSquadSize,
        maximumOverseasPlayers: bound.rulebook.maximumOverseasPlayers,
      },
      teams: teamRows.map(team => {
        const teamRetained = retainedByTeam.get(team.teamCode) ?? [];
        teamRetained.sort((a, b) => a.playerName.localeCompare(b.playerName));
        return {
          id: team.id,
          teamCode: team.teamCode,
          teamName: team.teamName,
          ownerUserId: team.ownerUserId,
          totalPurse: team.totalPurse.toFixed(2),
          retentionDeduction: team.retentionDeduction.toFixed(2),
          remainingPurse: team.remainingPurse.toFixed(2),
          retainedCount: teamRetained.length,
          retainedPlayers: teamRetained,
        };
      }),
      retainedPlayerCount: retainedRows.length,
      releasedPoolCount: queueRows.length,
    };
  }, options);
}
