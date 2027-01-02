import { activateAuthorizedFreshSquadAuction } from './fresh-squad-activation-prisma.js';
import { finalizeAuthorizedFreshSquadQueue } from './fresh-squad-finalization-prisma.js';
import { activateAuthorizedCustomFreshSquadAuction } from './fully-customised-fresh-squad-activation.js';
import { finalizeAuthorizedCustomFreshSquadQueue } from './retention-queue-finalization.service.js';

import {
  initializePersistentFreshSquadDraft,
} from './fresh-squad-persistent-initialization.js';

import {
  createAuthorizedCustomFreshSquadDraft,
  saveAuthorizedCustomFreshSquadDraft,
  loadAuthorizedCustomFreshSquadDraft,
  initializeAuthorizedCustomFreshSquadDraft,
} from './fully-customised-fresh-squad-persistence.js';

import {
  saveAuthorizedFreshSquadConfiguration,
} from './fresh-squad-configuration-prisma.js';


import {
  buildFreshSquadInitializationPlan,
} from './fresh-squad-initialization-plan.js';


import { vi } from 'vitest';

import {
  FreshSquadHostAuthority,
} from './fresh-squad-host-authority.js';


import {
  initializeAuthorizedFreshSquadDraft,
} from './fresh-squad-secure-initialization.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  PrismaFreshSquadInitializationStore,
  type FreshSquadInitializationAuthority,
} from './fresh-squad-initialization-prisma.js';

import {
  initializeFreshSquadDraft,
} from './fresh-squad-initialization-transaction.js';

import {
  buildFreshSquadTeamPlan,
} from './fresh-squad-team-initialization.js';

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';

import { randomUUID, randomBytes } from 'node:crypto';

import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';

import { join } from 'node:path';

import { PrismaPg } from '@prisma/adapter-pg';

import {
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';

import {
  canonicalSnapshotJson,
  calculateRulebookDigest,
  calculateDatasetDigest,
} from './auction-snapshot-digest.js';

import {
  PrismaSnapshotPublicationStore,
} from './auction-snapshot-publication-prisma.js';

import {
  FreshSquadSnapshotPublisher,
} from './auction-snapshot-publication.js';

import {
  FreshSquadBusinessValidation,
} from './fresh-squad-business-validation.js';

import {
  PrivateMaintainerReviewDirectory,
  FreshSquadMaintainerPublication,
} from './fresh-squad-maintainer-publication.js';

import {
  bindFreshSquadDraft,
} from './fresh-squad-draft-binding.js';

type Tx = Prisma.TransactionClient;

const enabled =
  process.env.CP20_RUNTIME_ENABLED === '1';

describe.skipIf(!enabled)(
  'Fresh Squad secure isolated PostgreSQL initialization',
  () => {
    let prisma: PrismaClient;
    let store: PrismaSnapshotPublicationStore;
    let playerId: string;

    const database = process.env.CP20_DATABASE ?? '';
    const socket = process.env.CP20_SOCKET ?? '';
    const pgdata = process.env.CP20_PGDATA ?? '';
    const systemId = process.env.CP20_SYSTEM_ID ?? '';
    const zone = process.env.CP20_ZONE ?? '';
    const port = Number(process.env.CP20_PORT);
    const role = 'cp19_regression_admin';

    async function assertIdentity(tx: Tx) {
      const rows = await tx.$queryRaw<Array<{
        database: string;
        role: string;
        directory: string;
        systemId: string;
        timezone: string;
        socket: boolean;
        port: string;
        listen: string;
      }>>`
        SELECT
          current_database() AS database,
          current_user AS role,
          current_setting('data_directory') AS directory,
          system_identifier::text AS "systemId",
          current_setting('TimeZone') AS timezone,
          inet_server_addr() IS NULL AS socket,
          current_setting('port') AS port,
          current_setting('listen_addresses') AS listen
        FROM pg_control_system()
      `;

      if (
        rows.length !== 1 ||
        rows[0].database !== database ||
        rows[0].role !== role ||
        rows[0].directory !== pgdata ||
        rows[0].systemId !== systemId ||
        rows[0].timezone !== zone ||
        rows[0].socket !== true ||
        rows[0].port !== String(port) ||
        rows[0].listen !== ''
      ) {
        throw new Error(
          'Isolated PostgreSQL identity verification failed.',
        );
      }
    }

    async function guarded<T>(
      work: (tx: Tx) => Promise<T>,
      options?: {
        maxWait?: number;
        timeout?: number;
        isolationLevel?: Prisma.TransactionIsolationLevel;
      },
    ): Promise<T> {
      return prisma.$transaction(async tx => {
        await assertIdentity(tx);
        return work(tx);
      }, options);
    }

    beforeAll(async () => {
      if (
        !['cp20_closure_utc', 'cp20_closure_ist']
          .includes(database) ||
        zone !== (database === 'cp20_closure_utc' ? 'UTC' : 'Asia/Kolkata') ||
        systemId !== '7725089508074859698' ||
        port !== 60943 ||
        process.env.DATABASE_URL !== undefined ||
        process.env.DIRECT_URL !== undefined ||
        socket !== '/private/tmp/cp20-socket.7U6Ik1T0' ||
        realpathSync(socket) !== socket ||
        pgdata !== '/Users/rohit/Documents/CRICKET-CP20-TESTS/closure-runtime.swUmNm4X/pgdata' ||
        realpathSync(pgdata) !== pgdata
      ) {
        throw new Error('Unsafe test runtime configuration.');
      }

      const stat = lstatSync(socket);

      if (
        !stat.isDirectory() ||
        stat.uid !== process.getuid?.() ||
        (stat.mode & 0o777) !== 0o700
      ) {
        throw new Error('Private socket verification failed.');
      }

      prisma = new PrismaClient({
        adapter: new PrismaPg({
          host: socket,
          port,
          database,
          user: role,
          options: `-c timezone=${zone}`,
          connectionTimeoutMillis: 3000,
          max: 5,
        }),
      });

      const guardedClient = {
        $transaction: guarded,
      } as unknown as Pick<PrismaClient, '$transaction'>;

      store = new PrismaSnapshotPublicationStore(
        guardedClient,
      );

      playerId = await guarded(async tx => {
        const player = await tx.player.findFirst({
          where: {
            customRetentionInventoryIdentity: { is: null },
            customFreshInventoryIdentity: { is: null },
          },
          orderBy: { id: 'asc' },
          select: { id: true },
        });

        if (!player) {
          throw new Error(
            'Expected synthetic legacy player fixture missing.',
          );
        }

        return player.id;
      });
    }, 20000);

    afterAll(async () => {
      if (prisma) {
        await prisma.$disconnect();
      }
    });

    async function rulebookFixture(
      leagueId = `CP20-${randomUUID()}`,
      version = 1,
    ) {
      const row = await guarded(tx =>
        tx.auctionRulebook.create({
          data: {
            id: randomUUID(),
            leagueId,
            season: 'SYNTHETIC',
            format: 'FRESH_SQUAD',
            version,
            currency: 'INR',
            teamPurse: '1250000000.00',
            minimumSquadSize: 18,
            maximumSquadSize: 25,
            maximumOverseasPlayers: 8,
            maximumOverseasInXI: 4,
            bidIncrements: {
              mode: 'FIXED_EXACT',
              source: 'SYNTHETIC',
              tiers: [
                { below: 10000000, increment: 500000 },
              ],
              aboveLastTier: {
                mode: 'FIXED',
                increment: 1000000,
              },
            },
            eligibilityPolicy: {
              mode: 'FRESH_SQUAD',
            },
            sourceEvidence: {
              reference: 'synthetic-rulebook',
            },
          },
        }),
      );

      const reviewedDigest = calculateRulebookDigest({
        ...row,
        teamPurse: row.teamPurse.toFixed(2),
      });

      const review = {
        snapshotId: row.id,
        leagueId: row.leagueId,
        season: row.season,
        version: row.version,
        reviewedDigest,
        evidenceReference: 'synthetic-authorized-review',
      };

      const validation = new FreshSquadBusinessValidation({
        rulebook: review,
      });

      return {
        row,
        review,
        input: { id: row.id, reviewedDigest },
        publisher: new FreshSquadSnapshotPublisher(
          store,
          validation,
        ),
      };
    }

    async function datasetFixture(
      leagueId = `CP20-${randomUUID()}`,
      version = 1,
    ) {
      return guarded(async tx => {
        const dataset = await tx.auctionDataset.create({
          data: {
            id: randomUUID(),
            leagueId,
            season: 'SYNTHETIC',
            version,
            sourceEvidence: {
              reference: 'synthetic-dataset',
            },
          },
        });

        const team = await tx.auctionDatasetTeam.create({
          data: {
            datasetId: dataset.id,
            teamCode: 'TEST',
            teamName: 'Synthetic Team',
            sourceEvidence: {
              reference: 'synthetic-team',
            },
          },
        });

        const secondTeam = await tx.auctionDatasetTeam.create({
          data: {
            datasetId: dataset.id,
            teamCode: 'TEST2',
            teamName: 'Synthetic Second Team',
            sourceEvidence: {
              reference: 'synthetic-second-team',
            },
          },
        });

        const player = await tx.auctionDatasetPlayer.create({
          data: {
            datasetId: dataset.id,
            playerId,
            playerName: 'Synthetic Player',
            nationality: 'India',
            role: 'BATTER',
            classification: 'CAPPED',
            isOverseas: false,
            isIndianUncapped: false,
            historicalTeamCode: team.teamCode,
            isOfficialAuctionListed: true,
            basePrice: '5000000.00',
            priceSource: 'OFFICIAL',
            officialSerial: 1,
            officialSetNumber: 1,
            officialSetCode: 'TEST',
            sourceEvidence: {
              reference: 'synthetic-player',
            },
          },
        });

        const current = await tx.auctionDataset.findUniqueOrThrow({
          where: { id: dataset.id },
        });

        const reviewedDigest = calculateDatasetDigest(
          {
            ...current,
            freshSquadReady: true,
          },
          [{
            ...team,
            officialTotalSpent:
              team.officialTotalSpent?.toFixed(2) ?? null,
            officialRemainingPurse:
              team.officialRemainingPurse?.toFixed(2) ?? null,
          }, {
            ...secondTeam,
            officialTotalSpent:
              secondTeam.officialTotalSpent?.toFixed(2) ?? null,
            officialRemainingPurse:
              secondTeam.officialRemainingPurse?.toFixed(2) ?? null,
          }],
          [{
            ...player,
            basePrice: player.basePrice?.toFixed(2) ?? null,
            officialSalary:
              player.officialSalary?.toFixed(2) ?? null,
            officialRetentionDeduction:
              player.officialRetentionDeduction?.toFixed(2) ?? null,
          }],
        );

        const review = {
          snapshotId: current.id,
          leagueId: current.leagueId,
          season: current.season,
          version: current.version,
          expectedRevision: current.contentRevision,
          reviewedDigest,
          evidenceReference: 'synthetic-reviewed-dataset',
          expectedTeamCodes: [team.teamCode, secondTeam.teamCode],
          expectedEligiblePlayerIds: [playerId],
        };

        const validation = new FreshSquadBusinessValidation({
          dataset: review,
        });

        return {
          dataset: current,
          review,
          input: {
            id: current.id,
            reviewedDigest,
            expectedRevision: current.contentRevision,
          },
          publisher: new FreshSquadSnapshotPublisher(
            store,
            validation,
          ),
        };
      });
    }

    async function readRulebook(id: string) {
      return guarded(tx =>
        tx.auctionRulebook.findUniqueOrThrow({
          where: { id },
        }),
      );
    }

    async function readDataset(id: string) {
      return guarded(tx =>
        tx.auctionDataset.findUniqueOrThrow({
          where: { id },
        }),
      );
    }

    const repeatableRead = {
      isolationLevel: 'RepeatableRead' as const,
      maxWait: 5000,
      timeout: 15000,
    };

    async function publishedPair(
      leagueId = `CP20-${randomUUID()}`,
      version = 1,
    ) {
      const rulebook = await rulebookFixture(leagueId, version);
      const dataset = await datasetFixture(leagueId, version);

      await rulebook.publisher.publishRulebook(rulebook.input);
      await dataset.publisher.publishDataset(dataset.input);

      return {
        rulebook,
        dataset,
        scope: {
          leagueId,
          season: 'SYNTHETIC',
        },
      };
    }

    async function assertNoBoundDraft(
      scope: { leagueId: string; season: string },
    ) {
      const count = await guarded(tx =>
        tx.auction.count({
          where: {
            ...scope,
            format: 'FRESH_SQUAD',
          },
        }),
      );

      expect(count).toBe(0);
    }

    async function createBoundDraft(
      scope: { leagueId: string; season: string },
    ) {
      return guarded(
        tx => bindFreshSquadDraft(tx, {
          name: 'Synthetic Fresh Squad',
          ...scope,
        }),
        repeatableRead,
      );
    }


    const ownerId = randomUUID();

    function initializationStore(
      id: string,
      queueMode: 'ALL_PLAYERS' | 'SET_WISE' = 'ALL_PLAYERS',
      excludedPlayerIds: readonly string[] = [],
    ) {
      // Synthetic authorization for integration tests only.
      const authority: FreshSquadInitializationAuthority = {
        async authorizeAndLoadConfiguration(_tx, auctionId, actorId) {
          if (auctionId !== id || actorId !== ownerId) {
            return null;
          }

          return {
            selectedTeamCodes: ['TEST', 'TEST2'],
            excludedPlayerIds,
            queueMode,
          };
        },
      };

      return new PrismaFreshSquadInitializationStore(
        { $transaction: guarded } as unknown as
          ConstructorParameters<
            typeof PrismaFreshSquadInitializationStore
          >[0],
        authority,
      );
    }

    async function initializationFixture() {
      const pair = await publishedPair();
      const bound = await createBoundDraft(pair.scope);

      return {
        pair,
        id: bound.auction.id,
      };
    }

    async function inventory(auctionId: string) {
      return guarded(async tx => ({
        auction: await tx.auction.findUniqueOrThrow({
          where: { id: auctionId },
        }),
        teams: await tx.auctionTeam.findMany({
          where: { auctionId },
        }),
        players: await tx.auctionPlayer.findMany({
          where: { auctionId },
          orderBy: { queueOrder: 'asc' },
        }),
        allocations: await tx.auctionPlayerAllocation.count({
          where: { auctionId },
        }),
        retained: await tx.auctionRetainedPlayer.count({
          where: { auctionId },
        }),
        bids: await tx.bid.count({
          where: { auctionId },
        }),
      }));
    }

    async function assertEmpty(id: string) {
      const saved = await inventory(id);

      expect(saved.teams).toHaveLength(0);
      expect(saved.players).toHaveLength(0);
      expect(saved.allocations).toBe(0);
      expect(saved.retained).toBe(0);
      expect(saved.bids).toBe(0);
      expect(saved.auction.status).toBe('DRAFT');
    }


    async function createActor(
      verified = true,
      lifetimeMs = 600000,
    ) {
      const userId = randomUUID();
      const sessionId = randomUUID();
      const username = 'auc' + userId.replace(/-/g, '').slice(0, 12);
      const now = Date.now();
      const created = new Date(now - 120000);
      const expires = new Date(now + lifetimeMs);

      await guarded(async tx => {
        await tx.user.create({
          data: {
            id: userId,
            fullName: 'Auction security fixture',
            username,
            usernameNormalized: username,
            email: `${username}@example.invalid`,
            passwordHash: null,
            emailVerifiedAt: verified ? created : null,
          },
        });

        await tx.authSession.create({
          data: {
            id: sessionId,
            userId,
            refreshTokenHash: randomBytes(32).toString('hex'),
            expiresAt: expires,
            revokedAt: null,
            lastUsedAt: created,
            createdAt: created,
            updatedAt: created,
            browserContextId: null,
            refreshCookieSlot: randomBytes(32).toString('hex'),
            refreshGeneration: 1n,
            isContextAuthoritative: false,
            creationOperationId: null,
          },
        });
      });

      // Synthetic authentication evidence at the internal boundary.
      // User and session validation below uses actual PostgreSQL.
      const evidence = {
        identity: {
          userId,
          sessionId,
          expiresAt: Math.floor(Date.now() / 1000) + 600,
        },
        session: { userId, sessionId },
      } as AuthenticatedSession;

      return { userId, sessionId, evidence };
    }

    async function secureFixture(
      verified = true,
      lifetimeMs = 600000,
    ) {
      const f = await initializationFixture();
      const actor = await createActor(verified, lifetimeMs);

      await guarded(tx => tx.auction.update({
        where: { id: f.id },
        data: { hostUserId: actor.userId },
      }));

      return { ...f, actor };
    }

    const secureClient = {
      $transaction: guarded,
    } as unknown as Parameters<
      typeof initializeAuthorizedFreshSquadDraft
    >[0];

    async function runSecure(
      id: string,
      evidence: AuthenticatedSession,
      queueMode: 'ALL_PLAYERS' | 'SET_WISE' = 'ALL_PLAYERS',
    ) {
      return initializeAuthorizedFreshSquadDraft(
        secureClient,
        evidence,
        id,
        async (tx, auctionId) => {
          const auction = await tx.auction.findUniqueOrThrow({
            where: { id: auctionId },
            select: { selectedTeams: true },
          });

          if (!Array.isArray(auction.selectedTeams) ||
              !auction.selectedTeams.every(v => typeof v === 'string')) {
            return null;
          }

          return {
            selectedTeamCodes: auction.selectedTeams as string[],
            excludedPlayerIds: [],
            queueMode,
          };
        },
      );
    }


    function configuration(
      queueMode: 'ALL_PLAYERS' | 'SET_WISE' = 'ALL_PLAYERS',
    ) {
      return {
        selectedTeamCodes: ['TEST', 'TEST2'],
        excludedPlayerIds: [],
        queueMode,
      };
    }

    async function saveConfiguration(
      id: string,
      evidence: AuthenticatedSession,
      queueMode: 'ALL_PLAYERS' | 'SET_WISE' = 'ALL_PLAYERS',
    ) {
      return saveAuthorizedFreshSquadConfiguration(
        secureClient,
        evidence,
        id,
        configuration(queueMode),
      );
    }

    async function initializePersistent(
      id: string,
      evidence: AuthenticatedSession,
    ) {
      return initializePersistentFreshSquadDraft(
        secureClient,
        evidence,
        id,
      );
    }

    async function readPersistent(id: string) {
      return guarded(tx =>
        tx.auction.findUniqueOrThrow({
          where: { id },
          select: {
            id: true,
            hostUserId: true,
            status: true,
            phase: true,
            selectedTeams: true,
            excludedPlayerIds: true,
            queueMode: true,
            configurationLockedAt: true,
            rulebookId: true,
            datasetId: true,
          },
        }),
      );
    }

    async function assertUnlockedEmpty(id: string) {
      await assertEmpty(id);

      const row = await readPersistent(id);

      expect(row.configurationLockedAt).toBeNull();
      expect(row.status).toBe('DRAFT');
      expect(row.phase).toBe('IDLE');
    }

    async function assertInitialized(id: string) {
      const row = await readPersistent(id);

      expect(row.configurationLockedAt)
        .toBeInstanceOf(Date);

      expect(row.status).toBe('DRAFT');
      expect(row.phase).toBe('IDLE');

      const counts = await guarded(async tx => ({
        teams: await tx.auctionTeam.count({
          where: { auctionId: id },
        }),
        players: await tx.auctionPlayer.count({
          where: { auctionId: id },
        }),
        allocations: await tx.auctionPlayerAllocation.count({
          where: { auctionId: id },
        }),
        retained: await tx.auctionRetainedPlayer.count({
          where: { auctionId: id },
        }),
        bids: await tx.bid.count({
          where: { auctionId: id },
        }),
      }));

      expect(counts).toEqual({
        teams: 2,
        players: 1,
        allocations: 1,
        retained: 0,
        bids: 0,
      });

      const teams = await guarded(tx =>
        tx.auctionTeam.findMany({
          where: { auctionId: id },
        }),
      );

      for (const team of teams) {
        expect(team.remainingPurse.toString())
          .toBe(team.totalPurse.toString());

        expect(team.retentionDeduction.toString())
          .toBe('0');
      }
    }

    it.each(['ALL_PLAYERS', 'SET_WISE'] as const)(
      'persists and initializes %s configuration',
      async queueMode => {
        const f = await secureFixture();

        const before = await readPersistent(f.id);

        await saveConfiguration(
          f.id,
          f.actor.evidence,
          queueMode,
        );

        const configured = await readPersistent(f.id);

        expect(configured.queueMode).toBe(queueMode);
        expect(configured.excludedPlayerIds).toEqual([]);
        expect(configured.configurationLockedAt).toBeNull();

        await initializePersistent(
          f.id,
          f.actor.evidence,
        );

        await assertInitialized(f.id);

        const after = await readPersistent(f.id);

        expect(after.queueMode).toBe(queueMode);
        expect(after.rulebookId).toBe(before.rulebookId);
        expect(after.datasetId).toBe(before.datasetId);
        expect(after.hostUserId).toBe(f.actor.userId);
      },
    );

    it('rejects initialization without saved configuration', async () => {
      const f = await secureFixture();

      await expect(
        initializePersistent(f.id, f.actor.evidence),
      ).rejects.toThrow();

      await assertUnlockedEmpty(f.id);
    });

    it('permits configuration edits before initialization', async () => {
      const f = await secureFixture();

      await saveConfiguration(
        f.id, f.actor.evidence, 'ALL_PLAYERS',
      );

      await saveConfiguration(
        f.id, f.actor.evidence, 'SET_WISE',
      );

      const row = await readPersistent(f.id);

      expect(row.queueMode).toBe('SET_WISE');
      expect(row.configurationLockedAt).toBeNull();

      await assertUnlockedEmpty(f.id);
    });

    it('rejects a verified non-host configuration edit', async () => {
      const f = await secureFixture();
      const outsider = await createActor();

      const before = await readPersistent(f.id);

      await expect(
        saveConfiguration(f.id, outsider.evidence),
      ).rejects.toThrow();

      expect(await readPersistent(f.id)).toEqual(before);

      await assertUnlockedEmpty(f.id);
    });

    it('rejects non-host initialization', async () => {
      const f = await secureFixture();
      const outsider = await createActor();

      await saveConfiguration(f.id, f.actor.evidence);

      const before = await readPersistent(f.id);

      await expect(
        initializePersistent(f.id, outsider.evidence),
      ).rejects.toThrow();

      expect(await readPersistent(f.id)).toEqual(before);

      await assertUnlockedEmpty(f.id);
    });

    it('rejects unverified host configuration', async () => {
      const f = await secureFixture(false);

      await expect(
        saveConfiguration(f.id, f.actor.evidence),
      ).rejects.toThrow();

      await assertUnlockedEmpty(f.id);
    });

    it('rejects revoked-session initialization', async () => {
      const f = await secureFixture();

      await saveConfiguration(f.id, f.actor.evidence);

      await guarded(tx =>
        tx.authSession.update({
          where: { id: f.actor.sessionId },
          data: { revokedAt: new Date() },
        }),
      );

      await expect(
        initializePersistent(f.id, f.actor.evidence),
      ).rejects.toThrow();

      await assertUnlockedEmpty(f.id);
    });

    it('rejects teams outside the bound dataset', async () => {
      const f = await secureFixture();

      const before = await readPersistent(f.id);

      await expect(
        saveAuthorizedFreshSquadConfiguration(
          secureClient,
          f.actor.evidence,
          f.id,
          {
            ...configuration(),
            selectedTeamCodes: ['TEST', 'UNKNOWN'],
          },
        ),
      ).rejects.toThrow();

      expect(await readPersistent(f.id)).toEqual(before);

      await assertUnlockedEmpty(f.id);
    });

    it('rejects unknown player exclusions', async () => {
      const f = await secureFixture();

      const before = await readPersistent(f.id);

      await expect(
        saveAuthorizedFreshSquadConfiguration(
          secureClient,
          f.actor.evidence,
          f.id,
          {
            ...configuration(),
            excludedPlayerIds: [randomUUID()],
          },
        ),
      ).rejects.toThrow();

      expect(await readPersistent(f.id)).toEqual(before);

      await assertUnlockedEmpty(f.id);
    });

    it('rejects configuration edits after initialization', async () => {
      const f = await secureFixture();

      await saveConfiguration(f.id, f.actor.evidence);

      await initializePersistent(f.id, f.actor.evidence);

      const before = await readPersistent(f.id);

      await expect(
        saveConfiguration(
          f.id, f.actor.evidence, 'SET_WISE',
        ),
      ).rejects.toThrow();

      expect(await readPersistent(f.id)).toEqual(before);

      await assertInitialized(f.id);
    });

    it('rejects repeated initialization', async () => {
      const f = await secureFixture();

      await saveConfiguration(f.id, f.actor.evidence);

      await initializePersistent(f.id, f.actor.evidence);

      const before = await readPersistent(f.id);

      await expect(
        initializePersistent(f.id, f.actor.evidence),
      ).rejects.toThrow();

      expect(await readPersistent(f.id)).toEqual(before);

      await assertInitialized(f.id);
    });

    it('permits exactly one concurrent initialization', async () => {
      const f = await secureFixture();

      await saveConfiguration(f.id, f.actor.evidence);

      const results = await Promise.allSettled([
        initializePersistent(f.id, f.actor.evidence),
        initializePersistent(f.id, f.actor.evidence),
      ]);

      expect(
        results.filter(r => r.status === 'fulfilled'),
      ).toHaveLength(1);

      expect(
        results.filter(r => r.status === 'rejected'),
      ).toHaveLength(1);

      await assertInitialized(f.id);
    });

    it('rolls back lock and inventory after a real player write', async () => {
      const f = await secureFixture();

      await saveConfiguration(f.id, f.actor.evidence);

      const before = await readPersistent(f.id);

      let playerWriteCompleted = false;

      const failingClient = {
        $transaction: async (
          operation: (tx: Tx) => Promise<unknown>,
          options?: {
            maxWait?: number;
            timeout?: number;
            isolationLevel?: Prisma.TransactionIsolationLevel;
          },
        ) => guarded(async tx => {
          const wrapped = new Proxy(tx, {
            get(target, key) {
              if (key === 'auctionPlayer') {
                return new Proxy(target.auctionPlayer, {
                  get(delegate, method) {
                    if (method === 'createMany') {
                      return async (
                        args: Parameters<
                          typeof delegate.createMany
                        >[0],
                      ) => {
                        const result =
                          await delegate.createMany(args);

                        expect(result.count).toBe(1);

                        playerWriteCompleted = true;

                        throw new Error(
                          'Injected failure after player write',
                        );
                      };
                    }

                    const value = Reflect.get(
                      delegate, method, delegate,
                    );

                    return typeof value === 'function'
                      ? value.bind(delegate)
                      : value;
                  },
                });
              }

              const value = Reflect.get(target, key, target);

              return typeof value === 'function'
                ? value.bind(target)
                : value;
            },
          });

          return operation(wrapped);
        }, options),
      } as unknown as typeof secureClient;

      await expect(
        initializePersistentFreshSquadDraft(
          failingClient,
          f.actor.evidence,
          f.id,
        ),
      ).rejects.toThrow(
        'Injected failure after player write',
      );

      expect(playerWriteCompleted).toBe(true);

      expect(await readPersistent(f.id)).toEqual(before);

      await assertUnlockedEmpty(f.id);
    });

    function customFreshConfiguration() {
      return {
        teams: [
          { teamCode: 'A', teamName: 'Alpha' },
          { teamCode: 'B', teamName: 'Beta' },
        ],
        players: [
          {
            name: 'Synthetic Custom Player',
            role: 'BATTER',
            basePrice: '100.00',
          },
        ],
        currency: 'INR',
        teamPurse: '1000.00',
        minimumSquadSize: 1,
        maximumSquadSize: 4,
        queueMode: 'ALL_PLAYERS',
        bidIncrements: {
          mode: 'FIXED',
          increment: '10.00',
        },
      };
    }

    it('creates, loads and revision-protects a Custom Fresh Squad draft', async () => {
      const actor = await createActor();

      const created = await createAuthorizedCustomFreshSquadDraft(
        secureClient,
        actor.evidence,
        'Custom Fresh Squad',
        'PRIVATE',
        customFreshConfiguration(),
      );

      expect(created.revision).toBe(1);

      expect(created.payload).toMatchObject({
        mode: 'CUSTOM',
        format: 'FRESH_SQUAD',
      });

      const id = created.auctionId;

      const loaded = await loadAuthorizedCustomFreshSquadDraft(
        secureClient, actor.evidence, id,
      );

      expect(loaded).toEqual(created);

      const saved = await saveAuthorizedCustomFreshSquadDraft(
        secureClient, actor.evidence, id, 1,
        {
          ...customFreshConfiguration(),
          teamPurse: '2000.00',
        },
      );

      expect(saved.revision).toBe(2);
      expect(saved.contentDigest).not.toBe(created.contentDigest);
      expect(saved.payload.teamPurse).toBe('2000.00');

      await expect(saveAuthorizedCustomFreshSquadDraft(
        secureClient, actor.evidence, id, 1,
        customFreshConfiguration(),
      )).rejects.toThrow();

      const state = await inventory(id);

      expect(state.auction.status).toBe('DRAFT');
      expect(state.auction.configurationLockedAt).toBeNull();
      expect(state.auction.queueFinalizedAt).toBeNull();
      expect(state.teams).toHaveLength(0);
      expect(state.players).toHaveLength(0);
      expect(state.retained).toBe(0);

      await expect(guarded(tx =>
        tx.auction.updateMany({
          where: { id },
          data: { status: 'ACTIVE' },
        }),
      )).rejects.toThrow();

      await expect(guarded(tx => tx.$executeRaw`
        DELETE FROM public."AuctionCustomFreshSquadDraft"
        WHERE "auctionId" = ${id}::uuid
      `)).rejects.toThrow(
        'Custom Fresh Squad draft deletion is not enabled',
      );
    });

    it('rejects nonhost and unverified Custom Fresh Squad draft mutations', async () => {
      const actor = await createActor();
      const other = await createActor();
      const unverified = await createActor(false);

      await expect(createAuthorizedCustomFreshSquadDraft(
        secureClient, unverified.evidence,
        'Unverified Draft', 'PRIVATE',
        customFreshConfiguration(),
      )).rejects.toThrow();

      const created = await createAuthorizedCustomFreshSquadDraft(
        secureClient, actor.evidence,
        'Host Draft', 'PRIVATE',
        customFreshConfiguration(),
      );

      await expect(saveAuthorizedCustomFreshSquadDraft(
        secureClient, other.evidence,
        created.auctionId, 1,
        customFreshConfiguration(),
      )).rejects.toThrow();

      await expect(loadAuthorizedCustomFreshSquadDraft(
        secureClient, other.evidence, created.auctionId,
      )).rejects.toThrow();
    });

    it('permits only one competing Fresh Squad draft revision', async () => {
      const actor = await createActor();

      const created = await createAuthorizedCustomFreshSquadDraft(
        secureClient, actor.evidence,
        'Concurrent Draft', 'PRIVATE',
        customFreshConfiguration(),
      );

      const outcomes = await Promise.allSettled([
        saveAuthorizedCustomFreshSquadDraft(
          secureClient, actor.evidence,
          created.auctionId, 1,
          { ...customFreshConfiguration(), teamPurse: '2000.00' },
        ),
        saveAuthorizedCustomFreshSquadDraft(
          secureClient, actor.evidence,
          created.auctionId, 1,
          { ...customFreshConfiguration(), teamPurse: '3000.00' },
        ),
      ]);

      expect(outcomes.filter(x => x.status === 'fulfilled'))
        .toHaveLength(1);

      expect(outcomes.filter(x => x.status === 'rejected'))
        .toHaveLength(1);

      const stored = await loadAuthorizedCustomFreshSquadDraft(
        secureClient, actor.evidence, created.auctionId,
      );

      expect(stored.revision).toBe(2);
    });

    it('fails closed when a Custom Fresh Squad draft digest is corrupted', async () => {
      const actor = await createActor();

      const created = await createAuthorizedCustomFreshSquadDraft(
        secureClient, actor.evidence,
        'Digest Probe Draft', 'PRIVATE',
        customFreshConfiguration(),
      );

      await guarded(tx => tx.$executeRaw`
        UPDATE public."AuctionCustomFreshSquadDraft"
        SET "revision" = "revision" + 1,
            "contentDigest" = repeat('a', 64)
        WHERE "auctionId" = ${created.auctionId}::uuid
      `);

      await expect(loadAuthorizedCustomFreshSquadDraft(
        secureClient, actor.evidence, created.auctionId,
      )).rejects.toThrow(
        'Custom Fresh Squad draft unavailable, stale or inconsistent.',
      );
    });

    it('preserves the database activation restriction', async () => {
      const f = await secureFixture();

      await saveConfiguration(f.id, f.actor.evidence);

      await initializePersistent(f.id, f.actor.evidence);

      await expect(
        guarded(tx =>
          tx.auction.update({
            where: { id: f.id },
            data: { status: 'ACTIVE' },
          }),
        ),
      ).rejects.toThrow();

      await assertInitialized(f.id);
    });




    it.each(['ALL_PLAYERS', 'SET_WISE'] as const)(
      'activates Existing League Fresh Squad atomically and blocks invalid transitions in %s mode',
      async mode => {
        const f = await secureFixture();
        await saveConfiguration(f.id, f.actor.evidence, mode);
        await initializePersistent(f.id, f.actor.evidence);

        // Premature activation before queue finalization must fail.
        await expect(
          activateAuthorizedFreshSquadAuction(
            secureClient,
            f.actor.evidence,
            f.id,
          ),
        ).rejects.toThrow();

        await finalizeAuthorizedFreshSquadQueue(
          secureClient,
          f.actor.evidence,
          f.id,
        );

        const before = await inventory(f.id);
        expect(before.auction.status).toBe('DRAFT');
        expect(before.auction.phase).toBe('IDLE');
        expect(before.auction.queueFinalizedAt).not.toBeNull();

        // Nonhost activation rejected.
        const other = await createActor();
        await expect(
          activateAuthorizedFreshSquadAuction(
            secureClient,
            other.evidence,
            f.id,
          ),
        ).rejects.toThrow();
        expect((await inventory(f.id)).auction.status).toBe('DRAFT');

        // Rollback after injected post-activation failure leaves DRAFT/IDLE intact.
        const failingClient = {
          $transaction: <T>(
            work: (tx: Tx) => Promise<T>,
            options?: {
              maxWait?: number;
              timeout?: number;
              isolationLevel?: Prisma.TransactionIsolationLevel;
            },
          ) =>
            guarded(async tx => {
              await work(tx);
              throw new Error('Injected EL Fresh post-activation failure');
            }, options),
        } as unknown as typeof secureClient;

        await expect(
          activateAuthorizedFreshSquadAuction(
            failingClient,
            f.actor.evidence,
            f.id,
          ),
        ).rejects.toThrow('Injected EL Fresh post-activation failure');
        expect((await inventory(f.id)).auction).toEqual(before.auction);
        expect((await inventory(f.id)).players).toEqual(before.players);

        // Authorized activation succeeds atomically.
        const result = await activateAuthorizedFreshSquadAuction(
          secureClient,
          f.actor.evidence,
          f.id,
        );
        expect(result.status).toBe('ACTIVE');
        expect(result.queueMode).toBe(mode);
        expect(result.datasetId).toBe(f.pair.dataset.dataset.id);
        expect(result.rulebookId).toBe(f.pair.rulebook.row.id);

        const after = await inventory(f.id);
        expect(after.auction.status).toBe('ACTIVE');
        expect(after.teams).toEqual(before.teams);
        expect(after.allocations).toBe(before.allocations);
        expect(after.retained).toBe(0);
        expect(after.bids).toBe(0);

        if (mode === 'ALL_PLAYERS') {
          expect(result.phase).toBe('BIDDING');
          expect(result.currentSetNumber).toBeNull();
          expect(result.preparationEndsAt).toBeNull();
          expect(result.livePlayerId).toBe(before.players[0]!.id);
          expect(after.auction.phase).toBe('BIDDING');
          expect(after.players[0]!.status).toBe('LIVE');
          expect(
            after.players[0]!.biddingEndsAt!.getTime() -
              after.players[0]!.biddingStartedAt!.getTime(),
          ).toBe(15_000);
          expect(after.players.slice(1).every(p => p.status === 'QUEUED')).toBe(true);
        } else {
          expect(result.phase).toBe('SET_PREPARATION');
          expect(result.currentSetNumber).toBe(1);
          expect(result.livePlayerId).toBeNull();
          expect(result.preparationEndsAt).not.toBeNull();
          expect(after.auction.phase).toBe('SET_PREPARATION');
          expect(after.players.every(p => p.status === 'QUEUED')).toBe(true);
        }

        // Duplicate activation rejected.
        await expect(
          activateAuthorizedFreshSquadAuction(
            secureClient,
            f.actor.evidence,
            f.id,
          ),
        ).rejects.toThrow();

        // Direct illegal DB transitions (COMPLETED, PAUSED, SOLD) rejected.
        await expect(guarded(tx =>
          tx.auction.update({
            where: { id: f.id },
            data: { status: 'COMPLETED', phase: 'FINISHED' },
          }),
        )).rejects.toThrow();

        await expect(guarded(tx =>
          tx.auction.update({
            where: { id: f.id },
            data: { status: 'PAUSED' },
          }),
        )).rejects.toThrow();

        await expect(guarded(tx =>
          tx.auctionPlayer.update({
            where: { id: after.players[0]!.id },
            data: { status: 'SOLD', teamId: after.teams[0]!.id, soldPrice: after.players[0]!.basePrice },
          }),
        )).rejects.toThrow();
      },
    );

    it.each(['ALL_PLAYERS', 'SET_WISE'] as const)(
      'activates Custom Fresh Squad atomically and blocks invalid transitions in %s mode',
      async mode => {
        const f = await customFreshMaterializationFixture(mode);

        await f.initialize();

        const id = f.created.auctionId;
        const initial = await inventory(id);

        const groups = mode === 'SET_WISE'
          ? [{
              setName: 'Opening Set',
              playerIds: initial.players.map(row => row.playerId),
            }]
          : undefined;

        await finalizeAuthorizedCustomFreshSquadQueue(
          secureClient,
          f.host.evidence,
          id,
          groups,
        );

        const before = await inventory(id);
        expect(before.auction.status).toBe('DRAFT');
        expect(before.auction.phase).toBe('IDLE');
        expect(before.auction.queueFinalizedAt).not.toBeNull();

        // Unauthorized nonhost activation rejected with zero mutation.
        const other = await createActor();
        await expect(
          activateAuthorizedCustomFreshSquadAuction(
            secureClient,
            other.evidence,
            id,
          ),
        ).rejects.toThrow();
        expect((await inventory(id)).auction.status).toBe('DRAFT');

        // Rollback after injected post-activation failure leaves DRAFT/IDLE intact.
        const failingClient = {
          $transaction: <T>(
            work: (tx: Tx) => Promise<T>,
            options?: {
              maxWait?: number;
              timeout?: number;
              isolationLevel?: Prisma.TransactionIsolationLevel;
            },
          ) =>
            guarded(async tx => {
              await work(tx);
              throw new Error('Injected post-activation failure');
            }, options),
        } as unknown as typeof secureClient;

        await expect(
          activateAuthorizedCustomFreshSquadAuction(
            failingClient,
            f.host.evidence,
            id,
          ),
        ).rejects.toThrow('Injected post-activation failure');

        const rolledBack = await inventory(id);
        expect(rolledBack.auction).toEqual(before.auction);
        expect(rolledBack.players).toEqual(before.players);
        expect(rolledBack.teams).toEqual(before.teams);

        // Authorized activation succeeds atomically.
        const result = await activateAuthorizedCustomFreshSquadAuction(
          secureClient,
          f.host.evidence,
          id,
        );

        expect(result.status).toBe('ACTIVE');
        expect(result.queueMode).toBe(mode);
        expect(result.datasetId).toBeNull();
        expect(result.rulebookId).toBeNull();

        const after = await inventory(id);
        expect(after.auction.status).toBe('ACTIVE');
        expect(after.teams).toEqual(before.teams);
        expect(after.allocations).toBe(before.allocations);
        expect(after.retained).toBe(0);
        expect(after.bids).toBe(0);

        if (mode === 'ALL_PLAYERS') {
          expect(result.phase).toBe('BIDDING');
          expect(result.currentSetNumber).toBeNull();
          expect(result.preparationEndsAt).toBeNull();
          expect(result.livePlayerId).toBe(before.players[0]!.id);
          expect(after.auction.phase).toBe('BIDDING');
          expect(after.players[0]!.status).toBe('LIVE');
          expect(
            after.players[0]!.biddingEndsAt!.getTime() -
              after.players[0]!.biddingStartedAt!.getTime(),
          ).toBe(15_000);
          expect(after.players.slice(1).every(p => p.status === 'QUEUED')).toBe(true);
        } else {
          expect(result.phase).toBe('SET_PREPARATION');
          expect(result.currentSetNumber).toBe(1);
          expect(result.livePlayerId).toBeNull();
          expect(result.preparationEndsAt).not.toBeNull();
          expect(after.auction.phase).toBe('SET_PREPARATION');
          expect(after.players.every(p => p.status === 'QUEUED')).toBe(true);
        }

        // Duplicate activation must fail.
        await expect(
          activateAuthorizedCustomFreshSquadAuction(
            secureClient,
            f.host.evidence,
            id,
          ),
        ).rejects.toThrow();

        // Direct illegal DB transitions (COMPLETED, PAUSED, SOLD, config tamper) must fail.
        await expect(guarded(tx =>
          tx.auction.update({
            where: { id },
            data: { status: 'COMPLETED', phase: 'FINISHED' },
          }),
        )).rejects.toThrow();

        await expect(guarded(tx =>
          tx.auction.update({
            where: { id },
            data: { status: 'PAUSED' },
          }),
        )).rejects.toThrow();

        await expect(guarded(tx =>
          tx.auctionPlayer.update({
            where: { id: after.players[0]!.id },
            data: { status: 'SOLD', teamId: after.teams[0]!.id, soldPrice: after.players[0]!.basePrice },
          }),
        )).rejects.toThrow();

        await expect(guarded(tx =>
          tx.auction.update({
            where: { id },
            data: { name: 'Tampered Active Name' },
          }),
        )).rejects.toThrow();
      },
    );

    it('rejects incomplete or invalid Fresh Squad opening states at commit time', async () => {
      // --- Existing League Fresh Squad: ALL_PLAYERS ---
      const elAll = await secureFixture();
      await saveConfiguration(elAll.id, elAll.actor.evidence, 'ALL_PLAYERS');
      await initializePersistent(elAll.id, elAll.actor.evidence);
      await finalizeAuthorizedFreshSquadQueue(secureClient, elAll.actor.evidence, elAll.id);
      const elAllBefore = await inventory(elAll.id);

      // 1. Parent DRAFT/IDLE -> ACTIVE/IDLE committed without opening phase.
      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: elAll.id }, data: { status: 'ACTIVE' } });
      })).rejects.toThrow(/Invalid All Players opening state/);
      expect((await inventory(elAll.id)).auction.status).toBe('DRAFT');

      // 2. ALL_PLAYERS committed in BIDDING without first LIVE player.
      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: elAll.id }, data: { status: 'ACTIVE' } });
        await tx.auction.update({ where: { id: elAll.id }, data: { phase: 'BIDDING' } });
      })).rejects.toThrow(/Invalid All Players opening state/);

      // 3. ALL_PLAYERS committed with wrong bidding duration (30s instead of 15s).
      const start = new Date();
      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: elAll.id }, data: { status: 'ACTIVE' } });
        await tx.auctionPlayer.update({
          where: { id: elAllBefore.players[0]!.id },
          data: {
            status: 'LIVE',
            biddingStartedAt: start,
            biddingEndsAt: new Date(start.getTime() + 30_000),
          },
        });
        await tx.auction.update({ where: { id: elAll.id }, data: { phase: 'BIDDING' } });
      })).rejects.toThrow(/Invalid All Players opening state/);

      // 4. ALL_PLAYERS with missing/invalid timer metadata (null biddingEndsAt)
      //    is rejected immediately by the existing draft-pool guard.
      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: elAll.id }, data: { status: 'ACTIVE' } });
        await tx.auctionPlayer.update({
          where: { id: elAllBefore.players[0]!.id },
          data: {
            status: 'LIVE',
            biddingStartedAt: start,
            biddingEndsAt: null,
          },
        });
        await tx.auction.update({ where: { id: elAll.id }, data: { phase: 'BIDDING' } });
      })).rejects.toThrow(/Formatted auction pool must remain in draft state/);

      // 5. ALL_PLAYERS committed in wrong opening phase (SET_PREPARATION).
      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: elAll.id }, data: { status: 'ACTIVE' } });
        await tx.auction.update({
          where: { id: elAll.id },
          data: {
            phase: 'SET_PREPARATION',
            currentSetNumber: 1,
            preparationEndsAt: new Date(Date.now() + 60_000),
          },
        });
      })).rejects.toThrow(/Invalid All Players opening state/);

      // 6. ALL_PLAYERS committed with unexpected set metadata (currentSetNumber set).
      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: elAll.id }, data: { status: 'ACTIVE' } });
        await tx.auctionPlayer.update({
          where: { id: elAllBefore.players[0]!.id },
          data: {
            status: 'LIVE',
            biddingStartedAt: start,
            biddingEndsAt: new Date(start.getTime() + 15_000),
          },
        });
        await tx.auction.update({
          where: { id: elAll.id },
          data: { phase: 'BIDDING', currentSetNumber: 1 },
        });
      })).rejects.toThrow(/Invalid All Players opening state/);

      // Parent remains cleanly in DRAFT/IDLE after every rolled-back attempt.
      expect((await inventory(elAll.id)).auction).toEqual(elAllBefore.auction);
      expect((await inventory(elAll.id)).players).toEqual(elAllBefore.players);

      // --- Existing League Fresh Squad: SET_WISE ---
      const elSet = await secureFixture();
      await saveConfiguration(elSet.id, elSet.actor.evidence, 'SET_WISE');
      await initializePersistent(elSet.id, elSet.actor.evidence);
      await finalizeAuthorizedFreshSquadQueue(secureClient, elSet.actor.evidence, elSet.id);
      const elSetBefore = await inventory(elSet.id);

      // 7. SET_WISE committed in ACTIVE/IDLE without opening phase.
      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: elSet.id }, data: { status: 'ACTIVE' } });
      })).rejects.toThrow(/Invalid Set-wise opening state/);

      // 8. SET_WISE committed in wrong phase (BIDDING).
      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: elSet.id }, data: { status: 'ACTIVE' } });
        await tx.auction.update({ where: { id: elSet.id }, data: { phase: 'BIDDING' } });
      })).rejects.toThrow(/Invalid Set-wise opening state/);

      // 9. SET_WISE committed with wrong set number (2 instead of 1).
      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: elSet.id }, data: { status: 'ACTIVE' } });
        await tx.auction.update({
          where: { id: elSet.id },
          data: {
            phase: 'SET_PREPARATION',
            currentSetNumber: 2,
            preparationEndsAt: new Date(Date.now() + 60_000),
          },
        });
      })).rejects.toThrow(/Invalid Set-wise opening state/);

      // 10. SET_WISE committed with expired or excessive preparationEndsAt.
      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: elSet.id }, data: { status: 'ACTIVE' } });
        await tx.auction.update({
          where: { id: elSet.id },
          data: {
            phase: 'SET_PREPARATION',
            currentSetNumber: 1,
            preparationEndsAt: new Date(Date.now() - 5_000),
          },
        });
      })).rejects.toThrow(/Invalid Set-wise opening state/);

      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: elSet.id }, data: { status: 'ACTIVE' } });
        await tx.auction.update({
          where: { id: elSet.id },
          data: {
            phase: 'SET_PREPARATION',
            currentSetNumber: 1,
            preparationEndsAt: new Date(Date.now() + 120_000),
          },
        });
      })).rejects.toThrow(/Invalid Set-wise opening state/);

      // 11. SET_WISE committed with a LIVE player.
      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: elSet.id }, data: { status: 'ACTIVE' } });
        await tx.auctionPlayer.update({
          where: { id: elSetBefore.players[0]!.id },
          data: {
            status: 'LIVE',
            biddingStartedAt: start,
            biddingEndsAt: new Date(start.getTime() + 15_000),
          },
        });
        await tx.auction.update({
          where: { id: elSet.id },
          data: {
            phase: 'SET_PREPARATION',
            currentSetNumber: 1,
            preparationEndsAt: new Date(Date.now() + 60_000),
          },
        });
      })).rejects.toThrow(/Invalid Set-wise opening state/);

      expect((await inventory(elSet.id)).auction).toEqual(elSetBefore.auction);

      // --- Custom Fresh Squad: ALL_PLAYERS (multi-player) commit-time checks ---
      const cf = await customFreshMaterializationFixture('ALL_PLAYERS');
      await cf.initialize();
      const cfId = cf.created.auctionId;
      await finalizeAuthorizedCustomFreshSquadQueue(secureClient, cf.host.evidence, cfId);
      const cfBefore = await inventory(cfId);
      expect(cfBefore.players.length).toBeGreaterThanOrEqual(2);

      // 12. Custom Fresh ALL_PLAYERS incomplete ACTIVE/IDLE commit rejected.
      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: cfId }, data: { status: 'ACTIVE' } });
      })).rejects.toThrow(/Invalid All Players opening state/);

      // 13. ALL_PLAYERS with LIVE player at wrong position (queueOrder = 2)
      //     is rejected immediately by the existing scoped allocation guard.
      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: cfId }, data: { status: 'ACTIVE' } });
        await tx.auctionPlayer.update({
          where: { id: cfBefore.players[1]!.id },
          data: {
            status: 'LIVE',
            biddingStartedAt: start,
            biddingEndsAt: new Date(start.getTime() + 15_000),
          },
        });
        await tx.auction.update({ where: { id: cfId }, data: { phase: 'BIDDING' } });
      })).rejects.toThrow(/Scoped Custom Fresh Squad allocation is immutable/);

      // 14. ALL_PLAYERS with multiple LIVE players is rejected immediately by
      //     the existing scoped allocation guard.
      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: cfId }, data: { status: 'ACTIVE' } });
        for (const p of cfBefore.players.slice(0, 2)) {
          await tx.auctionPlayer.update({
            where: { id: p.id },
            data: {
              status: 'LIVE',
              biddingStartedAt: start,
              biddingEndsAt: new Date(start.getTime() + 15_000),
            },
          });
        }
        await tx.auction.update({ where: { id: cfId }, data: { phase: 'BIDDING' } });
      })).rejects.toThrow(/Scoped Custom Fresh Squad allocation is immutable/);

      // 15. Completing the opening phase and then reverting to IDLE within the
      //     same transaction is blocked immediately by the parent guard.
      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: cfId }, data: { status: 'ACTIVE' } });
        await tx.auctionPlayer.update({
          where: { id: cfBefore.players[0]!.id },
          data: {
            status: 'LIVE',
            biddingStartedAt: start,
            biddingEndsAt: new Date(start.getTime() + 15_000),
          },
        });
        await tx.auction.update({ where: { id: cfId }, data: { phase: 'BIDDING' } });
        await tx.auction.update({ where: { id: cfId }, data: { phase: 'IDLE' } });
      })).rejects.toThrow(/Materialized Custom Fresh Squad is immutable/);

      // 16. Completing a valid opening state and then tampering with the LIVE
      //     player's bidding duration before commit is blocked immediately by
      //     the existing draft-pool guard.
      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: elAll.id }, data: { status: 'ACTIVE' } });
        await tx.auctionPlayer.update({
          where: { id: elAllBefore.players[0]!.id },
          data: {
            status: 'LIVE',
            biddingStartedAt: start,
            biddingEndsAt: new Date(start.getTime() + 15_000),
          },
        });
        await tx.auction.update({ where: { id: elAll.id }, data: { phase: 'BIDDING' } });
        await tx.auctionPlayer.update({
          where: { id: elAllBefore.players[0]!.id },
          data: {
            biddingEndsAt: new Date(start.getTime() + 30_000),
          },
        });
      })).rejects.toThrow(/Formatted auction pool must remain in draft state/);

      expect((await inventory(cfId)).auction).toEqual(cfBefore.auction);
      expect((await inventory(cfId)).players).toEqual(cfBefore.players);

      // --- Custom Fresh Squad: SET_WISE incomplete commit rejected ---
      const cfs = await customFreshMaterializationFixture('SET_WISE');
      await cfs.initialize();
      const cfsId = cfs.created.auctionId;
      const cfsInit = await inventory(cfsId);
      await finalizeAuthorizedCustomFreshSquadQueue(secureClient, cfs.host.evidence, cfsId, [
        { setName: 'Opening Set', playerIds: cfsInit.players.map(p => p.playerId) },
      ]);
      await expect(guarded(async tx => {
        await tx.auction.update({ where: { id: cfsId }, data: { status: 'ACTIVE' } });
      })).rejects.toThrow(/Invalid Set-wise opening state/);
      expect((await inventory(cfsId)).auction.status).toBe('DRAFT');
      expect((await inventory(cfsId)).auction.status).toBe('DRAFT');
    });

    async function customFreshMaterializationFixture(
      queueMode = 'ALL_PLAYERS',
    ) {
      const host = await createActor();
      const ownerA = await createActor();
      const ownerB = await createActor();

      const config = customFreshConfiguration();

      const created = await createAuthorizedCustomFreshSquadDraft(
        secureClient,
        host.evidence,
        'Custom Fresh Materialization',
        'PRIVATE',
        {
          ...config,
          queueMode,
          teams: [
            ...config.teams,
            { teamCode: 'C', teamName: 'Charlie' },
          ],
          players: [
            ...config.players,
            {
              name: 'Synthetic Bowler',
              role: 'BOWLER',
              basePrice: '150.00',
            },
          ],
        },
      );

      // Synthetic selection supplied at the internal boundary.
      // Real ownership acceptance is not exposed by this test.
      const selectionSource = async () => ({
        participatingTeams: [
          { teamCode: 'A', ownerUserId: ownerA.userId },
          { teamCode: 'B', ownerUserId: ownerB.userId },
        ],
        removedTeamCodes: ['C'],
      });

      const initialize = () =>
        initializeAuthorizedCustomFreshSquadDraft(
          secureClient,
          host.evidence,
          created.auctionId,
          created.revision,
          created.contentDigest,
          selectionSource,
        );

      return { host, created, selectionSource, initialize };
    }

    it.each(['ALL_PLAYERS', 'SET_WISE'])(
      'atomically materializes custom Fresh Squad in %s mode',
      async queueMode => {
        const f = await customFreshMaterializationFixture(queueMode);

        const result = await f.initialize();

        expect(result.teamCount).toBe(2);
        expect(result.playerCount).toBe(2);
        expect(result.queueFinalized).toBe(false);

        const state = await inventory(f.created.auctionId);

        expect(state.auction.status).toBe('DRAFT');
        expect(state.auction.configurationLockedAt).not.toBeNull();
        expect(state.auction.queueFinalizedAt).toBeNull();
        expect(state.auction.queueMode).toBe(queueMode);
        expect(state.auction.selectedTeams).toEqual(['A', 'B']);

        expect(state.teams).toHaveLength(2);
        expect(state.players).toHaveLength(2);
        expect(state.allocations).toBe(2);
        expect(state.retained).toBe(0);
        expect(state.bids).toBe(0);

        for (const team of state.teams) {
          expect(team.totalPurse.toString()).toBe('1000');
          expect(team.remainingPurse.equals(team.totalPurse)).toBe(true);
          expect(team.retentionDeduction.toString()).toBe('0');
          expect(team.retentionInitializedAt).toBeNull();
          expect(team.ownerUserId).not.toBeNull();
        }

        for (const player of state.players) {
          expect(player.status).toBe('QUEUED');
          expect(player.teamId).toBeNull();
          expect(player.soldPrice).toBeNull();
          expect(player.setNumber).toBeNull();
        }
      },
    );

    it.each(['ALL_PLAYERS', 'SET_WISE'])(
      'finalizes Custom Fresh Squad atomically in %s mode', async mode => {
        const f = await customFreshMaterializationFixture(mode);
        await f.initialize();
        const id = f.created.auctionId;
        const before = await inventory(id);
        const groups = mode === 'SET_WISE' ? [
          { setName: 'First', playerIds: [before.players[1]!.playerId] },
          { setName: 'Second', playerIds: [before.players[0]!.playerId] },
        ] : undefined;
        const result = await finalizeAuthorizedCustomFreshSquadQueue(
          secureClient, f.host.evidence, id, groups,
        );
        const after = await inventory(id);
        expect(result.setCount).toBe(mode === 'SET_WISE' ? 2 : 0);
        expect(after.auction.queueFinalizedAt).not.toBeNull();
        expect(after.auction.status).toBe('DRAFT');
        expect(after.teams).toEqual(before.teams);
        expect(after.allocations).toBe(before.allocations);
        expect(after.players.map(p => p.id)).toEqual(
          mode === 'SET_WISE' ? before.players.map(p => p.id).reverse()
            : before.players.map(p => p.id),
        );
        expect(after.players.map(p => p.setAssignmentSource)).toEqual(
          mode === 'SET_WISE' ? ['CUSTOM_HOST', 'CUSTOM_HOST'] : [null, null],
        );
        await expect(finalizeAuthorizedCustomFreshSquadQueue(
          secureClient, f.host.evidence, id, groups,
        )).rejects.toThrow();
        await expect(guarded(tx => tx.auction.update({
          where: { id }, data: { queueFinalizedAt: null },
        }))).rejects.toThrow();
        await expect(guarded(tx => tx.auctionPlayer.update({
          where: { id: after.players[0]!.id }, data: { queueOrder: 3 },
        }))).rejects.toThrow();
        // Direct phase-skipping activation, pause, or completion must still be rejected.
        await expect(guarded(tx => tx.auction.update({
          where: { id }, data: { status: 'ACTIVE', phase: 'BIDDING' },
        }))).rejects.toThrow();
        await expect(guarded(tx => tx.auction.update({
          where: { id }, data: { status: 'COMPLETED', phase: 'FINISHED' },
        }))).rejects.toThrow();
        await expect(guarded(tx => tx.auction.update({
          where: { id }, data: { status: 'PAUSED' },
        }))).rejects.toThrow();
      },
    );

    it('rejects unauthorized, incomplete and partial committed custom queues', async () => {
      const f = await customFreshMaterializationFixture('SET_WISE');
      await f.initialize();
      const id = f.created.auctionId;
      const before = await inventory(id);
      const other = await createActor();
      const groups = [{ setName: 'All', playerIds: before.players.map(p => p.playerId) }];
      await expect(finalizeAuthorizedCustomFreshSquadQueue(
        secureClient, other.evidence, id, groups,
      )).rejects.toThrow();
      await expect(finalizeAuthorizedCustomFreshSquadQueue(
        secureClient, f.host.evidence, id, [
          { setName: 'Incomplete', playerIds: [before.players[0]!.playerId] },
        ],
      )).rejects.toThrow();
      await expect(guarded(tx => tx.auctionPlayer.update({
        where: { id: before.players[0]!.id }, data: { queueOrder: 3 },
      }))).rejects.toThrow();
      await expect(guarded(tx => tx.auctionPlayer.update({
        where: { id: before.players[0]!.id },
        data: { queueOrder: 3, basePrice: 1 },
      }))).rejects.toThrow();
      await expect(guarded(async tx => {
        await tx.auctionPlayer.updateMany({
          where: { auctionId: id },
          data: { setNumber: 2, setCode: 'Invalid gap', setAssignmentSource: 'CUSTOM_HOST' },
        });
        await tx.auction.update({
          where: { id }, data: { queueFinalizedAt: new Date() },
        });
      })).rejects.toThrow();
      expect(await inventory(id)).toEqual(before);
    });

    it('rolls back a complete queue finalization on transaction failure', async () => {
      const f = await customFreshMaterializationFixture('SET_WISE');
      await f.initialize();
      const id = f.created.auctionId;
      const before = await inventory(id);
      const failingClient = {
        $transaction: <T>(work: (tx: Tx) => Promise<T>) =>
          guarded(async tx => {
            await work(tx);
            throw new Error('Injected queue finalization failure');
          }),
      } as unknown as typeof secureClient;
      const groups = [{ setName: 'All', playerIds: before.players.map(p => p.playerId) }];
      await expect(finalizeAuthorizedCustomFreshSquadQueue(
        failingClient, f.host.evidence, id, groups,
      )).rejects.toThrow('Injected queue finalization failure');
      expect(await inventory(id)).toEqual(before);
      const outcomes = await Promise.allSettled([
        finalizeAuthorizedCustomFreshSquadQueue(secureClient, f.host.evidence, id, groups),
        finalizeAuthorizedCustomFreshSquadQueue(secureClient, f.host.evidence, id, groups),
      ]);
      expect(outcomes.filter(o => o.status === 'fulfilled')).toHaveLength(1);
      expect((await inventory(id)).auction.queueFinalizedAt).not.toBeNull();
    });

    it('rejects nonhost and stale initialization before writes', async () => {
      const f = await customFreshMaterializationFixture();
      const other = await createActor();

      await expect(
        initializeAuthorizedCustomFreshSquadDraft(
          secureClient,
          other.evidence,
          f.created.auctionId,
          1,
          f.created.contentDigest,
          f.selectionSource,
        ),
      ).rejects.toThrow();

      await expect(
        initializeAuthorizedCustomFreshSquadDraft(
          secureClient,
          f.host.evidence,
          f.created.auctionId,
          2,
          f.created.contentDigest,
          f.selectionSource,
        ),
      ).rejects.toThrow();

      await assertEmpty(f.created.auctionId);
    });

    it('rejects duplicate concurrent materialization', async () => {
      const f = await customFreshMaterializationFixture();

      const results = await Promise.allSettled([
        f.initialize(),
        f.initialize(),
      ]);

      expect(results.filter(r => r.status === 'fulfilled'))
        .toHaveLength(1);

      expect(results.filter(r => r.status === 'rejected'))
        .toHaveLength(1);

      const state = await inventory(f.created.auctionId);

      expect(state.teams).toHaveLength(2);
      expect(state.players).toHaveLength(2);
      expect(state.allocations).toBe(2);
    });

    it('blocks direct purse changes, player mutation and activation', async () => {
      const f = await customFreshMaterializationFixture('SET_WISE');

      await f.initialize();

      const state = await inventory(f.created.auctionId);

      const team = state.teams[0]!;
      const player = state.players[0]!;

      await expect(guarded(tx =>
        tx.auctionTeam.update({
          where: { id: team.id },
          data: { remainingPurse: 1 },
        }),
      )).rejects.toThrow();

      await expect(guarded(tx =>
        tx.player.update({
          where: { id: player.playerId },
          data: { name: 'Unauthorized rename' },
        }),
      )).rejects.toThrow();

      await expect(guarded(tx =>
        tx.auctionPlayer.delete({
          where: { id: player.id },
        }),
      )).rejects.toThrow();

      await expect(guarded(tx =>
        tx.auction.update({
          where: { id: f.created.auctionId },
          data: { status: 'ACTIVE' },
        }),
      )).rejects.toThrow();

      await expect(guarded(tx =>
        tx.auction.update({
          where: { id: f.created.auctionId },
          data: { queueFinalizedAt: new Date() },
        }),
      )).rejects.toThrow();

      await expect(saveAuthorizedCustomFreshSquadDraft(
        secureClient,
        f.host.evidence,
        f.created.auctionId,
        1,
        customFreshConfiguration(),
      )).rejects.toThrow();

      expect(await inventory(f.created.auctionId)).toEqual(state);
    });

    it('rejects cross-auction scoped player reuse', async () => {
      const first = await customFreshMaterializationFixture();
      const second = await customFreshMaterializationFixture();

      await first.initialize();
      await second.initialize();

      const state = await inventory(first.created.auctionId);
      const player = state.players[0]!;

      await expect(guarded(tx =>
        tx.auctionPlayer.create({
          data: {
            auctionId: second.created.auctionId,
            playerId: player.playerId,
            status: 'QUEUED',
            queueOrder: 3,
            basePrice: player.basePrice,
          },
        }),
      )).rejects.toThrow();

      expect(
        (await inventory(second.created.auctionId)).players,
      ).toHaveLength(2);
    });

    it('rolls back materialization if the transaction fails after writes', async () => {
      const f = await customFreshMaterializationFixture();

      const failingClient = {
        $transaction: <T>(
          work: (tx: Tx) => Promise<T>,
        ) => guarded(async tx => {
          await work(tx);
          throw new Error('Injected post-materialization failure');
        }),
      } as unknown as typeof secureClient;

      await expect(
        initializeAuthorizedCustomFreshSquadDraft(
          failingClient,
          f.host.evidence,
          f.created.auctionId,
          1,
          f.created.contentDigest,
          f.selectionSource,
        ),
      ).rejects.toThrow('Injected post-materialization failure');

      await assertEmpty(f.created.auctionId);

      const residues = await guarded(tx =>
        tx.$queryRaw<Array<{ count: bigint }>>`
          SELECT count(*)
          FROM public."AuctionCustomFreshSquadInitialization"
          WHERE "auctionId" = ${f.created.auctionId}::uuid
        `,
      );

      expect(residues[0]?.count).toBe(0n);

      await f.initialize();
    });

  },
);
