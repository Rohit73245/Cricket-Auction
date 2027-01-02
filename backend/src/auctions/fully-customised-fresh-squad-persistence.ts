import { createHash, randomUUID } from 'node:crypto';

import {
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import type {
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import { isValidUserId } from '../auth/account/account-id.policy.js';

import {
  lockAndValidateAuctionActor,
  type LockedAuctionActor,
} from './auction-locked-session.js';

import {
  authorizeAuctionTransaction,
} from './auction-transactional-authorization.js';

import {
  canonicalSnapshotJson,
  matchesSnapshotDigest,
} from './auction-snapshot-digest.js';

import {
  prepareFullyCustomisedFreshSquadDraft,
  type FullyCustomisedFreshSquadDraftInput,
} from './fully-customised-fresh-squad-draft.js';

import {
  buildFullyCustomisedFreshSquadInitializationPlan,
} from './fully-customised-fresh-squad-initialization-plan.js';

type Client = Pick<PrismaClient, '$transaction'>;
type Tx = Prisma.TransactionClient;

type Configuration = Omit<
  FullyCustomisedFreshSquadDraftInput,
  'auctionId'
>;

type Plan = ReturnType<typeof prepareFullyCustomisedFreshSquadDraft>;

interface StoredRow {
  auctionId: string;
  schemaVersion: number;
  revision: number;
  payload: unknown;
  contentDigest: string;
}

const options = {
  isolationLevel: 'Serializable',
  maxWait: 5000,
  timeout: 15000,
} as const;

function conflict(): never {
  throw new ConflictException(
    'Custom Fresh Squad draft unavailable, stale or inconsistent.',
  );
}

function denied(): never {
  throw new ForbiddenException(
    'Custom Fresh Squad draft permission denied.',
  );
}

function assertFresh(
  authenticated: AuthenticatedSession,
  actor: LockedAuctionActor,
): void {
  const now = Date.now();

  if (
    actor.userId !== authenticated.identity.userId ||
    actor.sessionId !== authenticated.identity.sessionId ||
    actor.emailVerified !== true ||
    !Number.isSafeInteger(actor.sessionExpiresAt) ||
    actor.sessionExpiresAt <= now ||
    !Number.isSafeInteger(authenticated.identity.expiresAt) ||
    authenticated.identity.expiresAt <= Math.floor(now / 1000)
  ) denied();
}

function payloadFromPlan(plan: Plan) {
  return {
    auctionId: plan.auctionId,
    mode: plan.mode,
    format: plan.format,
    currency: plan.currency,
    teamPurse: plan.teamPurse,
    queueMode: plan.queueMode,
    minimumSquadSize: plan.minimumSquadSize,
    maximumSquadSize: plan.maximumSquadSize,
    maximumOverseasPlayers: plan.maximumOverseasPlayers,
    bidIncrements: plan.bidIncrements,
    teams: plan.teams.map(team => ({
      teamCode: team.teamCode,
      teamName: team.teamName,
      logoUrl: team.logoUrl,
    })),
    players: plan.players.map(({
      sourcePlayerId,
      draftPlayerKey: _draftPlayerKey,
      ...details
    }) => ({
      ...details,
      playerId: sourcePlayerId,
    })),
  };
}

function digest(
  auctionId: string,
  revision: number,
  payload: unknown,
): string {
  return createHash('sha256')
    .update(canonicalSnapshotJson({
      domain: 'cricket-auction:custom-fresh-squad-draft:v1',
      schemaVersion: 1,
      auctionId,
      revision,
      payload,
    }))
    .digest('hex');
}

function verifyStored(row: StoredRow, auctionId: string) {
  if (
    row.auctionId !== auctionId ||
    row.schemaVersion !== 1 ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 1 ||
    !row.payload ||
    typeof row.payload !== 'object' ||
    Array.isArray(row.payload) ||
    !matchesSnapshotDigest(
      row.contentDigest,
      digest(auctionId, row.revision, row.payload),
    )
  ) conflict();

  const payload = row.payload as Record<string, unknown>;

  if (
    payload.auctionId !== auctionId ||
    payload.mode !== 'CUSTOM' ||
    payload.format !== 'FRESH_SQUAD'
  ) conflict();

  const plan = prepareFullyCustomisedFreshSquadDraft({
    auctionId,
    teams: payload.teams,
    players: payload.players,
    currency: payload.currency,
    teamPurse: payload.teamPurse,
    queueMode: payload.queueMode,
    minimumSquadSize: payload.minimumSquadSize,
    maximumSquadSize: payload.maximumSquadSize,
    maximumOverseasPlayers: payload.maximumOverseasPlayers,
    bidIncrements: payload.bidIncrements,
  });

  if (
    canonicalSnapshotJson(payloadFromPlan(plan)) !==
    canonicalSnapshotJson(row.payload)
  ) conflict();

  return Object.freeze({
    auctionId,
    revision: row.revision,
    contentDigest: row.contentDigest,
    payload: plan,
  });
}

async function requireWritable(
  tx: Tx,
  auctionId: string,
  actor: LockedAuctionActor,
): Promise<void> {
  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  if (!auction || auction.hostUserId !== actor.userId) denied();

  if (
    auction.mode !== 'CUSTOM' ||
    auction.format !== 'FRESH_SQUAD' ||
    auction.status !== 'DRAFT' ||
    auction.phase !== 'IDLE' ||
    auction.configurationLockedAt !== null ||
    auction.queueFinalizedAt !== null ||
    auction.rulebookId !== null ||
    auction.datasetId !== null ||
    auction.leagueRulesId !== null
  ) conflict();

  const where = { auctionId };

  if (
    await tx.auctionTeam.count({ where }) !== 0 ||
    await tx.auctionPlayer.count({ where }) !== 0 ||
    await tx.bid.count({ where }) !== 0 ||
    await tx.auctionRetainedPlayer.count({ where }) !== 0 ||
    await tx.auctionPlayerAllocation.count({ where }) !== 0
  ) conflict();
}

async function readStored(tx: Tx, auctionId: string) {
  const rows = await tx.$queryRaw<StoredRow[]>`
    SELECT "auctionId", "schemaVersion", "revision",
           "payload", "contentDigest"
    FROM public."AuctionCustomFreshSquadDraft"
    WHERE "auctionId" = ${auctionId}::uuid
    FOR UPDATE
  `;

  if (rows.length !== 1 || !rows[0]) conflict();

  return verifyStored(rows[0], auctionId);
}

export async function createAuthorizedCustomFreshSquadDraft(
  prisma: Client,
  authenticated: AuthenticatedSession,
  name: string,
  visibility: 'PRIVATE' | 'PUBLIC',
  configuration: Configuration,
) {
  if (
    typeof name !== 'string' ||
    name.trim().length < 3 ||
    name.trim().length > 40 ||
    !['PRIVATE', 'PUBLIC'].includes(visibility)
  ) conflict();

  const auctionId = randomUUID();

  const plan = prepareFullyCustomisedFreshSquadDraft({
    ...configuration,
    auctionId,
  });

  const payload = payloadFromPlan(plan);
  const json = canonicalSnapshotJson(payload);
  const contentDigest = digest(auctionId, 1, payload);

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await lockAndValidateAuctionActor(tx, authenticated);

    assertFresh(authenticated, actor);

    const created = await tx.auction.create({
      data: {
        id: auctionId,
        name: name.trim(),
        visibility,
        mode: 'CUSTOM',
        format: 'FRESH_SQUAD',
        status: 'DRAFT',
        phase: 'IDLE',
        hostUserId: actor.userId,
      },
      select: { id: true },
    });

    if (created.id !== auctionId) conflict();

    const written = await tx.$executeRaw`
      INSERT INTO public."AuctionCustomFreshSquadDraft" (
        "auctionId", "schemaVersion", "revision",
        "payload", "contentDigest", "createdAt", "updatedAt"
      )
      VALUES (
        ${auctionId}::uuid, 1, 1,
        ${json}::jsonb, ${contentDigest},
        CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
        CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
      )
    `;

    if (written !== 1) conflict();

    const result = await readStored(tx, auctionId);

    assertFresh(authenticated, actor);

    return result;
  }, options);
}

export async function saveAuthorizedCustomFreshSquadDraft(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
  expectedRevision: number,
  configuration: Configuration,
) {
  if (
    !isValidUserId(auctionId) ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 1 ||
    expectedRevision >= 2147483647
  ) conflict();

  const id = auctionId.toLowerCase();

  const plan = prepareFullyCustomisedFreshSquadDraft({
    ...configuration,
    auctionId: id,
  });

  const payload = payloadFromPlan(plan);
  const json = canonicalSnapshotJson(payload);
  const nextRevision = expectedRevision + 1;
  const contentDigest = digest(id, nextRevision, payload);

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await authorizeAuctionTransaction(
      tx, authenticated,
      { auctionId: id, permission: 'CONFIGURE' },
    );

    await requireWritable(tx, id, actor);

    assertFresh(authenticated, actor);

    const current = await readStored(tx, id);

    if (current.revision !== expectedRevision) conflict();

    const written = await tx.$executeRaw`
      UPDATE public."AuctionCustomFreshSquadDraft"
      SET "revision" = ${nextRevision},
          "payload" = ${json}::jsonb,
          "contentDigest" = ${contentDigest},
          "updatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
      WHERE "auctionId" = ${id}::uuid
        AND "revision" = ${expectedRevision}
    `;

    if (written !== 1) conflict();

    const result = await readStored(tx, id);

    assertFresh(authenticated, actor);

    return result;
  }, options);
}

export async function loadAuthorizedCustomFreshSquadDraft(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
) {
  if (!isValidUserId(auctionId)) denied();

  const id = auctionId.toLowerCase();

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await authorizeAuctionTransaction(
      tx, authenticated,
      { auctionId: id, permission: 'CONFIGURE' },
    );

    await requireWritable(tx, id, actor);

    assertFresh(authenticated, actor);

    const result = await readStored(tx, id);

    assertFresh(authenticated, actor);

    return result;
  }, options);
}

type FreshInitializationSelection = Parameters<
  typeof buildFullyCustomisedFreshSquadInitializationPlan
>[1];

type FreshInitializationSelectionSource = (
  tx: Tx,
  binding: Readonly<{
    auctionId: string;
    revision: number;
    contentDigest: string;
  }>,
) => Promise<FreshInitializationSelection>;

/**
 * Internal transaction boundary only.
 *
 * selectionSource must be implemented by the verified
 * ownership workflow. Never pass HTTP request ownership
 * assertions directly into this function.
 */
export async function initializeAuthorizedCustomFreshSquadDraft(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
  expectedRevision: number,
  expectedDigest: string,
  selectionSource: FreshInitializationSelectionSource,
) {
  if (
    !isValidUserId(auctionId) ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 1 ||
    !/^[0-9a-f]{64}$/.test(expectedDigest)
  ) conflict();

  const id = auctionId.toLowerCase();

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await authorizeAuctionTransaction(
      tx, authenticated,
      { auctionId: id, permission: 'CONFIGURE' },
    );

    await requireWritable(tx, id, actor);

    assertFresh(authenticated, actor);

    const current = await readStored(tx, id);

    if (
      current.revision !== expectedRevision ||
      !matchesSnapshotDigest(current.contentDigest, expectedDigest)
    ) conflict();

    const selection = await selectionSource(tx, {
      auctionId: id,
      revision: current.revision,
      contentDigest: current.contentDigest,
    });

    const plan =
      buildFullyCustomisedFreshSquadInitializationPlan(
        current.payload, selection,
      );

    const ownerIds = [
      ...new Set(plan.teams.map(team => team.ownerUserId)),
    ];

    const verifiedOwners = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT u.id
      FROM public."User" u
      WHERE u.id IN (
        SELECT value::uuid
        FROM jsonb_array_elements_text(
          ${JSON.stringify(ownerIds)}::jsonb
        )
      )
        AND u."emailVerifiedAt" IS NOT NULL
      ORDER BY u.id
      FOR SHARE OF u
    `;

    if (verifiedOwners.length !== ownerIds.length) conflict();

    assertFresh(authenticated, actor);

    const staged = await tx.$executeRaw`
      INSERT INTO public."AuctionCustomFreshSquadInitialization" (
        "auctionId", "draftRevision", "draftDigest", "payload"
      )
      VALUES (
        ${id}::uuid,
        ${current.revision},
        ${current.contentDigest},
        ${canonicalSnapshotJson(plan)}::jsonb
      )
    `;

    if (staged !== 1) conflict();

    const locked = await tx.$executeRaw`
      UPDATE public."Auction" a
      SET "configurationLockedAt" = p."createdAt",
          "selectedTeams" = p.payload->'selectedTeams',
          "excludedPlayerIds" = '[]'::jsonb,
          "queueMode" = (p.payload->>'queueMode')::"AuctionQueueMode",
          "updatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
      FROM public."AuctionCustomFreshSquadInitialization" p
      WHERE a.id = ${id}::uuid
        AND p."auctionId" = a.id
        AND a."configurationLockedAt" IS NULL
        AND a."queueFinalizedAt" IS NULL
        AND a.status = 'DRAFT'
        AND a.phase = 'IDLE'
    `;

    if (locked !== 1) conflict();

    const players = await tx.$executeRaw`
      INSERT INTO public."Player" (
        id, name, role, nationality, "photoUrl",
        "basePrice", "createdAt", "updatedAt"
      )
      SELECT
        (v->>'playerId')::uuid,
        v->'source'->>'name',
        (v->'source'->>'role')::"PlayerRole",
        COALESCE(NULLIF(v->'source'->>'nationality', ''), 'N/A'),
        NULLIF(v->'source'->>'photoUrl', ''),
        (v->'source'->>'basePrice')::numeric,
        CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
        CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
      FROM public."AuctionCustomFreshSquadInitialization" p
      CROSS JOIN LATERAL jsonb_array_elements(p.payload->'inventory') v
      WHERE p."auctionId" = ${id}::uuid
    `;

    if (players !== plan.inventory.length) conflict();

    const teams = await tx.$executeRaw`
      INSERT INTO public."AuctionTeam" (
        id, "auctionId", "teamCode", "teamName",
        "ownerUserId", "totalPurse", "remainingPurse",
        "retentionDeduction", "retentionPurseAdjustment",
        "createdAt", "updatedAt"
      )
      SELECT
        gen_random_uuid(),
        p."auctionId",
        v->>'teamCode',
        v->>'teamName',
        (v->>'ownerUserId')::uuid,
        (v->>'totalPurse')::numeric,
        (v->>'remainingPurse')::numeric,
        0,
        0,
        CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
        CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
      FROM public."AuctionCustomFreshSquadInitialization" p
      CROSS JOIN LATERAL jsonb_array_elements(p.payload->'teams') v
      WHERE p."auctionId" = ${id}::uuid
    `;

    if (teams !== plan.teams.length) conflict();

    const pool = await tx.$executeRaw`
      INSERT INTO public."AuctionPlayer" (
        id, "auctionId", "playerId", status,
        "queueOrder", "basePrice", "createdAt", "updatedAt"
      )
      SELECT
        gen_random_uuid(),
        p."auctionId",
        (v->>'playerId')::uuid,
        'QUEUED'::"PlayerAuctionStatus",
        (v->>'queueOrder')::integer,
        (v->'source'->>'basePrice')::numeric,
        CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
        CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
      FROM public."AuctionCustomFreshSquadInitialization" p
      CROSS JOIN LATERAL jsonb_array_elements(p.payload->'inventory') v
      WHERE p."auctionId" = ${id}::uuid
    `;

    if (pool !== plan.inventory.length) conflict();

    const where = { auctionId: id };

    if (
      await tx.auctionPlayerAllocation.count({ where }) !== pool ||
      await tx.auctionRetainedPlayer.count({ where }) !== 0 ||
      await tx.bid.count({ where }) !== 0
    ) conflict();

    assertFresh(authenticated, actor);

    return Object.freeze({
      auctionId: id,
      revision: current.revision,
      contentDigest: current.contentDigest,
      teamCount: teams,
      playerCount: pool,
      status: 'DRAFT' as const,
      queueFinalized: false,
    });
  }, options);
}


export async function loadVerifiedCustomFreshQueueDraft(
  tx: Tx,
  auctionId: string,
) {
  const current = await readStored(tx, auctionId);
  const bound = await tx.$queryRaw<Array<{ count: number }>>`
    SELECT jsonb_array_length(p.payload->'inventory') AS count
    FROM public."AuctionCustomFreshSquadInitialization" p
    JOIN public."Auction" a ON a.id = p."auctionId"
    WHERE p."auctionId" = ${auctionId}::uuid
      AND p."draftRevision" = ${current.revision}
      AND p."draftDigest" = ${current.contentDigest}
      AND p."createdAt" = a."configurationLockedAt"
      AND p.payload->'selectedTeams' = a."selectedTeams"
      AND p.payload->>'queueMode' = a."queueMode"::text
      AND a."queueMode"::text = ${current.payload.queueMode}
    FOR SHARE OF p
  `;

  if (
    bound.length !== 1 ||
    bound[0]?.count !== current.payload.players.length
  ) conflict();

  return current.payload;
}
