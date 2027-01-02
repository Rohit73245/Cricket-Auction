import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';

import {
  afterAll, beforeAll, describe, expect, it,
} from 'vitest';

import { PrismaPg } from '@prisma/adapter-pg';

import {
  PrismaClient, type Prisma,
} from '../../generated/prisma/client.js';

import type { PrismaService } from '../prisma.service.js';
import type { AuthenticatedSession } from '../auth/http/authenticated-session.service.js';

import {
  calculateRulebookDigest,
  calculateDatasetDigest,
} from './auction-snapshot-digest.js';

import {
  initializePersistentExistingLeagueCustomRetentionDraft as initialize,
  type ExistingLeagueRetentionSelectionSource,
  type FinalizedExistingLeagueRetentionSelections,
} from './existing-league-custom-retention-persistent-initialization.js';
import {
  IPL_2025_CUSTOM_RETENTION_POLICY_CANDIDATE,
} from './existing-league-retention-finance.js';

type Tx = Prisma.TransactionClient;

const enabled = process.env.CP21_RUNTIME_ENABLED === '1';

describe.skipIf(!enabled)(
  'Existing League Custom Retention isolated PostgreSQL persistence',
  () => {
    let prisma: PrismaClient;

    const database = process.env.CP21_DATABASE ?? '';
    const socket = process.env.CP21_SOCKET ?? '';
    const directory = process.env.CP21_PGDATA ?? '';
    const systemId = process.env.CP21_SYSTEM_ID ?? '';
    const zone = process.env.CP21_ZONE ?? '';
    const port = Number(process.env.CP21_PORT);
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

      const row = rows[0];

      if (
        rows.length !== 1 ||
        row.database !== database ||
        row.role !== role ||
        row.directory !== directory ||
        row.systemId !== systemId ||
        row.timezone !== zone ||
        row.socket !== true ||
        row.port !== String(port) ||
        row.listen !== ''
      ) {
        throw new Error('Isolated PostgreSQL identity mismatch');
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
        !['cp20_closure_utc', 'cp20_closure_ist'].includes(database) ||
        zone !== (database === 'cp20_closure_utc' ? 'UTC' : 'Asia/Kolkata') ||
        systemId !== '7725089508074859698' ||
        port !== 60943 ||
        socket !== '/private/tmp/cp20-socket.7U6Ik1T0' ||
        directory !== '/Users/rohit/Documents/CRICKET-CP20-TESTS/closure-runtime.swUmNm4X/pgdata' ||
        realpathSync(socket) !== socket ||
        realpathSync(directory) !== directory ||
        process.env.DATABASE_URL !== undefined ||
        process.env.DIRECT_URL !== undefined ||
        process.env.SHADOW_DATABASE_URL !== undefined
      ) {
        throw new Error('Unsafe PostgreSQL runtime');
      }

      const stat = lstatSync(socket);

      if (
        !stat.isDirectory() ||
        stat.uid !== process.getuid?.() ||
        (stat.mode & 0o777) !== 0o700
      ) {
        throw new Error('Unsafe private socket');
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

      await guarded(async () => undefined);
    }, 20000);

    afterAll(async () => {
      if (prisma) {
        await prisma.$disconnect();
      }
    });


    async function account(tx: Tx) {
      const username = 'crk' + randomUUID().replace(/-/g, '').slice(0, 12);
      const time = new Date(Date.now() - 1000);
      const user = await tx.user.create({
        data: {
          fullName: 'Synthetic integration account',
          username,
          usernameNormalized: username,
          email: `${username}@example.invalid`,
          emailVerifiedAt: time,
          createdAt: time,
          updatedAt: time,
        },
      });

      const session = await tx.authSession.create({
        data: {
          userId: user.id,
          refreshTokenHash: randomUUID().replace(/-/g, '')
            + randomUUID().replace(/-/g, ''),
          expiresAt: new Date(Date.now() + 600000),
          createdAt: time,
          lastUsedAt: time,
          updatedAt: time,
        },
      });

      return {
        userId: user.id,
        sessionId: session.id,
        authenticated: {
          identity: {
            userId: user.id,
            sessionId: session.id,
            expiresAt: Math.floor(Date.now() / 1000) + 600,
          },
          session: {
            userId: user.id,
            sessionId: session.id,
          },
        } as AuthenticatedSession,
      };
    }

    function client(rollback = false) {
      return {
        $transaction: <T>(
          work: (tx: Tx) => Promise<T>,
          options?: {
            maxWait?: number;
            timeout?: number;
            isolationLevel?: Prisma.TransactionIsolationLevel;
          },
        ) => guarded(async tx => {
          const result = await work(tx);
          if (rollback) throw new Error('synthetic rollback probe');
          return result;
        }, options),
      } as unknown as Pick<PrismaService, '$transaction'>;
    }

    async function fixture(
      queueMode: 'ALL_PLAYERS' | 'SET_WISE' = 'ALL_PLAYERS',
    ) {
      return guarded(async tx => {
        const host = await account(tx);
        const ownerA = await account(tx);
        const ownerB = await account(tx);

        const inventory = await tx.player.findMany({
          where: {
  id: {
    notIn: await (async () => {
      const registry = await tx.$queryRaw<Array<{ present: boolean }>>`
        SELECT to_regclass(
          'public."AuctionCustomRetentionInventoryIdentity"'
        ) IS NOT NULL AS present
      `;

      if (
        registry.length !== 1 ||
        typeof registry[0]?.present !== 'boolean'
      ) {
        throw new Error('Unable to verify synthetic inventory scope');
      }

      if (!registry[0].present) {
        return [];
      }

      const scoped = await tx.$queryRaw<
        Array<{ playerId: string }>
      >`
        SELECT "playerId"::text AS "playerId"
        FROM public."AuctionCustomRetentionInventoryIdentity"
        UNION
        SELECT "playerId"::text
        FROM public."AuctionCustomFreshSquadInventoryIdentity"
      `;

      return scoped.map(row => row.playerId);
    })()
  }
},

          take: 4,
          select: { id: true },
        });

        if (inventory.length !== 4) {
          throw new Error('Insufficient isolated player inventory');
        }

        const [retainedId, releasedId, nonparticipatingId, listedId] =
          inventory.map(player => player.id);

        const leagueId = 'IPL';
        const season = '2099';
        const highestRulebook = await tx.auctionRulebook.aggregate({
          where: { leagueId, season, format: 'CUSTOM_RETENTION' },
          _max: { version: true },
        });
        const highestDataset = await tx.auctionDataset.aggregate({
          where: { leagueId, season },
          _max: { version: true },
        });
        const version = Math.max(
          highestRulebook._max.version ?? 0,
          highestDataset._max.version ?? 0,
        ) + 1;

        const now = new Date();

        const rulebook = await tx.auctionRulebook.create({
          data: {
            leagueId,
            season,
            format: 'CUSTOM_RETENTION',
            version,
            currency: 'INR',
            teamPurse: '1250000000.00',
            minimumSquadSize: 18,
            maximumSquadSize: 25,
            maximumOverseasPlayers: 8,
            maximumOverseasInXI: 4,
            retentionPolicy: JSON.parse(JSON.stringify(
              IPL_2025_CUSTOM_RETENTION_POLICY_CANDIDATE,
            )) as Prisma.InputJsonValue,
            bidIncrements: {
              mode: 'FIXED_EXACT',
              source: 'SYNTHETIC',
              tiers: [{ below: 10000000, increment: 500000 }],
              aboveLastTier: { mode: 'FIXED', increment: 1000000 },
            },
            eligibilityPolicy: { mode: 'CUSTOM_RETENTION' },
            sourceEvidence: { reference: 'isolated-synthetic-fixture' },
          },
        });

        const rulebookDigest = calculateRulebookDigest({
          ...rulebook,
          teamPurse: rulebook.teamPurse.toFixed(2),
        });

        await tx.auctionRulebook.update({
          where: { id: rulebook.id },
          data: { verifiedAt: now, contentDigest: rulebookDigest },
        });

        const dataset = await tx.auctionDataset.create({
          data: {
            leagueId, season, version,
            sourceEvidence: { reference: 'isolated-synthetic-fixture' },
          },
        });

        await tx.auctionDatasetTeam.createMany({
          data: ['A', 'B', 'C'].map(teamCode => ({
            datasetId: dataset.id,
            teamCode,
            teamName: `Synthetic Team ${teamCode}`,
            officialTotalSpent: null,
            officialRemainingPurse: null,
            officialRetainedCount: null,
            officialOverseasCount: null,
            sourceEvidence: { reference: 'synthetic-team' },
          })),
        });

        await tx.auctionDatasetPlayer.createMany({
          data: [
            { playerId: retainedId, code: 'A', listed: false },
            { playerId: releasedId, code: 'B', listed: false },
            { playerId: nonparticipatingId, code: 'C', listed: false },
            { playerId: listedId, code: null, listed: true },
          ].map(({ playerId, code, listed }) => ({
            datasetId: dataset.id,
            playerId,
            playerName: `Synthetic ${playerId}`,
            nationality: 'India',
            role: 'BATTER' as const,
            classification: 'CAPPED' as const,
            isOverseas: false,
            isIndianUncapped: false,
            historicalTeamCode: code,
            officialRetainedTeamCode: null,
            isOfficialAuctionListed: listed,
            isEligibleReleasedPlayer: !listed,
            basePrice: listed ? '3000000.00' : null,
            priceSource: listed ? 'OFFICIAL' as const : null,
            officialSerial: listed ? 1 : null,
            officialSetNumber: listed ? 1 : null,
            officialSetCode: listed ? 'BA1' : null,
            sourceEvidence: { reference: 'synthetic-player' },
          })),
        });

        const current = await tx.auctionDataset.findUniqueOrThrow({
          where: { id: dataset.id },
        });

        const teams = await tx.auctionDatasetTeam.findMany({
          where: { datasetId: dataset.id },
        });

        const players = await tx.auctionDatasetPlayer.findMany({
          where: { datasetId: dataset.id },
        });

        const datasetDigest = calculateDatasetDigest(
          { ...current, customRetentionReady: true },
          teams.map(row => ({
            ...row,
            officialTotalSpent: row.officialTotalSpent?.toFixed(2) ?? null,
            officialRemainingPurse: row.officialRemainingPurse?.toFixed(2) ?? null,
          })),
          players.map(row => ({
            ...row,
            basePrice: row.basePrice?.toFixed(2) ?? null,
            officialSalary: row.officialSalary?.toFixed(2) ?? null,
            officialRetentionDeduction:
              row.officialRetentionDeduction?.toFixed(2) ?? null,
          })),
        );

        const prepared = await tx.auctionDataset.updateMany({
          where: {
            id: dataset.id,
            contentRevision: current.contentRevision,
            verifiedAt: null,
            contentDigest: null,
            customRetentionReady: false,
          },
          data: {
            verifiedAt: now,
            contentDigest: datasetDigest,
            customRetentionReady: true,
          },
        });

        if (prepared.count !== 1) {
          throw new Error('Synthetic dataset preparation failed');
        }

        const auction = await tx.auction.create({
          data: {
            name: `Synthetic Custom Retention ${randomUUID()}`,
            mode: 'EXISTING_LEAGUE',
            format: 'CUSTOM_RETENTION',
            status: 'DRAFT',
            phase: 'IDLE',
            visibility: 'PRIVATE',
            hostUserId: host.userId,
            leagueId,
            season,
            rulebookId: rulebook.id,
            datasetId: dataset.id,
            selectedTeams: ['A', 'B'],
            excludedPlayerIds: [],
            queueMode,
          },
        });

        const decisions: FinalizedExistingLeagueRetentionSelections = {
          auctionId: auction.id,
          rulebookId: rulebook.id,
          datasetId: dataset.id,
          rulebookDigest,
          datasetDigest,
          teams: [
            {
              teamCode: 'A',
              ownerUserId: ownerA.userId,
              finalized: true,
              revision: 1,
              selections: [
                { playerId: retainedId, salary: '150000000.00' },
              ],
            },
            {
              teamCode: 'B',
              ownerUserId: ownerB.userId,
              finalized: true,
              revision: 1,
              selections: [],
            },
          ],
        };

        return {
          id: auction.id,
          host,
          ownerA,
          ownerB,
          retainedId,
          releasedId,
          nonparticipatingId,
          listedId,
          decisions,
        };
      }, { timeout: 15000 });
    }

    // Synthetic trusted provider used only in this integration test file.
    function selectionSource(
      decisions: FinalizedExistingLeagueRetentionSelections,
    ): ExistingLeagueRetentionSelectionSource {
      return {
        async loadFinalized() {
          return decisions;
        },
      };
    }

    async function readState(auctionId: string) {
      return guarded(async tx => ({
        auction: await tx.auction.findUniqueOrThrow({
          where: { id: auctionId },
        }),
        teams: await tx.auctionTeam.findMany({
          where: { auctionId },
          orderBy: { teamCode: 'asc' },
        }),
        retained: await tx.auctionRetainedPlayer.findMany({
          where: { auctionId },
        }),
        players: await tx.auctionPlayer.findMany({
          where: { auctionId },
        }),
        allocations: await tx.auctionPlayerAllocation.findMany({
          where: { auctionId },
        }),
      }));
    }

    async function expectEmpty(auctionId: string) {
      const state = await readState(auctionId);
      expect(state.auction.configurationLockedAt).toBeNull();
      expect(state.teams).toHaveLength(0);
      expect(state.retained).toHaveLength(0);
      expect(state.players).toHaveLength(0);
      expect(state.allocations).toHaveLength(0);
    }

    async function expectDatabaseDenial(
      work: (tx: Tx) => Promise<unknown>,
    ) {
      const sentinel = new Error('unexpected mutation success');
      const error = await guarded(async tx => {
        await work(tx);
        throw sentinel;
      }).catch(reason => reason);

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBe(sentinel);
    }

    it.each(['ALL_PLAYERS', 'SET_WISE'] as const)(
      'persists custom retention finance and inventory: %s',
      async mode => {
        const f = await fixture(mode);

        const result = await initialize(
          client(),
          f.host.authenticated,
          f.id,
          selectionSource(f.decisions),
        );

        expect(result).toMatchObject({
          teamCount: 2,
          retainedPlayerCount: 1,
          playerCount: 3,
          allocationCount: 4,
        });

        const state = await readState(f.id);
        const a = state.teams[0];
        const b = state.teams[1];

        expect(a.ownerUserId).toBe(f.ownerA.userId);
        expect(b.ownerUserId).toBe(f.ownerB.userId);
        expect(a.totalPurse.toFixed(2)).toBe('1250000000.00');
        expect(a.retentionDeduction.toFixed(2)).toBe('180000000.00');
        expect(a.retentionPurseAdjustment.toFixed(2)).toBe('30000000.00');
        expect(a.remainingPurse.toFixed(2)).toBe('1070000000.00');
        expect(b.remainingPurse.toFixed(2)).toBe('1250000000.00');

        expect(state.retained[0].salary?.toFixed(2))
          .toBe('150000000.00');

        expect(state.players.map(row => row.playerId).sort()).toEqual(
          [f.releasedId, f.nonparticipatingId, f.listedId].sort(),
        );

        expect(state.players.find(row => row.playerId === f.releasedId)
          ?.basePrice.toFixed(2)).toBe('20000000.00');

        expect(state.auction.status).toBe('DRAFT');
        expect(state.auction.queueFinalizedAt).toBeNull();
      },
    );

    it('supports finalized zero-retention decisions', async () => {
      const f = await fixture();
      await initialize(client(), f.host.authenticated, f.id,
        selectionSource({
          ...f.decisions,
          teams: f.decisions.teams.map(team => ({
            ...team, selections: [],
          })),
        }),
      );

      const state = await readState(f.id);
      expect(state.retained).toHaveLength(0);
      expect(state.players).toHaveLength(4);
      expect(state.teams.every(team =>
        team.retentionDeduction.toFixed(2) === '0.00' &&
        team.retentionPurseAdjustment.toFixed(2) === '0.00'
      )).toBe(true);
    });

    it('rolls back all writes atomically', async () => {
      const f = await fixture();

      await expect(initialize(
        client(true), f.host.authenticated, f.id,
        selectionSource(f.decisions),
      )).rejects.toThrow('synthetic rollback probe');

      await expectEmpty(f.id);
    });

    it('allows only one concurrent initialization', async () => {
      const f = await fixture();
      const results = await Promise.allSettled([
        initialize(client(), f.host.authenticated, f.id,
          selectionSource(f.decisions)),
        initialize(client(), f.host.authenticated, f.id,
          selectionSource(f.decisions)),
      ]);

      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);
      expect((await readState(f.id)).allocations).toHaveLength(4);
    });

    it('rejects nonhost actors before reading owner decisions', async () => {
      const f = await fixture();
      let called = false;

      await expect(initialize(
        client(), f.ownerA.authenticated, f.id,
        {
          async loadFinalized() {
            called = true;
            return f.decisions;
          },
        },
      )).rejects.toThrow();

      expect(called).toBe(false);
      await expectEmpty(f.id);
    });

    it('rejects a genuinely revoked host session', async () => {
      const f = await fixture();

      await guarded(tx => tx.authSession.update({
        where: { id: f.host.sessionId },
        data: { revokedAt: new Date() },
      }));

      await expect(initialize(
        client(), f.host.authenticated, f.id,
        selectionSource(f.decisions),
      )).rejects.toThrow();

      await expectEmpty(f.id);
    });

    it('rejects selection evidence from another auction', async () => {
      const f = await fixture();

      await expect(initialize(
        client(), f.host.authenticated, f.id,
        selectionSource({ ...f.decisions, auctionId: randomUUID() }),
      )).rejects.toThrow();

      await expectEmpty(f.id);
    });

    it('rejects incomplete team-owner decisions', async () => {
      const f = await fixture();

      await expect(initialize(
        client(), f.host.authenticated, f.id,
        selectionSource({
          ...f.decisions,
          teams: f.decisions.teams.slice(0, 1),
        }),
      )).rejects.toThrow();

      await expectEmpty(f.id);
    });

    it('rejects retention of another historical team player', async () => {
      const f = await fixture();

      await expect(initialize(
        client(), f.host.authenticated, f.id,
        selectionSource({
          ...f.decisions,
          teams: [
            {
              ...f.decisions.teams[0],
              selections: [{
                playerId: f.nonparticipatingId,
                salary: '150000000.00',
              }],
            },
            f.decisions.teams[1],
          ],
        }),
      )).rejects.toThrow();

      await expectEmpty(f.id);
    });

    it('preserves database finance and enforces controlled queue-finalization and activation transitions', async () => {
      const f = await fixture();

      await initialize(
        client(), f.host.authenticated, f.id,
        selectionSource(f.decisions),
      );

      await expectDatabaseDenial(tx => tx.auctionTeam.updateMany({
        where: { auctionId: f.id, teamCode: 'A' },
        data: { retentionPurseAdjustment: '1.00' },
      }));

      await expectDatabaseDenial(tx => tx.auctionRetainedPlayer.updateMany({
        where: { auctionId: f.id },
        data: { salary: '1.00' },
      }));

      // Premature activation before queue finalization must be rejected.
      await expectDatabaseDenial(tx => tx.auction.updateMany({
        where: { id: f.id },
        data: { status: 'ACTIVE' },
      }));

      const beforeFinalize = await readState(f.id);
      const lockedAt = beforeFinalize.auction.configurationLockedAt!;
      expect(lockedAt).not.toBeNull();

      // Queue finalization earlier than configurationLockedAt must be rejected.
      await expectDatabaseDenial(tx => tx.auction.updateMany({
        where: { id: f.id },
        data: { queueFinalizedAt: new Date(lockedAt.getTime() - 1000) },
      }));

      // Authorized queue finalization succeeds once locked, owned, and allocated.
      const finalizedAt = new Date(lockedAt.getTime() + 1000);
      await guarded(tx => tx.auction.updateMany({
        where: { id: f.id },
        data: { queueFinalizedAt: finalizedAt },
      }));

      // Queue finalization is permanent and cannot be altered.
      await expectDatabaseDenial(tx => tx.auction.updateMany({
        where: { id: f.id },
        data: { queueFinalizedAt: new Date(finalizedAt.getTime() + 5000) },
      }));

      // Activation without AuctionExistingLeagueRetentionState provenance must be rejected.
      await expectDatabaseDenial(tx => tx.auction.updateMany({
        where: { id: f.id },
        data: { status: 'ACTIVE' },
      }));

      // Direct jump from DRAFT to COMPLETED outside FINAL_REVIEW must be rejected.
      await expectDatabaseDenial(tx => tx.auction.updateMany({
        where: { id: f.id },
        data: { status: 'COMPLETED', phase: 'FINISHED' },
      }));

      const after = await readState(f.id);
      expect(after.auction.queueFinalizedAt?.getTime()).toBe(finalizedAt.getTime());
      expect(after.auction.status).toBe('DRAFT');
      expect(after.auction.phase).toBe('IDLE');
    });

    async function prepareDirectRetention(
      tx: Tx,
      f: Awaited<ReturnType<typeof fixture>>,
      ownerUserId: string | null,
    ) {
      const initializedAt = new Date();

      await tx.auction.update({
        where: { id: f.id },
        data: { configurationLockedAt: initializedAt },
      });

      const team = await tx.auctionTeam.create({
        data: {
          auctionId: f.id,
          teamCode: 'A',
          teamName: 'Synthetic Team A',
          ownerUserId,
          totalPurse: '1250000000.00',
          remainingPurse: '1250000000.00',
        },
      });

      await tx.auctionRetainedPlayer.create({
        data: {
          auctionId: f.id,
          teamId: team.id,
          playerId: f.retainedId,
          classification: 'CAPPED',
          isOverseas: false,
          salary: '150000000.00',
          purseDeduction: '150000000.00',
        },
      });

      return { team, initializedAt };
    }

    it.each([
      ['150000000.00', '0.00', '1100000000.00'],
      ['200000000.00', '50000000.00', '1050000000.00'],
    ])(
      'rejects direct database deduction manipulation: %s',
      async (deduction, adjustment, remaining) => {
        const f = await fixture();

        await expect(guarded(async tx => {
          const { team, initializedAt } =
            await prepareDirectRetention(tx, f, f.ownerA.userId);

          await tx.auctionTeam.update({
            where: { id: team.id },
            data: {
              retentionInitializedAt: initializedAt,
              retentionDeduction: deduction,
              retentionPurseAdjustment: adjustment,
              remainingPurse: remaining,
            },
          });
        })).rejects.toThrow(/Custom retention versioned purse mismatch/);

        await expectEmpty(f.id);
      },
    );


    it('rejects pool creation before retention finalization', async () => {
      const f = await fixture();

      await expect(guarded(async tx => {
        const auction = await tx.auction.findUniqueOrThrow({
          where: { id: f.id },
        });

        const player = await tx.auctionDatasetPlayer.findFirstOrThrow({
          where: { datasetId: auction.datasetId! },
        });

        await tx.auctionPlayer.create({
          data: {
            auctionId: f.id,
            playerId: player.playerId,
            queueOrder: 1,
            basePrice: '1.00',
            status: 'QUEUED',
          },
        });
      })).rejects.toThrow(/Custom retention pool requires locked draft/);

      await expectEmpty(f.id);
    });

    it('rejects direct pool insertion with manipulated prices', async () => {
      const f = await fixture();

      await initialize(
        client(), f.host.authenticated, f.id,
        selectionSource(f.decisions),
      );

      const rows = await guarded(tx =>
        tx.auctionPlayer.findMany({
          where: { auctionId: f.id },
        }),
      );

      expect(rows.length).toBeGreaterThan(0);

      for (const row of rows) {
        const wrongPrice =
          row.basePrice.toFixed(2) === '1.00' ? '2.00' : '1.00';

        await expect(guarded(async tx => {
          await tx.auctionPlayer.create({
            data: {
              auctionId: f.id,
              playerId: row.playerId,
              queueOrder: row.queueOrder + 10000,
              basePrice: wrongPrice,
              status: 'QUEUED',
            },
          });
        })).rejects.toThrow(/Custom retention pool base price mismatch/);
      }

      const after = await guarded(tx =>
        tx.auctionPlayer.count({
          where: { auctionId: f.id },
        }),
      );

      expect(after).toBe(rows.length);
    });

    it('rejects a retained player entering the auction pool', async () => {
      const f = await fixture();

      await initialize(
        client(), f.host.authenticated, f.id,
        selectionSource(f.decisions),
      );

      await expect(guarded(async tx => {
        const retained = await tx.auctionRetainedPlayer.findFirstOrThrow({
          where: { auctionId: f.id },
        });

        await tx.auctionPlayer.create({
          data: {
            auctionId: f.id,
            playerId: retained.playerId,
            queueOrder: 10000,
            basePrice: '1.00',
            status: 'QUEUED',
          },
        });
      })).rejects.toThrow(
        /Custom retention retained player cannot enter pool/,
      );
    });

    it('rejects database finalization of an ownerless team', async () => {
      const f = await fixture();

      await expect(guarded(async tx => {
        const { team, initializedAt } =
          await prepareDirectRetention(tx, f, null);

        await tx.auctionTeam.update({
          where: { id: team.id },
          data: {
            retentionInitializedAt: initializedAt,
            retentionDeduction: '180000000.00',
            retentionPurseAdjustment: '30000000.00',
            remainingPurse: '1070000000.00',
          },
        });
      })).rejects.toThrow(/Custom retention initialization owner missing/);

      await expectEmpty(f.id);
    });
  },
);
