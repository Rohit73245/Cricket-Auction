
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

      // Synthetic regression fixture: ownership must
      // exist before selecting teams.
      await guarded(tx => tx.auction.update({
        where: { id: f.id },
        data: { selectedTeams: ['TEST', 'TEST2'] },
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

    it.each(['ALL_PLAYERS', 'SET_WISE'] as const)(
      'allows verified host initialization in %s mode',
      async mode => {
        const f = await secureFixture();
        const result = await runSecure(f.id, f.actor.evidence, mode);

        expect(result.teamCount).toBe(2);
        expect(result.playerCount).toBe(1);

        const saved = await inventory(f.id);
        expect(saved.teams).toHaveLength(2);
        expect(saved.players).toHaveLength(1);
        expect(saved.auction.hostUserId).toBe(f.actor.userId);
        expect(saved.auction.status).toBe('DRAFT');

        for (const team of saved.teams) {
          expect(team.remainingPurse.toFixed(2))
            .toBe('1250000000.00');
        }

        expect(saved.players[0].setNumber)
          .toBe(mode === 'ALL_PLAYERS' ? null : 1);
      },
      20000,
    );

    it('rejects a verified non-host', async () => {
      const f = await secureFixture();
      const outsider = await createActor();

      await expect(runSecure(f.id, outsider.evidence))
        .rejects.toThrow(ForbiddenException);

      await assertEmpty(f.id);
    }, 20000);

    it('rejects an unverified host', async () => {
      const f = await secureFixture(false);

      await expect(runSecure(f.id, f.actor.evidence))
        .rejects.toThrow(ForbiddenException);

      await assertEmpty(f.id);
    }, 20000);

    it('rejects an auction without an assigned host', async () => {
      const f = await secureFixture();

      await guarded(tx => tx.auction.update({
        where: { id: f.id },
        data: { hostUserId: null },
      }));

      await expect(runSecure(f.id, f.actor.evidence))
        .rejects.toThrow(ForbiddenException);

      await assertEmpty(f.id);
    }, 20000);

    it('rejects a revoked database session', async () => {
      const f = await secureFixture();

      await guarded(tx => tx.authSession.update({
        where: { id: f.actor.sessionId },
        data: { revokedAt: new Date() },
      }));

      await expect(runSecure(f.id, f.actor.evidence))
        .rejects.toThrow(UnauthorizedException);

      await assertEmpty(f.id);
    }, 20000);

    it('rejects an expired database session', async () => {
      const f = await secureFixture(true, -1000);

      await expect(runSecure(f.id, f.actor.evidence))
        .rejects.toThrow(UnauthorizedException);

      await assertEmpty(f.id);
    }, 20000);

    it('rejects an expired access token', async () => {
      const f = await secureFixture();

      const expired = {
        ...f.actor.evidence,
        identity: {
          ...f.actor.evidence.identity,
          expiresAt: Math.floor(Date.now() / 1000) - 1,
        },
      };

      await expect(runSecure(f.id, expired))
        .rejects.toThrow(UnauthorizedException);

      await assertEmpty(f.id);
    }, 20000);

    it.each(['CO_HOST', 'SPECTATOR'] as const)(
      'does not grant initialization permission to %s',
      async role => {
        const f = await secureFixture();
        const member = await createActor();

        await guarded(tx => tx.auctionMembership.create({
          data: {
            auctionId: f.id,
            userId: member.userId,
            role,
          },
        }));

        await expect(runSecure(f.id, member.evidence))
          .rejects.toThrow(ForbiddenException);

        await assertEmpty(f.id);
      },
      20000,
    );

    it('rejects session identity substitution', async () => {
      const f = await secureFixture();
      const other = await createActor();

      const substituted = {
        ...f.actor.evidence,
        identity: {
          ...f.actor.evidence.identity,
          sessionId: other.sessionId,
        },
        session: {
          ...f.actor.evidence.session,
          sessionId: other.sessionId,
        },
      };

      await expect(runSecure(f.id, substituted))
        .rejects.toThrow(UnauthorizedException);

      await assertEmpty(f.id);
    }, 20000);

    it('permits exactly one concurrent secure initialization', async () => {
      const f = await secureFixture();

      const results = await Promise.allSettled([
        runSecure(f.id, f.actor.evidence),
        runSecure(f.id, f.actor.evidence),
      ]);

      expect(results.filter(r => r.status === 'fulfilled'))
        .toHaveLength(1);
      expect(results.filter(r => r.status === 'rejected'))
        .toHaveLength(1);

      const saved = await inventory(f.id);
      expect(saved.teams).toHaveLength(2);
      expect(saved.players).toHaveLength(1);
    }, 30000);


    it('rolls back inserted teams when authorization expires', async () => {
      const f = await secureFixture();

      const authority = new FreshSquadHostAuthority(
        f.actor.evidence,
        async () => ({
          selectedTeamCodes: ['TEST', 'TEST2'],
          excludedPlayerIds: [],
          queueMode: 'ALL_PLAYERS',
        }),
      );

      const secureStore = new PrismaFreshSquadInitializationStore(
        secureClient,
        authority,
      );

      let teamsInserted = false;
      let clock: { mockRestore(): void } | undefined;

      try {
        await expect(
          secureStore.transaction(async adapter => {
            const input = await adapter.lockAuthorizeAndLoad(
              f.id,
              f.actor.userId,
            );

            const teams = buildFreshSquadTeamPlan(
              input.teamInput,
            );

            expect(
              await adapter.persistTeams(f.id, teams),
            ).toBe(2);

            teamsInserted = true;

            // Advance only the application authorization clock.
            // Do not modify PostgreSQL or operating-system time.
            clock = vi.spyOn(Date, 'now').mockReturnValue(
              f.actor.evidence.identity.expiresAt * 1000 + 1000,
            );

            const plan = buildFreshSquadInitializationPlan(
              input.playerInput,
            );

            await adapter.persistPlayers(f.id, plan.players);
          }),
        ).rejects.toThrow(ForbiddenException);
      } finally {
        clock?.mockRestore();
      }

      expect(teamsInserted).toBe(true);

      await assertEmpty(f.id);
    }, 20000);

    it('preserves the auction activation restriction', async () => {
      const f = await secureFixture();
      await runSecure(f.id, f.actor.evidence);

      await expect(guarded(tx => tx.auction.update({
        where: { id: f.id },
        data: { status: 'ACTIVE' },
      }))).rejects.toThrow(/activation is not enabled/i);

      expect((await inventory(f.id)).auction.status)
        .toBe('DRAFT');
    }, 20000);

  },
);
