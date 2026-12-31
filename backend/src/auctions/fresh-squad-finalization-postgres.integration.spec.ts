
import {
  finalizeAuthorizedFreshSquadQueue,
} from './fresh-squad-finalization-prisma.js';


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

import * as finalizationPlanner
  from './fresh-squad-finalization-plan.js';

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
  'Fresh Squad isolated PostgreSQL queue finalization',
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
      season = 'SYNTHETIC',
    ) {
      const row = await guarded(tx =>
        tx.auctionRulebook.create({
          data: {
            id: randomUUID(),
            leagueId,
            season,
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
      multiplayer = false,
      season = 'SYNTHETIC',
    ) {
      return guarded(async tx => {
        const dataset = await tx.auctionDataset.create({
          data: {
            id: randomUUID(),
            leagueId,
            season,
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

        const players = [player];

        if (multiplayer) {
          for (let index = 0; index < 4; index++) {
            const retained = index < 3;
            const id = randomUUID();
            const name = `Synthetic Queue Player ${id}`;
            const price = retained
              ? '20000000.00'
              : '5000000.00';

            await tx.player.create({
              data: {
                id,
                name,
                role: 'BATTER',
                nationality: 'India',
                basePrice: price,
              },
            });

            players.push(
              await tx.auctionDatasetPlayer.create({
                data: {
                  datasetId: dataset.id,
                  playerId: id,
                  playerName: name,
                  nationality: 'India',
                  role: 'BATTER',
                  classification: 'CAPPED',
                  isOverseas: false,
                  isIndianUncapped: false,
                  historicalTeamCode: team.teamCode,
                  officialRetainedTeamCode:
                    retained ? team.teamCode : null,
                  isOfficialAuctionListed: !retained,
                  isEligibleReleasedPlayer: false,
                  basePrice: price,
                  priceSource: retained
                    ? 'RETAINED_FALLBACK'
                    : 'OFFICIAL',
                  officialSerial: retained ? null : 2,
                  officialSetNumber: retained ? null : 1,
                  officialSetCode: retained ? null : 'TEST',
                  sourceEvidence: {
                    reference: 'synthetic-multiplayer',
                  },
                },
              }),
            );
          }
        }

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
          players.map(player => ({
            ...player,
            basePrice: player.basePrice?.toFixed(2) ?? null,
            officialSalary:
              player.officialSalary?.toFixed(2) ?? null,
            officialRetentionDeduction:
              player.officialRetentionDeduction?.toFixed(2) ?? null,
          })),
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
          expectedEligiblePlayerIds: players.map(p => p.playerId),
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
      multiplayer = false,
      season = 'SYNTHETIC',
    ) {
      const rulebook = await rulebookFixture(
        leagueId, version, season,
      );
      const dataset = await datasetFixture(
        leagueId, version, multiplayer, season,
      );

      await rulebook.publisher.publishRulebook(rulebook.input);
      await dataset.publisher.publishDataset(dataset.input);

      return {
        rulebook,
        dataset,
        scope: {
          leagueId,
          season,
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


    async function readyFixture(
      queueMode: 'ALL_PLAYERS' | 'SET_WISE' = 'ALL_PLAYERS',
    ) {
      const f = await secureFixture();

      await saveConfiguration(
        f.id,
        f.actor.evidence,
        queueMode,
      );

      await initializePersistent(
        f.id,
        f.actor.evidence,
      );

      await assertInitialized(f.id);

      return f;
    }

    async function finalize(
      id: string,
      evidence: AuthenticatedSession,
    ) {
      return finalizeAuthorizedFreshSquadQueue(
        secureClient,
        evidence,
        id,
      );
    }

    it.each(['ALL_PLAYERS', 'SET_WISE'] as const)(
      'finalizes initialized %s inventory permanently',
      async queueMode => {
        const f = await readyFixture(queueMode);
        const before = await inventory(f.id);

        expect(before.auction.queueFinalizedAt).toBeNull();

        const result = await finalize(
          f.id,
          f.actor.evidence,
        );

        const after = await inventory(f.id);

        expect(result).toMatchObject({
          auctionId: f.id,
          datasetId: before.auction.datasetId,
          queueMode,
          playerCount: 1,
          status: 'DRAFT',
          phase: 'IDLE',
          firstSetNumber:
            queueMode === 'SET_WISE' ? 1 : null,
        });

        expect(after.auction.queueFinalizedAt)
          .toBeInstanceOf(Date);

        expect(after.auction.queueFinalizedAt?.toISOString())
          .toBe(result.queueFinalizedAt);

        expect(after.auction.configurationLockedAt)
          .toEqual(before.auction.configurationLockedAt);

        expect(after.auction.status).toBe('DRAFT');
        expect(after.auction.phase).toBe('IDLE');
        expect(after.auction.currentSetNumber).toBeNull();
        expect(after.auction.preparationEndsAt).toBeNull();

        expect(after.players).toEqual(before.players);
        expect(after.teams).toEqual(before.teams);
        expect(after.allocations).toBe(1);
        expect(after.retained).toBe(0);
        expect(after.bids).toBe(0);
      },
    );

    it('rejects finalization before initialization', async () => {
      const f = await secureFixture();

      await saveConfiguration(f.id, f.actor.evidence);

      const before = await inventory(f.id);

      await expect(
        finalize(f.id, f.actor.evidence),
      ).rejects.toThrow(/unavailable or already finalized/i);

      expect(await inventory(f.id)).toEqual(before);
    });

    it('rejects a verified non-host', async () => {
      const f = await readyFixture();
      const outsider = await createActor();
      const before = await inventory(f.id);

      await expect(
        finalize(f.id, outsider.evidence),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(await inventory(f.id)).toEqual(before);
    });

    it('rejects an unverified actor', async () => {
      const f = await readyFixture();
      const outsider = await createActor(false);
      const before = await inventory(f.id);

      await expect(
        finalize(f.id, outsider.evidence),
      ).rejects.toThrow();

      expect(await inventory(f.id)).toEqual(before);
    });

    it('rejects a revoked host session', async () => {
      const f = await readyFixture();

      await guarded(tx =>
        tx.authSession.update({
          where: { id: f.actor.sessionId },
          data: { revokedAt: new Date() },
        }),
      );

      const before = await inventory(f.id);

      await expect(
        finalize(f.id, f.actor.evidence),
      ).rejects.toThrow();

      expect(await inventory(f.id)).toEqual(before);
    });

    it('rejects expired host token evidence', async () => {
      const f = await readyFixture();
      const before = await inventory(f.id);

      const expired = {
        ...f.actor.evidence,
        identity: {
          ...f.actor.evidence.identity,
          expiresAt: Math.floor(Date.now() / 1000) - 1,
        },
      } as AuthenticatedSession;

      await expect(
        finalize(f.id, expired),
      ).rejects.toThrow();

      expect(await inventory(f.id)).toEqual(before);
    });

    it('rejects repeated finalization without mutation', async () => {
      const f = await readyFixture();

      await finalize(f.id, f.actor.evidence);

      const before = await inventory(f.id);

      await expect(
        finalize(f.id, f.actor.evidence),
      ).rejects.toThrow(/unavailable or already finalized/i);

      expect(await inventory(f.id)).toEqual(before);
    });

    it('permits exactly one concurrent finalization', async () => {
      const f = await readyFixture();

      const results = await Promise.allSettled([
        finalize(f.id, f.actor.evidence),
        finalize(f.id, f.actor.evidence),
      ]);

      const successful = results.filter(
        r => r.status === 'fulfilled',
      );

      expect(successful).toHaveLength(1);

      expect(results.filter(
        r => r.status === 'rejected',
      )).toHaveLength(1);

      const after = await inventory(f.id);

      expect(after.auction.queueFinalizedAt)
        .toBeInstanceOf(Date);

      expect(after.auction.status).toBe('DRAFT');
      expect(after.auction.phase).toBe('IDLE');
      expect(after.players).toHaveLength(1);
      expect(after.allocations).toBe(1);
      expect(after.bids).toBe(0);
    });

    it('rolls back after an actual marker write', async () => {
      const f = await readyFixture();
      const before = await inventory(f.id);

      let markerWritten = false;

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
              if (key === 'auction') {
                return new Proxy(target.auction, {
                  get(delegate, method) {
                    if (method === 'updateMany') {
                      return async (
                        args: Parameters<
                          typeof delegate.updateMany
                        >[0],
                      ) => {
                        const result =
                          await delegate.updateMany(args);

                        expect(result.count).toBe(1);

                        const row =
                          await delegate.findUniqueOrThrow({
                            where: { id: f.id },
                          });

                        expect(row.queueFinalizedAt)
                          .toBeInstanceOf(Date);

                        markerWritten = true;

                        throw new Error(
                          'Injected failure after finalization marker',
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
        finalizeAuthorizedFreshSquadQueue(
          failingClient,
          f.actor.evidence,
          f.id,
        ),
      ).rejects.toThrow(
        'Injected failure after finalization marker',
      );

      expect(markerWritten).toBe(true);

      expect(await inventory(f.id)).toEqual(before);

      // A rolled-back attempt must not prevent a valid retry.
      await finalize(f.id, f.actor.evidence);

      expect((await inventory(f.id)).auction.queueFinalizedAt)
        .toBeInstanceOf(Date);
    });


    async function multiplayerFixture(
      queueMode: 'ALL_PLAYERS' | 'SET_WISE',
    ) {
      const pair = await publishedPair(
        'IPL', 1, true, `SYNTHETIC-${randomUUID()}`,
      );

      const bound = await createBoundDraft(pair.scope);
      const id = bound.auction.id;
      const actor = await createActor();

      await guarded(tx => tx.auction.update({
        where: { id },
        data: { hostUserId: actor.userId },
      }));

      await saveConfiguration(
        id, actor.evidence, queueMode,
      );

      await initializePersistent(id, actor.evidence);

      const before = await inventory(id);

      expect(before.players).toHaveLength(5);
      expect(before.teams).toHaveLength(2);
      expect(before.allocations).toBe(5);
      expect(before.retained).toBe(0);
      expect(before.bids).toBe(0);
      expect(before.auction.queueFinalizedAt).toBeNull();

      expect(before.players.map(p => p.officialSerial))
        .toEqual([null, null, null, 1, 2]);

      return { id, actor, before };
    }

    function forceQueueReordering() {
      const original =
        finalizationPlanner.buildFreshSquadFinalizationPlan;

      return vi.spyOn(
        finalizationPlanner,
        'buildFreshSquadFinalizationPlan',
      ).mockImplementation(input => original(input, () => 0));
    }

    it.each(['ALL_PLAYERS', 'SET_WISE'] as const)(
      'persists actual multiplayer reordering in %s',
      async queueMode => {
        const f = await multiplayerFixture(queueMode);
        const spy = forceQueueReordering();

        try {
          const result = await finalize(
            f.id, f.actor.evidence,
          );

          expect(spy).toHaveBeenCalledTimes(1);

          const after = await inventory(f.id);

          expect(result.playerCount).toBe(5);

          expect(after.players.map(p => p.playerId))
            .not.toEqual(
              f.before.players.map(p => p.playerId),
            );

          expect(after.players.map(p => p.queueOrder))
            .toEqual([1, 2, 3, 4, 5]);

          expect(after.players.map(p => p.officialSerial))
            .toEqual([null, null, null, 1, 2]);

          expect(after.players.slice(-2))
            .toEqual(
              f.before.players.slice(-2).map(p => ({
                ...p,
                updatedAt: after.players.find(
                  row => row.id === p.id,
                )?.updatedAt,
              })),
            );

          const beforeById = new Map(
            f.before.players.map(p => [p.id, p]),
          );

          for (const row of after.players) {
            const original = beforeById.get(row.id);

            expect(original).toBeDefined();

            expect(row).toEqual({
              ...original,
              queueOrder: row.queueOrder,
              updatedAt: row.updatedAt,
            });
          }

          expect(after.teams).toEqual(f.before.teams);
          expect(after.allocations).toBe(5);
          expect(after.retained).toBe(0);
          expect(after.bids).toBe(0);

          expect(after.auction.queueFinalizedAt)
            .toBeInstanceOf(Date);

          expect(after.auction.configurationLockedAt)
            .toEqual(
              f.before.auction.configurationLockedAt,
            );

          expect(after.auction.status).toBe('DRAFT');
          expect(after.auction.phase).toBe('IDLE');
          expect(after.auction.currentSetNumber).toBeNull();
          expect(after.auction.preparationEndsAt).toBeNull();

          await expect(
            finalize(f.id, f.actor.evidence),
          ).rejects.toThrow(/already finalized/i);

          expect(await inventory(f.id)).toEqual(after);
          expect(spy).toHaveBeenCalledTimes(1);
        } finally {
          spy.mockRestore();
        }
      },
    );

    it.each(['ALL_PLAYERS', 'SET_WISE'] as const)(
      'rolls back actual multiplayer queue writes in %s',
      async queueMode => {
        const f = await multiplayerFixture(queueMode);
        const spy = forceQueueReordering();

        let shiftCompleted = false;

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
                      if (method === 'updateMany') {
                        return async (
                          args: Parameters<
                            typeof delegate.updateMany
                          >[0],
                        ) => {
                          const result =
                            await delegate.updateMany(args);

                          expect(result.count).toBe(5);

                          const shifted =
                            await delegate.findMany({
                              where: { auctionId: f.id },
                              orderBy: { queueOrder: 'asc' },
                            });

                          expect(
                            shifted.map(p => p.queueOrder),
                          ).toEqual([6, 7, 8, 9, 10]);

                          shiftCompleted = true;

                          throw new Error(
                            'Injected failure after real queue shift',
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

                const value = Reflect.get(
                  target, key, target,
                );

                return typeof value === 'function'
                  ? value.bind(target)
                  : value;
              },
            });

            return operation(wrapped);
          }, options),
        } as unknown as typeof secureClient;

        try {
          await expect(
            finalizeAuthorizedFreshSquadQueue(
              failingClient,
              f.actor.evidence,
              f.id,
            ),
          ).rejects.toThrow(
            'Injected failure after real queue shift',
          );

          expect(shiftCompleted).toBe(true);

          expect(await inventory(f.id))
            .toEqual(f.before);

          await finalize(f.id, f.actor.evidence);

          const after = await inventory(f.id);

          expect(after.auction.queueFinalizedAt)
            .toBeInstanceOf(Date);

          expect(after.players.map(p => p.queueOrder))
            .toEqual([1, 2, 3, 4, 5]);

          expect(after.players.map(p => p.playerId))
            .not.toEqual(
              f.before.players.map(p => p.playerId),
            );

          expect(after.allocations).toBe(5);
          expect(after.teams).toEqual(f.before.teams);
          expect(after.bids).toBe(0);
          expect(after.retained).toBe(0);
        } finally {
          spy.mockRestore();
        }
      },
    );

    it('preserves activation restrictions after finalization', async () => {
      const f = await readyFixture();

      await finalize(f.id, f.actor.evidence);

      const before = await inventory(f.id);

      await expect(
        guarded(tx =>
          tx.auction.update({
            where: { id: f.id },
            data: { status: 'ACTIVE' },
          }),
        ),
      ).rejects.toThrow();

      expect(await inventory(f.id)).toEqual(before);
    });

  },
);
