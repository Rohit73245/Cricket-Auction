import { isDeepStrictEqual } from 'node:util';

import {
  buildFreshSquadTeamPlan,
} from './fresh-squad-team-initialization.js';

import {
  buildFreshSquadInitializationPlan,
  type FreshSquadInitializationPlayerRow,
} from './fresh-squad-initialization-plan.js';

import type {
  FreshSquadTeamPlan,
  LockedInitializationInput,
} from './fresh-squad-initialization-transaction.js';

import type { Prisma } from '../../generated/prisma/client.js';

import type { PrismaService } from '../prisma.service.js';

import {
  loadBoundFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

import type {
  FreshSquadInitializationStore,
  FreshSquadInitializationTransaction,
} from './fresh-squad-initialization-transaction.js';

export interface AuthorizedInitializationConfiguration {
  readonly selectedTeamCodes: readonly string[];
  readonly excludedPlayerIds: readonly string[];
  readonly queueMode: 'ALL_PLAYERS' | 'SET_WISE';
}

export interface FreshSquadInitializationAuthority {
  /**
   * Production authority implementations must authenticate
   * and lock the actor before the parent auction lock.
   * Optional only for existing internal test authorities.
   */
  lockActorBeforeAuction?(
    tx: Prisma.TransactionClient,
    actorId: string,
  ): Promise<void>;

  assertAuthorizationFresh?(
    tx: Prisma.TransactionClient,
    auctionId: string,
  ): void;

  authorizeAndLoadConfiguration(
    tx: Prisma.TransactionClient,
    auctionId: string,
    actorId: string,
  ): Promise<AuthorizedInitializationConfiguration | null>;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Internal adapter only.
 *
 * The authority must enforce auction-specific ownership
 * and obtain configuration from trusted server records.
 *
 * No public endpoint, default authorization, connection
 * initialization or auction activation is provided here.
 */
export class PrismaFreshSquadInitializationStore
  implements FreshSquadInitializationStore {

  constructor(
    private readonly prisma: Pick<PrismaService, '$transaction'>,
    private readonly authority: FreshSquadInitializationAuthority,
  ) {}

  async transaction<T>(
    operation: (
      tx: FreshSquadInitializationTransaction,
    ) => Promise<T>,
  ): Promise<T> {

    const authority = this.authority;

    return this.prisma.$transaction(async tx => {

      await tx.$queryRaw`
        SELECT set_config('lock_timeout', '3s', true)
      `;

      let active = true;
      let lockAttempted = false;
      let lockedAuctionId: string | null = null;
      let teamWriteAttempted = false;
      let playerWriteAttempted = false;
      let teamsPersisted = false;
      let playersPersisted = false;
      let failed = false;

      let trustedTeams: FreshSquadTeamPlan | null = null;

      let trustedPlayers:
        readonly FreshSquadInitializationPlayerRow[] | null = null;

      function requireActive(): void {
        if (!active || failed) {
          throw new Error(
            'Initialization transaction unavailable.',
          );
        }
      }

      function requireLock(auctionId: string): void {
        requireActive();

        if (lockedAuctionId !== auctionId) {
          failed = true;
          throw new Error(
            'Required initialization lock is absent.',
          );
        }
      }

      const adapter: FreshSquadInitializationTransaction = {

        lockAuthorizeAndLoad: async (
          auctionId,
          actorId,
        ) => {

          requireActive();

          if (
            lockAttempted ||
            !UUID.test(auctionId) ||
            !UUID.test(actorId)
          ) {
            failed = true;
            throw new Error(
              'Invalid initialization lock request.',
            );
          }

          lockAttempted = true;

          try {
            if (this.authority.lockActorBeforeAuction) {
              await this.authority.lockActorBeforeAuction(
                tx,
                actorId,
              );
            }


            const rows = await tx.$queryRaw<
              Array<{ id: string }>
            >`
              SELECT "id"
              FROM public."Auction"
              WHERE "id" = ${auctionId}::uuid
              FOR UPDATE
            `;

            if (
              rows.length !== 1 ||
              rows[0]?.id !== auctionId
            ) {
              throw new Error(
                'Initialization auction unavailable.',
              );
            }

            const config =
              await this.authority.authorizeAndLoadConfiguration(
                tx,
                auctionId,
                actorId,
              );

            if (!config) {
              throw new Error(
                'Initialization authorization denied.',
              );
            }

            if (
              !Array.isArray(config.selectedTeamCodes) ||
              !Array.isArray(config.excludedPlayerIds) ||
              (
                config.queueMode !== 'ALL_PLAYERS' &&
                config.queueMode !== 'SET_WISE'
              )
            ) {
              throw new Error(
                'Invalid authorized configuration.',
              );
            }

            const selectedTeamCodes = Object.freeze([
              ...config.selectedTeamCodes,
            ]);

            const excludedPlayerIds = Object.freeze([
              ...config.excludedPlayerIds,
            ]);

            const queueMode = config.queueMode;

            const bound =
              await loadBoundFreshSquadSnapshots(
                tx,
                auctionId,
              );

            const persistedAuction =
              await tx.auction.findUniqueOrThrow({
                where: { id: auctionId },
                select: { selectedTeams: true },
              });

            const persistedSelection =
              persistedAuction.selectedTeams;

            if (
              !Array.isArray(persistedSelection) ||
              persistedSelection.length < 2 ||
              !persistedSelection.every(
                code => typeof code === 'string',
              ) ||
              new Set(persistedSelection).size !==
                persistedSelection.length ||
              !isDeepStrictEqual(
                [...persistedSelection].sort(),
                [...selectedTeamCodes].sort(),
              )
            ) {
              throw new Error(
                'Authorized teams do not match persisted auction selection.',
              );
            }

            const existingTeamCount =
              await tx.auctionTeam.count({
                where: { auctionId },
              });

            const existingPlayerCount =
              await tx.auctionPlayer.count({
                where: { auctionId },
              });

            const existingBidCount =
              await tx.bid.count({
                where: { auctionId },
              });

            const retainedCount =
              await tx.auctionRetainedPlayer.count({
                where: { auctionId },
              });

            const allocationCount =
              await tx.auctionPlayerAllocation.count({
                where: { auctionId },
              });

            if (
              existingTeamCount !== 0 ||
              existingPlayerCount !== 0 ||
              existingBidCount !== 0 ||
              retainedCount !== 0 ||
              allocationCount !== 0
            ) {
              throw new Error(
                'Initialization auction is not empty.',
              );
            }

            const input: LockedInitializationInput = Object.freeze({
              auctionId,
              status: 'IDLE' as const,
              format: 'FRESH_SQUAD' as const,
              mode: 'EXISTING_LEAGUE' as const,

              existingTeamCount,
              existingPlayerCount,
              existingBidCount,

              teamInput: Object.freeze({
                datasetId: bound.dataset.id,
                teamPurse: bound.rulebook.teamPurse,
                datasetTeams: bound.teams,
                selectedTeamCodes,
              }),

              playerInput: Object.freeze({
                datasetId: bound.dataset.id,
                datasetPlayers: bound.players,
                excludedPlayerIds,
                queueMode,
              }),
            });

            trustedTeams = buildFreshSquadTeamPlan(
              input.teamInput,
            );

            trustedPlayers = buildFreshSquadInitializationPlan(
              input.playerInput,
            ).players;

            lockedAuctionId = auctionId;

            return input;

          } catch (error) {
            failed = true;
            throw error;
          }
        },

        async persistTeams(auctionId, plan) {

          requireLock(auctionId);

          if (
            teamWriteAttempted ||
            playerWriteAttempted ||
            !trustedTeams ||
            !isDeepStrictEqual(plan, trustedTeams)
          ) {
            failed = true;
            throw new Error(
              'Invalid team persistence request.',
            );
          }

          teamWriteAttempted = true;

          try {

            authority.assertAuthorizationFresh?.(
              tx,
              auctionId,
            );

            const result =
              await tx.auctionTeam.createMany({
                data: trustedTeams.map(team => ({
                  auctionId,
                  teamCode: team.teamCode,
                  teamName: team.teamName,
                  totalPurse: team.totalPurse,
                  remainingPurse: team.remainingPurse,
                  retentionDeduction:
                    team.retentionDeduction,
                })),
              });

            if (result.count !== trustedTeams.length) {
              throw new Error(
                'Incomplete team persistence.',
              );
            }

            teamsPersisted = true;

            return result.count;

          } catch (error) {
            failed = true;
            throw error;
          }
        },

        async persistPlayers(auctionId, players) {

          requireLock(auctionId);

          if (
            !teamsPersisted ||
            playerWriteAttempted ||
            !trustedPlayers ||
            !isDeepStrictEqual(players, trustedPlayers)
          ) {
            failed = true;
            throw new Error(
              'Invalid player persistence request.',
            );
          }

          playerWriteAttempted = true;

          try {

            authority.assertAuthorizationFresh?.(
              tx,
              auctionId,
            );

            const result =
              await tx.auctionPlayer.createMany({
                data: trustedPlayers.map(player => ({
                  auctionId,
                  playerId: player.playerId,
                  queueOrder: player.queueOrder,
                  basePrice: player.basePrice,
                  officialSerial: player.officialSerial,
                  setNumber: player.setNumber,
                  setCode: player.setCode,
                  setAssignmentSource:
                    player.setAssignmentSource,
                  status: 'QUEUED',
                })),
              });

            if (result.count !== trustedPlayers.length) {
              throw new Error(
                'Incomplete player persistence.',
              );
            }

            playersPersisted = true;

            return result.count;

          } catch (error) {
            failed = true;
            throw error;
          }
        },
      };

      try {

        const result = await operation(adapter);

        if (
          failed ||
          !lockedAuctionId ||
          !teamsPersisted ||
          !playersPersisted
        ) {
          throw new Error(
            'Incomplete initialization transaction.',
          );
        }

        authority.assertAuthorizationFresh?.(
          tx,
          lockedAuctionId,
        );

        return result;

      } finally {
        active = false;
      }

    }, {
      isolationLevel: 'Serializable',
      maxWait: 5000,
      timeout: 15000,
    });
  }
}
