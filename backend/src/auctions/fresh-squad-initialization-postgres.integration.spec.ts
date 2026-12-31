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

import { randomUUID } from 'node:crypto';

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
  'Fresh Squad actual isolated PostgreSQL initialization',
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

      await guarded(async tx => {
        await tx.user.upsert({
          where: { id: ownerId },
          update: {},
          create: {
            id: ownerId,
            fullName: 'Synthetic Auction Owner',
            username: `auc${ownerId.replace(/-/g, '').slice(0, 12)}`,
            usernameNormalized: `auc${ownerId.replace(/-/g, '').slice(0, 12)}`,
            email: `${ownerId}@example.invalid`,
            passwordHash: null,
            emailVerifiedAt: new Date(),
          },
        });

        await tx.auction.update({
          where: { id: bound.auction.id },
          data: { hostUserId: ownerId },
        });

        await tx.auction.update({
          where: { id: bound.auction.id },
          data: { selectedTeams: ['TEST', 'TEST2'] },
        });
      });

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

    it.each(['ALL_PLAYERS', 'SET_WISE'] as const)(
      'atomically initializes %s with verified prices and full purses',
      async queueMode => {
        const f = await initializationFixture();

        const result = await initializeFreshSquadDraft(
          initializationStore(f.id, queueMode),
          f.id,
          ownerId,
        );

        expect(result.teamCount).toBe(2);
        expect(result.playerCount).toBe(1);

        const saved = await inventory(f.id);

        expect(saved.teams).toHaveLength(2);
        expect(saved.players).toHaveLength(1);

        for (const team of saved.teams) {
          expect(team.totalPurse.toFixed(2))
            .toBe('1250000000.00');

          expect(team.remainingPurse.toFixed(2))
            .toBe('1250000000.00');

          expect(team.retentionDeduction.toFixed(2))
            .toBe('0.00');
        }

        const player = saved.players[0];

        expect(player.playerId).toBe(playerId);
        expect(player.basePrice.toFixed(2)).toBe('5000000.00');
        expect(player.queueOrder).toBe(1);
        expect(player.officialSerial).toBe(1);
        expect(player.status).toBe('QUEUED');
        expect(player.teamId).toBeNull();
        expect(player.soldPrice).toBeNull();

        if (queueMode === 'ALL_PLAYERS') {
          expect(player.setNumber).toBeNull();
          expect(player.setCode).toBeNull();
        } else {
          expect(player.setNumber).toBe(1);
          expect(player.setCode).toBe('TEST');
          expect(player.setAssignmentSource).toBe('OFFICIAL');
        }

        expect(saved.retained).toBe(0);
        expect(saved.bids).toBe(0);
        expect(saved.auction.status).toBe('DRAFT');
        expect(saved.auction.phase).toBe('IDLE');

        expect(saved.auction.datasetId)
          .toBe(f.pair.dataset.dataset.id);

        expect(saved.auction.rulebookId)
          .toBe(f.pair.rulebook.row.id);
      },
      20000,
    );

    it('rejects mismatched persisted team selection without writes', async () => {
      const f = await initializationFixture();

      await guarded(tx => tx.auction.update({
        where: { id: f.id },
        data: { selectedTeams: ['TEST'] },
      }));

      await expect(
        initializeFreshSquadDraft(
          initializationStore(f.id),
          f.id,
          ownerId,
        ),
      ).rejects.toThrow(
        /do not match persisted auction selection/i,
      );

      await assertEmpty(f.id);
    }, 20000);

    it('rejects unauthorized initialization without writes', async () => {
      const f = await initializationFixture();

      await expect(
        initializeFreshSquadDraft(
          initializationStore(f.id),
          f.id,
          randomUUID(),
        ),
      ).rejects.toThrow(/authorization denied/i);

      await assertEmpty(f.id);
    }, 20000);

    it('rejects exclusion of the complete player pool', async () => {
      const f = await initializationFixture();

      await expect(
        initializeFreshSquadDraft(
          initializationStore(f.id, 'ALL_PLAYERS', [playerId]),
          f.id,
          ownerId,
        ),
      ).rejects.toThrow();

      await assertEmpty(f.id);
    }, 20000);

    it('rolls back real team inserts after a rejected player plan', async () => {
      const f = await initializationFixture();
      let teamsInserted = false;

      await expect(
        initializationStore(f.id).transaction(async adapter => {
          const input = await adapter.lockAuthorizeAndLoad(
            f.id,
            ownerId,
          );

          const teams = buildFreshSquadTeamPlan(input.teamInput);

          const count = await adapter.persistTeams(f.id, teams);

          expect(count).toBe(2);
          teamsInserted = true;

          await adapter.persistPlayers(f.id, []);
        }),
      ).rejects.toThrow();

      expect(teamsInserted).toBe(true);

      await assertEmpty(f.id);
    }, 20000);


    it('rolls back teams after PostgreSQL rejects an invalid player price', async () => {
      const f = await initializationFixture();

      let transaction:
        Parameters<
          FreshSquadInitializationAuthority[
            'authorizeAndLoadConfiguration'
          ]
        >[0] | undefined;

      let teamsInserted = false;
      let databaseRejected = false;

      const authority: FreshSquadInitializationAuthority = {
        async authorizeAndLoadConfiguration(tx, auctionId, actorId) {
          if (auctionId !== f.id || actorId !== ownerId) {
            return null;
          }

          transaction = tx;

          return {
            selectedTeamCodes: ['TEST', 'TEST2'],
            excludedPlayerIds: [],
            queueMode: 'ALL_PLAYERS',
          };
        },
      };

      const store = new PrismaFreshSquadInitializationStore(
        { $transaction: guarded } as unknown as
          ConstructorParameters<
            typeof PrismaFreshSquadInitializationStore
          >[0],
        authority,
      );

      await expect(
        store.transaction(async adapter => {
          const input = await adapter.lockAuthorizeAndLoad(
            f.id,
            ownerId,
          );

          const teams = buildFreshSquadTeamPlan(input.teamInput);

          expect(
            await adapter.persistTeams(f.id, teams),
          ).toBe(2);

          teamsInserted = true;

          if (!transaction) {
            throw new Error('Test transaction unavailable.');
          }

          expect(
            await transaction.auctionTeam.count({
              where: { auctionId: f.id },
            }),
          ).toBe(2);

          try {
            await transaction.auctionPlayer.createMany({
              data: [{
                auctionId: f.id,
                playerId,
                queueOrder: 1,
                basePrice: '1.00',
                officialSerial: 1,
                status: 'QUEUED',
              }],
            });
          } catch (error) {
            expect(String(error)).toMatch(
              /23514|base.?price/i,
            );

            databaseRejected = true;
            throw error;
          }

          throw new Error(
            'Database unexpectedly accepted an invalid player price.',
          );
        }),
      ).rejects.toThrow();

      expect(teamsInserted).toBe(true);
      expect(databaseRejected).toBe(true);

      await assertEmpty(f.id);
    }, 20000);

    it('allows exactly one concurrent initialization', async () => {
      const f = await initializationFixture();

      const results = await Promise.allSettled([
        initializeFreshSquadDraft(
          initializationStore(f.id), f.id, ownerId,
        ),
        initializeFreshSquadDraft(
          initializationStore(f.id), f.id, ownerId,
        ),
      ]);

      expect(results.filter(r => r.status === 'fulfilled'))
        .toHaveLength(1);

      expect(results.filter(r => r.status === 'rejected'))
        .toHaveLength(1);

      const saved = await inventory(f.id);

      expect(saved.teams).toHaveLength(2);
      expect(saved.players).toHaveLength(1);
      expect(saved.retained).toBe(0);
      expect(saved.bids).toBe(0);
    }, 30000);

    it('rejects repeated initialization', async () => {
      const f = await initializationFixture();
      const adapter = initializationStore(f.id);

      await initializeFreshSquadDraft(adapter, f.id, ownerId);

      await expect(
        initializeFreshSquadDraft(adapter, f.id, ownerId),
      ).rejects.toThrow();

      const saved = await inventory(f.id);

      expect(saved.teams).toHaveLength(2);
      expect(saved.players).toHaveLength(1);
    }, 20000);

    it('preserves the activation restriction after initialization', async () => {
      const f = await initializationFixture();

      await initializeFreshSquadDraft(
        initializationStore(f.id), f.id, ownerId,
      );

      await expect(
        guarded(tx => tx.auction.update({
          where: { id: f.id },
          data: { status: 'ACTIVE' },
        })),
      ).rejects.toThrow(/activation is not enabled/i);

      const saved = await inventory(f.id);

      expect(saved.auction.status).toBe('DRAFT');
    }, 20000);
  },
);
