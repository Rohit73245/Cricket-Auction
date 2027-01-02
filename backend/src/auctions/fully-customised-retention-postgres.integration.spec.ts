import { finalizeAuthorizedCustomRetentionQueue } from './retention-queue-finalization.service.js';
import { loadFullyCustomisedRtmOrigin } from './custom-retention-rtm-origin.js';
import { loadExistingLeagueRtmOrigin } from './existing-league-retention-rtm-origin.js';
import {
  readExistingLeagueRetentionReadiness as readLeagueReadiness,
  listExistingLeagueRetentionInvitations as listLeagueInvitations,
  readExistingLeagueRetentionTeamDecision as readLeagueTeamDecision,
} from './existing-league-retention-draft-state.js';

import {
  createExistingLeagueRetentionInvitation as inviteLeagueOwner,
  revokeExistingLeagueRetentionInvitation as revokeLeagueOwner,
  acceptExistingLeagueRetentionInvitation as acceptLeagueOwner,
  finalizeExistingLeagueRetentionTeamDecision as decideLeagueOwner,
  initializeStoredExistingLeagueRetentionDraft as initializeStoredLeague,
} from './existing-league-retention-draft-state.js';

import {
  createAuthorizedExistingLeagueRetentionDraft as createLeagueRetention,
  saveAuthorizedExistingLeagueRetentionConfiguration as saveLeagueRetention,
  readAuthorizedExistingLeagueRetentionDraft as readLeagueRetention,
} from './existing-league-retention-draft-state.js';

import {
  createAuthorizedOfficialRetentionDraft as createOfficialDraft,
  readAuthorizedOfficialRetentionDraft as readOfficialDraft,
  saveAuthorizedOfficialRetentionConfiguration as saveOfficialConfig,
} from './official-retention-draft-api.service.js';

import {
  initializePersistentOfficialRetentionDraft as initializeOfficialDraft,
} from './official-retention-persistent-initialization.js';

import {
  calculateRulebookDigest as officialRulebookDigest,
  calculateDatasetDigest as officialDatasetDigest,
} from './auction-snapshot-digest.js';

import {
  saveAuthorizedCustomRetentionDecisionConfig as saveDecisionConfig,
  finalizeAuthorizedCustomRetentionTeamDecision as finalizeDecision,
  storedCustomRetentionSelectionSource as storedDecisionSource,
  withAuthorizedCustomRetentionFinalization as loadDecisionPlan,
  readAuthorizedCustomRetentionDecisionConfig as readDecisionConfig,
  readAuthorizedCustomRetentionTeamDecision as readTeamDecision,
  initializePersistentFullyCustomisedRetentionDraft as materializeStoredDecisions,
  createCustomRetentionOwnerInvitation as inviteDecisionOwner,
  acceptCustomRetentionOwnerInvitation as acceptDecisionOwner,
} from './fully-customised-retention-persistence.js';

import { PlayersService } from '../players/players.service.js';

import {
  createCustomRetentionOwnerInvitation,
  revokeCustomRetentionOwnerInvitation,
  acceptCustomRetentionOwnerInvitation,
  prepareAuthorizedCustomRetentionFinalization,
  withAuthorizedCustomRetentionFinalization,
  buildCustomRetentionFinalizationProvenance,
  stageCustomRetentionFinalizationProvenance,
  initializePersistentFullyCustomisedRetentionDraft,
} from './fully-customised-retention-persistence.js';

import {
  afterAll, beforeAll, describe, expect, it,
} from 'vitest';

import { randomUUID, randomBytes } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { PrismaPg } from '@prisma/adapter-pg';

import {
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  createAuthorizedCustomRetentionDraft,
  saveAuthorizedCustomRetentionDraft,
  loadAuthorizedCustomRetentionDraft,
} from './fully-customised-retention-persistence.js';

type Tx = Prisma.TransactionClient;
type Client = Pick<PrismaClient, '$transaction'>;

const enabled =
  process.env.CP21_CUSTOM_DRAFT_RUNTIME_ENABLED === '1';

describe.skipIf(!enabled)(
  'Custom Retention real isolated PostgreSQL persistence',
  () => {
    let prisma: PrismaClient;

    const database = process.env.CP20_DATABASE ?? '';
    const zone = process.env.CP20_ZONE ?? '';
    const socket = process.env.CP20_SOCKET ?? '';
    const pgdata = process.env.CP20_PGDATA ?? '';
    const systemId = process.env.CP20_SYSTEM_ID ?? '';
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
        SELECT current_database() AS database,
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
        !row ||
        row.database !== database ||
        row.role !== role ||
        row.directory !== pgdata ||
        row.systemId !== systemId ||
        row.timezone !== zone ||
        row.socket !== true ||
        row.port !== String(port) ||
        row.listen !== ''
      ) {
        throw new Error('Unexpected PostgreSQL runtime');
      }
    }

    async function guarded<T>(
      work: (tx: Tx) => Promise<T>,
      options?: {
        timeout?: number;
        maxWait?: number;
        isolationLevel?: Prisma.TransactionIsolationLevel;
      },
    ): Promise<T> {
      return prisma.$transaction(async tx => {
        await assertIdentity(tx);
        return work(tx);
      }, options);
    }

    const client = {
      $transaction: guarded,
    } as unknown as Client;

    const config = {
      teams: [
        { teamCode: 'A', teamName: 'Team A' },
        { teamCode: 'B', teamName: 'Team B' },
      ],
      previousPlayers: [
        {
          playerId: 'P1',
          name: 'Synthetic Player A',
          role: 'BATTER',
          previousTeam: 'Team A',
          previousPrice: '1000.00',
          basePrice: '73.25',
        },
        {
          playerId: 'P2',
          name: 'Synthetic Player B',
          role: 'BOWLER',
          previousTeam: 'B',
          previousPrice: '900.00',
          basePrice: '35.00',
        },
      ],
      currency: 'INR',
      teamPurse: '100000.00',
    };

    beforeAll(async () => {
      if (
        ![
          'cp21_elret_utc_20270101135220886113',
          'cp21_elret_ist_20270101135220886113',
          'cp20_closure_utc', 'cp20_closure_ist',
        ].includes(database) ||
        zone !== (
          database === 'cp21_elret_utc_20270101135220886113' ||
          database === 'cp20_closure_utc' ? 'UTC' : 'Asia/Kolkata'
        ) ||
        socket !== '/private/tmp/cp20-socket.7U6Ik1T0' ||
        realpathSync(socket) !== socket ||
        pgdata !== '/Users/rohit/Documents/CRICKET-CP20-TESTS/closure-runtime.swUmNm4X/pgdata' ||
        realpathSync(pgdata) !== pgdata ||
        systemId !== '7725089508074859698' ||
        port !== 60943 ||
        process.env.DATABASE_URL !== undefined ||
        process.env.DIRECT_URL !== undefined ||
        process.env.SHADOW_DATABASE_URL !== undefined
      ) {
        throw new Error('Unsafe isolated runtime');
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

      await guarded(async tx => {
        await assertIdentity(tx);
      });
    }, 20000);

    afterAll(async () => {
      if (prisma) await prisma.$disconnect();
    });

    async function sessionFixture(
      verified = true,
      expired = false,
    ) {
      const userId = randomUUID();
      const sessionId = randomUUID();

      const createdAt = new Date(Date.now() - 120000);

      const expiresAt = new Date(
        Date.now() + (expired ? -60000 : 3600000),
      );

      await guarded(async tx => {
        await tx.user.create({
          data: {
            id: userId,
            fullName: 'Synthetic Retention Host',
            username: `test${userId.replace(/-/g, '').slice(0, 12)}`,
            usernameNormalized: `test${userId.replace(/-/g, '').slice(0, 12)}`,
            email: `custom-retention-${userId}@example.test`,
            passwordHash: null,
            emailVerifiedAt: verified ? createdAt : null,
            createdAt,
            updatedAt: createdAt,
          },
        });

        await tx.authSession.create({
          data: {
            id: sessionId,
            userId,
            refreshTokenHash: randomBytes(32).toString('hex'),
            expiresAt,
            revokedAt: null,
            lastUsedAt: createdAt,
            createdAt,
            updatedAt: createdAt,
          },
        });
      });

      const auth = {
        identity: {
          userId,
          sessionId,
          expiresAt: Math.floor(Date.now() / 1000) + 600,
        },
        session: {
          userId,
          sessionId,
        },
      } as AuthenticatedSession;

      return { userId, sessionId, auth };
    }

    async function createDraft(
      auth: AuthenticatedSession,
      target: Client = client,
    ) {
      return createAuthorizedCustomRetentionDraft(
        target, auth, 'Synthetic custom retention',
        'PRIVATE', config,
      );
    }

    async function fixture() {
      const user = await sessionFixture();
      const draft = await createDraft(user.auth);
      return { ...user, draft };
    }

    function rollbackClient(): Client {
      return {
        $transaction: async <T>(
          work: (tx: Tx) => Promise<T>,
        ): Promise<T> => guarded(async tx => {
          await work(tx);
          throw new Error('Synthetic forced rollback');
        }),
      } as unknown as Client;
    }



    async function ownershipFixture(teamCode = 'A') {
      const f = await fixture();
      const recipient = await sessionFixture();

      const invitation =
        await createCustomRetentionOwnerInvitation(
          client,
          f.auth,
          f.draft.auctionId,
          {
            teamCode,
            recipientId: recipient.userId,
            draftRevision: f.draft.revision,
            draftDigest: f.draft.contentDigest,
          },
        );

      return { f, recipient, invitation };
    }

    async function ownershipCount(auctionId: string) {
      return guarded(async tx => {
        const rows = await tx.$queryRaw<Array<{
          count: number;
        }>>`
          SELECT count(*)::int AS "count"
          FROM "AuctionCustomRetentionOwnership"
          WHERE "auctionId" = ${auctionId}::uuid
        `;

        return rows[0]!.count;
      });
    }

    it('accepts an invitation as its authenticated recipient',
      async () => {
        const { f, recipient, invitation } =
          await ownershipFixture();

        const result =
          await acceptCustomRetentionOwnerInvitation(
            client,
            recipient.auth,
            f.draft.auctionId,
            invitation.id,
          );

        expect(result).toMatchObject({
          auctionId: f.draft.auctionId,
          teamCode: 'A',
          ownerUserId: recipient.userId,
          invitationId: invitation.id,
        });

        expect(await ownershipCount(f.draft.auctionId))
          .toBe(1);
      });

    it('rejects acceptance by another verified user',
      async () => {
        const { f, invitation } = await ownershipFixture();
        const other = await sessionFixture();

        await expect(
          acceptCustomRetentionOwnerInvitation(
            client, other.auth,
            f.draft.auctionId, invitation.id,
          ),
        ).rejects.toThrow();

        expect(await ownershipCount(f.draft.auctionId))
          .toBe(0);
      });

    it('rejects unauthenticated acceptance', async () => {
      const { f, invitation } = await ownershipFixture();

      await expect(
        acceptCustomRetentionOwnerInvitation(
          client,
          null as unknown as AuthenticatedSession,
          f.draft.auctionId,
          invitation.id,
        ),
      ).rejects.toThrow();

      expect(await ownershipCount(f.draft.auctionId))
        .toBe(0);
    });

    it('rejects invitation creation by a non-host',
      async () => {
        const f = await fixture();
        const other = await sessionFixture();

        await expect(
          createCustomRetentionOwnerInvitation(
            client, other.auth, f.draft.auctionId,
            {
              teamCode: 'A',
              recipientId: other.userId,
              draftRevision: f.draft.revision,
              draftDigest: f.draft.contentDigest,
            },
          ),
        ).rejects.toThrow();
      });

    it('rejects invitation revocation by its recipient',
      async () => {
        const { f, recipient, invitation } =
          await ownershipFixture();

        await expect(
          revokeCustomRetentionOwnerInvitation(
            client, recipient.auth,
            f.draft.auctionId, invitation.id,
          ),
        ).rejects.toThrow();
      });

    it('rejects a revoked invitation and permits replacement',
      async () => {
        const { f, recipient, invitation } =
          await ownershipFixture();

        await revokeCustomRetentionOwnerInvitation(
          client, f.auth, f.draft.auctionId, invitation.id,
        );

        await expect(
          acceptCustomRetentionOwnerInvitation(
            client, recipient.auth,
            f.draft.auctionId, invitation.id,
          ),
        ).rejects.toThrow();

        const replacement =
          await createCustomRetentionOwnerInvitation(
            client, f.auth, f.draft.auctionId,
            {
              teamCode: 'A',
              recipientId: recipient.userId,
              draftRevision: f.draft.revision,
              draftDigest: f.draft.contentDigest,
            },
          );

        expect(replacement.id).not.toBe(invitation.id);
      });

    it('rejects stale invitations and permits replacement',
      async () => {
        const { f, recipient, invitation } =
          await ownershipFixture();

        const next =
          await saveAuthorizedCustomRetentionDraft(
            client, f.auth, f.draft.auctionId,
            f.draft.revision,
            { ...config, teamPurse: '200000.00' },
          );

        await expect(
          acceptCustomRetentionOwnerInvitation(
            client, recipient.auth,
            f.draft.auctionId, invitation.id,
          ),
        ).rejects.toThrow();

        const replacement =
          await createCustomRetentionOwnerInvitation(
            client, f.auth, f.draft.auctionId,
            {
              teamCode: 'A',
              recipientId: recipient.userId,
              draftRevision: next.revision,
              draftDigest: next.contentDigest,
            },
          );

        expect(replacement.id).not.toBe(invitation.id);
      });

    it('rejects a mismatched draft digest', async () => {
      const f = await fixture();
      const recipient = await sessionFixture();

      await expect(
        createCustomRetentionOwnerInvitation(
          client, f.auth, f.draft.auctionId,
          {
            teamCode: 'A',
            recipientId: recipient.userId,
            draftRevision: f.draft.revision,
            draftDigest: '0'.repeat(64),
          },
        ),
      ).rejects.toThrow();
    });

    it('rejects invitation replay and owner replacement',
      async () => {
        const { f, recipient, invitation } =
          await ownershipFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, recipient.auth,
          f.draft.auctionId, invitation.id,
        );

        await expect(
          acceptCustomRetentionOwnerInvitation(
            client, recipient.auth,
            f.draft.auctionId, invitation.id,
          ),
        ).rejects.toThrow();

        const other = await sessionFixture();

        await expect(
          createCustomRetentionOwnerInvitation(
            client, f.auth, f.draft.auctionId,
            {
              teamCode: 'A',
              recipientId: other.userId,
              draftRevision: f.draft.revision,
              draftDigest: f.draft.contentDigest,
            },
          ),
        ).rejects.toThrow();

        expect(await ownershipCount(f.draft.auctionId))
          .toBe(1);
      });

    it('serializes simultaneous acceptance attempts',
      async () => {
        const { f, recipient, invitation } =
          await ownershipFixture();

        const attempts = await Promise.allSettled([
          acceptCustomRetentionOwnerInvitation(
            client, recipient.auth,
            f.draft.auctionId, invitation.id,
          ),
          acceptCustomRetentionOwnerInvitation(
            client, recipient.auth,
            f.draft.auctionId, invitation.id,
          ),
        ]);

        expect(
          attempts.filter(x => x.status === 'fulfilled'),
        ).toHaveLength(1);

        expect(
          attempts.filter(x => x.status === 'rejected'),
        ).toHaveLength(1);

        expect(await ownershipCount(f.draft.auctionId))
          .toBe(1);
      });

    it('rolls back ownership and consumption together',
      async () => {
        const { f, recipient, invitation } =
          await ownershipFixture();

        await expect(
          acceptCustomRetentionOwnerInvitation(
            rollbackClient(), recipient.auth,
            f.draft.auctionId, invitation.id,
          ),
        ).rejects.toThrow('Synthetic forced rollback');

        expect(await ownershipCount(f.draft.auctionId))
          .toBe(0);

        await acceptCustomRetentionOwnerInvitation(
          client, recipient.auth,
          f.draft.auctionId, invitation.id,
        );

        expect(await ownershipCount(f.draft.auctionId))
          .toBe(1);
      });

    it('prevents direct ownership substitution and deletion',
      async () => {
        const { f, recipient, invitation } =
          await ownershipFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, recipient.auth,
          f.draft.auctionId, invitation.id,
        );

        await expect(guarded(tx => tx.$executeRaw`
          UPDATE "AuctionCustomRetentionOwnership"
          SET "ownerUserId" = ${f.userId}::uuid
          WHERE "invitationId" = ${invitation.id}::uuid
        `)).rejects.toThrow();

        await expect(guarded(tx => tx.$executeRaw`
          DELETE FROM "AuctionCustomRetentionOwnership"
          WHERE "invitationId" = ${invitation.id}::uuid
        `)).rejects.toThrow();

        expect(await ownershipCount(f.draft.auctionId))
          .toBe(1);
      });

    it('rejects finalization with unassigned owners',
      async () => {
        const f = await fixture();

        await expect(
          prepareAuthorizedCustomRetentionFinalization(
            client, f.auth, f.draft.auctionId,
            {
              async loadFinalized() {
                return {
                  auctionId: f.draft.auctionId,
                  draftRevision: f.draft.revision,
                  draftDigest: f.draft.contentDigest,
                  maximumSquadSize: 10,
                  maximumRetentionSlots: 3,
                  minimumRetentionPrice: '1000.00',
                  rtmEnabled: true,
                  queueMode: 'ALL_PLAYERS' as const,
                  removedTeamCodes: [],
                  teams: ['A', 'B'].map(teamCode => ({
                    teamCode,
                    ownerUserId: f.userId,
                    revision: 1,
                    finalized: true as const,
                    selections: [],
                  })),
                };
              },
            },
          ),
        ).rejects.toThrow();
      });



    it('preserves accepted ownership across draft revisions',
      async () => {
        const { f, recipient, invitation } =
          await ownershipFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, recipient.auth,
          f.draft.auctionId, invitation.id,
        );

        const next = await saveAuthorizedCustomRetentionDraft(
          client, f.auth, f.draft.auctionId,
          f.draft.revision,
          { ...config, teamPurse: '200000.00' },
        );

        expect(next.revision).toBe(f.draft.revision + 1);

        const rows = await guarded(tx =>
          tx.$queryRaw<Array<{
            ownerUserId: string;
            draftRevision: number;
            draftDigest: string;
          }>>`
            SELECT "ownerUserId", "draftRevision", "draftDigest"
            FROM "AuctionCustomRetentionOwnership"
            WHERE "auctionId" = ${f.draft.auctionId}::uuid
          `
        );

        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          ownerUserId: recipient.userId,
          draftRevision: f.draft.revision,
          draftDigest: f.draft.contentDigest,
        });
      });

    it('rejects direct removal of an owned team from a draft',
      async () => {
        const { f, recipient, invitation } =
          await ownershipFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, recipient.auth,
          f.draft.auctionId, invitation.id,
        );

        await expect(guarded(tx => tx.$executeRaw`
          UPDATE "AuctionCustomRetentionDraft"
          SET
            "revision" = "revision" + 1,
            "payload" = jsonb_set(
              "payload",
              '{teams}',
              (
                SELECT jsonb_agg(t)
                FROM jsonb_array_elements("payload"->'teams') t
                WHERE t->>'teamCode' <> 'A'
              )
            )
          WHERE "auctionId" = ${f.draft.auctionId}::uuid
        `)).rejects.toThrow(/owned team cannot be removed/i);

        expect(await ownershipCount(f.draft.auctionId))
          .toBe(1);
      });

    it('rejects acceptance against a different auction',
      async () => {
        const { f, recipient, invitation } =
          await ownershipFixture();

        const other = await fixture();

        await expect(
          acceptCustomRetentionOwnerInvitation(
            client, recipient.auth,
            other.draft.auctionId, invitation.id,
          ),
        ).rejects.toThrow();

        expect(await ownershipCount(f.draft.auctionId))
          .toBe(0);

        expect(await ownershipCount(other.draft.auctionId))
          .toBe(0);
      });

    it('allows only one simultaneous pending invitation per team',
      async () => {
        const f = await fixture();
        const first = await sessionFixture();
        const second = await sessionFixture();

        const attempts = await Promise.allSettled(
          [first, second].map(recipient =>
            createCustomRetentionOwnerInvitation(
              client, f.auth, f.draft.auctionId,
              {
                teamCode: 'A',
                recipientId: recipient.userId,
                draftRevision: f.draft.revision,
                draftDigest: f.draft.contentDigest,
              },
            )
          )
        );

        expect(
          attempts.filter(x => x.status === 'fulfilled')
        ).toHaveLength(1);

        expect(
          attempts.filter(x => x.status === 'rejected')
        ).toHaveLength(1);
      });

    async function ownershipFinalizationFixture() {
      const { f, recipient, invitation } =
        await ownershipFixture();

      const second = await sessionFixture();

      const secondInvitation =
        await createCustomRetentionOwnerInvitation(
          client, f.auth, f.draft.auctionId,
          {
            teamCode: 'B',
            recipientId: second.userId,
            draftRevision: f.draft.revision,
            draftDigest: f.draft.contentDigest,
          },
        );

      const decisions = {
        auctionId: f.draft.auctionId,
        draftRevision: f.draft.revision,
        draftDigest: f.draft.contentDigest,
        maximumSquadSize: 10,
        maximumRetentionSlots: 3,
        minimumRetentionPrice: '1000.00',
        rtmEnabled: true,
        queueMode: 'ALL_PLAYERS' as const,
        removedTeamCodes: [] as string[],
        teams: [
          { teamCode: 'A', ownerUserId: recipient.userId },
          { teamCode: 'B', ownerUserId: second.userId },
        ].map(team => ({
          ...team,
          revision: 1,
          finalized: true as const,
          selections: [],
        })),
      };

      await acceptCustomRetentionOwnerInvitation(
        client, recipient.auth,
        f.draft.auctionId, invitation.id,
      );

      return { f, second, secondInvitation, decisions };
    }

    it('prepares finalization using accepted authoritative owners',
      async () => {
        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );

        const plan =
          await prepareAuthorizedCustomRetentionFinalization(
            client, f.auth, f.draft.auctionId,
            {
              async loadFinalized() {
                return decisions;
              },
            },
          );

        expect(plan).toBeDefined();
        expect(await ownershipCount(f.draft.auctionId))
          .toBe(2);
      });

    it('rejects substitution of an accepted owner at finalization',
      async () => {
        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );

        const substitute = await sessionFixture();

        await expect(
          prepareAuthorizedCustomRetentionFinalization(
            client, f.auth, f.draft.auctionId,
            {
              async loadFinalized() {
                return {
                  ...decisions,
                  teams: decisions.teams.map(team =>
                    team.teamCode === 'A'
                      ? {
                          ...team,
                          ownerUserId: substitute.userId,
                        }
                      : team
                  ),
                };
              },
            },
          ),
        ).rejects.toThrow();

        expect(await ownershipCount(f.draft.auctionId))
          .toBe(2);
      });

    it('serializes acceptance against finalization preparation',
      async () => {
        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        const results = await Promise.allSettled([
          acceptCustomRetentionOwnerInvitation(
            client, second.auth,
            f.draft.auctionId, secondInvitation.id,
          ),
          prepareAuthorizedCustomRetentionFinalization(
            client, f.auth, f.draft.auctionId,
            {
              async loadFinalized() {
                return decisions;
              },
            },
          ),
        ]);

        expect(results[0]!.status).toBe('fulfilled');

        expect(await ownershipCount(f.draft.auctionId))
          .toBe(2);

        await expect(
          prepareAuthorizedCustomRetentionFinalization(
            client, f.auth, f.draft.auctionId,
            {
              async loadFinalized() {
                return decisions;
              },
            },
          ),
        ).resolves.toBeDefined();
      });

    it('rejects committing ownership without invitation consumption',
      async () => {
        const { f, recipient, invitation } =
          await ownershipFixture();

        await expect(guarded(tx => tx.$executeRaw`
          INSERT INTO "AuctionCustomRetentionOwnership" (
            "invitationId",
            "auctionId",
            "teamCode",
            "ownerUserId",
            "draftRevision",
            "draftDigest"
          ) VALUES (
            ${invitation.id}::uuid,
            ${f.draft.auctionId}::uuid,
            'A',
            ${recipient.userId}::uuid,
            ${f.draft.revision},
            ${f.draft.contentDigest}
          )
        `)).rejects.toThrow(
          /accepted ownership requires consumed invitation/i
        );

        expect(await ownershipCount(f.draft.auctionId))
          .toBe(0);
      });



    async function expiredOwnershipFixture() {
      const { f, recipient, invitation } =
        await ownershipFixture();

      await revokeCustomRetentionOwnerInvitation(
        client,
        f.auth,
        f.draft.auctionId,
        invitation.id,
      );

      // Create a short-lived synthetic invitation through
      // the real database guard. No trigger is disabled.
      const shortLived = await guarded(async tx => {
        const rows = await tx.$queryRaw<Array<{
          id: string;
        }>>`
          INSERT INTO "AuctionCustomRetentionOwnerInvitation" (
            "id",
            "auctionId",
            "teamCode",
            "recipientId",
            "createdById",
            "draftRevision",
            "draftDigest",
            "expiresAt"
          ) VALUES (
            gen_random_uuid(),
            ${f.draft.auctionId}::uuid,
            'A',
            ${recipient.userId}::uuid,
            ${f.userId}::uuid,
            ${f.draft.revision},
            ${f.draft.contentDigest},
            (clock_timestamp() AT TIME ZONE 'UTC')
              + INTERVAL '1 second'
          )
          RETURNING "id"
        `;

        return rows[0]!;
      });

      // Wait using PostgreSQL's own clock.
      await guarded(async tx => {
        await tx.$queryRaw`
          SELECT 1 AS "ready"
          FROM pg_sleep(1.2)
        `;
      });

      const expiry = await guarded(tx =>
        tx.$queryRaw<Array<{ expired: boolean }>>`
          SELECT
            "expiresAt" <=
              (clock_timestamp() AT TIME ZONE 'UTC')
            AS "expired"
          FROM "AuctionCustomRetentionOwnerInvitation"
          WHERE "id" = ${shortLived.id}::uuid
        `
      );

      expect(expiry).toEqual([{ expired: true }]);

      return { f, recipient, shortLived };
    }

    it('rejects expired invitation acceptance without ownership mutation',
      async () => {
        const { f, recipient, shortLived } =
          await expiredOwnershipFixture();

        await expect(
          acceptCustomRetentionOwnerInvitation(
            client,
            recipient.auth,
            f.draft.auctionId,
            shortLived.id,
          ),
        ).rejects.toThrow();

        expect(await ownershipCount(f.draft.auctionId))
          .toBe(0);

        const rows = await guarded(tx =>
          tx.$queryRaw<Array<{
            consumedAt: Date | null;
          }>>`
            SELECT "consumedAt"
            FROM "AuctionCustomRetentionOwnerInvitation"
            WHERE "id" = ${shortLived.id}::uuid
          `
        );

        expect(rows).toEqual([{ consumedAt: null }]);
      }, 15000);

    it('replaces an expired invitation and rejects its subsequent replay',
      async () => {
        const { f, recipient, shortLived } =
          await expiredOwnershipFixture();

        const replacement =
          await createCustomRetentionOwnerInvitation(
            client,
            f.auth,
            f.draft.auctionId,
            {
              teamCode: 'A',
              recipientId: recipient.userId,
              draftRevision: f.draft.revision,
              draftDigest: f.draft.contentDigest,
            },
          );

        expect(replacement.id).not.toBe(shortLived.id);

        await expect(
          acceptCustomRetentionOwnerInvitation(
            client,
            recipient.auth,
            f.draft.auctionId,
            shortLived.id,
          ),
        ).rejects.toThrow();

        const accepted =
          await acceptCustomRetentionOwnerInvitation(
            client,
            recipient.auth,
            f.draft.auctionId,
            replacement.id,
          );

        expect(accepted).toMatchObject({
          invitationId: replacement.id,
          teamCode: 'A',
          ownerUserId: recipient.userId,
        });

        expect(await ownershipCount(f.draft.auctionId))
          .toBe(1);

        await expect(
          acceptCustomRetentionOwnerInvitation(
            client,
            recipient.auth,
            f.draft.auctionId,
            replacement.id,
          ),
        ).rejects.toThrow();

        const rows = await guarded(tx =>
          tx.$queryRaw<Array<{
            revokedAt: Date | null;
            consumedAt: Date | null;
          }>>`
            SELECT "revokedAt", "consumedAt"
            FROM "AuctionCustomRetentionOwnerInvitation"
            WHERE "id" = ${shortLived.id}::uuid
          `
        );

        expect(rows).toHaveLength(1);
        expect(rows[0]!.revokedAt).not.toBeNull();
        expect(rows[0]!.consumedAt).toBeNull();

        expect(await ownershipCount(f.draft.auctionId))
          .toBe(1);
      }, 15000);


    it("stages exclusive retained and pool inventory and rolls back atomically", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof withAuthorizedCustomRetentionFinalization
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      const retainedProvider: typeof provider = {
        async loadFinalized(tx, binding) {
          const decisions = await provider.loadFinalized(tx, binding);
          if (!decisions) throw new Error('Missing test decisions');
          const rows = await tx.$queryRaw<Array<{
            payload: {
              previousPlayers: Array<{
                draftPlayerKey: string;
                previousTeamCode: string;
              }>;
            };
          }>>`
            SELECT payload FROM "AuctionCustomRetentionDraft"
            WHERE "auctionId" = ${binding.auctionId}::uuid
          `;
          const player = rows[0]!.payload.previousPlayers.find(
            p => decisions.teams.some(
              t => t.teamCode === p.previousTeamCode,
            ),
          );
          if (!player) throw new Error('Missing retained fixture player');

          return {
            ...decisions,
            maximumRetentionSlots: Math.max(
              1, decisions.maximumRetentionSlots,
            ),
            teams: decisions.teams.map(t => ({
              ...t,
              selections: t.teamCode === player.previousTeamCode
                ? [{
                    playerKey: player.draftPlayerKey,
                    retentionPrice: decisions.minimumRetentionPrice,
                  }]
                : [],
            })),
          };
        },
      };

      let auctionId = '';
      await expect(withAuthorizedCustomRetentionFinalization(
        client, f.auth, f.draft.auctionId, retainedProvider,
        async (tx, plan) => {
          auctionId = plan.auctionId;
          const p = await stageCustomRetentionFinalizationProvenance(tx, plan);
          expect(p.inventory.filter(x =>
            x.disposition === 'RETAINED')).toHaveLength(1);
          expect(p.inventory.filter(x =>
            x.disposition === 'AUCTION_POOL')).toHaveLength(1);
          expect(new Set(p.inventory.map(x => x.playerId)).size)
            .toBe(2);
          const rows = await tx.$queryRaw<Array<{ count: bigint }>>`
            SELECT count(*) FROM "AuctionCustomRetentionFinalizationProvenance"
            WHERE "auctionId" = ${auctionId}::uuid
          `;
          expect(rows[0]!.count).toBe(1n);
          throw new Error('Synthetic provenance rollback');
        },
      )).rejects.toThrow('Synthetic provenance rollback');
      const rows = await guarded(tx => tx.$queryRaw<Array<{ count: bigint }>>`
        SELECT count(*) FROM "AuctionCustomRetentionFinalizationProvenance"
        WHERE "auctionId" = ${auctionId}::uuid
      `);
      expect(rows[0]!.count).toBe(0n);

    });

    it("rejects committing provenance without complete materialization", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof withAuthorizedCustomRetentionFinalization
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      let auctionId = '';
      await expect(withAuthorizedCustomRetentionFinalization(
        client, f.auth, f.draft.auctionId, provider,
        async (tx, plan) => {
          auctionId = plan.auctionId;
          return stageCustomRetentionFinalizationProvenance(tx, plan);
        },
      )).rejects.toThrow();
      const rows = await guarded(tx => tx.$queryRaw<Array<{ count: bigint }>>`
        SELECT count(*) FROM "AuctionCustomRetentionFinalizationProvenance"
        WHERE "auctionId" = ${auctionId}::uuid
      `);
      expect(rows[0]!.count).toBe(0n);

    });

    it("rejects provenance with stale draft revision", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof withAuthorizedCustomRetentionFinalization
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      await expect(withAuthorizedCustomRetentionFinalization(
        client, f.auth, f.draft.auctionId, provider,
        async (tx, plan) => {
          const p = JSON.parse(JSON.stringify(
            buildCustomRetentionFinalizationProvenance(plan),
          ));
          p.draftRevision += 1;
          await tx.$executeRaw`
            INSERT INTO "AuctionCustomRetentionFinalizationProvenance"
              ("auctionId", "draftRevision", "draftDigest", "payload")
            VALUES (
              ${plan.auctionId}::uuid,
              ${p.draftRevision},
              ${p.draftDigest},
              ${JSON.stringify(p)}::jsonb
            )
          `;
        },
      )).rejects.toThrow(/provenance/i);

    });

    it("rejects provenance with a substituted draft digest", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof withAuthorizedCustomRetentionFinalization
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      await expect(withAuthorizedCustomRetentionFinalization(
        client, f.auth, f.draft.auctionId, provider,
        async (tx, plan) => {
          const p = JSON.parse(JSON.stringify(
            buildCustomRetentionFinalizationProvenance(plan),
          ));
          p.draftDigest = '0'.repeat(64);
          await tx.$executeRaw`
            INSERT INTO "AuctionCustomRetentionFinalizationProvenance"
              ("auctionId", "draftRevision", "draftDigest", "payload")
            VALUES (
              ${plan.auctionId}::uuid,
              ${p.draftRevision},
              ${p.draftDigest},
              ${JSON.stringify(p)}::jsonb
            )
          `;
        },
      )).rejects.toThrow(/provenance/i);

    });

    it("rejects duplicated inventory identities", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof withAuthorizedCustomRetentionFinalization
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      await expect(withAuthorizedCustomRetentionFinalization(
        client, f.auth, f.draft.auctionId, provider,
        async (tx, plan) => {
          const p = JSON.parse(JSON.stringify(
            buildCustomRetentionFinalizationProvenance(plan),
          ));
          p.inventory[1].draftPlayerKey = p.inventory[0].draftPlayerKey;
          await tx.$executeRaw`
            INSERT INTO "AuctionCustomRetentionFinalizationProvenance"
              ("auctionId", "draftRevision", "draftDigest", "payload")
            VALUES (
              ${plan.auctionId}::uuid,
              ${p.draftRevision},
              ${p.draftDigest},
              ${JSON.stringify(p)}::jsonb
            )
          `;
        },
      )).rejects.toThrow(/provenance/i);

    });

    it("rejects cross-draft player source substitution", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof withAuthorizedCustomRetentionFinalization
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      await expect(withAuthorizedCustomRetentionFinalization(
        client, f.auth, f.draft.auctionId, provider,
        async (tx, plan) => {
          const p = JSON.parse(JSON.stringify(
            buildCustomRetentionFinalizationProvenance(plan),
          ));
          p.inventory[0].source.name = 'Substituted Source';
          await tx.$executeRaw`
            INSERT INTO "AuctionCustomRetentionFinalizationProvenance"
              ("auctionId", "draftRevision", "draftDigest", "payload")
            VALUES (
              ${plan.auctionId}::uuid,
              ${p.draftRevision},
              ${p.draftDigest},
              ${JSON.stringify(p)}::jsonb
            )
          `;
        },
      )).rejects.toThrow(/provenance/i);

    });

    it("rejects authoritative owner substitution in provenance", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof withAuthorizedCustomRetentionFinalization
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      await expect(withAuthorizedCustomRetentionFinalization(
        client, f.auth, f.draft.auctionId, provider,
        async (tx, plan) => {
          const p = JSON.parse(JSON.stringify(
            buildCustomRetentionFinalizationProvenance(plan),
          ));
          p.teams[0].ownerUserId = '00000000-0000-4000-8000-000000000001';
          await tx.$executeRaw`
            INSERT INTO "AuctionCustomRetentionFinalizationProvenance"
              ("auctionId", "draftRevision", "draftDigest", "payload")
            VALUES (
              ${plan.auctionId}::uuid,
              ${p.draftRevision},
              ${p.draftDigest},
              ${JSON.stringify(p)}::jsonb
            )
          `;
        },
      )).rejects.toThrow(/provenance/i);

    });

    it("rejects substituted remaining purse", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof withAuthorizedCustomRetentionFinalization
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      await expect(withAuthorizedCustomRetentionFinalization(
        client, f.auth, f.draft.auctionId, provider,
        async (tx, plan) => {
          const p = JSON.parse(JSON.stringify(
            buildCustomRetentionFinalizationProvenance(plan),
          ));
          p.teams[0].remainingPurse = '1.00';
          await tx.$executeRaw`
            INSERT INTO "AuctionCustomRetentionFinalizationProvenance"
              ("auctionId", "draftRevision", "draftDigest", "payload")
            VALUES (
              ${plan.auctionId}::uuid,
              ${p.draftRevision},
              ${p.draftDigest},
              ${JSON.stringify(p)}::jsonb
            )
          `;
        },
      )).rejects.toThrow(/provenance/i);

    });


    it("materializes retained players, pool and exact purses atomically", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof initializePersistentFullyCustomisedRetentionDraft
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      const retainedProvider: typeof provider = {
        async loadFinalized(tx, binding) {
          const decisions = await provider.loadFinalized(tx, binding);
          if (!decisions) throw new Error('No test decisions');

          const rows = await tx.$queryRaw<Array<{
            payload: { previousPlayers: Array<{
              draftPlayerKey: string;
              previousTeamCode: string;
            }> };
          }>>`
            SELECT payload FROM "AuctionCustomRetentionDraft"
            WHERE "auctionId" = ${binding.auctionId}::uuid
          `;

          const player = rows[0]!.payload.previousPlayers.find(
            p => decisions.teams.some(
              t => t.teamCode === p.previousTeamCode,
            ),
          );
          if (!player) throw new Error('Missing retained test player');

          return {
            ...decisions,
            maximumRetentionSlots: Math.max(1, decisions.maximumRetentionSlots),
            teams: decisions.teams.map(t => ({
              ...t,
              selections: t.teamCode === player.previousTeamCode
                ? [{
                    playerKey: player.draftPlayerKey,
                    retentionPrice: decisions.minimumRetentionPrice,
                  }]
                : [],
            })),
          };
        },
      };

      const result =
        await initializePersistentFullyCustomisedRetentionDraft(client, f.auth, f.draft.auctionId, retainedProvider);

      await guarded(async tx => {
        const teams = await tx.auctionTeam.findMany({
          where: { auctionId: result.auctionId },
        });
        const retained = await tx.auctionRetainedPlayer.findMany({
          where: { auctionId: result.auctionId },
        });
        const pool = await tx.auctionPlayer.findMany({
          where: { auctionId: result.auctionId },
        });
        const parent = await tx.auction.findUnique({
          where: { id: result.auctionId },
        });

        expect(teams).toHaveLength(2);
        expect(retained).toHaveLength(1);
        expect(pool).toHaveLength(1);
        expect(parent?.configurationLockedAt).not.toBeNull();
        expect(parent?.queueFinalizedAt).toBeNull();
        expect(parent?.status).toBe('DRAFT');

        for (const t of teams) {
          const expected =
            result.teams.find(x => x.teamCode === t.teamCode)!;
          expect(t.ownerUserId).toBe(expected.ownerUserId);
          expect(t.remainingPurse.toFixed(2)).toBe(expected.remainingPurse);
          expect(t.retentionDeduction.toFixed(2))
            .toBe(expected.retentionDeduction);
          expect(t.retentionPurseAdjustment.toFixed(2)).toBe('0.00');
        }

        const ledger = await tx.auctionPlayerAllocation.findMany({
          where: { auctionId: result.auctionId },
        });
        expect(ledger).toHaveLength(2);
        expect(new Set(ledger.map(x => x.playerId)).size).toBe(2);
      });

    });

    it("initializes full purses when all previous players are released", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof initializePersistentFullyCustomisedRetentionDraft
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      const result =
        await initializePersistentFullyCustomisedRetentionDraft(client, f.auth, f.draft.auctionId, provider);

      await guarded(async tx => {
        const teams = await tx.auctionTeam.findMany({
          where: { auctionId: result.auctionId },
        });
        expect(teams).toHaveLength(2);
        for (const t of teams) {
          expect(t.retentionDeduction.toFixed(2)).toBe('0.00');
          expect(t.remainingPurse.toFixed(2)).toBe(t.totalPurse.toFixed(2));
        }
        expect(await tx.auctionPlayer.count({
          where: { auctionId: result.auctionId },
        })).toBe(2);
      });

    });

    it("allows exactly one concurrent custom finalization", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof initializePersistentFullyCustomisedRetentionDraft
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      const results = await Promise.allSettled([
        initializePersistentFullyCustomisedRetentionDraft(client, f.auth, f.draft.auctionId, provider),
        initializePersistentFullyCustomisedRetentionDraft(client, f.auth, f.draft.auctionId, provider),
      ]);
      expect(results.filter(x => x.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter(x => x.status === 'rejected')).toHaveLength(1);

      await guarded(async tx => {
        expect(await tx.auctionTeam.count({
          where: { auctionId: f.draft.auctionId },
        })).toBe(2);
        expect(await tx.auctionPlayerAllocation.count({
          where: { auctionId: f.draft.auctionId },
        })).toBe(2);
      });

    });

    it("rolls back complete custom inventory and financial materialization", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof initializePersistentFullyCustomisedRetentionDraft
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      const retainedProvider: typeof provider = {
        async loadFinalized(tx, binding) {
          const decisions = await provider.loadFinalized(tx, binding);
          if (!decisions) throw new Error('No test decisions');

          const rows = await tx.$queryRaw<Array<{
            payload: { previousPlayers: Array<{
              draftPlayerKey: string;
              previousTeamCode: string;
            }> };
          }>>`
            SELECT payload FROM "AuctionCustomRetentionDraft"
            WHERE "auctionId" = ${binding.auctionId}::uuid
          `;

          const player = rows[0]!.payload.previousPlayers.find(
            p => decisions.teams.some(
              t => t.teamCode === p.previousTeamCode,
            ),
          );
          if (!player) throw new Error('Missing retained test player');

          return {
            ...decisions,
            maximumRetentionSlots: Math.max(1, decisions.maximumRetentionSlots),
            teams: decisions.teams.map(t => ({
              ...t,
              selections: t.teamCode === player.previousTeamCode
                ? [{
                    playerKey: player.draftPlayerKey,
                    retentionPrice: decisions.minimumRetentionPrice,
                  }]
                : [],
            })),
          };
        },
      };

      await expect(
        initializePersistentFullyCustomisedRetentionDraft(rollbackClient(), f.auth, f.draft.auctionId, retainedProvider)
      ).rejects.toThrow('Synthetic forced rollback');

      await guarded(async tx => {
        expect(await tx.auctionTeam.count({
          where: { auctionId: f.draft.auctionId },
        })).toBe(0);
        expect(await tx.auctionPlayerAllocation.count({
          where: { auctionId: f.draft.auctionId },
        })).toBe(0);
        const rows = await tx.$queryRaw<Array<{ count: bigint }>>`
          SELECT count(*)
          FROM "AuctionCustomRetentionInventoryIdentity"
          WHERE "auctionId" = ${f.draft.auctionId}::uuid
        `;
        expect(rows[0]!.count).toBe(0n);
        const a = await tx.auction.findUnique({ where: { id: f.draft.auctionId } });
        expect(a?.configurationLockedAt).toBeNull();
      });

    });

    it("rejects custom player substitution into a legacy auction", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof initializePersistentFullyCustomisedRetentionDraft
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      const result =
        await initializePersistentFullyCustomisedRetentionDraft(client, f.auth, f.draft.auctionId, provider);

      await expect(guarded(async tx => {
        const other = await tx.auction.create({
          data: {
            name: 'Synthetic Scope Test',
            mode: 'CUSTOM',
            visibility: 'PRIVATE',
          },
        });
        await tx.auctionPlayer.create({
          data: {
            auctionId: other.id,
            playerId: result.inventory[0]!.playerId,
            basePrice: result.inventory[0]!.source.basePrice,
            queueOrder: 1,
          },
        });
      })).rejects.toThrow(/Scoped custom player/i);

    });

    it("rejects dual retained and auction pool allocation", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof initializePersistentFullyCustomisedRetentionDraft
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      const retainedProvider: typeof provider = {
        async loadFinalized(tx, binding) {
          const decisions = await provider.loadFinalized(tx, binding);
          if (!decisions) throw new Error('No test decisions');

          const rows = await tx.$queryRaw<Array<{
            payload: { previousPlayers: Array<{
              draftPlayerKey: string;
              previousTeamCode: string;
            }> };
          }>>`
            SELECT payload FROM "AuctionCustomRetentionDraft"
            WHERE "auctionId" = ${binding.auctionId}::uuid
          `;

          const player = rows[0]!.payload.previousPlayers.find(
            p => decisions.teams.some(
              t => t.teamCode === p.previousTeamCode,
            ),
          );
          if (!player) throw new Error('Missing retained test player');

          return {
            ...decisions,
            maximumRetentionSlots: Math.max(1, decisions.maximumRetentionSlots),
            teams: decisions.teams.map(t => ({
              ...t,
              selections: t.teamCode === player.previousTeamCode
                ? [{
                    playerKey: player.draftPlayerKey,
                    retentionPrice: decisions.minimumRetentionPrice,
                  }]
                : [],
            })),
          };
        },
      };

      const result =
        await initializePersistentFullyCustomisedRetentionDraft(client, f.auth, f.draft.auctionId, retainedProvider);
      const r = result.inventory.find(x => x.disposition === 'RETAINED')!;

      await expect(guarded(tx => tx.auctionPlayer.create({
        data: {
          auctionId: result.auctionId,
          playerId: r.playerId,
          basePrice: r.source.basePrice,
          queueOrder: 99,
        },
      }))).rejects.toThrow();

    });

    it("rejects finalized remaining purse substitution", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof initializePersistentFullyCustomisedRetentionDraft
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      const result =
        await initializePersistentFullyCustomisedRetentionDraft(client, f.auth, f.draft.auctionId, provider);

      await expect(guarded(tx => tx.auctionTeam.updateMany({
        where: { auctionId: result.auctionId },
        data: { remainingPurse: '1.00' },
      }))).rejects.toThrow();

    });

    it("rejects finalized team owner substitution", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof initializePersistentFullyCustomisedRetentionDraft
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      const result =
        await initializePersistentFullyCustomisedRetentionDraft(client, f.auth, f.draft.auctionId, provider);

      await expect(guarded(tx => tx.auctionTeam.updateMany({
        where: { auctionId: result.auctionId },
        data: { ownerUserId: null },
      }))).rejects.toThrow();

    });

    it("rejects clearing custom finalization lock or changing draft revision", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof initializePersistentFullyCustomisedRetentionDraft
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      const result =
        await initializePersistentFullyCustomisedRetentionDraft(client, f.auth, f.draft.auctionId, provider);

      await expect(guarded(tx => tx.auction.update({
        where: { id: result.auctionId },
        data: { configurationLockedAt: null },
      }))).rejects.toThrow();

      await expect(guarded(tx => tx.$executeRaw`
        UPDATE "AuctionCustomRetentionDraft"
        SET revision = revision + 1
        WHERE "auctionId" = ${result.auctionId}::uuid
      `)).rejects.toThrow();

    });

    it("rejects scoped player mutation and registry removal", async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof initializePersistentFullyCustomisedRetentionDraft
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      const result =
        await initializePersistentFullyCustomisedRetentionDraft(client, f.auth, f.draft.auctionId, provider);

      await expect(guarded(tx => tx.player.update({
        where: { id: result.inventory[0]!.playerId },
        data: { name: 'Unauthorized Source Change' },
      }))).rejects.toThrow();

      await expect(guarded(tx => tx.auctionPlayerAllocation.deleteMany({
        where: { auctionId: result.auctionId },
      }))).rejects.toThrow();

    });

    it('isolates materialized players from the global catalog', async () => {

        const { f, second, secondInvitation, decisions } =
          await ownershipFinalizationFixture();

        await acceptCustomRetentionOwnerInvitation(
          client, second.auth,
          f.draft.auctionId, secondInvitation.id,
        );


      const provider: Parameters<
        typeof initializePersistentFullyCustomisedRetentionDraft
      >[3] = {
              async loadFinalized() {
                return decisions;
              },
            };

      const result =
        await initializePersistentFullyCustomisedRetentionDraft(client, f.auth, f.draft.auctionId, provider);

      const scopedIds = new Set<string>(
        result.inventory.map(row => row.playerId)
      );

      expect(scopedIds.size).toBeGreaterThan(0);

      await guarded(async tx => {
        const service = new PlayersService(
          tx as unknown as ConstructorParameters<typeof PlayersService>[0]
        );

        const visible = await service.findAll();

        expect(visible.length).toBeGreaterThan(0);

        expect(
          visible.some(player => scopedIds.has(player.id))
        ).toBe(false);

        const ordinary = visible[0]!;

        await expect(
          service.findOne(ordinary.id)
        ).resolves.toMatchObject({ id: ordinary.id });

        for (const id of scopedIds) {
          await expect(
            service.findOne(id)
          ).rejects.toThrow('Player not found');

          await expect(
            service.getSeasonStats(id, '2026')
          ).rejects.toThrow('Player not found');

          await expect(service.saveSeasonStats({
            playerId: id,
            season: '2026',
            sourceType: 'IPL',
            statistics: { matches: 1 },
          })).rejects.toThrow('Player not found');
        }

        const ownAllocations = await tx.auctionPlayerAllocation.findMany({
          where: { auctionId: result.auctionId },
          select: { playerId: true },
        });

        expect(
          new Set(ownAllocations.map(row => row.playerId))
        ).toEqual(scopedIds);
      });

    });



    async function decisionFixture() {
      const f = await fixture();
      const ownerA = await sessionFixture();
      const ownerB = await sessionFixture();

      const binding = {
        draftRevision: f.draft.revision,
        draftDigest: f.draft.contentDigest,
      };

      for (const [teamCode, owner] of [
        ['A', ownerA],
        ['B', ownerB],
      ] as const) {
        const invitation = await inviteDecisionOwner(
          client, f.auth, f.draft.auctionId, {
            ...binding,
            teamCode,
            recipientId: owner.userId,
          },
        );

        await acceptDecisionOwner(
          client, owner.auth, f.draft.auctionId, invitation.id,
        );
      }

      const settings = {
        maximumSquadSize: 5,
        minimumSquadSize: 2,
        maximumRetentionSlots: 2,
        minimumRetentionPrice: '100.00',
        rtmEnabled: true,
        queueMode: 'ALL_PLAYERS',
        removedTeamCodes: [],
        bidIncrements: {
          mode: 'FIXED',
          increment: '50.00',
        },
      };

      return { f, ownerA, ownerB, binding, settings };
    }

    it('loads authoritative finalized owner decisions transactionally', async () => {
      const x = await decisionFixture();
      const id = x.f.draft.auctionId;

      await saveDecisionConfig(client, x.f.auth, id, {
        ...x.binding, settings: x.settings,
      });

      const player = x.f.draft.payload.previousPlayers.find(
        p => p.previousTeamCode === 'A',
      )!;

      await finalizeDecision(client, x.ownerA.auth, id, {
        ...x.binding,
        teamCode: 'A',
        selections: [{
          playerKey: player.draftPlayerKey,
          retentionPrice: '500.00',
        }],
      });

      await finalizeDecision(client, x.ownerB.auth, id, {
        ...x.binding, teamCode: 'B', selections: [],
      });

      const plan = await loadDecisionPlan(
        client, x.f.auth, id, storedDecisionSource,
        async (_tx, plan) => plan,
      );

      expect(plan.ownerTeams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            teamCode: 'A', ownerUserId: x.ownerA.userId,
          }),
          expect.objectContaining({
            teamCode: 'B', ownerUserId: x.ownerB.userId,
          }),
        ])
      );

      expect(plan.finance.teams.find(
        team => team.teamCode === 'A'
      )?.retentionDeduction).toBe('500.00');
    });

    it('rejects unauthorized host configuration', async () => {
      const x = await decisionFixture();

      await expect(saveDecisionConfig(
        client, x.ownerA.auth, x.f.draft.auctionId,
        { ...x.binding, settings: x.settings },
      )).rejects.toThrow();
    });

    it('rejects removal of an accepted owned team', async () => {
      const x = await decisionFixture();

      await expect(saveDecisionConfig(
        client, x.f.auth, x.f.draft.auctionId, {
          ...x.binding,
          settings: {
            ...x.settings,
            removedTeamCodes: ['A'],
          },
        },
      )).rejects.toThrow();
    });

    it('rejects a stale retention configuration binding', async () => {
      const x = await decisionFixture();

      await expect(saveDecisionConfig(
        client, x.f.auth, x.f.draft.auctionId, {
          ...x.binding,
          draftDigest: '0'.repeat(64),
          settings: x.settings,
        },
      )).rejects.toThrow();
    });

    it('rejects owner substitution during decision submission', async () => {
      const x = await decisionFixture();
      const id = x.f.draft.auctionId;

      await saveDecisionConfig(client, x.f.auth, id, {
        ...x.binding, settings: x.settings,
      });

      await expect(finalizeDecision(
        client, x.ownerB.auth, id,
        { ...x.binding, teamCode: 'A', selections: [] },
      )).rejects.toThrow();

      await expect(finalizeDecision(
        client, x.f.auth, id,
        { ...x.binding, teamCode: 'A', selections: [] },
      )).rejects.toThrow();
    });

    it('rejects retention of another teams previous player', async () => {
      const x = await decisionFixture();
      const id = x.f.draft.auctionId;

      await saveDecisionConfig(client, x.f.auth, id, {
        ...x.binding, settings: x.settings,
      });

      const other = x.f.draft.payload.previousPlayers.find(
        p => p.previousTeamCode === 'B',
      )!;

      await expect(finalizeDecision(
        client, x.ownerA.auth, id, {
          ...x.binding,
          teamCode: 'A',
          selections: [{
            playerKey: other.draftPlayerKey,
            retentionPrice: '500.00',
          }],
        },
      )).rejects.toThrow();
    });

    it('allows only one simultaneous finalized team decision', async () => {
      const x = await decisionFixture();
      const id = x.f.draft.auctionId;

      await saveDecisionConfig(client, x.f.auth, id, {
        ...x.binding, settings: x.settings,
      });

      const submission = {
        ...x.binding, teamCode: 'A', selections: [],
      };

      const results = await Promise.allSettled([
        finalizeDecision(client, x.ownerA.auth, id, submission),
        finalizeDecision(client, x.ownerA.auth, id, submission),
      ]);

      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);
    });

    it('rejects direct alteration of finalized decision records', async () => {
      const x = await decisionFixture();
      const id = x.f.draft.auctionId;

      await saveDecisionConfig(client, x.f.auth, id, {
        ...x.binding, settings: x.settings,
      });

      await finalizeDecision(client, x.ownerA.auth, id, {
        ...x.binding, teamCode: 'A', selections: [],
      });

      await expect(guarded(tx => tx.$executeRaw`
        UPDATE public."AuctionCustomRetentionTeamDecision"
        SET selections = '[]'::jsonb
        WHERE "auctionId" = ${id}::uuid
      `)).rejects.toThrow();

      await expect(guarded(tx => tx.$executeRaw`
        DELETE FROM public."AuctionCustomRetentionDecisionConfig"
        WHERE "auctionId" = ${id}::uuid
      `)).rejects.toThrow();
    });

    it('rejects finalization with incomplete stored team decisions', async () => {
      const x = await decisionFixture();
      const id = x.f.draft.auctionId;

      await saveDecisionConfig(client, x.f.auth, id, {
        ...x.binding, settings: x.settings,
      });

      await finalizeDecision(client, x.ownerA.auth, id, {
        ...x.binding, teamCode: 'A', selections: [],
      });

      await expect(loadDecisionPlan(
        client, x.f.auth, id, storedDecisionSource,
        async (_tx, plan) => plan,
      )).rejects.toThrow();
    });

    it('rolls back finalized decision persistence atomically', async () => {
      const x = await decisionFixture();
      const id = x.f.draft.auctionId;

      await saveDecisionConfig(client, x.f.auth, id, {
        ...x.binding, settings: x.settings,
      });

      const submission = {
        ...x.binding, teamCode: 'A', selections: [],
      };

      await expect(finalizeDecision(
        rollbackClient(), x.ownerA.auth, id, submission,
      )).rejects.toThrow();

      await expect(finalizeDecision(
        client, x.ownerA.auth, id, submission,
      )).resolves.toMatchObject({ finalized: true });
    });



    async function completeStoredDecisionFixture(queueMode = 'ALL_PLAYERS') {
      const x = await decisionFixture();
      const id = x.f.draft.auctionId;

      await saveDecisionConfig(client, x.f.auth, id, {
        ...x.binding, settings: { ...x.settings, queueMode },
      });

      const player = x.f.draft.payload.previousPlayers.find(
        p => p.previousTeamCode === 'A',
      )!;

      await finalizeDecision(client, x.ownerA.auth, id, {
        ...x.binding,
        teamCode: 'A',
        selections: [{
          playerKey: player.draftPlayerKey,
          retentionPrice: '500.00',
        }],
      });

      await finalizeDecision(client, x.ownerB.auth, id, {
        ...x.binding, teamCode: 'B', selections: [],
      });

      return x;
    }

    it.each(['ALL_PLAYERS', 'SET_WISE'])(
      'finalizes a fully customised retention queue in %s mode', async mode => {
        const x = await completeStoredDecisionFixture(mode);
        const id = x.f.draft.auctionId;
        await materializeStoredDecisions(client, x.f.auth, id, storedDecisionSource);

        const read = () => guarded(async tx => ({
          parent: await tx.auction.findUniqueOrThrow({ where: { id } }),
          pool: await tx.auctionPlayer.findMany({
            where: { auctionId: id }, orderBy: { queueOrder: 'asc' },
          }),
          retained: await tx.auctionRetainedPlayer.findMany({ where: { auctionId: id } }),
          teams: await tx.auctionTeam.findMany({
            where: { auctionId: id }, orderBy: { id: 'asc' },
          }),
        }));
        const before = await read();
        expect(before.pool).toHaveLength(1);
        expect(before.retained).toHaveLength(1);
        const groups = mode === 'SET_WISE' ? [
          { setName: 'Released players', playerIds: [before.pool[0]!.playerId] },
        ] : undefined;
        if (mode === 'SET_WISE') {
          await expect(finalizeAuthorizedCustomRetentionQueue(
            client, x.f.auth, id, [
              { setName: 'Invalid', playerIds: [before.retained[0]!.playerId] },
            ],
          )).rejects.toThrow();
        }
        const result = await finalizeAuthorizedCustomRetentionQueue(
          client, x.f.auth, id, groups,
        );
        const after = await read();
        expect(after.parent.status).toBe('DRAFT');
        expect(after.parent.queueFinalizedAt).not.toBeNull();
        expect(result.retainedPlayerCount).toBe(1);
        expect(result.setCount).toBe(mode === 'SET_WISE' ? 1 : 0);
        expect(after.pool[0]!.id).toBe(before.pool[0]!.id);
        expect(after.pool[0]!.setAssignmentSource).toBe(
          mode === 'SET_WISE' ? 'CUSTOM_HOST' : null,
        );
        expect(after.retained).toEqual(before.retained);
        expect(after.teams).toEqual(before.teams);
        await expect(finalizeAuthorizedCustomRetentionQueue(
          client, x.f.auth, id, groups,
        )).rejects.toThrow();
        await expect(guarded(tx => tx.auctionPlayer.update({
          where: { id: after.pool[0]!.id }, data: { queueOrder: 2 },
        }))).rejects.toThrow();
      },
    );

    it('reads host configuration and authoritative submission readiness', async () => {
      const x = await completeStoredDecisionFixture();

      const view = await readDecisionConfig(
        client, x.f.auth, x.f.draft.auctionId,
      );

      expect(view.teams).toHaveLength(2);
      expect(view.teams.every(team => team.finalized)).toBe(true);

      await expect(readDecisionConfig(
        client, x.ownerA.auth, x.f.draft.auctionId,
      )).rejects.toThrow();
    });

    it('restricts previous squad and decision reading to the accepted owner', async () => {
      const x = await completeStoredDecisionFixture();

      const view = await readTeamDecision(
        client, x.ownerA.auth, x.f.draft.auctionId, 'A',
      );

      expect(view.finalized).toBe(true);
      expect(view.previousPlayers).toHaveLength(1);
      expect(view.previousPlayers[0]?.previousTeamCode).toBe('A');
      expect(view.selections[0]?.retentionPrice).toBe('500.00');

      await expect(readTeamDecision(
        client, x.ownerB.auth, x.f.draft.auctionId, 'A',
      )).rejects.toThrow();
    });

    it('materializes actual inventory and finance from stored owner decisions', async () => {
      const rtmOriginsBefore = await guarded(async tx =>
        tx.auction.findMany({
          where: {
            mode: 'CUSTOM',
            format: 'CUSTOM_RETENTION',
            configurationLockedAt: { not: null },
          },
          select: { id: true },
        }),
      );
      const rtmOriginIdsBefore = new Set(
        rtmOriginsBefore.map(row => row.id),
      );

      const x = await completeStoredDecisionFixture();
      const id = x.f.draft.auctionId;

      await materializeStoredDecisions(
        client, x.f.auth, id, storedDecisionSource,
      );

      const result = await guarded(async tx => ({
        teams: await tx.auctionTeam.findMany({
          where: { auctionId: id },
        }),
        retained: await tx.auctionRetainedPlayer.count({
          where: { auctionId: id },
        }),
        pool: await tx.auctionPlayer.count({
          where: { auctionId: id },
        }),
        auction: await tx.auction.findUnique({ where: { id } }),
      }));

      expect(result.teams).toHaveLength(2);
      expect(result.retained).toBe(1);
      expect(result.pool).toBe(1);

      const teamA = result.teams.find(team => team.teamCode === 'A')!;

      expect(teamA.ownerUserId).toBe(x.ownerA.userId);
      expect(teamA.retentionDeduction.toFixed(2)).toBe('500.00');
      expect(teamA.remainingPurse.toFixed(2)).toBe('99500.00');
      expect(result.auction?.configurationLockedAt).not.toBeNull();
      expect(result.auction?.status).toBe('DRAFT');

      await guarded(async tx => {
        const finalized = await tx.auction.findMany({
          where: {
            mode: 'CUSTOM',
            format: 'CUSTOM_RETENTION',
            configurationLockedAt: { not: null },
          },
          select: { id: true },
        });

        const added = finalized.filter(
          row => !rtmOriginIdsBefore.has(row.id),
        );

        expect(added).toHaveLength(1);

        const origin = await loadFullyCustomisedRtmOrigin(
          tx, added[0]!.id,
        );

        const actualPool = await tx.auctionPlayer.findMany({
          where: { auctionId: added[0]!.id },
          select: { playerId: true },
        });

        expect(origin.auctionId).toBe(added[0]!.id);

        expect(
          origin.poolPlayers.map(row => row.playerKey).sort(),
        ).toEqual(actualPool.map(row => row.playerId).sort());

        expect(origin.slots.teamCodes.length).toBeGreaterThanOrEqual(2);

        console.log('REAL_RTM_ORIGIN_PASS: CUSTOM');
      }, { isolationLevel: 'Serializable' });
});

    it('does not materialize incomplete stored decisions', async () => {
      const x = await decisionFixture();
      const id = x.f.draft.auctionId;

      await saveDecisionConfig(client, x.f.auth, id, {
        ...x.binding, settings: x.settings,
      });

      await expect(materializeStoredDecisions(
        client, x.f.auth, id, storedDecisionSource,
      )).rejects.toThrow();

      expect(await guarded(tx => tx.auctionTeam.count({
        where: { auctionId: id },
      }))).toBe(0);
    });

    it('permits only one concurrent stored-source finalization', async () => {
      const x = await completeStoredDecisionFixture();
      const id = x.f.draft.auctionId;

      const results = await Promise.allSettled([
        materializeStoredDecisions(
          client, x.f.auth, id, storedDecisionSource,
        ),
        materializeStoredDecisions(
          client, x.f.auth, id, storedDecisionSource,
        ),
      ]);

      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);

      expect(await guarded(tx => tx.auctionTeam.count({
        where: { auctionId: id },
      }))).toBe(2);
    });

    it('rolls back stored-source materialization and permits retry', async () => {
      const x = await completeStoredDecisionFixture();
      const id = x.f.draft.auctionId;

      await expect(materializeStoredDecisions(
        rollbackClient(), x.f.auth, id, storedDecisionSource,
      )).rejects.toThrow();

      expect(await guarded(tx => tx.auctionTeam.count({
        where: { auctionId: id },
      }))).toBe(0);

      await materializeStoredDecisions(
        client, x.f.auth, id, storedDecisionSource,
      );

      expect(await guarded(tx => tx.auctionTeam.count({
        where: { auctionId: id },
      }))).toBe(2);
    });



    async function officialDraftFixture() {
      const host = await sessionFixture();

      const leagueId = `SYNTHETIC-OFFICIAL-${randomUUID()}`;
      const season = 'SYNTHETIC';

      const snapshots = await guarded(async tx => {
        const inventory = await tx.player.findMany({
          where: {
            customRetentionInventoryIdentity: { is: null },
            customFreshInventoryIdentity: { is: null },
          },
          take: 3,
          select: { id: true },
        });

        if (inventory.length !== 3) {
          throw new Error('Missing synthetic global player inventory.');
        }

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
            sourceEvidence: { reference: 'synthetic-official-rulebook' },
          },
        });

        await tx.auctionRulebook.update({
          where: { id: rulebook.id },
          data: {
            verifiedAt: new Date(),
            contentDigest: officialRulebookDigest({
              ...rulebook,
              teamPurse: rulebook.teamPurse.toFixed(2),
            }),
          },
        });

        const dataset = await tx.auctionDataset.create({
          data: {
            leagueId,
            season,
            version: 1,
            sourceEvidence: { reference: 'synthetic-official-dataset' },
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

        await tx.auctionDatasetPlayer.createMany({
          data: inventory.map((player, index) => {
            const code = index === 0 ? 'A' : index === 1 ? 'C' : null;

            return {
              datasetId: dataset.id,
              playerId: player.id,
              playerName: `Synthetic ${player.id}`,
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
              sourceEvidence: { reference: 'synthetic-player' },
            };
          }),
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

        const digest = officialDatasetDigest(
          { ...current, officialRetentionReady: true },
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

        const updated = await tx.auctionDataset.updateMany({
          where: {
            id: dataset.id,
            contentRevision: current.contentRevision,
            verifiedAt: null,
            contentDigest: null,
            officialRetentionReady: false,
          },
          data: {
            verifiedAt: new Date(),
            contentDigest: digest,
            officialRetentionReady: true,
          },
        });

        if (updated.count !== 1) {
          throw new Error('Synthetic dataset verification failed.');
        }

        return {
          datasetId: dataset.id,
          rulebookId: rulebook.id,
          retainedPlayerId: inventory[0]!.id,
        };
      });

      return {
        host,
        ...snapshots,
        input: {
          name: 'Synthetic official retention',
          leagueId,
          season,
        },
      };
    }

    const officialConfiguration = {
      selectedTeamCodes: ['A', 'B'],
      excludedPlayerIds: [],
      queueMode: 'ALL_PLAYERS',
    };

    it('creates configures and initializes an official verified draft', async () => {
      const f = await officialDraftFixture();

      const draft = await createOfficialDraft(client, f.host.auth, f.input);

      expect(draft.snapshots.datasetId).toBe(f.datasetId);
      expect(draft.snapshots.rulebookId).toBe(f.rulebookId);

      const setup = await readOfficialDraft(
        client, f.host.auth, draft.auctionId,
      );

      expect(setup.configuration).toBeNull();
      expect(setup.teams).toHaveLength(3);

      await saveOfficialConfig(
        client, f.host.auth, draft.auctionId, officialConfiguration,
      );

      await initializeOfficialDraft(
        client, f.host.auth, draft.auctionId,
      );

      const result = await guarded(async tx => ({
        teams: await tx.auctionTeam.findMany({
          where: { auctionId: draft.auctionId },
        }),
        retained: await tx.auctionRetainedPlayer.count({
          where: { auctionId: draft.auctionId },
        }),
        pool: await tx.auctionPlayer.count({
          where: { auctionId: draft.auctionId },
        }),
      }));

      expect(result.teams).toHaveLength(2);
      expect(result.retained).toBe(1);
      expect(result.pool).toBe(1);

      expect(
        result.teams.find(team => team.teamCode === 'A')
          ?.remainingPurse.toFixed(2)
      ).toBe('1230000000.00');
    });

    it('rejects creation without verified official snapshots', async () => {
      const host = await sessionFixture();

      await expect(createOfficialDraft(
        client, host.auth, {
          name: 'Missing official snapshots',
          leagueId: `MISSING-${randomUUID()}`,
          season: 'SYNTHETIC',
        },
      )).rejects.toThrow();
    });

    it('rejects unauthorized official draft reading and saving', async () => {
      const f = await officialDraftFixture();
      const outsider = await sessionFixture();

      const draft = await createOfficialDraft(client, f.host.auth, f.input);

      await expect(readOfficialDraft(
        client, outsider.auth, draft.auctionId,
      )).rejects.toThrow();

      await expect(saveOfficialConfig(
        client, outsider.auth, draft.auctionId, officialConfiguration,
      )).rejects.toThrow();
    });

    it('rejects unknown official teams and retained player exclusion', async () => {
      const f = await officialDraftFixture();

      const draft = await createOfficialDraft(client, f.host.auth, f.input);

      await expect(saveOfficialConfig(
        client, f.host.auth, draft.auctionId, {
          ...officialConfiguration,
          selectedTeamCodes: ['A', 'UNKNOWN'],
        },
      )).rejects.toThrow();

      await expect(saveOfficialConfig(
        client, f.host.auth, draft.auctionId, {
          ...officialConfiguration,
          excludedPlayerIds: [f.retainedPlayerId],
        },
      )).rejects.toThrow();
    });

    it('rolls back official draft creation and snapshot binding together', async () => {
      const f = await officialDraftFixture();

      await expect(createOfficialDraft(
        rollbackClient(), f.host.auth, f.input,
      )).rejects.toThrow();

      expect(await guarded(tx => tx.auction.count({
        where: { leagueId: f.input.leagueId },
      }))).toBe(0);
    });

    it('prevents official configuration changes after initialization', async () => {
      const f = await officialDraftFixture();

      const draft = await createOfficialDraft(client, f.host.auth, f.input);

      await saveOfficialConfig(
        client, f.host.auth, draft.auctionId, officialConfiguration,
      );

      await initializeOfficialDraft(
        client, f.host.auth, draft.auctionId,
      );

      await expect(saveOfficialConfig(
        client, f.host.auth, draft.auctionId, {
          ...officialConfiguration,
          queueMode: 'SET_WISE',
        },
      )).rejects.toThrow();
    });


    async function existingLeagueRetentionFixture() {
      const host = await sessionFixture();

      const leagueId = 'IPL';
      const season = await guarded(async tx => {
        const rulebooks = await tx.auctionRulebook.findMany({
          where: { leagueId },
          select: { season: true },
        });

        const datasets = await tx.auctionDataset.findMany({
          where: { leagueId },
          select: { season: true },
        });

        const occupied = new Set([
          ...rulebooks.map(row => row.season),
          ...datasets.map(row => row.season),
        ]);

        for (let year = 8000; year <= 9999; year++) {
          const candidate = String(year);
          if (!occupied.has(candidate)) return candidate;
        }

        throw new Error('Synthetic season range exhausted.');
      });

      const snapshots = await guarded(async tx => {
        const inventory = await tx.player.findMany({
          where: {
            customRetentionInventoryIdentity: { is: null },
            customFreshInventoryIdentity: { is: null },
          },
          take: 3,
          select: { id: true },
        });

        if (inventory.length !== 3) {
          throw new Error('Missing synthetic global player inventory.');
        }

        const rulebook = await tx.auctionRulebook.create({
          data: {
            leagueId,
            season,
            format: 'CUSTOM_RETENTION',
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
            eligibilityPolicy: { mode: 'CUSTOM_RETENTION' },
            retentionPolicy: {
              schemaVersion: 1,
              policyId: 'IPL_2025_MEGA_AGGREGATE_V1',
              status: 'DRAFT_UNPUBLISHED',
              sourceSeason: '2025',
              leagueCode: 'IPL',
              currency: 'INR',
              maximumTotal: 6,
              maximumCapped: 5,
              maximumIndianUncapped: 2,
              cappedSlabs: [
                '180000000.00',
                '140000000.00',
                '110000000.00',
                '180000000.00',
                '140000000.00',
              ],
              uncappedSlab: '40000000.00',
              deductionMethod: 'AGGREGATE_MAX',
            },
            sourceEvidence: { reference: 'synthetic-official-rulebook' },
          },
        });

        await tx.auctionRulebook.update({
          where: { id: rulebook.id },
          data: {
            verifiedAt: new Date(),
            contentDigest: officialRulebookDigest({
              ...rulebook,
              teamPurse: rulebook.teamPurse.toFixed(2),
            }),
          },
        });

        const dataset = await tx.auctionDataset.create({
          data: {
            leagueId,
            season,
            version: 1,
            sourceEvidence: { reference: 'synthetic-official-dataset' },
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

        await tx.auctionDatasetPlayer.createMany({
          data: inventory.map((player, index) => {
            const code = index === 0 ? 'A' : index === 1 ? 'C' : null;

            return {
              datasetId: dataset.id,
              playerId: player.id,
              playerName: `Synthetic ${player.id}`,
              nationality: 'India',
              role: 'BATTER' as const,
              classification: 'CAPPED' as const,
              isOverseas: false,
              isIndianUncapped: false,
              historicalTeamCode: code,
              officialRetainedTeamCode: code,
              isOfficialAuctionListed: code === null,
              isEligibleReleasedPlayer: code === null,
              basePrice: code ? '20000000.00' : '3000000.00',
              priceSource: code
                ? 'RETAINED_FALLBACK' as const
                : 'OFFICIAL' as const,
              officialSerial: code ? null : 1,
              officialSetNumber: code ? null : 1,
              officialSetCode: code ? null : 'BA1',
              officialSalary: code ? '15000000.00' : null,
              officialRetentionDeduction: code ? '20000000.00' : null,
              sourceEvidence: { reference: 'synthetic-player' },
            };
          }),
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

        const digest = officialDatasetDigest(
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

        const updated = await tx.auctionDataset.updateMany({
          where: {
            id: dataset.id,
            contentRevision: current.contentRevision,
            verifiedAt: null,
            contentDigest: null,
            customRetentionReady: false,
          },
          data: {
            verifiedAt: new Date(),
            contentDigest: digest,
            customRetentionReady: true,
          },
        });

        if (updated.count !== 1) {
          throw new Error('Synthetic dataset verification failed.');
        }

        return {
          datasetId: dataset.id,
          rulebookId: rulebook.id,
          retainedPlayerId: inventory[0]!.id,
        };
      });

      return {
        host,
        ...snapshots,
        input: {
          name: 'Synthetic existing retention',
          leagueId,
          season,
        },
      };
    }



    const leagueConfiguration = {
      selectedTeamCodes: ['A', 'B'],
      excludedPlayerIds: [],
      queueMode: 'ALL_PLAYERS',
    };

    async function configuredLeagueRetention() {
      const f = await existingLeagueRetentionFixture();

      const draft = await createLeagueRetention(
        client, f.host.auth, f.input,
      );

      const binding = await saveLeagueRetention(
        client, f.host.auth, draft.auctionId, {
          expectedRevision: 0,
          configuration: leagueConfiguration,
        },
      );

      return { f, draft, binding };
    }


    function leagueOwnerInput(
      x: Awaited<ReturnType<typeof configuredLeagueRetention>>,
      teamCode: string,
      recipientId: string,
    ) {
      return {
        teamCode,
        recipientId,
        draftRevision: x.binding.revision,
        draftDigest: x.binding.contentDigest,
      };
    }

    async function acceptedLeagueFixture(teamCode = 'A') {
      const x = await configuredLeagueRetention();
      const owner = await sessionFixture();
      const invite = await inviteLeagueOwner(
        client, x.f.host.auth, x.draft.auctionId,
        leagueOwnerInput(x, teamCode, owner.userId),
      );

      await acceptLeagueOwner(
        client, owner.auth, x.draft.auctionId, invite.id,
      );

      return { ...x, owner, invite, teamCode };
    }

    function leagueDecisionInput(
      x: Awaited<ReturnType<typeof configuredLeagueRetention>>,
      teamCode: string,
      selections: { playerId: string; salary: string }[] = [],
    ) {
      return {
        draftRevision: x.binding.revision,
        draftDigest: x.binding.contentDigest,
        teamCode,
        selections,
      };
    }

    it('persists authoritative accepted existing league ownership', async () => {
      const x = await acceptedLeagueFixture();

      const rows = await guarded(tx =>
        tx.auctionExistingLeagueRetentionInvite.findMany({
          where: {
            auctionId: x.draft.auctionId,
            teamCode: 'A',
          },
        }),
      );

      expect(rows).toHaveLength(1);
      expect(rows[0]!.recipientId).toBe(x.owner.userId);
      expect(rows[0]!.consumedAt).not.toBeNull();
      expect(rows[0]!.revokedAt).toBeNull();
    });

    it('rejects nonhost invitations and incorrect recipients', async () => {
      const x = await configuredLeagueRetention();
      const owner = await sessionFixture();
      const other = await sessionFixture();

      const input = leagueOwnerInput(x, 'A', owner.userId);

      await expect(inviteLeagueOwner(
        client, other.auth, x.draft.auctionId, input,
      )).rejects.toThrow();

      const invite = await inviteLeagueOwner(
        client, x.f.host.auth, x.draft.auctionId, input,
      );

      await expect(acceptLeagueOwner(
        client, other.auth, x.draft.auctionId, invite.id,
      )).rejects.toThrow();
    });

    it('revokes pending league invitations and allows replacement', async () => {
      const x = await configuredLeagueRetention();
      const owner = await sessionFixture();
      const input = leagueOwnerInput(x, 'A', owner.userId);

      const first = await inviteLeagueOwner(
        client, x.f.host.auth, x.draft.auctionId, input,
      );

      await expect(revokeLeagueOwner(
        client, owner.auth, x.draft.auctionId, first.id,
      )).rejects.toThrow();

      await revokeLeagueOwner(
        client, x.f.host.auth, x.draft.auctionId, first.id,
      );

      await expect(acceptLeagueOwner(
        client, owner.auth, x.draft.auctionId, first.id,
      )).rejects.toThrow();

      const next = await inviteLeagueOwner(
        client, x.f.host.auth, x.draft.auctionId, input,
      );

      expect(next.id).not.toBe(first.id);
    });

    it('invalidates stale pending league invitations', async () => {
      const x = await configuredLeagueRetention();
      const owner = await sessionFixture();

      const first = await inviteLeagueOwner(
        client, x.f.host.auth, x.draft.auctionId,
        leagueOwnerInput(x, 'A', owner.userId),
      );

      const binding = await saveLeagueRetention(
        client, x.f.host.auth, x.draft.auctionId, {
          expectedRevision: x.binding.revision,
          configuration: leagueConfiguration,
        },
      );

      await expect(acceptLeagueOwner(
        client, owner.auth, x.draft.auctionId, first.id,
      )).rejects.toThrow();

      const next = await inviteLeagueOwner(
        client, x.f.host.auth, x.draft.auctionId,
        leagueOwnerInput({ ...x, binding }, 'A', owner.userId),
      );

      await expect(acceptLeagueOwner(
        client, owner.auth, x.draft.auctionId, next.id,
      )).resolves.toMatchObject({ ownerUserId: owner.userId });
    });

    it('serializes concurrent existing league invitation acceptance', async () => {
      const x = await configuredLeagueRetention();
      const owner = await sessionFixture();

      const invite = await inviteLeagueOwner(
        client, x.f.host.auth, x.draft.auctionId,
        leagueOwnerInput(x, 'A', owner.userId),
      );

      const outcomes = await Promise.allSettled([
        acceptLeagueOwner(client, owner.auth, x.draft.auctionId, invite.id),
        acceptLeagueOwner(client, owner.auth, x.draft.auctionId, invite.id),
      ]);

      expect(
        outcomes.filter(item => item.status === 'fulfilled'),
      ).toHaveLength(1);
    });

    it('prevents removal and substitution of an owned league team', async () => {
      const x = await acceptedLeagueFixture();

      const other = await sessionFixture();

      await expect(inviteLeagueOwner(
        client, x.f.host.auth, x.draft.auctionId,
        leagueOwnerInput(x, 'A', other.userId),
      )).rejects.toThrow();

      await expect(saveLeagueRetention(
        client, x.f.host.auth, x.draft.auctionId, {
          expectedRevision: x.binding.revision,
          configuration: {
            ...leagueConfiguration,
            selectedTeamCodes: ['B', 'C'],
          },
        },
      )).rejects.toThrow();

      await expect(guarded(tx =>
        tx.auctionExistingLeagueRetentionInvite.update({
          where: { id: x.invite.id },
          data: { recipientId: other.userId },
        }),
      )).rejects.toThrow();
    });

    it('rejects unauthorized and ineligible league retention decisions', async () => {
      const x = await acceptedLeagueFixture('B');

      await expect(decideLeagueOwner(
        client, x.f.host.auth, x.draft.auctionId,
        leagueDecisionInput(x, 'B'),
      )).rejects.toThrow();

      await expect(decideLeagueOwner(
        client, x.owner.auth, x.draft.auctionId,
        leagueDecisionInput(x, 'B', [{
          playerId: x.f.retainedPlayerId,
          salary: '180000000.00',
        }]),
      )).rejects.toThrow();
    });

    it('persists immutable owner-finalized league retention decisions', async () => {
      const x = await acceptedLeagueFixture();

      const input = leagueDecisionInput(x, 'A', [{
        playerId: x.f.retainedPlayerId,
        salary: '180000000.00',
      }]);

      const decision = await decideLeagueOwner(
        client, x.owner.auth, x.draft.auctionId, input,
      );

      expect(decision.finalized).toBe(true);

      await expect(decideLeagueOwner(
        client, x.owner.auth, x.draft.auctionId, input,
      )).rejects.toThrow();

      await expect(guarded(tx =>
        tx.$executeRaw`
          UPDATE public."AuctionExistingLeagueRetentionDecision"
          SET selections = '[]'::jsonb
          WHERE "auctionId" = ${x.draft.auctionId}::uuid
        `,
      )).rejects.toThrow();
    });

    it('initializes a league auction only from authoritative stored decisions', async () => {
      const rtmOriginsBefore = await guarded(async tx =>
        tx.auction.findMany({
          where: {
            mode: 'EXISTING_LEAGUE',
            format: 'CUSTOM_RETENTION',
            configurationLockedAt: { not: null },
          },
          select: { id: true },
        }),
      );
      const rtmOriginIdsBefore = new Set(
        rtmOriginsBefore.map(row => row.id),
      );

      const x = await acceptedLeagueFixture();

      const secondOwner = await sessionFixture();

      const invite = await inviteLeagueOwner(
        client, x.f.host.auth, x.draft.auctionId,
        leagueOwnerInput(x, 'B', secondOwner.userId),
      );

      await acceptLeagueOwner(
        client, secondOwner.auth, x.draft.auctionId, invite.id,
      );

      await decideLeagueOwner(
        client, x.owner.auth, x.draft.auctionId,
        leagueDecisionInput(x, 'A', [{
          playerId: x.f.retainedPlayerId,
          salary: '180000000.00',
        }]),
      );

      await decideLeagueOwner(
        client, secondOwner.auth, x.draft.auctionId,
        leagueDecisionInput(x, 'B'),
      );

      const initialized = await initializeStoredLeague(
        client, x.f.host.auth, x.draft.auctionId,
      );

      expect(initialized.teamCount).toBe(2);
      expect(initialized.retainedPlayerCount).toBe(1);

      const teams = await guarded(tx => tx.auctionTeam.findMany({
        where: { auctionId: x.draft.auctionId },
      }));

      expect(teams.find(team => team.teamCode === 'A')?.ownerUserId)
        .toBe(x.owner.userId);

      expect(teams.find(team => team.teamCode === 'B')?.ownerUserId)
        .toBe(secondOwner.userId);

      expect(
        teams.find(team => team.teamCode === 'A')
          ?.remainingPurse.toFixed(2),
      ).toBe('1070000000.00');

      await guarded(async tx => {
        const finalized = await tx.auction.findMany({
          where: {
            mode: 'EXISTING_LEAGUE',
            format: 'CUSTOM_RETENTION',
            configurationLockedAt: { not: null },
          },
          select: { id: true },
        });

        const added = finalized.filter(
          row => !rtmOriginIdsBefore.has(row.id),
        );

        expect(added).toHaveLength(1);

        const origin = await loadExistingLeagueRtmOrigin(
          tx, added[0]!.id,
        );

        const actualPool = await tx.auctionPlayer.findMany({
          where: { auctionId: added[0]!.id },
          select: { playerId: true },
        });

        expect(origin.auctionId).toBe(added[0]!.id);

        expect(
          origin.poolPlayers.map(row => row.playerKey).sort(),
        ).toEqual(actualPool.map(row => row.playerId).sort());

        expect(origin.slots.teamCodes.length).toBeGreaterThanOrEqual(2);

        console.log('REAL_RTM_ORIGIN_PASS: EXISTING_LEAGUE');
      }, { isolationLevel: 'Serializable' });
});

    it('rejects initialization without complete finalized league decisions', async () => {
      const x = await acceptedLeagueFixture();

      await expect(initializeStoredLeague(
        client, x.f.host.auth, x.draft.auctionId,
      )).rejects.toThrow();

      expect(await guarded(tx => tx.auctionTeam.count({
        where: { auctionId: x.draft.auctionId },
      }))).toBe(0);
    });

    it('preserves accepted ownership but rejects old revision decisions', async () => {
      const x = await acceptedLeagueFixture();

      const oldInput = leagueDecisionInput(x, 'A');

      await decideLeagueOwner(
        client, x.owner.auth, x.draft.auctionId, oldInput,
      );

      const binding = await saveLeagueRetention(
        client, x.f.host.auth, x.draft.auctionId, {
          expectedRevision: x.binding.revision,
          configuration: leagueConfiguration,
        },
      );

      await expect(decideLeagueOwner(
        client, x.owner.auth, x.draft.auctionId, oldInput,
      )).rejects.toThrow();

      await expect(decideLeagueOwner(
        client, x.owner.auth, x.draft.auctionId,
        leagueDecisionInput({ ...x, binding }, 'A'),
      )).resolves.toMatchObject({
        finalized: true,
        draftRevision: binding.revision,
      });
    });

    it('rolls back existing league ownership acceptance atomically', async () => {
      const x = await configuredLeagueRetention();
      const owner = await sessionFixture();

      const invite = await inviteLeagueOwner(
        client, x.f.host.auth, x.draft.auctionId,
        leagueOwnerInput(x, 'A', owner.userId),
      );

      await expect(acceptLeagueOwner(
        rollbackClient(), owner.auth, x.draft.auctionId, invite.id,
      )).rejects.toThrow();

      const stored = await guarded(tx =>
        tx.auctionExistingLeagueRetentionInvite.findUnique({
          where: { id: invite.id },
        }),
      );

      expect(stored?.consumedAt).toBeNull();
    });

    it('rejects expired league invitations and permits replacement', async () => {
      const x = await configuredLeagueRetention();
      const owner = await sessionFixture();
      const oldId = randomUUID();

      await guarded(tx => tx.$executeRaw`
        INSERT INTO public."AuctionExistingLeagueRetentionInvite" (
          id, "auctionId", "teamCode", "recipientId", "createdById",
          "draftRevision", "draftDigest", "createdAt", "expiresAt"
        )
        VALUES (
          ${oldId}::uuid, ${x.draft.auctionId}::uuid,
          'A', ${owner.userId}::uuid, ${x.f.host.userId}::uuid,
          ${x.binding.revision}, ${x.binding.contentDigest},
          clock_timestamp() AT TIME ZONE 'UTC',
          (clock_timestamp() AT TIME ZONE 'UTC') + INTERVAL '1 second'
        )
      `);

      await new Promise(resolve => setTimeout(resolve, 1200));

      await expect(acceptLeagueOwner(
        client, owner.auth, x.draft.auctionId, oldId,
      )).rejects.toThrow();

      const replacement = await inviteLeagueOwner(
        client, x.f.host.auth, x.draft.auctionId,
        leagueOwnerInput(x, 'A', owner.userId),
      );

      expect(replacement.id).not.toBe(oldId);
    });


    it('returns host readiness and recipient-scoped league invitations', async () => {
      const x = await configuredLeagueRetention();

      const owner = await sessionFixture();
      const other = await sessionFixture();

      const invite = await inviteLeagueOwner(
        client, x.f.host.auth, x.draft.auctionId,
        leagueOwnerInput(x, 'A', owner.userId),
      );

      const ready = await readLeagueReadiness(
        client, x.f.host.auth, x.draft.auctionId,
      );

      expect(ready.readyToInitialize).toBe(false);

      expect(ready.teams.find(team => team.teamCode === 'A'))
        .toMatchObject({
          invitationId: invite.id,
          invitationStatus: 'PENDING',
          finalized: false,
        });

      const own = await listLeagueInvitations(
        client, owner.auth, x.draft.auctionId,
      );

      const unrelated = await listLeagueInvitations(
        client, other.auth, x.draft.auctionId,
      );

      expect(own.invitations).toHaveLength(1);
      expect(own.invitations[0]!.invitationId).toBe(invite.id);
      expect(unrelated.invitations).toEqual([]);
    });

    it('allows an accepted league owner to read only their previous squad', async () => {
      const x = await acceptedLeagueFixture();

      const result = await readLeagueTeamDecision(
        client, x.owner.auth, x.draft.auctionId, 'A',
      );

      expect(result.team.teamCode).toBe('A');

      expect(result.previousPlayers.map(player => player.playerId))
        .toContain(x.f.retainedPlayerId);

      expect(result.finalized).toBe(false);

      const other = await sessionFixture();

      await expect(readLeagueTeamDecision(
        client, other.auth, x.draft.auctionId, 'A',
      )).rejects.toThrow();

      await expect(readLeagueTeamDecision(
        client, x.owner.auth, x.draft.auctionId, 'B',
      )).rejects.toThrow();

      await expect(readLeagueReadiness(
        client, x.owner.auth, x.draft.auctionId,
      )).rejects.toThrow();
    });

    it('returns the verified stored league retention decision', async () => {
      const x = await acceptedLeagueFixture();

      const selections = [{
        playerId: x.f.retainedPlayerId,
        salary: '180000000.00',
      }];

      await decideLeagueOwner(
        client, x.owner.auth, x.draft.auctionId,
        leagueDecisionInput(x, 'A', selections),
      );

      const read = await readLeagueTeamDecision(
        client, x.owner.auth, x.draft.auctionId, 'A',
      );

      expect(read.finalized).toBe(true);
      expect(read.selections).toEqual(selections);

      const readiness = await readLeagueReadiness(
        client, x.f.host.auth, x.draft.auctionId,
      );

      expect(readiness.teams.find(team => team.teamCode === 'A'))
        .toMatchObject({
          ownerUserId: x.owner.userId,
          finalized: true,
        });

      expect(readiness.readyToInitialize).toBe(false);
    });

    it('returns accepted ownership but clears stale decision readiness', async () => {
      const x = await acceptedLeagueFixture();

      await decideLeagueOwner(
        client, x.owner.auth, x.draft.auctionId,
        leagueDecisionInput(x, 'A'),
      );

      const binding = await saveLeagueRetention(
        client, x.f.host.auth, x.draft.auctionId, {
          expectedRevision: x.binding.revision,
          configuration: leagueConfiguration,
        },
      );

      const ready = await readLeagueReadiness(
        client, x.f.host.auth, x.draft.auctionId,
      );

      expect(ready.draftRevision).toBe(binding.revision);

      expect(ready.teams.find(team => team.teamCode === 'A'))
        .toMatchObject({
          ownerUserId: x.owner.userId,
          invitationStatus: 'ACCEPTED',
          finalized: false,
        });

      expect(ready.readyToInitialize).toBe(false);
    });

    it('creates an authenticated existing league custom retention draft', async () => {
      const f = await existingLeagueRetentionFixture();

      const draft = await createLeagueRetention(
        client, f.host.auth, f.input,
      );

      expect(draft.rulebookId).toBe(f.rulebookId);
      expect(draft.datasetId).toBe(f.datasetId);

      const setup = await readLeagueRetention(
        client, f.host.auth, draft.auctionId,
      );

      expect(setup.revision).toBe(0);
      expect(setup.configuration).toBeNull();
    });

    it('persists canonical revision-bound league retention configuration', async () => {
      const x = await configuredLeagueRetention();

      expect(x.binding.revision).toBe(1);
      expect(x.binding.contentDigest).toMatch(/^[0-9a-f]{64}$/);

      const view = await readLeagueRetention(
        client, x.f.host.auth, x.draft.auctionId,
      );

      expect(view.contentDigest).toBe(x.binding.contentDigest);
      expect(view.configuration).toEqual(leagueConfiguration);
    });

    it('rejects stale league configuration revisions', async () => {
      const x = await configuredLeagueRetention();

      await expect(saveLeagueRetention(
        client, x.f.host.auth, x.draft.auctionId, {
          expectedRevision: 0,
          configuration: leagueConfiguration,
        },
      )).rejects.toThrow();

      const next = await saveLeagueRetention(
        client, x.f.host.auth, x.draft.auctionId, {
          expectedRevision: 1,
          configuration: leagueConfiguration,
        },
      );

      expect(next.revision).toBe(2);
      expect(next.contentDigest).not.toBe(x.binding.contentDigest);
    });

    it('rejects unauthorized existing league draft access', async () => {
      const x = await configuredLeagueRetention();
      const outsider = await sessionFixture();

      await expect(readLeagueRetention(
        client, outsider.auth, x.draft.auctionId,
      )).rejects.toThrow();

      await expect(saveLeagueRetention(
        client, outsider.auth, x.draft.auctionId, {
          expectedRevision: 1,
          configuration: leagueConfiguration,
        },
      )).rejects.toThrow();
    });

    it('allows only one concurrent league configuration revision', async () => {
      const x = await configuredLeagueRetention();

      const submission = {
        expectedRevision: 1,
        configuration: leagueConfiguration,
      };

      const results = await Promise.allSettled([
        saveLeagueRetention(
          client, x.f.host.auth, x.draft.auctionId, submission,
        ),
        saveLeagueRetention(
          client, x.f.host.auth, x.draft.auctionId, submission,
        ),
      ]);

      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);
    });

    it('rolls back league retention configuration and revision together', async () => {
      const x = await configuredLeagueRetention();

      await expect(saveLeagueRetention(
        rollbackClient(), x.f.host.auth, x.draft.auctionId, {
          expectedRevision: 1,
          configuration: leagueConfiguration,
        },
      )).rejects.toThrow();

      const view = await readLeagueRetention(
        client, x.f.host.auth, x.draft.auctionId,
      );

      expect(view.revision).toBe(1);
      expect(view.contentDigest).toBe(x.binding.contentDigest);
    });

    it('database rejects invalid state revision and decision insertion', async () => {
      const x = await configuredLeagueRetention();
      const id = x.draft.auctionId;

      await expect(guarded(tx => tx.$executeRaw`
        UPDATE public."AuctionExistingLeagueRetentionState"
        SET revision = revision + 5
        WHERE "auctionId" = ${id}::uuid
      `)).rejects.toThrow();

      await expect(guarded(tx => tx.$executeRaw`
        DELETE FROM public."AuctionExistingLeagueRetentionState"
        WHERE "auctionId" = ${id}::uuid
      `)).rejects.toThrow();

      await expect(guarded(tx => tx.$executeRaw`
        INSERT INTO public."AuctionExistingLeagueRetentionDecision"
        (
          "auctionId", "draftRevision", "draftDigest", "teamCode",
          "invitationId", selections, "contentDigest", "createdAt"
        )
        VALUES (
          ${id}::uuid, 1, ${x.binding.contentDigest}, 'A',
          ${randomUUID()}::uuid, '[]'::jsonb, ${'0'.repeat(64)},
          clock_timestamp() AT TIME ZONE 'UTC'
        )
      `)).rejects.toThrow();
    });

    it('rejects direct removal of a team with accepted ownership', async () => {
      const x = await configuredLeagueRetention();

      const owner = await sessionFixture();
      const invitationId = randomUUID();
      const id = x.draft.auctionId;

      // Synthetic database guard fixture only.
      await guarded(async tx => {
        await tx.$executeRaw`
          INSERT INTO public."AuctionExistingLeagueRetentionInvite"
          (
            id, "auctionId", "teamCode", "recipientId", "createdById",
            "draftRevision", "draftDigest", "createdAt", "expiresAt"
          )
          VALUES (
            ${invitationId}::uuid,
            ${id}::uuid,
            'A',
            ${owner.userId}::uuid,
            ${x.f.host.userId}::uuid,
            1,
            ${x.binding.contentDigest},
            clock_timestamp() AT TIME ZONE 'UTC',
            (clock_timestamp() AT TIME ZONE 'UTC') + interval '15 minutes'
          )
        `;

        await tx.$executeRaw`
          UPDATE public."AuctionExistingLeagueRetentionInvite"
          SET "consumedAt" = clock_timestamp() AT TIME ZONE 'UTC'
          WHERE id = ${invitationId}::uuid
        `;
      });

      await expect(saveLeagueRetention(
        client, x.f.host.auth, id, {
          expectedRevision: 1,
          configuration: {
            ...leagueConfiguration,
            selectedTeamCodes: ['B', 'C'],
          },
        },
      )).rejects.toThrow();

      await expect(guarded(tx => tx.$executeRaw`
        UPDATE public."AuctionExistingLeagueRetentionInvite"
        SET "revokedAt" = clock_timestamp() AT TIME ZONE 'UTC'
        WHERE id = ${invitationId}::uuid
      `)).rejects.toThrow();

      const current = await readLeagueRetention(
        client, x.f.host.auth, id,
      );

      expect(current.revision).toBe(1);
      expect(current.configuration?.selectedTeamCodes).toContain('A');
    });


    it('creates and persists a verified actual custom draft', async () => {
      const f = await fixture();

      expect(f.draft.revision).toBe(1);
      expect(f.draft.payload.teams).toHaveLength(2);
      expect(f.draft.payload.previousPlayers).toHaveLength(2);

      const row = await guarded(tx => tx.auction.findUnique({
        where: { id: f.draft.auctionId },
      }));

      expect(row).toMatchObject({
        mode: 'CUSTOM',
        format: 'CUSTOM_RETENTION',
        status: 'DRAFT',
        phase: 'IDLE',
        hostUserId: f.userId,
        datasetId: null,
        rulebookId: null,
        configurationLockedAt: null,
        queueFinalizedAt: null,
      });

      expect(
        await loadAuthorizedCustomRetentionDraft(
          client, f.auth, f.draft.auctionId,
        ),
      ).toEqual(f.draft);
    });

    it('atomically saves a second revision', async () => {
      const f = await fixture();

      const next = await saveAuthorizedCustomRetentionDraft(
        client, f.auth, f.draft.auctionId, 1, {
          ...config,
          teamPurse: '200000.00',
        },
      );

      expect(next.revision).toBe(2);
      expect(next.payload.teamPurse).toBe('200000.00');
      expect(next.contentDigest).not.toBe(f.draft.contentDigest);
    });

    it('rejects stale draft updates', async () => {
      const f = await fixture();

      await expect(saveAuthorizedCustomRetentionDraft(
        client, f.auth, f.draft.auctionId, 0, config,
      )).rejects.toThrow();

      const latest = await loadAuthorizedCustomRetentionDraft(
        client, f.auth, f.draft.auctionId,
      );

      expect(latest?.revision).toBe(1);
    });

    it('rejects another verified user reading or saving the draft', async () => {
      const f = await fixture();
      const other = await sessionFixture();

      await expect(loadAuthorizedCustomRetentionDraft(
        client, other.auth, f.draft.auctionId,
      )).rejects.toThrow();

      await expect(saveAuthorizedCustomRetentionDraft(
        client, other.auth, f.draft.auctionId, 1, config,
      )).rejects.toThrow();
    });

    it('rejects unverified user creation', async () => {
      const user = await sessionFixture(false);

      await expect(createDraft(user.auth)).rejects.toThrow();

      expect(await guarded(tx => tx.auction.count({
        where: { hostUserId: user.userId },
      }))).toBe(0);
    });

    it('rejects expired token evidence', async () => {
      const f = await fixture();

      const expired = {
        ...f.auth,
        identity: {
          ...f.auth.identity,
          expiresAt: Math.floor(Date.now() / 1000) - 1,
        },
      } as AuthenticatedSession;

      await expect(saveAuthorizedCustomRetentionDraft(
        client, expired, f.draft.auctionId, 1, config,
      )).rejects.toThrow();
    });

    it('rejects a revoked database session', async () => {
      const f = await fixture();

      await guarded(tx => tx.authSession.update({
        where: { id: f.sessionId },
        data: { revokedAt: new Date() },
      }));

      await expect(saveAuthorizedCustomRetentionDraft(
        client, f.auth, f.draft.auctionId, 1, config,
      )).rejects.toThrow();
    });

    it('rejects expired database sessions', async () => {
      const user = await sessionFixture(true, true);

      await expect(createDraft(user.auth)).rejects.toThrow();
    });

    it('allows exactly one concurrent update for a revision', async () => {
      const f = await fixture();

      const results = await Promise.allSettled([
        saveAuthorizedCustomRetentionDraft(
          client, f.auth, f.draft.auctionId, 1, config,
        ),
        saveAuthorizedCustomRetentionDraft(
          client, f.auth, f.draft.auctionId, 1, config,
        ),
      ]);

      expect(results.filter(r => r.status === 'fulfilled'))
        .toHaveLength(1);

      expect(results.filter(r => r.status === 'rejected'))
        .toHaveLength(1);

      const latest = await loadAuthorizedCustomRetentionDraft(
        client, f.auth, f.draft.auctionId,
      );

      expect(latest?.revision).toBe(2);
    });

    it('rolls back parent auction and draft creation together', async () => {
      const user = await sessionFixture();

      await expect(createDraft(
        user.auth, rollbackClient(),
      )).rejects.toThrow('Synthetic forced rollback');

      expect(await guarded(tx => tx.auction.count({
        where: { hostUserId: user.userId },
      }))).toBe(0);
    });

    it('rolls back an entire draft revision update', async () => {
      const f = await fixture();

      await expect(saveAuthorizedCustomRetentionDraft(
        rollbackClient(),
        f.auth,
        f.draft.auctionId,
        1,
        { ...config, teamPurse: '200000.00' },
      )).rejects.toThrow('Synthetic forced rollback');

      expect(await loadAuthorizedCustomRetentionDraft(
        client, f.auth, f.draft.auctionId,
      )).toEqual(f.draft);
    });

    it('rejects invalid previous-team assignments', async () => {
      const f = await fixture();

      await expect(saveAuthorizedCustomRetentionDraft(
        client, f.auth, f.draft.auctionId, 1, {
          ...config,
          previousPlayers: [
            {
              ...config.previousPlayers[0],
              previousTeam: 'Unknown team',
            },
          ],
        },
      )).rejects.toThrow();

      expect(await loadAuthorizedCustomRetentionDraft(
        client, f.auth, f.draft.auctionId,
      )).toEqual(f.draft);
    });

    it('fails closed on a corrupted stored digest', async () => {
      const f = await fixture();

      await guarded(tx => tx.$executeRaw`
        UPDATE public."AuctionCustomRetentionDraft"
        SET "revision" = "revision" + 1,
            "contentDigest" = ${'0'.repeat(64)},
            "updatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        WHERE "auctionId" = ${f.draft.auctionId}::uuid
      `);

      await expect(loadAuthorizedCustomRetentionDraft(
        client, f.auth, f.draft.auctionId,
      )).rejects.toThrow();
    });

    it('database rejects direct invalid revision changes', async () => {
      const f = await fixture();

      await expect(guarded(tx => tx.$executeRaw`
        UPDATE public."AuctionCustomRetentionDraft"
        SET "revision" = 1
        WHERE "auctionId" = ${f.draft.auctionId}::uuid
      `)).rejects.toThrow();
    });

    it('preserves activation and official-reference restrictions', async () => {
      const f = await fixture();

      await expect(guarded(tx => tx.auction.update({
        where: { id: f.draft.auctionId },
        data: { status: 'ACTIVE' },
      }))).rejects.toThrow();

      await expect(guarded(tx => tx.auction.create({
        data: {
          name: 'Invalid synthetic draft',
          mode: 'CUSTOM',
          format: 'CUSTOM_RETENTION',
          hostUserId: f.userId,
          leagueId: 'UNAPPROVED',
        },
      }))).rejects.toThrow();
    });

    it('rejects attaching a custom draft to a legacy auction', async () => {
      const user = await sessionFixture();

      const auction = await guarded(tx => tx.auction.create({
        data: {
          name: 'Synthetic legacy auction',
          mode: 'CUSTOM',
          hostUserId: user.userId,
        },
      }));

      await expect(guarded(tx => tx.$executeRaw`
        INSERT INTO public."AuctionCustomRetentionDraft" (
          "auctionId", "schemaVersion", "revision",
          "payload", "contentDigest", "updatedAt"
        )
        VALUES (
          ${auction.id}::uuid, 1, 1,
          '{}'::jsonb, ${'a'.repeat(64)},
          CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        )
      `)).rejects.toThrow();
    });
  },
);
