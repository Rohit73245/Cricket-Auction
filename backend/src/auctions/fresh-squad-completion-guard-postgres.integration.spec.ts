
import { inspect as cp20Inspect } from 'node:util';
import { afterEach as cp20AfterEach } from 'vitest';

cp20AfterEach(({ task }) => {
  if (task.result?.state === 'fail') {
    console.error(
      'CP20_NATIVE_ERROR',
      cp20Inspect(task.result.errors, {
        depth: 12,
        colors: false,
        showHidden: true,
      })
    );
  }
});

import { AuctionsService } from './auctions.service.js';

import * as lifecycle from './fresh-squad-reauction-authorized.js';

import {
  settleLockedFreshSquadReauctionAttempt,
} from './fresh-squad-reauction-settlement-prisma.js';

import {
  closeOrRecoverAuthorizedFreshSquadAuction,
  closeOrRecoverExpiredFreshSquadAuction,
} from './shared-auction-closure-prisma.js';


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
  'Fresh Squad isolated PostgreSQL positive lifecycle',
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
    const role = process.env.CP20_ROLE ?? '';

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
        WHERE EXISTS (
          SELECT 1 FROM public."CP20RuntimeClone"
          WHERE token = ${process.env.CP20_CLONE_TOKEN}
        )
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
        
        !/^[0-9a-f]{12}$/.test(process.env.CP20_CLONE_TOKEN ?? '') ||
        database !==
          'cp20_positive_' + process.env.CP20_CLONE_TOKEN +
          (zone === 'UTC' ? '_utc' : '_ist') ||
        !['UTC', 'Asia/Kolkata'].includes(zone) ||
        systemId !== '7725348059862979824' ||
        port !== 60946 ||
        !role ||
        process.env.DATABASE_URL !== undefined ||
        process.env.DIRECT_URL !== undefined ||
        !socket.startsWith('/private/tmp/cp20-positive.') ||
        realpathSync(socket) !== socket ||
        pgdata !== "/Users/rohit/Documents/cp20-reauction-protection.mevHIPEb/pgdata" ||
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
        const player = await tx.player.create({
          data: {
            id: randomUUID(),
            name: 'Synthetic player ' + randomUUID(),
            role: 'BATTER',
            nationality: 'India',
            basePrice: '5000000.00',
          },
        });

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
            minimumSquadSize: 1,
            maximumSquadSize: 1,
            maximumOverseasPlayers: 1,
            maximumOverseasInXI: 1,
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
            const retained = false;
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
                  officialSerial: retained ? null : index + 2,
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
      const pair = await publishedPair(undefined, 1, true);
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
        players: 5,
        allocations: 5,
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


    it('verifies the dedicated runtime database identity', async () => {
      await guarded(async tx => {
        const rows = await tx.$queryRaw<Array<{ token: string }>>`
          SELECT token FROM public."CP20RuntimeClone"
        `;

        expect(rows).toEqual([
          { token: process.env.CP20_CLONE_TOKEN },
        ]);
      });
    });


    it('verifies original purchase and completion accounting', async () => {
      const f = await readyFixture();
      const actor = await createActor();
      const secondActor = await createActor();

      await finalize(f.id, f.actor.evidence);

      const initial = await inventory(f.id);
      const team = initial.teams[0];
      const player = initial.players[0];

      const start = new Date();
      const end = new Date(start.getTime() + 30);

      await guarded(async tx => {
        await tx.auctionTeam.update({
          where: { id: team.id },
          data: { ownerUserId: actor.userId },
        });

        await tx.auctionTeam.update({
          where: { id: initial.teams[1].id },
          data: { ownerUserId: secondActor.userId },
        });

        await tx.auction.update({
          where: { id: f.id },
          data: { status: 'ACTIVE', phase: 'BIDDING' },
        });

        await tx.auctionPlayer.update({
          where: { id: player.id },
          data: {
            status: 'LIVE',
            biddingStartedAt: start,
            biddingEndsAt: end,
          },
        });

        await tx.bid.create({
          data: {
            auctionId: f.id,
            auctionPlayerId: player.id,
            teamId: team.id,
            amount: '5000000.00',
            status: 'VALID',
            createdAt: start,
          },
        });
      });

      await new Promise(resolve => setTimeout(resolve, 50));

      const before = await inventory(f.id);

      await expect(guarded(tx =>
        tx.auctionTeam.update({
          where: { id: team.id },
          data: { remainingPurse: { decrement: 1 } },
        })
      )).rejects.toThrow();

      expect(await inventory(f.id)).toEqual(before);

      await expect(guarded(tx =>
        tx.auctionPlayer.update({
          where: { id: player.id },
          data: {
            status: 'SOLD',
            teamId: team.id,
            soldPrice: '5000000.00',
            completedAt: new Date(),
          },
        })
      )).rejects.toThrow();

      expect(await inventory(f.id)).toEqual(before);

      await expect(guarded(tx =>
        tx.auctionTeam.update({
          where: { id: team.id },
          data: {
            remainingPurse: { decrement: 5000000 },
          },
        })
      )).rejects.toThrow();

      expect(await inventory(f.id)).toEqual(before);


      const service = Object.create(
        AuctionsService.prototype
      ) as {
        settleLockedFreshSquadPlayer(
          tx: Tx,
          auctionId: string,
          auctionPlayerId: string
        ): Promise<unknown>;
      };

      await guarded(
        tx => service.settleLockedFreshSquadPlayer(
          tx, f.id, player.id
        ),
        {
          isolationLevel: 'Serializable',
          maxWait: 5000,
          timeout: 15000,
        }
      );

      console.log('PASS: Actual original settlement service');

      const after = await inventory(f.id);

      const savedTeam = after.teams.find(t => t.id === team.id)!;

      expect(savedTeam.remainingPurse.toFixed(2))
        .toBe('1245000000.00');

      expect(savedTeam.squadCompletionSource)
        .toBe('AUTO_MAXIMUM');

      expect(after.players[0].status).toBe('SOLD');

      console.log(
        'PASS: Original purchase, reciprocal ledger and completion'
      );
    }, 30000);



    it('rejects premature squad completion at database boundary', async () => {
      const f = await readyFixture();
      const actor = await createActor();

      await finalize(f.id, f.actor.evidence);

      const initial = await inventory(f.id);
      const team = initial.teams[0];

      await guarded(async tx => {
        await tx.auctionTeam.update({
          where: { id: team.id },
          data: { ownerUserId: actor.userId },
        });

        await tx.auction.update({
          where: { id: f.id },
          data: { status: 'ACTIVE', phase: 'BIDDING' },
        });
      });

      const before = await inventory(f.id);

      await expect(guarded(tx =>
        tx.auctionTeam.update({
          where: { id: team.id },
          data: {
            squadCompletedAt: new Date(),
            squadCompletionSource: 'DECLARE',
          },
        })
      )).rejects.toThrow(
        /Squad composition requirements not satisfied/
      );

      expect(await inventory(f.id)).toEqual(before);

      console.log('PASS: Premature squad completion rejected');
    }, 30000);

    it('executes the complete positive reauction lifecycle', async () => {
      console.log('STAGE 1: Verified snapshots and original queue');

      const f = await readyFixture();
      const auctionId = f.id;
      const actors = [await createActor(), await createActor()];

      await finalize(auctionId, f.actor.evidence);

      const initial = await inventory(auctionId);
      const teamIds = initial.teams.map(t => t.id);
      const playerIds = initial.players.map(p => p.id);
      const baseline = initial.auction.queueFinalizedAt!.getTime();

      expect(initial.players).toHaveLength(5);
      expect(initial.teams).toHaveLength(2);

      // Synthetic exhausted original queue.
      await new Promise(resolve => setTimeout(resolve, 30));

      await guarded(async tx => {
        for (const [i, team] of initial.teams.entries()) {
          await tx.auctionTeam.update({
            where: { id: team.id },
            data: { ownerUserId: actors[i].userId },
          });
        }

        await tx.auction.update({
          where: { id: auctionId },
          data: { status: 'ACTIVE', phase: 'BIDDING' },
        });

        for (const [i, player] of initial.players.entries()) {
          const start = new Date(baseline + i * 2);
          const end = new Date(start.getTime() + 1);

          await tx.auctionPlayer.update({
            where: { id: player.id },
            data: {
              status: 'UNSOLD',
              biddingStartedAt: start,
              biddingEndsAt: end,
              completedAt: end,
            },
          });
        }
      });

      console.log('STAGE 2: Concurrent round creation');

      const rounds = await Promise.allSettled([
        lifecycle.createAuthorizedReauctionRound(
          secureClient, f.actor.evidence, auctionId,
        ),
        lifecycle.createAuthorizedReauctionRound(
          secureClient, f.actor.evidence, auctionId,
        ),
      ]);

      expect(rounds.filter(r =>
        r.status === 'fulfilled'
      )).toHaveLength(1);

      expect(rounds.filter(r =>
        r.status === 'rejected'
      )).toHaveLength(1);

      const created = rounds.find(r => r.status === 'fulfilled');

      if (!created || created.status !== 'fulfilled') {
        throw new Error('No successful round creation');
      }

      const roundId = created.value.id;

      expect(await guarded(tx =>
        tx.reauctionRound.count({ where: { auctionId } })
      )).toBe(1);

      console.log('STAGE 3: Authorization and request history');

      const requestInput = {
        auctionId,
        roundId,
        teamId: teamIds[0],
        auctionPlayerId: playerIds[0],
      };

      await expect(lifecycle.requestAuthorizedReauctionPlayer(
        secureClient, actors[1].evidence, requestInput,
      )).rejects.toThrow();

      const request = await lifecycle.requestAuthorizedReauctionPlayer(
        secureClient, actors[0].evidence, requestInput,
      );

      await lifecycle.withdrawAuthorizedReauctionRequest(
        secureClient,
        actors[0].evidence,
        {
          auctionId,
          roundId,
          teamId: teamIds[0],
          requestId: request.id,
        },
      );

      const restored = await lifecycle.requestAuthorizedReauctionPlayer(
        secureClient, actors[0].evidence, requestInput,
      );

      expect(restored.id).toBe(request.id);
      expect(restored.withdrawnAt).toBeNull();

      console.log('STAGE 4: Finalized queue activation');

      await lifecycle.finalizeAuthorizedReauctionRound(
        secureClient,
        f.actor.evidence,
        {
          auctionId,
          roundId,
          selectedPlayerIds: playerIds.slice(0, 3),
        },
      );

      const active = await lifecycle.startAuthorizedReauctionRound(
        secureClient, f.actor.evidence, { auctionId, roundId },
      );

      expect(active.status).toBe('ACTIVE');

      console.log('STAGE 5: Concurrent competing bids');

      const bids = await Promise.allSettled(
        actors.map((actor, i) =>
          lifecycle.placeAuthorizedReauctionBid(
            secureClient,
            actor.evidence,
            {
              auctionId,
              roundId,
              attemptId: active.attemptId,
              teamId: teamIds[i],
              amount: 5000000,
            },
          )
        ),
      );

      expect(bids.filter(r =>
        r.status === 'fulfilled'
      )).toHaveLength(1);

      expect(bids.filter(r =>
        r.status === 'rejected'
      )).toHaveLength(1);

      const accepted = bids.find(r => r.status === 'fulfilled');

      if (!accepted || accepted.status !== 'fulfilled') {
        throw new Error('No accepted bid');
      }

      const firstBid = accepted.value;

      expect(await guarded(tx =>
        tx.bid.count({
          where: {
            auctionId,
            reauctionAttemptId: active.attemptId,
          },
        })
      )).toBe(1);

      const other = teamIds[0] === firstBid.leadingTeamId ? 1 : 0;

      async function settle(attemptId: string) {
        return guarded(async tx => {
          await tx.$queryRaw`
            SELECT id FROM public."Auction"
            WHERE id = ${auctionId}::uuid
            FOR UPDATE
          `;

          return settleLockedFreshSquadReauctionAttempt(
            tx, { auctionId, roundId, attemptId },
          );
        }, {
          isolationLevel: 'Serializable',
          maxWait: 5000,
          timeout: 15000,
        });
      }

      const beforeEarlySettlement = await inventory(auctionId);

      const earlyError = await settle(active.attemptId)
        .then(() => null, error => error as unknown);

      expect(earlyError).toBeInstanceOf(Error);

      expect(String(earlyError)).not.toMatch(
        /consistent transaction isolation|snapshot selection failed/i
      );

      expect(await inventory(auctionId))
        .toEqual(beforeEarlySettlement);

      console.log(
        'PASS: Early settlement rejected without writes:',
        String(earlyError),
      );

      console.log('STAGE 6: Settlement and final-team completion');


      console.log('STAGE 6A: Permanent finance rejection tests');

      async function rejectedFinance(
        label: string,
        operation: () => Promise<unknown>,
      ) {
        const before = await inventory(auctionId);

        const error = await operation()
          .then(() => null, failure => failure as unknown);

        expect(error).toBeInstanceOf(Error);
        expect(String(error)).toMatch(/CP20 Fresh Squad/i);

        expect(await inventory(auctionId)).toEqual(before);

        console.log('PASS: Finance rejection:', label);
      }

      await rejectedFinance('arbitrary purse deduction', () =>
        guarded(tx => tx.auctionTeam.update({
          where: { id: firstBid.leadingTeamId },
          data: { remainingPurse: { decrement: 1 } },
        }))
      );

      await rejectedFinance('purse increase', () =>
        guarded(tx => tx.auctionTeam.update({
          where: { id: firstBid.leadingTeamId },
          data: { remainingPurse: { increment: 1 } },
        }))
      );

      await rejectedFinance('wrong team deduction', () =>
        guarded(tx => tx.auctionTeam.update({
          where: { id: teamIds[other] },
          data: { remainingPurse: { decrement: 5000000 } },
        }))
      );

      await rejectedFinance('retention mutation during settlement', () =>
        guarded(tx => tx.auctionTeam.update({
          where: { id: firstBid.leadingTeamId },
          data: {
            remainingPurse: { decrement: 5000000 },
            retentionDeduction: '1.00',
          },
        }))
      );

      await rejectedFinance('winning debit without corresponding sale', () =>
        guarded(tx => tx.auctionTeam.update({
          where: { id: firstBid.leadingTeamId },
          data: { remainingPurse: { decrement: 5000000 } },
        }))
      );

      vi.useFakeTimers({ toFake: ['Date'] });

      try {
        vi.setSystemTime(
          new Date(Date.parse(firstBid.biddingEndsAt) + 1),
        );


        await rejectedFinance('sale without corresponding purse debit', () =>
          guarded(tx => tx.reauctionAttempt.update({
            where: { id: active.attemptId },
            data: {
              status: 'SOLD',
              teamId: firstBid.leadingTeamId,
              soldPrice: '5000000.00',
              completedAt: new Date(),
            },
          }))
        );

        const first = await settle(active.attemptId);

        expect(first.status).toBe('SOLD');
        expect(first.teamId).toBe(firstBid.leadingTeamId);

        const next = await guarded(tx =>
          tx.reauctionAttempt.findFirstOrThrow({
            where: { auctionId, roundId, status: 'LIVE' },
          })
        );

        vi.setSystemTime(
          new Date(next.biddingStartedAt!.getTime() + 1),
        );

        const secondBid = await lifecycle.placeAuthorizedReauctionBid(
          secureClient,
          actors[other].evidence,
          {
            auctionId,
            roundId,
            attemptId: next.id,
            teamId: teamIds[other],
            amount: 5000000,
          },
        );

        vi.setSystemTime(
          new Date(Date.parse(secondBid.biddingEndsAt) + 1),
        );

        expect((await settle(next.id)).status).toBe('SOLD');

        const review = await inventory(auctionId);

        expect(review.auction.phase).toBe('FINAL_REVIEW');

        expect(review.teams.every(team =>
          team.squadCompletedAt !== null &&
          team.remainingPurse.toFixed(2) === '1245000000.00'
        )).toBe(true);

        const attempts = await guarded(tx =>
          tx.reauctionAttempt.findMany({
            where: { auctionId, roundId },
            orderBy: { queueOrder: 'asc' },
          })
        );

        expect(attempts.map(a => a.status)).toEqual([
          'SOLD', 'SOLD', 'NOT_AUCTIONED',
        ]);

        console.log('STAGE 7: Automatic closure and duplicate recovery');

        vi.setSystemTime(new Date(
          review.auction.finalReviewEndsAt!.getTime() + 1,
        ));

        await closeOrRecoverExpiredFreshSquadAuction(
          secureClient, auctionId,
        );

        const closed = await inventory(auctionId);

        expect(closed.auction.status).toBe('COMPLETED');
        expect(closed.auction.phase).toBe('FINISHED');

        await closeOrRecoverAuthorizedFreshSquadAuction(
          secureClient, f.actor.evidence, auctionId,
        );

        expect(await inventory(auctionId)).toEqual(closed);

        console.log('PASS: Complete positive lifecycle');
      } finally {
        vi.useRealTimers();
      }
    }, 60000);
  },
);
