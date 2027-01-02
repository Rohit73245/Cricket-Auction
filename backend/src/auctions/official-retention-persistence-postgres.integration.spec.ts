import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';

import {
  afterAll, beforeAll, describe, expect, it, vi,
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
  initializePersistentOfficialRetentionDraft,
} from './official-retention-persistent-initialization.js';

import {
  activateAuthorizedOfficialRetentionAuction,
  finalizeAuthorizedOfficialRetentionQueue,
} from './retention-queue-finalization.service.js';

vi.mock('./auction-locked-session.js', () => ({
  lockAndValidateAuctionActor: vi.fn(),
}));

import {
  lockAndValidateAuctionActor,
} from './auction-locked-session.js';

type Tx = Prisma.TransactionClient;

const enabled = process.env.CP21_RUNTIME_ENABLED === '1';

describe.skipIf(!enabled)(
  'Official Retention isolated PostgreSQL persistence',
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

      // This suite tests real database persistence and parent-auction
      // authorization. Session evidence is synthetic; actual locked
      // session integration remains a separate security verification.
      vi.mocked(lockAndValidateAuctionActor).mockImplementation(
        async (_tx, evidence) => ({
          userId: evidence.identity.userId,
          sessionId: evidence.identity.sessionId,
          emailVerified: true,
          sessionExpiresAt: Date.now() + 600000,
        }) as Awaited<ReturnType<typeof lockAndValidateAuctionActor>>,
      );

      await guarded(async () => undefined);
    }, 20000);

    afterAll(async () => {
      if (prisma) {
        await prisma.$disconnect();
      }
    });

    function authenticated(userId: string): AuthenticatedSession {
      const sessionId = randomUUID();

      return {
        identity: {
          userId,
          sessionId,
          expiresAt: Math.floor(Date.now() / 1000) + 600,
        },
        session: { userId, sessionId },
      } as AuthenticatedSession;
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

          if (rollback) {
            throw new Error('synthetic rollback probe');
          }

          return result;
        }, options),
      } as unknown as Pick<PrismaService, '$transaction'>;
    }

    async function fixture(
      queueMode: 'ALL_PLAYERS' | 'SET_WISE' = 'ALL_PLAYERS',
    ) {
      return guarded(async tx => {
        const host = await tx.user.findFirst({
          select: { id: true },
        });

        const inventory = await tx.player.findMany({
          where: {
            customRetentionInventoryIdentity: { is: null },
            customFreshInventoryIdentity: { is: null },
          },
          orderBy: { id: 'asc' },
          take: 3,
          select: { id: true },
        });

        if (!host || inventory.length !== 3) {
          throw new Error('Required isolated synthetic inventory missing');
        }

        const leagueId = `SYNTHETIC-RETENTION-${randomUUID()}`;
        const season = 'SYNTHETIC';
        const time = new Date();

        const rulebook = await tx.auctionRulebook.create({
          data: {
            leagueId,
            season,
            format: 'OFFICIAL_RETENTION',
            version: 1,
            currency: 'INR',
            teamPurse: '1250000000.00',
            minimumSquadSize: 18,
            maximumSquadSize: 25,
            maximumOverseasPlayers: 8,
            maximumOverseasInXI: 4,
            bidIncrements: {
              mode: 'FIXED_EXACT',
              source: 'SYNTHETIC',
              tiers: [{ below: 10000000, increment: 500000 }],
              aboveLastTier: { mode: 'FIXED', increment: 1000000 },
            },
            eligibilityPolicy: { mode: 'OFFICIAL_RETENTION' },
            sourceEvidence: { reference: 'synthetic-retention-rulebook' },
          },
        });

        const rulebookDigest = calculateRulebookDigest({
          ...rulebook,
          teamPurse: rulebook.teamPurse.toFixed(2),
        });

        await tx.auctionRulebook.update({
          where: { id: rulebook.id },
          data: {
            verifiedAt: time,
            contentDigest: rulebookDigest,
          },
        });

        const dataset = await tx.auctionDataset.create({
          data: {
            leagueId,
            season,
            version: 1,
            sourceEvidence: { reference: 'synthetic-retention-dataset' },
          },
        });

        await tx.auctionDatasetTeam.createMany({
          data: ['A', 'B', 'C'].map(teamCode => ({
            datasetId: dataset.id,
            teamCode,
            teamName: `Synthetic Team ${teamCode}`,
            officialTotalSpent:
              teamCode === 'B' ? '0.00' : '20000000.00',
            officialRemainingPurse:
              teamCode === 'B' ? '1250000000.00' : '1230000000.00',
            officialRetainedCount: teamCode === 'B' ? 0 : 1,
            officialOverseasCount: 0,
            sourceEvidence: { reference: 'synthetic-team' },
          })),
        });

        const retainedId = inventory[0].id;
        const excludedId = inventory[1].id;
        const listedId = inventory[2].id;

        await tx.auctionDatasetPlayer.createMany({
          data: [
            { playerId: retainedId, code: 'A' },
            { playerId: excludedId, code: 'C' },
            { playerId: listedId, code: null },
          ].map(({ playerId, code }) => ({
            datasetId: dataset.id,
            playerId,
            playerName: `Synthetic ${playerId}`,
            nationality: 'India',
            role: 'BATTER' as const,
            classification: 'CAPPED' as const,
            isOverseas: false,
            isIndianUncapped: false,
            historicalTeamCode: code,
            officialRetainedTeamCode: code,
            isOfficialAuctionListed: code === null,
            isEligibleReleasedPlayer: false,
            basePrice: code ? '20000000.00' : '3000000.00',
            priceSource: code
              ? 'RETAINED_FALLBACK' as const
              : 'OFFICIAL' as const,
            officialSerial: code ? null : 1,
            officialSetNumber: code ? null : 1,
            officialSetCode: code ? null : 'BA1',
            officialSalary: code ? '15000000.00' : null,
            officialRetentionDeduction: code ? '20000000.00' : null,
            sourceEvidence: { reference: 'synthetic-retention-player' },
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

        const candidate = {
          ...current,
          officialRetentionReady: true,
        };

        const digest = calculateDatasetDigest(
          candidate,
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

        // Synthetic fixture, exclusively on the identified isolated DB.
        // No application publication restrictions are changed.
        const prepared = await tx.auctionDataset.updateMany({
          where: {
            id: dataset.id,
            contentRevision: current.contentRevision,
            verifiedAt: null,
            contentDigest: null,
            officialRetentionReady: false,
          },
          data: {
            verifiedAt: time,
            contentDigest: digest,
            officialRetentionReady: true,
          },
        });

        if (prepared.count !== 1) {
          throw new Error('Synthetic snapshot fixture preparation failed');
        }

        const auction = await tx.auction.create({
          data: {
            name: `Synthetic Official Retention ${randomUUID()}`,
            mode: 'EXISTING_LEAGUE',
            format: 'OFFICIAL_RETENTION',
            status: 'DRAFT',
            phase: 'IDLE',
            visibility: 'PRIVATE',
            hostUserId: host.id,
            leagueId,
            season,
            rulebookId: rulebook.id,
            datasetId: dataset.id,
            selectedTeams: ['A', 'B'],
            excludedPlayerIds: [],
            queueMode,
          },
        });

        return {
          id: auction.id,
          hostId: host.id,
          retainedId,
          excludedId,
          listedId,
        };
      }, { timeout: 15000 });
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

    async function expectDatabaseDenial(
      work: (tx: Tx) => Promise<unknown>,
    ) {
      const sentinel = new Error('unexpected database mutation success');

      const error = await guarded(async tx => {
        await work(tx);
        throw sentinel;
      }).catch(reason => reason);

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBe(sentinel);
    }

    it.each(['ALL_PLAYERS', 'SET_WISE'] as const)(
      'persists official rosters and allocation registry: %s',
      async mode => {
        const f = await fixture(mode);

        const result = await initializePersistentOfficialRetentionDraft(
          client(), authenticated(f.hostId), f.id,
        );

        expect(result).toMatchObject({
          teamCount: 2,
          retainedPlayerCount: 1,
          playerCount: 1,
          allocationCount: 2,
        });

        const state = await readState(f.id);

        expect(state.teams[0].remainingPurse.toFixed(2))
          .toBe('1230000000.00');

        expect(state.teams[1].remainingPurse.toFixed(2))
          .toBe('1250000000.00');

        expect(state.retained.map(row => row.playerId))
          .toEqual([f.retainedId]);

        expect(state.players.map(row => row.playerId))
          .toEqual([f.listedId]);

        expect(state.allocations.map(row => row.playerId))
          .not.toContain(f.excludedId);

        expect(state.auction.status).toBe('DRAFT');
        expect(state.auction.queueFinalizedAt).toBeNull();
      },
    );

    it('rolls back every initialization write together', async () => {
      const f = await fixture();

      await expect(initializePersistentOfficialRetentionDraft(
        client(true), authenticated(f.hostId), f.id,
      )).rejects.toThrow('synthetic rollback probe');

      const state = await readState(f.id);

      expect(state.auction.configurationLockedAt).toBeNull();
      expect(state.teams).toHaveLength(0);
      expect(state.retained).toHaveLength(0);
      expect(state.players).toHaveLength(0);
      expect(state.allocations).toHaveLength(0);
    });

    it('permits only one concurrent initialization', async () => {
      const f = await fixture();

      const results = await Promise.allSettled([
        initializePersistentOfficialRetentionDraft(
          client(), authenticated(f.hostId), f.id,
        ),
        initializePersistentOfficialRetentionDraft(
          client(), authenticated(f.hostId), f.id,
        ),
      ]);

      expect(results.filter(row => row.status === 'fulfilled'))
        .toHaveLength(1);

      expect(results.filter(row => row.status === 'rejected'))
        .toHaveLength(1);

      const state = await readState(f.id);

      expect(state.teams).toHaveLength(2);
      expect(state.retained).toHaveLength(1);
      expect(state.players).toHaveLength(1);
      expect(state.allocations).toHaveLength(2);
    });

    it('database prevents retained roster and deduction modifications', async () => {
      const f = await fixture();

      await initializePersistentOfficialRetentionDraft(
        client(), authenticated(f.hostId), f.id,
      );

      await expectDatabaseDenial(tx =>
        tx.auctionRetainedPlayer.updateMany({
          where: { auctionId: f.id },
          data: { salary: '1.00' },
        }),
      );

      await expectDatabaseDenial(tx =>
        tx.auctionTeam.updateMany({
          where: { auctionId: f.id, teamCode: 'A' },
          data: { retentionDeduction: '1.00' },
        }),
      );
    });

    it('enforces controlled permanent queue finalization and rejects invalid lifecycle transitions', async () => {
      const f = await fixture();

      await initializePersistentOfficialRetentionDraft(
        client(), authenticated(f.hostId), f.id,
      );

      const before = await readState(f.id);
      const lockedAt = before.auction.configurationLockedAt!;
      expect(lockedAt).not.toBeNull();

      // Premature activation before queue finalization must be rejected.
      await expectDatabaseDenial(tx =>
        tx.auction.updateMany({
          where: { id: f.id },
          data: { status: 'ACTIVE' },
        }),
      );

      // Queue finalization earlier than configurationLockedAt must be rejected.
      await expectDatabaseDenial(tx =>
        tx.auction.updateMany({
          where: { id: f.id },
          data: { queueFinalizedAt: new Date(lockedAt.getTime() - 1000) },
        }),
      );

      // Authorized queue finalization succeeds once locked and allocated.
      const finalizedAt = new Date(lockedAt.getTime() + 1000);
      await guarded(tx =>
        tx.auction.updateMany({
          where: { id: f.id },
          data: { queueFinalizedAt: finalizedAt },
        }),
      );

      // Queue finalization is permanent and cannot be modified.
      await expectDatabaseDenial(tx =>
        tx.auction.updateMany({
          where: { id: f.id },
          data: { queueFinalizedAt: new Date(finalizedAt.getTime() + 5000) },
        }),
      );

      // Direct jump from DRAFT to COMPLETED must be rejected.
      await expectDatabaseDenial(tx =>
        tx.auction.updateMany({
          where: { id: f.id },
          data: { status: 'COMPLETED', phase: 'FINISHED' },
        }),
      );

      const state = await readState(f.id);
      expect(state.auction.queueFinalizedAt?.getTime()).toBe(finalizedAt.getTime());
      expect(state.auction.status).toBe('DRAFT');
    });

    it.each(['ALL_PLAYERS', 'SET_WISE'] as const)(
      'activates a finalized Official Retention auction atomically: %s',
      async mode => {
        const f = await fixture(mode);

        await initializePersistentOfficialRetentionDraft(
          client(), authenticated(f.hostId), f.id,
        );

        await finalizeAuthorizedOfficialRetentionQueue(
          client(), authenticated(f.hostId), f.id,
        );

        const before = await readState(f.id);

        expect(before.auction.status).toBe('DRAFT');
        expect(before.auction.queueFinalizedAt).not.toBeNull();

        await expect(activateAuthorizedOfficialRetentionAuction(
          client(), authenticated(randomUUID()), f.id,
        )).rejects.toThrow();

        const result = await activateAuthorizedOfficialRetentionAuction(
          client(), authenticated(f.hostId), f.id,
        );

        expect(result).toMatchObject({
          auctionId: f.id,
          format: 'OFFICIAL_RETENTION',
          mode: 'EXISTING_LEAGUE',
          status: 'ACTIVE',
          phase: mode === 'ALL_PLAYERS'
            ? 'BIDDING'
            : 'SET_PREPARATION',
        });

        const state = await readState(f.id);

        expect(state.auction.status).toBe('ACTIVE');

        expect(state.auction.queueFinalizedAt)
          .toEqual(before.auction.queueFinalizedAt);

        expect(state.players).toHaveLength(1);

        expect(state.players[0]!.status).toBe(
          mode === 'ALL_PLAYERS' ? 'LIVE' : 'QUEUED',
        );

        if (mode === 'ALL_PLAYERS') {
          expect(state.players[0]!.biddingStartedAt).not.toBeNull();
          expect(state.players[0]!.biddingEndsAt).not.toBeNull();
        } else {
          expect(state.auction.preparationEndsAt).not.toBeNull();
          expect(state.players[0]!.biddingStartedAt).toBeNull();
        }

        expect(state.teams.map(t => t.remainingPurse.toFixed(2)))
          .toEqual(
            before.teams.map(t => t.remainingPurse.toFixed(2)),
          );

        expect(state.retained).toEqual(before.retained);
        expect(state.allocations).toHaveLength(before.allocations.length);

        await expect(activateAuthorizedOfficialRetentionAuction(
          client(), authenticated(f.hostId), f.id,
        )).rejects.toThrow();
      },
    );

    it('rolls back activation and initial player progression together',
      async () => {
        const f = await fixture('ALL_PLAYERS');

        await initializePersistentOfficialRetentionDraft(
          client(), authenticated(f.hostId), f.id,
        );

        await finalizeAuthorizedOfficialRetentionQueue(
          client(), authenticated(f.hostId), f.id,
        );

        const before = await readState(f.id);

        await expect(activateAuthorizedOfficialRetentionAuction(
          client(true), authenticated(f.hostId), f.id,
        )).rejects.toThrow('synthetic rollback probe');

        const after = await readState(f.id);

        expect(after.auction.status).toBe('DRAFT');
        expect(after.auction.phase).toBe('IDLE');
        expect(after.players).toEqual(before.players);
        expect(after.teams).toEqual(before.teams);
        expect(after.retained).toEqual(before.retained);
      },
    );

    it('rejects a nonhost actor before database writes', async () => {
      const f = await fixture();

      await expect(initializePersistentOfficialRetentionDraft(
        client(), authenticated(randomUUID()), f.id,
      )).rejects.toThrow();

      const state = await readState(f.id);

      expect(state.auction.configurationLockedAt).toBeNull();
      expect(state.teams).toHaveLength(0);
      expect(state.allocations).toHaveLength(0);
    });
  },
);
