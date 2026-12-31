
import {
  initializePersistentFreshSquadDraft,
} from './fresh-squad-persistent-initialization.js';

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

  },
);
