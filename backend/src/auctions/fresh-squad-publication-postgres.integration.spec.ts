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
  'Fresh Squad actual isolated PostgreSQL publication',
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
          expectedTeamCodes: [team.teamCode],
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

    it('publishes reviewed rulebook via actual maintainer service', async () => {
      const f = await rulebookFixture();

      const evidence = process.env.CP20_EVIDENCE_DIR;

      if (!evidence) {
        throw new Error('Missing evidence directory.');
      }

      const directory = realpathSync(mkdtempSync(
        join(evidence, 'synthetic-review-'),
      ));

      chmodSync(directory, 0o700);

      const reviewId = 'runtime-rulebook';

      writeFileSync(
        join(directory, `${reviewId}.json`),
        canonicalSnapshotJson({
          schema: 'cricket-auction:fresh-squad-review:v1',
          reviewId,
          kind: 'RULEBOOK',
          review: f.review,
        }),
        { flag: 'wx', mode: 0o600 },
      );

      const service = new FreshSquadMaintainerPublication(
        store,
        new PrivateMaintainerReviewDirectory(directory),
      );

      const result = await service.execute(reviewId);
      const saved = await readRulebook(f.row.id);

      expect(saved.contentDigest).toBe(result.contentDigest);
      expect(saved.contentDigest).toBe(f.input.reviewedDigest);
      expect(saved.verifiedAt).toBeInstanceOf(Date);
    });

    it('rejects incorrect digest without publishing', async () => {
      const f = await rulebookFixture();

      await expect(
        f.publisher.publishRulebook({
          ...f.input,
          reviewedDigest: 'f'.repeat(64),
        }),
      ).rejects.toThrow(/digest/i);

      const saved = await readRulebook(f.row.id);

      expect(saved.verifiedAt).toBeNull();
      expect(saved.contentDigest).toBeNull();
    });

    it('rejects repeated rulebook publication', async () => {
      const f = await rulebookFixture();

      await f.publisher.publishRulebook(f.input);

      await expect(
        f.publisher.publishRulebook(f.input),
      ).rejects.toThrow();
    });

    it('publishes verified dataset atomically', async () => {
      const f = await datasetFixture();

      const result = await f.publisher.publishDataset(f.input);

      const saved = await readDataset(f.dataset.id);

      expect(saved.contentDigest).toBe(result.contentDigest);
      expect(saved.contentDigest).toBe(f.input.reviewedDigest);
      expect(saved.freshSquadReady).toBe(true);
      expect(saved.officialRetentionReady).toBe(false);
      expect(saved.customRetentionReady).toBe(false);
      expect(saved.verifiedAt).toBeInstanceOf(Date);
      expect(saved.contentRevision).toBe(f.input.expectedRevision);
    });

    it('rejects stale dataset revision without publication', async () => {
      const f = await datasetFixture();

      await guarded(tx =>
        tx.auctionDatasetPlayer.update({
          where: {
            datasetId_playerId: {
              datasetId: f.dataset.id,
              playerId,
            },
          },
          data: {
            playerName: 'Changed synthetic player',
          },
        }),
      );

      await expect(
        f.publisher.publishDataset(f.input),
      ).rejects.toThrow(/revision/i);

      const saved = await readDataset(f.dataset.id);

      expect(saved.contentRevision).toBeGreaterThan(
        f.input.expectedRevision,
      );

      expect(saved.verifiedAt).toBeNull();
      expect(saved.contentDigest).toBeNull();
      expect(saved.freshSquadReady).toBe(false);
    });

    it('rejects incomplete independently reviewed inventory', async () => {
      const f = await datasetFixture();

      const publisher = new FreshSquadSnapshotPublisher(
        store,
        new FreshSquadBusinessValidation({
          dataset: {
            ...f.review,
            expectedTeamCodes: [
              ...f.review.expectedTeamCodes,
              'MISSING',
            ],
          },
        }),
      );

      await expect(
        publisher.publishDataset(f.input),
      ).rejects.toThrow(/inventory/i);

      const saved = await readDataset(f.dataset.id);

      expect(saved.verifiedAt).toBeNull();
      expect(saved.freshSquadReady).toBe(false);
    });

    it('allows exactly one concurrent rulebook publication', async () => {
      const f = await rulebookFixture();

      const results = await Promise.allSettled([
        f.publisher.publishRulebook(f.input),
        f.publisher.publishRulebook(f.input),
      ]);

      expect(
        results.filter(r => r.status === 'fulfilled'),
      ).toHaveLength(1);

      expect(
        results.filter(r => r.status === 'rejected'),
      ).toHaveLength(1);

      expect(
        (await readRulebook(f.row.id)).contentDigest,
      ).toBe(f.input.reviewedDigest);
    });

    it('allows exactly one concurrent dataset publication', async () => {
      const f = await datasetFixture();

      const results = await Promise.allSettled([
        f.publisher.publishDataset(f.input),
        f.publisher.publishDataset(f.input),
      ]);

      expect(
        results.filter(r => r.status === 'fulfilled'),
      ).toHaveLength(1);

      expect(
        results.filter(r => r.status === 'rejected'),
      ).toHaveLength(1);

      expect(
        (await readDataset(f.dataset.id)).contentDigest,
      ).toBe(f.input.reviewedDigest);
    });

    it('rolls back actual publication write on transaction failure', async () => {
      const f = await rulebookFixture();

      await expect(
        store.transaction(async tx => {
          await tx.lockRulebook(f.row.id);

          const count = await tx.publishRulebookIfDraft(
            f.row.id,
            {
              verifiedAt: new Date(),
              contentDigest: f.input.reviewedDigest,
            },
          );

          expect(count).toBe(1);

          throw new Error('Intentional runtime rollback');
        }),
      ).rejects.toThrow(/intentional runtime rollback/i);

      const saved = await readRulebook(f.row.id);

      expect(saved.contentDigest).toBeNull();
      expect(saved.verifiedAt).toBeNull();
    });

    it('rejects child mutation after dataset publication', async () => {
      const f = await datasetFixture();

      await f.publisher.publishDataset(f.input);

      await expect(
        guarded(tx =>
          tx.auctionDatasetPlayer.update({
            where: {
              datasetId_playerId: {
                datasetId: f.dataset.id,
                playerId,
              },
            },
            data: {
              playerName: 'Forbidden published mutation',
            },
          }),
        ),
      ).rejects.toThrow();

      const saved = await readDataset(f.dataset.id);

      expect(saved.contentDigest).toBe(f.input.reviewedDigest);
      expect(saved.contentRevision).toBe(f.input.expectedRevision);
    });

    function gate() {
      let release!: () => void;

      const promise = new Promise<void>(resolve => {
        release = resolve;
      });

      return { promise, release };
    }

    function restrictedStore(
      target: 'reader' | 'maintainer',
    ) {
      const restricted = {
        $transaction: async <T>(
          work: (tx: Tx) => Promise<T>,
          options?: {
            maxWait?: number;
            timeout?: number;
            isolationLevel?: Prisma.TransactionIsolationLevel;
          },
        ): Promise<T> => {
          return guarded(async tx => {
            if (target === 'reader') {
              await tx.$executeRawUnsafe(
                'SET LOCAL ROLE cp20_publication_reader',
              );
            } else {
              await tx.$executeRawUnsafe(
                'SET LOCAL ROLE cp20_publication_maintainer',
              );
            }

            const identity = await tx.$queryRaw<Array<{
              role: string;
              session: string;
            }>>`
              SELECT
                current_user AS role,
                session_user AS session
            `;

            const expectedRole = target === 'reader'
              ? 'cp20_publication_reader'
              : 'cp20_publication_maintainer';

            if (
              identity.length !== 1 ||
              identity[0].role !== expectedRole ||
              identity[0].session !== role
            ) {
              throw new Error(
                'Restricted transaction role mismatch.',
              );
            }

            return work(tx);
          }, options);
        },
      } as unknown as Pick<PrismaClient, '$transaction'>;

      return new PrismaSnapshotPublicationStore(restricted);
    }

    it('publication lock prevents concurrent child mutation', async () => {
      const f = await datasetFixture();

      const entered = gate();
      const release = gate();

      const validation = new FreshSquadBusinessValidation({
        dataset: f.review,
      });

      const publisher = new FreshSquadSnapshotPublisher(
        store,
        {
          validateRulebook: row =>
            validation.validateRulebook(row),

          validateDataset: async (dataset, teams, players) => {
            validation.validateDataset(dataset, teams, players);

            entered.release();

            await release.promise;
          },
        },
      );

      const publication = publisher.publishDataset(f.input);

      try {
        await Promise.race([
          entered.promise,
          publication.then(() => {
            throw new Error(
              'Publication completed before concurrency probe.',
            );
          }),
        ]);

        await expect(
          guarded(async tx => {
            await tx.$queryRaw`
              SELECT set_config('lock_timeout', '250ms', true)
            `;

            await tx.$executeRaw`
              UPDATE public."AuctionDatasetPlayer"
              SET "playerName" = 'Concurrent forbidden mutation'
              WHERE "datasetId" = ${f.dataset.id}::uuid
                AND "playerId" = ${playerId}::uuid
            `;
          }),
        ).rejects.toThrow(/lock timeout|55P03/i);
      } finally {
        release.release();
        await publication;
      }

      const saved = await readDataset(f.dataset.id);

      expect(saved.freshSquadReady).toBe(true);
      expect(saved.contentDigest).toBe(f.input.reviewedDigest);
      expect(saved.contentRevision).toBe(f.input.expectedRevision);
    });

    it('concurrent child mutation invalidates waiting publication review', async () => {
      const f = await datasetFixture();

      const mutated = gate();
      const release = gate();

      const mutation = guarded(async tx => {
        await tx.auctionDatasetPlayer.update({
          where: {
            datasetId_playerId: {
              datasetId: f.dataset.id,
              playerId,
            },
          },
          data: {
            playerName: 'Concurrent committed mutation',
          },
        });

        mutated.release();

        await release.promise;
      }, { timeout: 10000 });

      await Promise.race([
        mutated.promise,
        mutation.then(() => {
          throw new Error(
            'Mutation completed before concurrency probe.',
          );
        }),
      ]);

      const outcome = f.publisher
        .publishDataset(f.input)
        .then(
          value => ({ ok: true as const, value }),
          error => ({ ok: false as const, error }),
        );

      let observedWaitingTransaction = false;

      try {
        const deadline = Date.now() + 2000;

        while (Date.now() < deadline) {
          const waiting = await guarded(tx =>
            tx.$queryRaw<Array<{ count: number }>>`
              SELECT count(*)::int AS count
              FROM pg_stat_activity
              WHERE datname = current_database()
                AND pid <> pg_backend_pid()
                AND wait_event_type = 'Lock'
                AND query ILIKE '%AuctionDataset%'
            `,
          );

          if (waiting[0]?.count > 0) {
            observedWaitingTransaction = true;
            break;
          }

          await new Promise(resolve => setTimeout(resolve, 25));
        }

        expect(observedWaitingTransaction).toBe(true);
      } finally {
        release.release();
        await mutation;
      }

      const result = await outcome;

      expect(result.ok).toBe(false);

      if (result.ok) {
        throw new Error(
          'Publication incorrectly accepted stale content.',
        );
      }

      expect(String(result.error)).toMatch(/revision/i);

      const saved = await readDataset(f.dataset.id);

      expect(saved.contentRevision).toBeGreaterThan(
        f.input.expectedRevision,
      );

      expect(saved.verifiedAt).toBeNull();
      expect(saved.contentDigest).toBeNull();
      expect(saved.freshSquadReady).toBe(false);
    });

    it('read-only database role cannot publish rulebook or dataset', async () => {
      const rulebook = await rulebookFixture();
      const dataset = await datasetFixture();

      const publisher = new FreshSquadSnapshotPublisher(
        restrictedStore('reader'),
        new FreshSquadBusinessValidation({
          rulebook: rulebook.review,
          dataset: dataset.review,
        }),
      );

      await expect(
        publisher.publishRulebook(rulebook.input),
      ).rejects.toThrow(/permission denied|42501/i);

      await expect(
        publisher.publishDataset(dataset.input),
      ).rejects.toThrow(/permission denied|42501/i);

      expect(
        (await readRulebook(rulebook.row.id)).verifiedAt,
      ).toBeNull();

      expect(
        (await readDataset(dataset.dataset.id)).verifiedAt,
      ).toBeNull();
    });

    it('limited synthetic maintainer can publish verified snapshots', async () => {
      const rulebook = await rulebookFixture();
      const dataset = await datasetFixture();

      const publisher = new FreshSquadSnapshotPublisher(
        restrictedStore('maintainer'),
        new FreshSquadBusinessValidation({
          rulebook: rulebook.review,
          dataset: dataset.review,
        }),
      );

      const savedRulebook = await publisher.publishRulebook(
        rulebook.input,
      );

      const savedDataset = await publisher.publishDataset(
        dataset.input,
      );

      expect(savedRulebook.contentDigest).toBe(
        rulebook.input.reviewedDigest,
      );

      expect(savedDataset.contentDigest).toBe(
        dataset.input.reviewedDigest,
      );

      expect(
        (await readDataset(dataset.dataset.id)).freshSquadReady,
      ).toBe(true);
    });

    it('limited synthetic maintainer cannot rewrite business content', async () => {
      const f = await rulebookFixture();

      await expect(
        guarded(async tx => {
          await tx.$executeRawUnsafe(
            'SET LOCAL ROLE cp20_publication_maintainer',
          );

          const identity = await tx.$queryRaw<Array<{
            role: string;
          }>>`
            SELECT current_user AS role
          `;

          expect(identity[0]?.role).toBe(
            'cp20_publication_maintainer',
          );

          await tx.auctionRulebook.update({
            where: { id: f.row.id },
            data: {
              teamPurse: '1.00',
            },
          });
        }),
      ).rejects.toThrow(/permission denied|42501/i);

      const saved = await readRulebook(f.row.id);

      expect(saved.teamPurse.toFixed(2)).toBe(
        f.row.teamPurse.toFixed(2),
      );

      expect(saved.verifiedAt).toBeNull();
    });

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

    it('binds the newest published pair and ignores newer unpublished drafts', async () => {
      const first = await publishedPair();

      const second = await publishedPair(
        first.scope.leagueId,
        2,
      );

      await rulebookFixture(first.scope.leagueId, 3);
      await datasetFixture(first.scope.leagueId, 3);

      const result = await createBoundDraft(first.scope);

      expect(result.snapshots.rulebookVersion).toBe(2);
      expect(result.snapshots.datasetVersion).toBe(2);

      expect(result.snapshots.rulebookDigest).toBe(
        second.rulebook.input.reviewedDigest,
      );

      expect(result.snapshots.datasetDigest).toBe(
        second.dataset.input.reviewedDigest,
      );

      const saved = await guarded(tx =>
        tx.auction.findUniqueOrThrow({
          where: { id: result.auction.id },
        }),
      );

      expect(saved.rulebookId).toBe(second.rulebook.row.id);
      expect(saved.datasetId).toBe(second.dataset.dataset.id);
      expect(saved.leagueId).toBe(first.scope.leagueId);
      expect(saved.season).toBe('SYNTHETIC');
      expect(saved.mode).toBe('EXISTING_LEAGUE');
      expect(saved.format).toBe('FRESH_SQUAD');
      expect(saved.status).toBe('DRAFT');
      expect(saved.phase).toBe('IDLE');
      expect(saved.visibility).toBe('PRIVATE');
      expect(saved.leagueRulesId).toBeNull();

      expect(await guarded(tx =>
        tx.auctionTeam.count({
          where: { auctionId: saved.id },
        }),
      )).toBe(0);

      expect(await guarded(tx =>
        tx.auctionPlayer.count({
          where: { auctionId: saved.id },
        }),
      )).toBe(0);
    });

    it('rejects missing published rulebook without creating a draft', async () => {
      const dataset = await datasetFixture();

      await dataset.publisher.publishDataset(dataset.input);

      const scope = {
        leagueId: dataset.dataset.leagueId,
        season: dataset.dataset.season,
      };

      await expect(
        createBoundDraft(scope),
      ).rejects.toThrow(/No published rulebook/i);

      await assertNoBoundDraft(scope);
    });

    it('rejects missing published dataset without creating a draft', async () => {
      const rulebook = await rulebookFixture();

      await rulebook.publisher.publishRulebook(
        rulebook.input,
      );

      const scope = {
        leagueId: rulebook.row.leagueId,
        season: rulebook.row.season,
      };

      await expect(
        createBoundDraft(scope),
      ).rejects.toThrow(/No published dataset/i);

      await assertNoBoundDraft(scope);
    });

    it('rejects invalid latest rulebook digest without fallback', async () => {
      const first = await publishedPair();

      const bad = await rulebookFixture(
        first.scope.leagueId,
        2,
      );

      // Deliberately create invalid synthetic publication metadata
      // through the isolated administrative test connection.
      // No trigger or database constraint is disabled.
      await guarded(tx =>
        tx.auctionRulebook.update({
          where: { id: bad.row.id },
          data: {
            verifiedAt: new Date(),
            contentDigest: 'f'.repeat(64),
          },
        }),
      );

      expect(
        (await readRulebook(bad.row.id)).verifiedAt,
      ).toBeInstanceOf(Date);

      await expect(
        createBoundDraft(first.scope),
      ).rejects.toThrow(/rulebook digest mismatch/i);

      await assertNoBoundDraft(first.scope);
    });

    it('rejects invalid latest dataset digest without fallback', async () => {
      const first = await publishedPair();

      const bad = await datasetFixture(
        first.scope.leagueId,
        2,
      );

      await guarded(tx =>
        tx.auctionDataset.update({
          where: { id: bad.dataset.id },
          data: {
            verifiedAt: new Date(),
            contentDigest: 'f'.repeat(64),
            freshSquadReady: true,
          },
        }),
      );

      expect(
        (await readDataset(bad.dataset.id)).freshSquadReady,
      ).toBe(true);

      await expect(
        createBoundDraft(first.scope),
      ).rejects.toThrow(/dataset digest mismatch/i);

      await assertNoBoundDraft(first.scope);
    });

    it('rejects actual Read Committed isolation without creating a draft', async () => {
      const pair = await publishedPair();

      await expect(
        guarded(
          tx => bindFreshSquadDraft(tx, {
            name: 'Synthetic Fresh Squad',
            ...pair.scope,
          }),
          {
            isolationLevel: 'ReadCommitted',
            maxWait: 5000,
            timeout: 15000,
          },
        ),
      ).rejects.toThrow(/consistent transaction isolation/i);

      await assertNoBoundDraft(pair.scope);
    });

    it('rolls back an inserted draft when the caller transaction fails', async () => {
      const pair = await publishedPair();

      let insertedId: string | undefined;

      await expect(
        guarded(async tx => {
          const result = await bindFreshSquadDraft(tx, {
            name: 'Synthetic rollback draft',
            ...pair.scope,
          });

          insertedId = result.auction.id;

          const inside = await tx.auction.findUniqueOrThrow({
            where: { id: insertedId },
          });

          expect(inside.datasetId).toBe(
            pair.dataset.dataset.id,
          );

          throw new Error('CP20 intentional rollback');
        }, repeatableRead),
      ).rejects.toThrow('CP20 intentional rollback');

      expect(insertedId).toBeDefined();

      const saved = await guarded(tx =>
        tx.auction.findUnique({
          where: { id: insertedId! },
        }),
      );

      expect(saved).toBeNull();

      await assertNoBoundDraft(pair.scope);
    });

    it('rejects snapshot replacement, identity changes and premature activation', async () => {
      const first = await publishedPair();
      const bound = await createBoundDraft(first.scope);

      const second = await publishedPair(
        first.scope.leagueId,
        2,
      );

      const id = bound.auction.id;

      await expect(
        guarded(tx =>
          tx.auction.update({
            where: { id },
            data: { rulebookId: second.rulebook.row.id },
          }),
        ),
      ).rejects.toThrow(/snapshot references cannot change/i);

      await expect(
        guarded(tx =>
          tx.auction.update({
            where: { id },
            data: { datasetId: second.dataset.dataset.id },
          }),
        ),
      ).rejects.toThrow(/snapshot references cannot change/i);

      await expect(
        guarded(tx =>
          tx.auction.update({
            where: { id },
            data: { format: 'OFFICIAL_RETENTION' },
          }),
        ),
      ).rejects.toThrow(/format cannot change/i);

      await expect(
        guarded(tx =>
          tx.auction.update({
            where: { id },
            data: { season: 'OTHER_SYNTHETIC' },
          }),
        ),
      ).rejects.toThrow(/identity cannot change/i);

      await expect(
        guarded(tx =>
          tx.auction.update({
            where: { id },
            data: { status: 'ACTIVE' },
          }),
        ),
      ).rejects.toThrow(/activation is not enabled/i);

      const saved = await guarded(tx =>
        tx.auction.findUniqueOrThrow({
          where: { id },
        }),
      );

      expect(saved.rulebookId).toBe(first.rulebook.row.id);
      expect(saved.datasetId).toBe(first.dataset.dataset.id);
      expect(saved.format).toBe('FRESH_SQUAD');
      expect(saved.status).toBe('DRAFT');
      expect(saved.season).toBe('SYNTHETIC');
    });

    it('pins a consistent snapshot during concurrent version publication', async () => {
      const first = await publishedPair();

      const nextRulebook = await rulebookFixture(
        first.scope.leagueId,
        2,
      );

      const nextDataset = await datasetFixture(
        first.scope.leagueId,
        2,
      );

      const original = await guarded(async tx => {
        // Establish the transaction snapshot before the independent
        // publication transactions commit.
        const before = await tx.auctionRulebook.findUniqueOrThrow({
          where: { id: first.rulebook.row.id },
        });

        expect(before.verifiedAt).toBeInstanceOf(Date);

        await nextRulebook.publisher.publishRulebook(
          nextRulebook.input,
        );

        await nextDataset.publisher.publishDataset(
          nextDataset.input,
        );

        return bindFreshSquadDraft(tx, {
          name: 'Synthetic concurrent binding',
          ...first.scope,
        });
      }, repeatableRead);

      expect(original.snapshots.rulebookVersion).toBe(1);
      expect(original.snapshots.datasetVersion).toBe(1);
      expect(original.auction.rulebookId).toBe(
        first.rulebook.row.id,
      );
      expect(original.auction.datasetId).toBe(
        first.dataset.dataset.id,
      );

      const subsequent = await createBoundDraft(first.scope);

      expect(subsequent.snapshots.rulebookVersion).toBe(2);
      expect(subsequent.snapshots.datasetVersion).toBe(2);
      expect(subsequent.auction.rulebookId).toBe(
        nextRulebook.row.id,
      );
      expect(subsequent.auction.datasetId).toBe(
        nextDataset.dataset.id,
      );

      const preserved = await guarded(tx =>
        tx.auction.findUniqueOrThrow({
          where: { id: original.auction.id },
        }),
      );

      expect(preserved.rulebookId).toBe(first.rulebook.row.id);
      expect(preserved.datasetId).toBe(first.dataset.dataset.id);
    });

    it('supports actual Serializable transaction binding', async () => {
      const pair = await publishedPair();

      const result = await guarded(
        tx => bindFreshSquadDraft(tx, {
          name: 'Synthetic Serializable draft',
          ...pair.scope,
        }),
        {
          isolationLevel: 'Serializable',
          maxWait: 5000,
          timeout: 15000,
        },
      );

      const saved = await guarded(tx =>
        tx.auction.findUniqueOrThrow({
          where: { id: result.auction.id },
        }),
      );

      expect(saved.rulebookId).toBe(pair.rulebook.row.id);
      expect(saved.datasetId).toBe(pair.dataset.dataset.id);
      expect(saved.status).toBe('DRAFT');
    });
  },
);
