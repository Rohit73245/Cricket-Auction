import { activateAuthorizedCustomFreshSquadAuction } from './fully-customised-fresh-squad-activation.js';
import {
  placeAuthorizedFreshSquadBid,
  type AuthorizedFreshSquadBidInput,
} from './fresh-squad-authorized-bid.js';

import { activateAuthorizedFreshSquadAuction } from './fresh-squad-activation-prisma.js';

import {
  activateAuthorizedOfficialRetentionAuction,
  activateAuthorizedCustomRetentionAuction,
} from './retention-queue-finalization.service.js';
import { controlAuthorizedAuctionPause } from './shared-auction-pause-prisma.js';
import { declareAuthorizedFreshSquadComplete } from './shared-auction-squad-declaration-prisma.js';
import { readAuthorizedFreshSquadSnapshot } from './shared-auction-authorized-snapshot.js';
import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';
import {
  assertQueueProgressionAllowedForRtm,
  evaluateLiveSettlementOrOpenRtm,
  executeRtmDecisionWithPostCommitEvents,
  runAtomicRtmTransaction,
  type PostCommitEventCallback,
} from './custom-retention-rtm-runtime-adapter.js';

import {
  resolveFullyCustomisedLiveRules,
} from './fully-customised-live-rules.js';

import {
  processExpiredRtmDecisions,
} from './custom-retention-rtm-expiry.js';

import type {
  RtmStoreCommand,
} from './custom-retention-rtm-store.js';

import {
  advanceQueueAfterRtmSettlement,
} from './custom-retention-rtm-api.service.js';

import {
  closeOrRecoverAuthorizedFreshSquadAuction,
} from './shared-auction-closure-prisma.js';
import {
  processExpiredFreshSquadFinalReviews,
  type FinalReviewScanCursor,
} from './shared-auction-final-review-processor.js';
import { completeFreshSquadAtMaximum } from './shared-auction-auto-completion.js';
import { enterFreshSquadFinalReview } from './shared-auction-final-review-prisma.js';
import {
  assertLegacyAutomaticCompletionAllowed,
  isSharedAuctionSchedulerEligible,
} from './shared-auction-scheduler.policy.js';
import {
  FRESH_SQUAD_BIDDING_MS,
  FRESH_SQUAD_PREPARATION_MS,
  planFreshSquadQueueProgression,
} from './fresh-squad-live-timer.policy.js';
import {
  validateOfficialFreshSquadBidTransaction,
  validateOfficialFreshSquadSettlementTransaction,
  validateOfficialFreshSquadUnsoldTransaction,
} from './shared-auction-transactional-bid.js';
import {
  auctionBidAmountToMinorUnits,
  calculateExactNextBid,
} from './shared-auction-rules.js';
import { orderAuctionQueue, finalizeAuctionQueue } from './auction-queue.js';
import { HISTORICAL_TEAMS } from '../data/historical-teams.js';


import {
  Injectable,
  Inject,
  Optional,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Logger,
} from '@nestjs/common';

import { CustomRetentionRtmSchedulerService } from './custom-retention-rtm-scheduler.service.js';

import { PrismaService } from '../prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';

import { CreateAuctionDto } from './dto/create-auction.dto.js';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AuctionsGateway } from './auctions.gateway.js';

@Injectable()

export class AuctionsService {
  private readonly logger = new Logger(AuctionsService.name);

  // Internal final-review scan state. Restarting the service
  // simply begins another scan of persisted deadlines.
  private finalReviewScanCursor:
    FinalReviewScanCursor | undefined;

  private finalReviewScanRunning = false;


  private assertLegacyAuction(
    auction: { format: string | null },
  ): void {
    if (auction.format !== null) {
      throw new BadRequestException(
        'Formatted auctions require their dedicated auction workflow.',
      );
    }
  }

  private isAuctionConcurrencyConflict(error: unknown): boolean {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
      return false;
    }

    if (error.code === 'P2034') {
      return true;
    }

    if (error.code !== 'P2010') {
      return false;
    }

    const directCode = error.meta?.code;

    const nestedCode = (
      error.meta?.driverAdapterError as {
        cause?: { originalCode?: string };
      } | undefined
    )?.cause?.originalCode;

    return (
      directCode === '55P03' ||
      directCode === '40001' ||
      directCode === '40P01' ||
      nestedCode === '55P03' ||
      nestedCode === '40001' ||
      nestedCode === '40P01'
    );
  }

  private rethrowAuctionConcurrencyConflict(
    error: unknown,
    message: string,
  ): never {
    if (this.isAuctionConcurrencyConflict(error)) {
      throw new ConflictException(message);
    }

    throw error;
  }

  constructor(
    private readonly prisma: PrismaService,
    private readonly auctionsGateway: AuctionsGateway,
    @Optional()
    @Inject(CustomRetentionRtmSchedulerService)
    private readonly rtmScheduler?: CustomRetentionRtmSchedulerService,
  ) {}


  /**
   * Internal authenticated Fresh Squad bidding boundary.
   */
  async placeAuthorizedFreshSquadBid(
    authenticated: AuthenticatedSession,
    input: AuthorizedFreshSquadBidInput,
  ) {
    try {
      return await placeAuthorizedFreshSquadBid(
        this.prisma,
        authenticated,
        input,
      );
    } catch (error) {
      this.rethrowAuctionConcurrencyConflict(
        error,
        'Bid conflicted with another transaction. Retry the request.',
      );
    }
  }

  /**
   * Internal authorized Fresh Squad service boundary.
   * Public routing remains disabled pending live verification.
   */
  async activateAuthorizedFormattedAuction(
    authenticated: AuthenticatedSession,
    auctionId: string,
    mode: 'EXISTING_LEAGUE' | 'CUSTOM',
    format: 'FRESH_SQUAD' | 'OFFICIAL_RETENTION' | 'CUSTOM_RETENTION',
  ) {
    if (mode !== 'EXISTING_LEAGUE' && mode !== 'CUSTOM') {
      throw new BadRequestException(
        'Unsupported formatted auction activation workflow.',
      );
    }

    if (format === 'FRESH_SQUAD' && mode === 'EXISTING_LEAGUE') {
      return this.activateAuthorizedFreshSquadAuction(
        authenticated, auctionId,
      );
    }

    try {
      if (format === 'FRESH_SQUAD' && mode === 'CUSTOM') {
        return await activateAuthorizedCustomFreshSquadAuction(
          this.prisma,
          authenticated,
          auctionId,
        );
      }

      if (
        format === 'OFFICIAL_RETENTION' &&
        mode === 'EXISTING_LEAGUE'
      ) {
        return await activateAuthorizedOfficialRetentionAuction(
          this.prisma, authenticated, auctionId,
        );
      }

      if (format === 'CUSTOM_RETENTION') {
        return await activateAuthorizedCustomRetentionAuction(
          this.prisma, authenticated, auctionId, mode,
        );
      }

      throw new BadRequestException(
        'Unsupported formatted auction activation workflow.',
      );
    } catch (error) {
      this.rethrowAuctionConcurrencyConflict(
        error,
        'Auction activation conflicted with another transaction. Retry the request.',
      );
    }
  }

  /**
   * Existing League Fresh Squad internal activation boundary.
   */
  async activateAuthorizedFreshSquadAuction(
    authenticated: AuthenticatedSession,
    auctionId: string,
  ) {
    try {
      return await activateAuthorizedFreshSquadAuction(
        this.prisma,
        authenticated,
        auctionId,
      );
    } catch (error) {
      this.rethrowAuctionConcurrencyConflict(
        error,
        'Auction activation conflicted with another transaction. Retry the request.',
      );
    }
  }


  /**
   * Internal authorized Fresh Squad service boundary.
   * Public routing remains disabled pending live verification.
   */
  async controlAuthorizedFreshSquadPause(
    authenticated: AuthenticatedSession,
    auctionId: string,
    action: 'PAUSE' | 'RESUME',
  ) {
    try {
      return await controlAuthorizedAuctionPause(
        this.prisma,
        authenticated,
        auctionId,
        action,
      );
    } catch (error) {
      this.rethrowAuctionConcurrencyConflict(
        error,
        'Emergency pause control conflicted with another transaction. Retry the request.',
      );
    }
  }


  /**
   * Internal authorized Fresh Squad service boundary.
   * Public routing remains disabled pending live verification.
   */
  async declareAuthorizedFreshSquadComplete(
    authenticated: AuthenticatedSession,
    auctionId: string,
    teamId: string,
  ) {
    try {
      return await declareAuthorizedFreshSquadComplete(
        this.prisma,
        authenticated,
        auctionId,
        teamId,
      );
    } catch (error) {
      this.rethrowAuctionConcurrencyConflict(
        error,
        'Squad declaration conflicted with another transaction. Retry the request.',
      );
    }
  }


  /**
   * Internal authorized Fresh Squad service boundary.
   * Public routing remains disabled pending live verification.
   */
  async readAuthorizedFreshSquadSnapshot(
    authenticated: AuthenticatedSession,
    auctionId: string,
  ) {
    try {
      return await readAuthorizedFreshSquadSnapshot(
        this.prisma,
        authenticated,
        auctionId,
      );
    } catch (error) {
      this.rethrowAuctionConcurrencyConflict(
        error,
        'Auction snapshot recovery conflicted with another transaction. Retry the request.',
      );
    }
  }

  /**
   * Internal host-authorized Fresh Squad closure.
   * Authorization and parent locking remain inside the
   * existing recovery-aware transaction adapter.
   *
   * Not exposed by HTTP or WebSocket routing.
   */
  async closeAuthorizedFreshSquadAuction(
    authenticated: AuthenticatedSession,
    auctionId: string,
  ) {
    try {
      return await closeOrRecoverAuthorizedFreshSquadAuction(
        this.prisma,
        authenticated,
        auctionId,
      );
    } catch (error) {
      this.rethrowAuctionConcurrencyConflict(
        error,
        'Auction closure conflicted with another transaction. Retry the request.',
      );
    }
  }

  /**
   * Internal bounded final-review processor.
   *
   * Overlapping calls in this service instance are prevented.
   * Database transaction locking remains authoritative
   * across processes and separate service instances.
   *
   * Intentionally not registered with the active scheduler.
   */
  async processExpiredFreshSquadFinalReviewBatch() {
    if (this.finalReviewScanRunning) {
      return Object.freeze({
        kind: 'BUSY' as const,
      });
    }

    this.finalReviewScanRunning = true;

    try {
      const batch =
        await processExpiredFreshSquadFinalReviews(
          this.prisma,
          this.finalReviewScanCursor,
        );

      this.finalReviewScanCursor =
        batch.nextCursor ?? undefined;

      return Object.freeze({
        kind: 'PROCESSED' as const,
        ...batch,
      });
    } finally {
      this.finalReviewScanRunning = false;
    }
  }

  /**
   * Shared-engine RTM settlement gate for Custom Retention auctions.
   * Blocks duplicate settlement while an RTM decision is outstanding,
   * fails closed on corrupted provenance, opens persisted RTM when
   * eligible, and defers realtime publication strictly until commit.
   */
  async evaluateCustomRetentionSettlementOrOpenRtm(
    tx: Prisma.TransactionClient,
    auctionId: string,
    auctionPlayerId: string,
    enqueueEvent: (emit: PostCommitEventCallback) => void,
  ) {
    return evaluateLiveSettlementOrOpenRtm(
      tx,
      { auctionId, auctionPlayerId },
      {
        loadCustomRules: resolveFullyCustomisedLiveRules,
        enqueueEvent,
        publishEvent: event =>
          this.auctionsGateway.emitRtmEvent(event.auctionId, event),
      },
    );
  }

  /**
   * Blocks queue progression whenever an unresolved or unsettled RTM
   * decision exists for the auction.
   */
  async assertCustomRetentionQueueCanProgress(
    tx: Prisma.TransactionClient,
    auctionId: string,
  ): Promise<void> {
    return assertQueueProgressionAllowedForRtm(tx, auctionId);
  }

  /**
   * Shared-engine authenticated RTM decision execution with canonical
   * locking and post-commit realtime event publication.
   */
  async executeAuthorizedCustomRetentionRtmDecision(
    authenticated: AuthenticatedSession,
    auctionId: string,
    auctionPlayerId: string,
    command: RtmStoreCommand,
  ) {
    try {
      return await runAtomicRtmTransaction(
        this.prisma,
        async (tx, enqueueEvent) =>
          executeRtmDecisionWithPostCommitEvents(
            tx,
            authenticated,
            auctionId,
            auctionPlayerId,
            command,
            {
              loadCustomRules: resolveFullyCustomisedLiveRules,
              afterSettlement: advanceQueueAfterRtmSettlement,
              enqueueEvent,
              publishEvent: event =>
                this.auctionsGateway.emitRtmEvent(event.auctionId, event),
            },
          ),
      );
    } catch (error) {
      this.rethrowAuctionConcurrencyConflict(
        error,
        'RTM decision conflicted with another transaction. Retry the request.',
      );
    }
  }

  /**
   * Shared-engine bounded expiry processor for Custom Retention RTM windows.
   * Events are emitted only after each decision transaction commits.
   */
  async processExpiredCustomRetentionRtmBatch(batchLimit = 10) {
    const outcomes = await processExpiredRtmDecisions(this.prisma, {
      batchLimit,
      loadCustomRules: resolveFullyCustomisedLiveRules,
      afterSettlement: advanceQueueAfterRtmSettlement,
    });

    for (const outcome of outcomes) {
      if (outcome.kind === 'ADVANCED_TO_MATCH') {
        this.auctionsGateway.emitRtmEvent(outcome.decision.auctionId, {
          kind: 'RTM_ADVANCED_TO_MATCH',
          auctionId: outcome.decision.auctionId,
          auctionPlayerId: outcome.decision.auctionPlayerId,
          decision: outcome.decision,
        });
      } else if (outcome.kind === 'SETTLED_EXPIRED') {
        this.auctionsGateway.emitRtmEvent(outcome.decision.auctionId, {
          kind: 'RTM_SETTLED_EXPIRED',
          auctionId: outcome.decision.auctionId,
          auctionPlayerId: outcome.decision.auctionPlayerId,
          decision: outcome.decision,
          settlement: outcome.settlement,
        });
      }
    }

    return outcomes;
  }

  // Create a new auction draft.

  // Automatically attach verified rules for Existing League auctions.

  private runMutationTransaction<T>(
    client: Prisma.TransactionClient | undefined,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
    options?: { isolationLevel: 'Serializable' },
  ): Promise<T> {
    return client
      ? work(client)
      : this.prisma.$transaction(work, options);
  }

  private publishMutationEvent(
    afterCommit: Array<() => void> | undefined,
    emit: () => void,
  ): void {
    if (afterCommit) afterCommit.push(emit);
    else emit();
  }

  async create(
    dto: CreateAuctionDto,
    client: Prisma.TransactionClient = this.prisma,
    hostUserId?: string,
  ) {

    if (dto.mode === 'CUSTOM') {

      return client.auction.create({

        data: {

          name: dto.name.trim(),

          mode: dto.mode,

          visibility: dto.visibility,
          ...(hostUserId !== undefined ? { hostUserId } : {}),

        },

      });

    }

    const rules = await client.leagueRules.findUnique({

      where: {

        leagueId: dto.leagueId!,

      },

    });

    return client.auction.create({

      data: {

        name: dto.name.trim(),

        mode: dto.mode,

        visibility: dto.visibility,
          ...(hostUserId !== undefined ? { hostUserId } : {}),

        leagueId: dto.leagueId,

        season: dto.season,

        ...(rules?.verified

          ? {
              leagueRulesId: rules.id,
              bidIncrements: rules.bidIncrements ?? Prisma.DbNull,
            }

          : {}),

      },

      include: {

        leagueRules: true,

      },

    });

  }

  // Get all auctions.

  findAll() {

    return this.prisma.auction.findMany({
      where: { format: null },

      orderBy: {

        createdAt: 'desc',

      },

    });

  }

  async findAuthorizedAuctions(
    client: Prisma.TransactionClient,
    actorId: string | null,
  ) {
    return client.auction.findMany({
      where: {
        format: null,
        OR: [
          { visibility: 'PUBLIC' },
          ...(actorId === null ? [] : [
            {
              visibility: 'PRIVATE' as const,
              OR: [
                { hostUserId: actorId },
                {
                  memberships: {
                    some: {
                      userId: actorId,
                      role: { in: ['CO_HOST' as const, 'SPECTATOR' as const] },
                    },
                  },
                },
                {
                  auctionTeams: {
                    some: { ownerUserId: actorId },
                  },
                },
              ],
            },
          ]),
        ],
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  // Get one auction with its attached league rules.

  async findOne(
    id: string,
    client: Prisma.TransactionClient = this.prisma,
  ) {

    const auction = await client.auction.findUnique({

      where: { id },

      include: {

        leagueRules: true,

      },

    });

    if (!auction || auction.format !== null) {

      throw new NotFoundException('Auction not found');

    }

    return auction;

  }

  // Save participating teams without allowing league or season changes.

  async updateLeagueSelection(

    id: string,

    data: {

      leagueId: string;

      season: string;

      selectedTeams: string[];

    },
    client?: Prisma.TransactionClient,
    afterCommit?: Array<() => void>,
  ) {

    const auction = await (client ? this.findOne(id, client) : this.findOne(id));
    this.assertLegacyAuction(auction);

    if (auction.status !== 'DRAFT') {

      throw new BadRequestException(

        'Teams can only be selected before the auction starts.',

      );

    }

    if (auction.mode !== 'EXISTING_LEAGUE') {

      throw new BadRequestException(

        'League selection is only available for Existing League auctions.',

      );

    }

    if (!auction.leagueId || !auction.season) {

      throw new BadRequestException(

        'League and season must be selected when creating the auction.',

      );

    }

    if (

      data.leagueId !== auction.leagueId ||

      data.season !== auction.season

    ) {

      throw new BadRequestException(

        'League and season cannot be changed after auction creation.',

      );

    }

    if (

      !Array.isArray(data.selectedTeams) ||

      data.selectedTeams.length < 2

    ) {

      throw new BadRequestException(

        'Please select at least two participating teams.',

      );

    }

    if (

      new Set(data.selectedTeams).size !== data.selectedTeams.length

    ) {

      throw new BadRequestException(

        'Duplicate teams are not allowed.',

      );

    }

    const officialTeams =
      HISTORICAL_TEAMS[data.leagueId]?.[data.season];

    if (!officialTeams?.length) {
      throw new BadRequestException(
        'Team data is unavailable for this league and season.',
      );
    }

    const validCodes = new Set(officialTeams.map(team => team.short));

    if (data.selectedTeams.some(code => !validCodes.has(code))) {
      throw new BadRequestException(
        'Invalid team selected for this league and season.',
      );
    }

    const initializedTeams = await (client ?? this.prisma).auctionTeam.findMany({
      where: { auctionId: id },
    });

    if (initializedTeams.length > 0) {
      const existing = initializedTeams.map(t => t.teamCode).sort();
      const requested = [...data.selectedTeams].sort();

      if (JSON.stringify(existing) !== JSON.stringify(requested)) {
        throw new BadRequestException(
          'Participating teams cannot be changed after initialization.',
        );
      }
    }

    return (client ?? this.prisma).auction.update({

      where: { id },

      data: {

        selectedTeams: data.selectedTeams,

      },

      include: {

        leagueRules: true,

      },

    });

  }

  // Attach verified official rules to an Existing League auction.

  async attachLeagueRules(id: string, client?: Prisma.TransactionClient, afterCommit?: Array<() => void>) {

    const auction = await (client ? this.findOne(id, client) : this.findOne(id));
    this.assertLegacyAuction(auction);

    if (auction.status !== 'DRAFT') {

      throw new BadRequestException(

        'Rules can only be attached before the auction starts.',

      );

    }

    if (auction.mode !== 'EXISTING_LEAGUE') {

      throw new BadRequestException(

        'League rules are only available for Existing League auctions.',

      );

    }

    if (!auction.leagueId || !auction.season) {

      throw new BadRequestException(

        'Please complete league selection first.',

      );

    }

    const rules = await (client ?? this.prisma).leagueRules.findUnique({

      where: {

        leagueId: auction.leagueId,

      },

    });

    if (!rules || !rules.verified) {

      throw new NotFoundException(

        'Verified rules are not available for this league yet.',

      );

    }

    return (client ?? this.prisma).auction.update({

      where: { id },

      data: {

        leagueRulesId: rules.id,
        bidIncrements: rules.bidIncrements ?? Prisma.DbNull,

      },

      include: {

        leagueRules: true,

      },

    });

  }

  // Start an auction and initialize its teams safely.

  async startAuction(id: string, client?: Prisma.TransactionClient, afterCommit?: Array<() => void>) {
    if (client && !afterCommit) throw new Error('Post-commit event queue required.');


    const auction = await (client ? this.findOne(id, client) : this.findOne(id));
    this.assertLegacyAuction(auction);

    if (auction.status !== 'DRAFT') {

      throw new BadRequestException(

        'Only draft auctions can be started.',

      );

    }

    if (auction.mode === 'EXISTING_LEAGUE') {

      if (!auction.bidIncrements) {
        throw new BadRequestException(
          'Bidding configuration must be attached before starting the auction.',
        );
      }


      if (!auction.leagueId || !auction.season) {

        throw new BadRequestException(

          'League and season selection is incomplete.',

        );

      }

      if (

        !auction.leagueRules ||

        !auction.leagueRules.verified ||

        auction.leagueRules.leagueId !== auction.leagueId

      ) {

        throw new BadRequestException(

          'Verified official league rules must be attached before starting the auction.',

        );

      }

    }

    if (

      !Array.isArray(auction.selectedTeams) ||

      auction.selectedTeams.length < 2

    ) {

      throw new BadRequestException(

        'At least two participating teams must be selected before starting.',

      );

    }

    const startedAuction = await this.runMutationTransaction(client, async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

      await tx.$queryRaw`
        SELECT "id"
        FROM "Auction"
        WHERE "id" = ${id}
        FOR UPDATE
      `;


      // Recheck auction status inside the transaction.

      const currentAuction = await tx.auction.findUnique({

        where: { id },

      });

      if (!currentAuction) {

        throw new NotFoundException('Auction not found.');

      }

      this.assertLegacyAuction(currentAuction);

      if (currentAuction.status !== 'DRAFT') {

        throw new BadRequestException(

          'Only draft auctions can be started.',

        );

      }

      if (
        currentAuction.mode === 'EXISTING_LEAGUE' &&
        !currentAuction.bidIncrements
      ) {
        throw new BadRequestException(
          'Bidding configuration must be attached before starting the auction.',
        );
      }

      // Initialize teams for Existing League auctions.

      if (currentAuction.mode === 'EXISTING_LEAGUE') {

        const selectedTeams =

          currentAuction.selectedTeams as string[];

        const existingTeams = await tx.auctionTeam.findMany({

          where: { auctionId: id },

        });

        if (existingTeams.length === 0) {

          const rules = await tx.leagueRules.findUnique({

            where: { id: currentAuction.leagueRulesId! },

          });

          if (
            !rules ||
            !rules.verified ||
            rules.leagueId !== currentAuction.leagueId
          ) {

            throw new BadRequestException(

              'Verified league rules are required to initialize teams.',

            );

          }

          await tx.auctionTeam.createMany({

            data: selectedTeams.map((teamCode) => ({

              auctionId: id,

              teamCode,

              teamName: teamCode,

              totalPurse: rules.teamPurse,

              remainingPurse: rules.teamPurse,

            })),

          });

        } else {

          const existingCodes = existingTeams

            .map((team) => team.teamCode)

            .sort();

          const selectedCodes = [...selectedTeams].sort();

          if (

            existingTeams.length !== selectedTeams.length ||

            existingCodes.some(

              (code, index) => code !== selectedCodes[index],

            )

          ) {

            throw new BadRequestException(

              'Team initialization is incomplete or does not match the selected teams.',

            );

          }

        }

      }

      const playerCount = await tx.auctionPlayer.count({
        where: { auctionId: id, status: 'QUEUED' },
      });

      if (playerCount === 0) {
        throw new BadRequestException(
          'Add at least one player before starting the auction.',
        );
      }

      let firstSetNumber: number | null = null;

      // Finalize set-based queues once, under the auction lock.
      if (currentAuction.mode === 'EXISTING_LEAGUE') {
        const queue = await tx.auctionPlayer.findMany({
          where: { auctionId: id },
          orderBy: { queueOrder: 'asc' },
          include: { player: { select: { name: true } } },
        });

        const hasSetMetadata = queue.some(
          p => p.setNumber != null,
        );

        if (hasSetMetadata) {
          if (queue.some(p => p.setNumber == null)) {
            throw new BadRequestException(
              'Some selected players are missing auction set metadata. Save the player pool again after correcting the set assignments.',
            );
          }

          if (queue.some(p =>
            p.setNumber != null &&
            (!Number.isInteger(p.setNumber) || p.setNumber <= 0)
          )) {
            throw new BadRequestException(
              'Auction set numbers must be positive integers. Correct the set assignments and save the player pool again.',
            );
          }

          if (queue.some(p => p.status !== 'QUEUED')) {
            throw new BadRequestException(
              'Processed player records cannot be reordered.',
            );
          }

          if (await tx.bid.count({ where: { auctionId: id } })) {
            throw new BadRequestException(
              'Queue cannot be finalized after bidding.',
            );
          }

          if (queue.some(p =>
            p.setNumber != null &&
            p.setAssignmentSource !== 'MOCK_RETAINED' &&
            (p.officialSerial == null || p.officialSerial <= 0)
          )) {
            throw new BadRequestException(
              'Official serial snapshots are missing. Save the player pool again before starting.',
            );
          }

          const finalized = finalizeAuctionQueue(queue);

          firstSetNumber = finalized[0]?.setNumber ?? null;

          const changed = finalized.some(
            (p, index) => p.queueOrder !== index + 1,
          );

          if (changed) {
            const offset = Math.max(
              queue.length,
              ...queue.map(p => p.queueOrder),
            );

            await tx.auctionPlayer.updateMany({
              where: { auctionId: id },
              data: { queueOrder: { increment: offset } },
            });

            const ids = finalized.map(p => p.id);
            const positions = finalized.map((_, index) => index + 1);

            const updated = await tx.$executeRaw`
              UPDATE "AuctionPlayer" AS p
              SET "queueOrder" = q.position,
                  "updatedAt" = CURRENT_TIMESTAMP
              FROM unnest(
                ${ids}::uuid[],
                ${positions}::integer[]
              ) AS q(id, position)
              WHERE p."id" = q.id
                AND p."auctionId" = ${id}::uuid
            `;

            if (updated !== finalized.length) {
              throw new Error('Auction queue finalization was incomplete.');
            }
          }
        }
      }

      // Start preparation only after the queue is finalized.
      const preparationEndsAt =
        firstSetNumber !== null
          ? new Date(Date.now() + FRESH_SQUAD_PREPARATION_MS)
          : null;

      // Activate only after team initialization succeeds.

      return tx.auction.update({

        where: {

          id,

          status: 'DRAFT',

        },

        data: {
          status: 'ACTIVE',
          ...(firstSetNumber !== null
            ? {
                phase: 'SET_PREPARATION' as const,
                currentSetNumber: firstSetNumber,
                preparationEndsAt,
              }
            : {}),
        },

        include: {

          leagueRules: true,

          auctionTeams: true,

        },

      });

    }).catch(error => {
      this.rethrowAuctionConcurrencyConflict(
        error,
        'The auction is busy. Please try starting it again.',
      );
    });

    this.publishMutationEvent(afterCommit, () => { this.auctionsGateway.emitAuctionStatus(id, {
      status: startedAuction.status,
      phase: startedAuction.phase,
      auction: startedAuction,
    }); });
    return startedAuction;

  }

  // Initialize participating teams and their purses manually if needed.

  async initializeTeams(id: string, client?: Prisma.TransactionClient, afterCommit?: Array<() => void>) {

    const auction = await (client ? this.findOne(id, client) : this.findOne(id));
    this.assertLegacyAuction(auction);

    if (auction.status !== 'DRAFT') {

      throw new BadRequestException(

        'Teams can only be initialized before the auction starts.',

      );

    }

    if (auction.mode !== 'EXISTING_LEAGUE') {

      throw new BadRequestException(

        'This initialization method is only for Existing League auctions.',

      );

    }

    if (

      !auction.leagueRules ||

      !auction.leagueRules.verified ||

      auction.leagueRules.leagueId !== auction.leagueId

    ) {

      throw new BadRequestException(

        'Verified league rules must be attached.',

      );

    }

    if (

      !Array.isArray(auction.selectedTeams) ||

      auction.selectedTeams.length < 2

    ) {

      throw new BadRequestException(

        'At least two teams must be selected.',

      );

    }

    const existingTeams = await (client ?? this.prisma).auctionTeam.findMany({

      where: { auctionId: id },

    });

    if (existingTeams.length > 0) {

      throw new BadRequestException(

        'Auction teams have already been initialized.',

      );

    }

    const purse = auction.leagueRules.teamPurse;

    await (client ?? this.prisma).auctionTeam.createMany({

      data: (auction.selectedTeams as string[]).map((teamCode) => ({

        auctionId: id,

        teamCode,

        teamName: teamCode,

        totalPurse: purse,

        remainingPurse: purse,

      })),

    });

    return (client ?? this.prisma).auctionTeam.findMany({

      where: { auctionId: id },

      orderBy: { teamCode: 'asc' },

    });

  }

  // Add an existing player to an auction queue.

  async getEligiblePlayers(
    id: string,
    client: Prisma.TransactionClient = this.prisma,
  ) {
    const auction = await client.auction.findUnique({
      where: { id },
    });

    if (!auction || auction.format !== null) {
      throw new NotFoundException('Auction not found');
    }

    if (auction.mode !== 'EXISTING_LEAGUE' ||
        !auction.leagueId || !auction.season) {
      throw new BadRequestException(
        'Official player pool requires an existing league and season.',
      );
    }

    return client.leagueAuctionPlayer.findMany({
      where: {
        leagueId: auction.leagueId,
        season: auction.season,
        verified: true,
      },
      include: { player: true },
      orderBy: { player: { name: 'asc' } },
    });
  }

  async savePlayerPool(id: string, playerIds: string[], client?: Prisma.TransactionClient, afterCommit?: Array<() => void>) {
    if (
      !Array.isArray(playerIds) ||
      playerIds.length === 0 ||
      playerIds.some(p => typeof p !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p))
    ) {
      throw new BadRequestException('Select at least one valid player.');
    }

    if (new Set(playerIds).size !== playerIds.length) {
      throw new BadRequestException('Duplicate players are not allowed.');
    }

    return this.runMutationTransaction(client, async (tx) => {

      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

      await tx.$queryRaw`
        SELECT "id"
        FROM "Auction"
        WHERE "id" = ${id}
        FOR UPDATE
      `;

      const auction = await tx.auction.findUnique({
        where: { id },
      });

      if (!auction) {
        throw new NotFoundException('Auction not found.');
      }

      this.assertLegacyAuction(auction);

      if (auction.status !== 'DRAFT') {
        throw new BadRequestException(
          'Player pool can only be changed before the auction starts.',
        );
      }

      if (
        auction.mode !== 'EXISTING_LEAGUE' ||
        !auction.leagueId ||
        !auction.season
      ) {
        throw new BadRequestException(
          'This player pool is only available for Existing League auctions.',
        );
      }

      const eligible = await tx.leagueAuctionPlayer.findMany({
        where: {
          leagueId: auction.leagueId,
          season: auction.season,
          verified: true,
          playerId: { in: playerIds },
        },
        include: {
          player: { select: { name: true } },
        },
      });

      if (eligible.length !== playerIds.length) {
        throw new BadRequestException(
          'Selection contains ineligible players.',
        );
      }

      const eligibleById = new Map(
        eligible.map(p => [p.playerId, p]),
      );

      const orderedPlayers = orderAuctionQueue(
        playerIds.map(playerId => eligibleById.get(playerId)!),
      );

      const processed = await tx.auctionPlayer.count({
        where: {
          auctionId: id,
          status: { not: 'QUEUED' },
        },
      });

      if (processed > 0) {
        throw new BadRequestException(
          'Processed player records cannot be replaced.',
        );
      }

      const bids = await tx.bid.count({
        where: { auctionId: id },
      });

      if (bids > 0) {
        throw new BadRequestException(
          'Player pool cannot be replaced after bidding.',
        );
      }

      await tx.auctionPlayer.deleteMany({
        where: { auctionId: id },
      });

      await tx.auctionPlayer.createMany({
        data: orderedPlayers.map((entry, index) => ({
          auctionId: id,
          playerId: entry.playerId,
          queueOrder: index + 1,
          status: 'QUEUED',
          basePrice: entry.basePrice,
          ...(entry.setNumber != null ? {
            setNumber: entry.setNumber,
            setCode: entry.setCode,
            setAssignmentSource: entry.setAssignmentSource,
            officialSerial: entry.officialSerial ?? null,
          } : {}),
        })),
      });

      return {
        auctionId: id,
        selectedCount: playerIds.length,
      };
    }, { isolationLevel: 'Serializable' }).catch(error => {
      this.rethrowAuctionConcurrencyConflict(
        error,
        'The auction changed during player pool saving. Refresh and try again.',
      );
    });
  }

  async addPlayerToAuction(id: string, playerId: string, client?: Prisma.TransactionClient, afterCommit?: Array<() => void>) {
    return this.runMutationTransaction(client, async (tx) => {

      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

      await tx.$queryRaw`
        SELECT "id"
        FROM "Auction"
        WHERE "id" = ${id}
        FOR UPDATE
      `;


      const auction = await tx.auction.findUnique({

        where: { id },

      });

      if (!auction) {

        throw new NotFoundException('Auction not found');

      }

      this.assertLegacyAuction(auction);

      // Players can only be added before the auction starts.

      if (auction.status !== 'DRAFT') {

        throw new BadRequestException(

          'Players can only be added before the auction starts.',

        );

      }

      const player = await tx.player.findUnique({

        where: { id: playerId, customRetentionInventoryIdentity: { is: null }, customFreshInventoryIdentity: { is: null } },

      });

      if (!player) {

        throw new NotFoundException('Player not found');

      }

      let basePrice = player.basePrice;

      let setMetadata: {
        officialSerial: number | null;
        setNumber: number | null;
        setCode: string | null;
        setAssignmentSource:
          Prisma.AuctionPlayerUncheckedCreateInput['setAssignmentSource'];
      } = {
        officialSerial: null,
        setNumber: null,
        setCode: null,
        setAssignmentSource: null,
      };

      if (auction.mode === 'EXISTING_LEAGUE') {
        if (!auction.leagueId || !auction.season) {
          throw new BadRequestException('League and season are required.');
        }

        const eligiblePlayer = await tx.leagueAuctionPlayer.findUnique({
          where: {
            playerId_leagueId_season: {
              playerId,
              leagueId: auction.leagueId,
              season: auction.season,
            },
          },
        });

        if (!eligiblePlayer || !eligiblePlayer.verified) {
          throw new BadRequestException(
            'Player is not verified for the selected league and season.',
          );
        }

        basePrice = eligiblePlayer.basePrice;

        setMetadata = {
          officialSerial: eligiblePlayer.officialSerial ?? null,
          setNumber: eligiblePlayer.setNumber,
          setCode: eligiblePlayer.setCode,
          setAssignmentSource: eligiblePlayer.setAssignmentSource,
        };
      }

      const existingPlayer =

        await tx.auctionPlayer.findUnique({

          where: {

            auctionId_playerId: {

              auctionId: id,

              playerId,

            },

          },

        });

      if (existingPlayer) {

        throw new BadRequestException(

          'Player is already added to this auction.',

        );

      }

      const queue = await tx.auctionPlayer.findMany({
        where: { auctionId: id },
        orderBy: { queueOrder: 'asc' },
        include: { player: { select: { name: true } } },
      });

      if (queue.some(p => p.status !== 'QUEUED')) {
        throw new BadRequestException(
          'Processed player records cannot be reordered.',
        );
      }

      if (await tx.bid.count({ where: { auctionId: id } })) {
        throw new BadRequestException(
          'Players cannot be added after bidding.',
        );
      }

      const hasSets = queue.some(p => p.setNumber != null);
      const legacyQueue = queue.length > 0 && !hasSets;

      if (legacyQueue) {
        setMetadata = {
          officialSerial: null,
          setNumber: null,
          setCode: null,
          setAssignmentSource: null,
        };
      }

      let nextQueueOrder =
        (queue.at(-1)?.queueOrder ?? 0) + 1;

      if (setMetadata.setNumber != null) {
        const targetSet = setMetadata.setNumber;

        const insertionPoint = queue.find(
          p => {
            if (p.setNumber == null || p.setNumber > targetSet) {
              return true;
            }

            if (p.setNumber !== targetSet) return false;

            const candidate = {
              playerId,
              ...setMetadata,
              player: { name: player.name },
            };

            return orderAuctionQueue([p, candidate])[0] === candidate;
          },
        );

        if (insertionPoint) {
          nextQueueOrder = insertionPoint.queueOrder;

          // Shift from highest to lowest to avoid unique collisions.
          for (const entry of [...queue].reverse()) {
            if (entry.queueOrder < nextQueueOrder) break;

            await tx.auctionPlayer.update({
              where: { id: entry.id },
              data: { queueOrder: entry.queueOrder + 1 },
            });
          }
        }
      }

      return tx.auctionPlayer.create({

        data: {

          auctionId: id,

          playerId,
          queueOrder: nextQueueOrder,
          status: 'QUEUED',
          basePrice,
          ...setMetadata,
        },

        include: {

          player: true,

        },

      });
    }).catch(error => {
      this.rethrowAuctionConcurrencyConflict(
        error,
        'The auction is busy. Please try adding the player again.',
      );
    });
  }

  // Start bidding on the next queued player.

  async startBidding(id: string, client?: Prisma.TransactionClient, afterCommit?: Array<() => void>) {
    if (client && !afterCommit) throw new Error('Post-commit event queue required.');


    const livePlayer = await this.runMutationTransaction(client, async (tx) => {

      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

      await tx.$queryRaw`
       SELECT "id"
       FROM "Auction"
       WHERE "id" = ${id}
       FOR UPDATE
`       ;

      const auction = await tx.auction.findUnique({

        where: { id },

      });

      if (!auction) {

        throw new NotFoundException('Auction not found.');

      }

      this.assertLegacyAuction(auction);

      if (auction.status !== 'ACTIVE') {

        throw new BadRequestException(

          'The auction must be ACTIVE before bidding can start.',

        );

      }

      if (auction.phase !== 'IDLE') {
        throw new BadRequestException(
          'The auction must be in IDLE phase before bidding can start.',
        );
      }

      if (auction.currentSetNumber != null) {
        throw new BadRequestException(
          'Manual bidding activation is disabled for set-aware auctions. Wait for automatic player activation.',
        );
      }


      const livePlayer = await tx.auctionPlayer.findFirst({

        where: {

          auctionId: id,

          status: 'LIVE',

        },

      });

      if (livePlayer) {

        throw new BadRequestException(

          'A player is already LIVE. Finish the current bidding first.',

        );

      }

      const nextPlayer = await tx.auctionPlayer.findFirst({

        where: {

          auctionId: id,

          status: 'QUEUED',

        },

        orderBy: {

          queueOrder: 'asc',

        },

      });

      if (!nextPlayer) {

        throw new BadRequestException(

          'There are no queued players remaining.',

        );

      }

      const now = new Date();

      const biddingEndsAt = new Date(now.getTime() + FRESH_SQUAD_BIDDING_MS);

      const updated = await tx.auctionPlayer.updateMany({

        where: {

          id: nextPlayer.id,

          status: 'QUEUED',

        },

        data: {

          status: 'LIVE',

          biddingStartedAt: now,

          biddingEndsAt,

        },

      });

      if (updated.count !== 1) {

        throw new BadRequestException(

          'The player bidding state changed. Please try again.',

        );

      }

      await tx.auction.updateMany({
        where: { id, status: 'ACTIVE' },
        data: { phase: 'BIDDING' },
      });

      return tx.auctionPlayer.findUnique({

        where: {

          id: nextPlayer.id,

        },

        include: {

          player: true,

          team: true,

        },

      });

    }).catch(error => {
      this.rethrowAuctionConcurrencyConflict(
        error,
        'The auction is busy. Please try starting bidding again.',
      );
    });

    if (livePlayer) {
      this.publishMutationEvent(afterCommit, () => { this.auctionsGateway.emitPlayerLive(id, {
        phase: 'BIDDING',
        player: livePlayer,
        biddingEndsAt: livePlayer.biddingEndsAt,
    }); });
    }
    return livePlayer;

  }

  // Restart the timer for the current LIVE player.

async restartBiddingTimer(auctionId: string, client?: Prisma.TransactionClient, afterCommit?: Array<() => void>) {
    if (client && !afterCommit) throw new Error('Post-commit event queue required.');


  const livePlayer = await this.runMutationTransaction(client, async (tx) => {

    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    await tx.$queryRaw`
      SELECT "id"
      FROM "Auction"
      WHERE "id" = ${auctionId}
      FOR UPDATE
    `;


    const auction = await tx.auction.findUnique({

      where: { id: auctionId },

    });

    if (!auction) {

      throw new NotFoundException('Auction not found.');

    }

      this.assertLegacyAuction(auction);

    if (auction.status !== 'ACTIVE') {

      throw new BadRequestException('Auction is not active.');

    }

    if (auction.phase !== 'BIDDING') {
      throw new BadRequestException(
        'The auction must be in BIDDING phase.',
      );
    }


    if (auction.currentSetNumber != null) {
      throw new BadRequestException(
        'Manual bidding timer restart is disabled for set-aware auctions. The timer resets only after a valid bid.',
      );
    }

    const livePlayer = await tx.auctionPlayer.findFirst({

      where: {

        auctionId,

        status: 'LIVE',

      },

    });

    if (!livePlayer) {

      throw new BadRequestException('There is no LIVE player.');

    }

    await tx.$queryRaw`
      SELECT "id"
      FROM "AuctionPlayer"
      WHERE "id" = ${livePlayer.id}
      FOR UPDATE
    `;

    const now = new Date();

    const biddingEndsAt = new Date(now.getTime() + FRESH_SQUAD_BIDDING_MS);

    return tx.auctionPlayer.update({

      where: { id: livePlayer.id },

      data: { biddingEndsAt },

      include: {

        player: true,

        team: true,

      },

    });

  }).catch(error => {
    this.rethrowAuctionConcurrencyConflict(
      error,
      'The auction is busy. Please try restarting the timer again.',
    );
  });

  this.publishMutationEvent(afterCommit, () => { this.auctionsGateway.emitPlayerLive(auctionId, {
    player: livePlayer,
    biddingEndsAt: livePlayer.biddingEndsAt,
    }); });
  return livePlayer;

}

// Place a valid bid on the currently LIVE player.

async placeBid(

  auctionId: string,

  data: {

    teamId: string;

    amount: number;

  },
    client?: Prisma.TransactionClient,
    afterCommit?: Array<() => void>,
  ) {
    if (client && !afterCommit) throw new Error('Post-commit event queue required.');


  const result = await this.runMutationTransaction(client, async (tx) => {

    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    await tx.$queryRaw`
      SELECT "id"
      FROM "Auction"
      WHERE "id" = ${auctionId}
      FOR UPDATE
    `;


    const auction = await tx.auction.findUnique({

      where: { id: auctionId },

      include: { leagueRules: true },

    });

    if (!auction) {

      throw new NotFoundException('Auction not found.');

    }

      this.assertLegacyAuction(auction);

    if (auction.status !== 'ACTIVE') {

      throw new BadRequestException('Auction is not active.');

    }

    if (auction.phase !== 'BIDDING') {
      throw new BadRequestException(
        'The auction must be in BIDDING phase.',
      );
    }


    // Find the currently LIVE player.

    const initialLivePlayer = await tx.auctionPlayer.findFirst({

      where: {

        auctionId,

        status: 'LIVE',

      },

    });

    if (!initialLivePlayer) {

      throw new BadRequestException('There is no LIVE player.');

    }

    // Lock this AuctionPlayer row.

    // Concurrent bid transactions for this player must wait

    // until the previous transaction finishes.

    await tx.$queryRaw`

      SELECT "id"

      FROM "AuctionPlayer"

      WHERE "id" = ${initialLivePlayer.id}

      FOR UPDATE

    `;

    // Re-fetch the LIVE player after acquiring the lock.

    // This ensures we read the latest committed bidding state.

    const livePlayer = await tx.auctionPlayer.findFirst({

      where: {

        id: initialLivePlayer.id,

        auctionId,

        status: 'LIVE',

      },

      include: { player: true },

    });

    if (!livePlayer) {

      throw new BadRequestException(

        'The LIVE player is no longer available.',

      );

    }

    if (

      !livePlayer.biddingEndsAt ||

      livePlayer.biddingEndsAt <= new Date()

    ) {

      throw new BadRequestException(

        'The bidding timer has expired.',

      );

    }

    if (!Number.isFinite(data.amount) || data.amount <= 0) {

      throw new BadRequestException(

        'Enter a valid bid amount.',

      );

    }

    const team = await tx.auctionTeam.findFirst({

      where: {

        id: data.teamId,

        auctionId,

      },

    });

    if (!team) {

      throw new NotFoundException(

        'Team not found in this auction.',

      );

    }

    // Find the latest valid bid after acquiring the lock.

    const previousBid = await tx.bid.findFirst({

      where: {

        auctionId,

        auctionPlayerId: livePlayer.id,

        status: 'VALID',

      },

      orderBy: [

        { createdAt: 'desc' },

        { id: 'desc' },

      ],

    });

    // Prevent the same team from bidding consecutively.

    if (previousBid && previousBid.teamId === team.id) {

      throw new BadRequestException(

        'Your team must wait for another team to place a valid bid.',

      );

    }

    if (
        auction.format === 'FRESH_SQUAD' &&
        auction.mode === 'EXISTING_LEAGUE'
      ) {
        try {
          await validateOfficialFreshSquadBidTransaction(tx, {
            auctionId,
            auctionPlayerId: livePlayer.id,
            teamId: team.id,
            amount: data.amount,
          });
        } catch {
          throw new BadRequestException(
            'Bid rejected by verified auction rules.',
          );
        }
      } else {
  // Determine the current bid amount.

      const currentBid = previousBid

        ? Number(previousBid.amount)

        : Number(

            livePlayer.basePrice,

          );

      const config = auction.bidIncrements as {

        mode?: string;
        tiers?: {

          upTo: number;
          below?: number;

          increment: number;

        }[];

        aboveLastTier?: {

          mode: string;

          minimumIncrement: number;
          increment?: number;

        };

      } | null;

      if (!config) {

        throw new BadRequestException(

          'Bidding increments are not configured for this league.',

        );

      }

      let minimumBid: number;

      if (!previousBid) {

        minimumBid = currentBid;

      } else if (config.mode === 'FIXED_EXACT') {
        const tier = config.tiers?.find(
          (item) => item.below !== undefined && currentBid < item.below,
        );

        const increment = tier?.increment ??
          (config.aboveLastTier?.mode === 'FIXED'
            ? config.aboveLastTier.increment
            : undefined);

        if (increment === undefined || !Number.isFinite(increment) || increment <= 0) {
          throw new BadRequestException('Invalid fixed bidding increment.');
        }

        minimumBid = (() => {
          try {
            const current = auctionBidAmountToMinorUnits(currentBid);
            const step = auctionBidAmountToMinorUnits(increment);

            const next = calculateExactNextBid(
              {
                bidMode: 'FIXED_EXACT',
                bidTiers: [],
                aboveLastTierIncrement: step,
              },
              auctionBidAmountToMinorUnits(Number(livePlayer.basePrice)),
              current,
            );

            return Number(next) / 100;
          } catch {
            throw new BadRequestException('Invalid fixed bidding increment.');
          }
        })();
      } else {

        const tier = config.tiers?.find(

          (item) => currentBid <= item.upTo,

        );

        if (tier) {

          minimumBid = currentBid + tier.increment;

        } else if (

          config.aboveLastTier?.mode === 'AUCTIONEER_DISCRETION'

        ) {

          minimumBid =

            currentBid + config.aboveLastTier.minimumIncrement;

        } else {

          throw new BadRequestException(

            'No bidding increment is configured for this bid amount.',

          );

        }

      }

      if (config.mode === 'FIXED_EXACT' && data.amount !== minimumBid) {
        throw new BadRequestException(
          `The next valid bid must be exactly ${minimumBid}.`,
        );
      }

      if (data.amount < minimumBid) {

        throw new BadRequestException(

          `The minimum next bid is ${minimumBid}.`,

        );

      }

      if (

        config.mode !== 'FIXED_EXACT' &&
        previousBid &&

        config.aboveLastTier?.mode !== 'AUCTIONEER_DISCRETION'

      ) {

        const tier = config.tiers?.find(

          (item) => currentBid <= item.upTo,

        );

        if (

          tier &&

          (data.amount - currentBid) % tier.increment !== 0

        ) {

          throw new BadRequestException(

            `The bid must increase in increments of ${tier.increment}.`,

          );

        }

      }

      // Check whether the team has enough remaining purse.

      if (Number(team.remainingPurse) < data.amount) {

        throw new BadRequestException(

          'The team does not have enough remaining purse.',

        );

      }
      }

      // Reset the timer only after a valid bid is accepted.

    const now = new Date();

    const biddingEndsAt = new Date(now.getTime() + FRESH_SQUAD_BIDDING_MS);

    // Save the valid bid.

    const bid = await tx.bid.create({
      data: {
        auctionId,
        auctionPlayerId: livePlayer.id,
        teamId: team.id,
        amount: data.amount,
        status: 'VALID',
      },
      include: { team: true },
    });

    // Update the bidding timer.

    await tx.auctionPlayer.update({

      where: { id: livePlayer.id },

      data: { biddingEndsAt },

    });

    return {

      message: 'Bid placed successfully.',
      bid,
      player: livePlayer.player,
      biddingEndsAt,
    };

  }).catch(error => {
    this.rethrowAuctionConcurrencyConflict(
      error,
      'The auction is busy. Please try placing the bid again.',
    );
  });

  this.publishMutationEvent(afterCommit, () => { this.auctionsGateway.emitBid(auctionId, {
    amount: Number(result.bid.amount),
    team: result.bid.team,
    player: result.player,
    biddingEndsAt: result.biddingEndsAt,
    }); });
  return result;

}

// Sell the current LIVE player to the highest bidder.

async sellPlayer(auctionId: string, client?: Prisma.TransactionClient, afterCommit?: Array<() => void>) {
    if (client && !afterCommit) throw new Error('Post-commit event queue required.');


  const soldPlayer = await this.runMutationTransaction(client, async (tx) => {

    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    await tx.$queryRaw`
      SELECT "id"
      FROM "Auction"
      WHERE "id" = ${auctionId}
      FOR UPDATE
    `;


    // Check auction.

    const auction = await tx.auction.findUnique({

      where: { id: auctionId },

    });

    if (!auction) {

      throw new NotFoundException('Auction not found.');

    }

      this.assertLegacyAuction(auction);

    if (auction.status !== 'ACTIVE') {

      throw new BadRequestException('Auction is not active.');

    }

    if (auction.phase !== 'BIDDING') {
      throw new BadRequestException(
        'The auction must be in BIDDING phase.',
      );
    }

    if (auction.currentSetNumber != null) {
      throw new BadRequestException(
        'Manual sale is disabled for set-aware auctions. Wait for automatic settlement.',
      );
    }


    // Find the current LIVE player.

    const initialLivePlayer = await tx.auctionPlayer.findFirst({

      where: {

        auctionId,

        status: 'LIVE',

      },

    });

    if (!initialLivePlayer) {

      throw new BadRequestException('There is no LIVE player to sell.');

    }

    // Lock the LIVE player row.

    // This uses the same lock as placeBid().

    await tx.$queryRaw`

      SELECT "id"

      FROM "AuctionPlayer"

      WHERE "id" = ${initialLivePlayer.id}

      FOR UPDATE

    `;

    // Re-fetch the player after acquiring the lock.

    const livePlayer = await tx.auctionPlayer.findFirst({

      where: {

        id: initialLivePlayer.id,

        auctionId,

        status: 'LIVE',

      },

      include: {

        player: true,

      },

    });

    if (!livePlayer) {

      throw new BadRequestException(

        'The player is no longer available for sale.',

      );

    }

    // Find the highest valid bid after acquiring the lock.

    const highestBid = await tx.bid.findFirst({

      where: {

        auctionId,

        auctionPlayerId: livePlayer.id,

        status: 'VALID',

      },

      orderBy: [

        { amount: 'desc' },

        { createdAt: 'asc' },

        { id: 'asc' },

      ],

      include: {

        team: true,

      },

    });

    if (!highestBid) {

      throw new BadRequestException(

        'No valid bids found. The player cannot be sold.',

      );

    }

    // Deduct the winning bid from the team's purse.

    const purseUpdate = await tx.auctionTeam.updateMany({

      where: {

        id: highestBid.teamId,

        auctionId,

        remainingPurse: {

          gte: highestBid.amount,

        },

      },

      data: {

        remainingPurse: {

          decrement: highestBid.amount,

        },

      },

    });

    if (purseUpdate.count !== 1) {

      throw new BadRequestException(

        'The winning team does not have enough remaining purse.',

      );

    }

    // Mark the player as SOLD.

    const playerUpdate = await tx.auctionPlayer.updateMany({

      where: {

        id: livePlayer.id,

        auctionId,

        status: 'LIVE',

      },

      data: {

        status: 'SOLD',
        completedAt: new Date(),

        teamId: highestBid.teamId,

        soldPrice: highestBid.amount,

      },

    });

    if (playerUpdate.count !== 1) {

      throw new BadRequestException(

        'The player is no longer available for sale.',

      );

    }

    // Return the updated player and valid bid history.

    await tx.auction.updateMany({
      where: { id: auctionId, status: 'ACTIVE' },
      data: { phase: 'IDLE' },
    });

    return tx.auctionPlayer.findUnique({

      where: {

        id: livePlayer.id,

      },

      include: {

        player: true,

        team: true,

        bids: {

          where: {

            status: 'VALID',

          },

          orderBy: [

            { createdAt: 'desc' },

            { id: 'desc' },

          ],

          include: {

            team: true,

          },

        },

      },

    });

  }).catch(error => {
    this.rethrowAuctionConcurrencyConflict(
      error,
      'The auction is busy. Please try selling the player again.',
    );
  });

  if (soldPlayer?.team) {
    const soldTeam = soldPlayer.team;
    this.publishMutationEvent(afterCommit, () => { this.auctionsGateway.emitPlayerSold(auctionId, {
      phase: 'IDLE',
      player: soldPlayer.player,
      team: soldTeam,
      soldPrice: soldPlayer.soldPrice,
      result: {
        id: soldPlayer.id,
        status: soldPlayer.status,
        queueOrder: soldPlayer.queueOrder,
        setNumber: soldPlayer.setNumber,
        setCode: soldPlayer.setCode,
        setAssignmentSource: soldPlayer.setAssignmentSource,
        completedAt: soldPlayer.completedAt,
        basePrice: soldPlayer.basePrice,
        soldPrice: soldPlayer.soldPrice,
        player: soldPlayer.player,
        team: soldTeam,
      },
    }); });
    this.publishMutationEvent(afterCommit, () => { this.auctionsGateway.emitTeamUpdated(auctionId, {
      teamName: soldTeam.teamName,
      remainingPurse: soldTeam.remainingPurse,
      team: soldTeam,
    }); });
  }
  return soldPlayer;

}

// Mark the current LIVE player as UNSOLD.

async markPlayerUnsold(auctionId: string, client?: Prisma.TransactionClient, afterCommit?: Array<() => void>) {
    if (client && !afterCommit) throw new Error('Post-commit event queue required.');


  const unsoldPlayer = await this.runMutationTransaction(client, async (tx) => {

    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    await tx.$queryRaw`
      SELECT "id"
      FROM "Auction"
      WHERE "id" = ${auctionId}
      FOR UPDATE
    `;


    // Check auction.

    const auction = await tx.auction.findUnique({

      where: { id: auctionId },

    });

    if (!auction) {

      throw new NotFoundException('Auction not found.');

    }

      this.assertLegacyAuction(auction);

    if (auction.status !== 'ACTIVE') {

      throw new BadRequestException('Auction is not active.');

    }

    if (auction.phase !== 'BIDDING') {
      throw new BadRequestException(
        'The auction must be in BIDDING phase.',
      );
    }

    if (auction.currentSetNumber != null) {
      throw new BadRequestException(
        'Manual UNSOLD settlement is disabled for set-aware auctions. Wait for automatic settlement.',
      );
    }


    // Find the current LIVE player.

    const initialLivePlayer = await tx.auctionPlayer.findFirst({

      where: {

        auctionId,

        status: 'LIVE',

      },

    });

    if (!initialLivePlayer) {

      throw new BadRequestException('There is no LIVE player.');

    }

    // Lock the LIVE player row.

    // Uses the same lock as placeBid() and sellPlayer().

    await tx.$queryRaw`

      SELECT "id"

      FROM "AuctionPlayer"

      WHERE "id" = ${initialLivePlayer.id}

      FOR UPDATE

    `;

    // Re-fetch the player after acquiring the lock.

    const livePlayer = await tx.auctionPlayer.findFirst({

      where: {

        id: initialLivePlayer.id,

        auctionId,

        status: 'LIVE',

      },

    });

    if (!livePlayer) {

      throw new BadRequestException(

        'The player status changed. Please try again.',

      );

    }

    // Check for valid bids after acquiring the lock.

    const validBid = await tx.bid.findFirst({

      where: {

        auctionId,

        auctionPlayerId: livePlayer.id,

        status: 'VALID',

      },

    });

    // A player with a valid bid must be sold.

    if (validBid) {

      throw new BadRequestException(

        'This player has a valid bid. Sell the player to the highest bidder instead.',

      );

    }

    // Change LIVE to UNSOLD.

    const updated = await tx.auctionPlayer.updateMany({

      where: {

        id: livePlayer.id,

        auctionId,

        status: 'LIVE',

      },

      data: {

        status: 'UNSOLD',
        completedAt: new Date(),

        teamId: null,

        soldPrice: null,

      },

    });

    if (updated.count !== 1) {

      throw new BadRequestException(

        'The player status changed. Please try again.',

      );

    }

    // Return updated player information.

    await tx.auction.updateMany({
      where: { id: auctionId, status: 'ACTIVE' },
      data: { phase: 'IDLE' },
    });

    return tx.auctionPlayer.findUnique({

      where: {

        id: livePlayer.id,

      },

      include: {

        player: true,

        team: true,

        bids: {

          orderBy: [

            { createdAt: 'desc' },

            { id: 'desc' },

          ],

          include: {

            team: true,

          },

        },

      },

    });

  }).catch(error => {
    this.rethrowAuctionConcurrencyConflict(
      error,
      'The auction is busy. Please try marking the player unsold again.',
    );
  });

  if (unsoldPlayer) {
    this.publishMutationEvent(afterCommit, () => { this.auctionsGateway.emitPlayerUnsold(auctionId, {
      phase: 'IDLE',
      player: unsoldPlayer,
    }); });
  }
  return unsoldPlayer;

}

  // Get all players in an auction, ordered by queue position.

  async getAuctionPlayers(
    id: string,
    client: Prisma.TransactionClient = this.prisma,
  ) {

    const auction = await client.auction.findUnique({

      where: { id },

    });

    if (!auction || auction.format !== null) {

      throw new NotFoundException('Auction not found');

    }

    return client.auctionPlayer.findMany({

      where: {

        auctionId: id,

      },

      include: {

        player: true,

        team: true,

        bids: {

          where: {

            status: 'VALID',

          },

          orderBy: {

            createdAt: 'desc',

          },

          include: {

            team: true,

          },

        },

      },

      orderBy: {

        queueOrder: 'asc',

      },

    });

  }

  // Get participating teams and their purse details.

  async getAuctionTeams(
    id: string,
    client: Prisma.TransactionClient = this.prisma,
  ) {

    const auction = await client.auction.findUnique({

      where: { id },

    });

    if (!auction || auction.format !== null) {

      throw new NotFoundException('Auction not found.');

    }

    return client.auctionTeam.findMany({

      where: {

        auctionId: id,

      },

      orderBy: {

        teamCode: 'asc',

      },

    });

  }


  // Activate the first queued player when set preparation expires.
  async processExpiredPreparationTimers(): Promise<void> {
    const candidates = await this.prisma.auction.findMany({
      where: {
        format: null,
        status: 'ACTIVE',
        phase: 'SET_PREPARATION',
        preparationEndsAt: { lte: new Date() },
      },
      select: { id: true },
    });

    for (const candidate of candidates) {
      try {
        const outcome = await this.prisma.$transaction(async tx => {
          await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

          await tx.$queryRaw`
            SELECT "id"
            FROM "Auction"
            WHERE "id" = ${candidate.id}
            FOR UPDATE
          `;

          const auction = await tx.auction.findUnique({
            where: { id: candidate.id },
          });

          if (
            !auction ||
            !isSharedAuctionSchedulerEligible(
              auction, 'SET_PREPARATION',
            ) ||
            !auction.preparationEndsAt ||
            auction.preparationEndsAt > new Date()
          ) {
            return null;
          }

          if (auction.currentSetNumber === null) {
            throw new BadRequestException(
              'Preparation cannot expire without a current set.',
            );
          }

          const existingLivePlayer = await tx.auctionPlayer.findFirst({
            where: {
              auctionId: candidate.id,
              status: 'LIVE',
            },
          });

          if (existingLivePlayer) {
            throw new BadRequestException(
              'Preparation cannot expire while a player is LIVE.',
            );
          }

          const nextPlayer = await tx.auctionPlayer.findFirst({
            where: {
              auctionId: candidate.id,
              status: 'QUEUED',
            },
            orderBy: { queueOrder: 'asc' },
          });

          if (!nextPlayer) {
            throw new BadRequestException(
              'Preparation cannot expire without a queued player.',
            );
          }

          if (nextPlayer.setNumber !== auction.currentSetNumber) {
            throw new BadRequestException(
              'The next queued player does not belong to the prepared set.',
            );
          }

          const transition = planFreshSquadQueueProgression(
            'SET_WISE',
            auction.currentSetNumber,
            nextPlayer,
            new Date(),
          );

          if (
            transition.phase !== 'BIDDING' ||
            transition.livePlayerId !== nextPlayer.id ||
            !transition.biddingStartedAt ||
            !transition.biddingEndsAt
          ) {
            throw new ConflictException(
              'Invalid shared preparation transition.',
            );
          }

          const now = transition.biddingStartedAt;
          const biddingEndsAt = transition.biddingEndsAt;

          const playerUpdate = await tx.auctionPlayer.updateMany({
            where: {
              id: nextPlayer.id,
              auctionId: candidate.id,
              status: 'QUEUED',
              setNumber: auction.currentSetNumber,
            },
            data: {
              status: 'LIVE',
              biddingStartedAt: now,
              biddingEndsAt,
            },
          });

          if (playerUpdate.count !== 1) {
            throw new ConflictException(
              'The queued player state changed during preparation expiry.',
            );
          }

          const auctionUpdate = await tx.auction.updateMany({
            where: {
              id: candidate.id,
              status: 'ACTIVE',
              phase: 'SET_PREPARATION',
              currentSetNumber: auction.currentSetNumber,
              preparationEndsAt: auction.preparationEndsAt,
            },
            data: {
              phase: 'BIDDING',
              preparationEndsAt: null,
            },
          });

          if (auctionUpdate.count !== 1) {
            throw new ConflictException(
              'The auction preparation state changed.',
            );
          }

          const activatedPlayer = await tx.auctionPlayer.findUnique({
            where: { id: nextPlayer.id },
            include: { player: true, team: true },
          });

          if (!activatedPlayer) {
            throw new BadRequestException(
              'Could not load the automatically activated player.',
            );
          }

          return {
            player: activatedPlayer,
            currentSetNumber: auction.currentSetNumber,
          };
        });

        if (!outcome) {
          continue;
        }

        this.auctionsGateway.emitAuctionStatus(candidate.id, {
          status: 'ACTIVE',
          phase: 'BIDDING',
          auction: {
            id: candidate.id,
            status: 'ACTIVE',
            phase: 'BIDDING',
            currentSetNumber: outcome.currentSetNumber,
            preparationEndsAt: null,
          },
        });

        this.auctionsGateway.emitPlayerLive(candidate.id, {
          phase: 'BIDDING',
          player: outcome.player,
          biddingEndsAt: outcome.player.biddingEndsAt,
        });
      } catch (error) {
        if (this.isAuctionConcurrencyConflict(error)) {
          this.logger.warn(
            `Preparation expiry deferred due to database contention for auction ${candidate.id}.`,
          );

          continue;
        }

        const message =
          error instanceof Error
            ? error.stack ?? error.message
            : String(error);

        this.logger.error(
          `Preparation expiry failed for auction ${candidate.id}: ${message}`,
        );
      }
    }
  }

  // Run both auction timer processors without overlapping scheduler cycles.
  @Cron(CronExpression.EVERY_SECOND, {
    waitForCompletion: true,
  })
  async processAuctionTimers(): Promise<void> {
    try {
      await this.processExpiredBiddingTimers();
    } catch (error) {
      const message =
        error instanceof Error
          ? error.stack ?? error.message
          : String(error);

      this.logger.error(
        `Bidding timer processor failed: ${message}`,
      );
    }

    try {
      await this.processExpiredPreparationTimers();
    } catch (error) {
      const message =
        error instanceof Error
          ? error.stack ?? error.message
          : String(error);

      this.logger.error(
        `Preparation timer processor failed: ${message}`,
      );
    }

    if (this.rtmScheduler) {
      try {
        await this.rtmScheduler.handleExpiredRtmTick();
      } catch (error) {
        const message =
          error instanceof Error
            ? error.stack ?? error.message
            : String(error);

        this.logger.error(
          `RTM expiry timer processor failed: ${message}`,
        );
      }
    }
  }

  // Process expired bidding timers independently.
  /**
   * Called inside the parent-locked expiry transaction,
   * before any winning-team purse or player mutation.
   *
   * Legacy settlement remains unchanged.
   * Unsupported formatted settlements fail closed.
   */
  private async completeAutomaticWinningSquad(
    tx: Prisma.TransactionClient,
    auction: {
      format: string | null;
      mode: string;
    },
    auctionId: string,
    teamId: string,
    settledPlayerId: string,
  ): Promise<void> {
    if (auction.format === null) {
      return;
    }

    if (
      auction.format !== 'FRESH_SQUAD' ||
      auction.mode !== 'EXISTING_LEAGUE'
    ) {
      throw new BadRequestException(
        'Unsupported automatic squad completion format.',
      );
    }

    await completeFreshSquadAtMaximum(
      tx,
      auctionId,
      teamId,
      settledPlayerId,
    );
  }

  /**
   * Evaluate completion after SOLD or UNSOLD persistence.
   * The caller retains the parent lock and settlement transaction.
   * Legacy progression remains unchanged.
   */
  private async evaluateAutomaticSettlementLifecycle(
    tx: Prisma.TransactionClient,
    auction: {
      format: string | null;
      mode: string;
    },
    auctionId: string,
    settledPlayerId: string,
  ): Promise<boolean> {
    if (auction.format === null) {
      return true;
    }

    if (
      auction.format !== 'FRESH_SQUAD' ||
      auction.mode !== 'EXISTING_LEAGUE'
    ) {
      throw new ConflictException(
        'Unsupported automatic settlement lifecycle format.',
      );
    }

    const lifecycle = await enterFreshSquadFinalReview(
      tx,
      auctionId,
      {
        kind: 'POST_SETTLEMENT',
        settledPlayerId,
      },
    );

    switch (lifecycle.action) {
      case 'CONTINUE':
        if (lifecycle.allowNewPlayerActivation !== true) {
          throw new ConflictException(
            'Invalid settlement lifecycle continuation.',
          );
        }
        return true;

      case 'ENTER_FINAL_REVIEW':
      case 'ALREADY_IN_FINAL_REVIEW':
        if (
          lifecycle.allowNewPlayerActivation !== false ||
          lifecycle.auctionId !== auctionId ||
          lifecycle.phase !== 'FINAL_REVIEW'
        ) {
          throw new ConflictException(
            'Invalid settlement final review result.',
          );
        }
        return false;

      case 'RESOLVE_OUTSTANDING':
        // A completed Fresh Squad settlement must have
        // no unresolved LIVE transaction or RTM obligation.
        throw new ConflictException(
          'Unexpected outstanding obligation after settlement.',
        );

      default:
        throw new ConflictException(
          'Invalid automatic settlement lifecycle result.',
        );
    }
  }



  private freshSquadSettlementRunning = false;

  private freshSquadSettlementCursor: string | null = null;

  /**
   * Internal bounded settlement dispatch.
   * Deliberately not registered with the production scheduler.
   */
  async processExpiredFreshSquadBiddingBatch() {
    if (this.freshSquadSettlementRunning) {
      return { kind: 'BUSY' as const };
    }

    this.freshSquadSettlementRunning = true;

    try {
      const scanTime = new Date();

      const candidates = await this.prisma.auctionPlayer.findMany({
        where: {
          status: 'LIVE',
          biddingEndsAt: { lte: scanTime },
          ...(this.freshSquadSettlementCursor
            ? { id: { gt: this.freshSquadSettlementCursor } }
            : {}),
          auction: {
            format: 'FRESH_SQUAD',
            mode: 'EXISTING_LEAGUE',
            status: 'ACTIVE',
            phase: 'BIDDING',
            emergencyPausedAt: null,
            emergencyPauseRemainingMs: null,
            emergencyPausePhase: null,
            emergencyPausePlayerId: null,
            finalReviewStartedAt: null,
            finalReviewEndsAt: null,
          },
        },
        select: {
          id: true,
          auctionId: true,
        },
        orderBy: { id: 'asc' },
        take: 25,
      });

      const uuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

      let previousId = this.freshSquadSettlementCursor ?? '';

      if (candidates.length > 25) {
        throw new ConflictException('Invalid settlement batch.');
      }

      for (const candidate of candidates) {
        if (
          !uuid.test(candidate.id) ||
          !uuid.test(candidate.auctionId) ||
          candidate.id <= previousId
        ) {
          throw new ConflictException(
            'Invalid settlement candidate.',
          );
        }

        previousId = candidate.id;
      }

      const outcomes: Array<{
        auctionId: string;
        auctionPlayerId: string;
        kind: string;
      }> = [];

      for (const candidate of candidates) {
        try {
          const result = await this.prisma.$transaction(
            async (tx) => {
              await tx.$executeRaw`
                SET LOCAL lock_timeout = '3s'
              `;

              return this.settleLockedFreshSquadPlayer(
                tx,
                candidate.auctionId,
                candidate.id,
              );
            },
            {
              isolationLevel: 'Serializable',
              maxWait: 5000,
              timeout: 15000,
            },
          );

          outcomes.push({
            auctionId: candidate.auctionId,
            auctionPlayerId: candidate.id,
            kind: result?.kind ?? 'UNCHANGED',
          });
        } catch {
          outcomes.push({
            auctionId: candidate.auctionId,
            auctionPlayerId: candidate.id,
            kind: 'FAILED',
          });
        }
      }

      this.freshSquadSettlementCursor =
        candidates.length === 25
          ? candidates[candidates.length - 1].id
          : null;

      return {
        kind: 'PROCESSED' as const,
        scannedCount: candidates.length,
        outcomes,
        nextCursor: this.freshSquadSettlementCursor,
      };
    } finally {
      this.freshSquadSettlementRunning = false;
    }
  }

  /**
   * Internal Fresh Squad settlement primitive.
   *
   * Not registered with any scheduler or controller.
   * The caller must complete queue progression in this
   * same transaction before committing.
   */
  private async settleLockedFreshSquadPlayer(
    tx: Prisma.TransactionClient,
    auctionId: string,
    auctionPlayerId: string,
  ) {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM public."Auction"
      WHERE "id" = ${auctionId}::uuid
      FOR UPDATE
    `;

    if (locked.length !== 1 || locked[0]?.id !== auctionId) {
      throw new ConflictException('Auction unavailable.');
    }

    const auction = await tx.auction.findUnique({
      where: { id: auctionId },
    });

    if (
      !auction ||
      auction.format !== 'FRESH_SQUAD' ||
      auction.mode !== 'EXISTING_LEAGUE' ||
      auction.status !== 'ACTIVE' ||
      auction.phase !== 'BIDDING' ||
      auction.emergencyPausedAt !== null ||
      auction.emergencyPauseRemainingMs !== null ||
      auction.emergencyPausePhase !== null ||
      auction.emergencyPausePlayerId !== null ||
      auction.finalReviewStartedAt !== null ||
      auction.finalReviewEndsAt !== null
    ) {
      throw new ConflictException(
        'Fresh Squad settlement is unavailable.',
      );
    }

    const playerLock = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM public."AuctionPlayer"
      WHERE "id" = ${auctionPlayerId}::uuid
        AND "auctionId" = ${auctionId}::uuid
      FOR UPDATE
    `;

    if (
      playerLock.length !== 1 ||
      playerLock[0]?.id !== auctionPlayerId
    ) {
      throw new ConflictException('Auction player unavailable.');
    }

    const livePlayer = await tx.auctionPlayer.findFirst({
      where: {
        id: auctionPlayerId,
        auctionId,
        status: 'LIVE',
        biddingEndsAt: { lte: new Date() },
      },
    });

    if (!livePlayer) {
      return null;
    }

    if (
      auction.currentSetNumber != null &&
      livePlayer.setNumber !== auction.currentSetNumber
    ) {
      throw new ConflictException(
        'Invalid live player set.',
      );
    }

    const candidate = { auctionId };

    const highestBid = await tx.bid.findFirst({
      where: {
        auctionId,
        auctionPlayerId,
        status: 'VALID',
      },
      orderBy: [
        { amount: 'desc' },
        { createdAt: 'asc' },
        { id: 'asc' },
      ],
    });

          let winningTeam = null;
          if (!highestBid) {
            await this.validateAutomaticUnsoldSettlement(
              tx,
              auction,
              candidate.auctionId,
              livePlayer.id,
            );

            const unsoldUpdate = await tx.auctionPlayer.updateMany({
              where: {
                id: livePlayer.id,
                auctionId: candidate.auctionId,
                status: 'LIVE',
              },
              data: {
                status: 'UNSOLD',
                completedAt: new Date(),
                teamId: null,
                soldPrice: null,
              },
            });
            if (unsoldUpdate.count !== 1) {
              throw new BadRequestException(
                'Could not automatically mark the expired player as UNSOLD.',
              );
            }
          } else {
            await this.validateAutomaticWinningPurchase(
              tx,
              auction,
              candidate.auctionId,
              livePlayer.id,
              highestBid,
            );

            const purseUpdate = await tx.auctionTeam.updateMany({
              where: {
                id: highestBid.teamId,
                auctionId: candidate.auctionId,
                remainingPurse: { gte: highestBid.amount },
              },
              data: { remainingPurse: { decrement: highestBid.amount } },
            });
            if (purseUpdate.count !== 1) {
              throw new BadRequestException(
                'The winning team does not have enough remaining purse.',
              );
            }

            const soldUpdate = await tx.auctionPlayer.updateMany({
              where: {
                id: livePlayer.id,
                auctionId: candidate.auctionId,
                status: 'LIVE',
              },
              data: {
                status: 'SOLD',
                completedAt: new Date(),
                teamId: highestBid.teamId,
                soldPrice: highestBid.amount,
              },
            });
            if (soldUpdate.count !== 1) {
              throw new BadRequestException(
                'Could not automatically sell the expired player.',
              );
            }

            // Complete eligible full squads inside the same
            // transaction, before queue progression.
            // Legacy auctions retain their existing behaviour.
            await completeFreshSquadAtMaximum(
              tx,
              candidate.auctionId,
              highestBid.teamId,
              livePlayer.id,
            );

            winningTeam = await tx.auctionTeam.findUnique({
              where: { id: highestBid.teamId },
            });
          }

          const settledPlayer = await tx.auctionPlayer.findUnique({
            where: { id: livePlayer.id },
            include: { player: true, team: true },
          });
          if (!settledPlayer) {
            throw new BadRequestException(
              'Could not load the automatically settled player.',
            );
          }


    const allowNewPlayerActivation =
      await this.evaluateAutomaticSettlementLifecycle(
        tx,
        auction,
        auctionId,
        auctionPlayerId,
      );

    if (!allowNewPlayerActivation) {
      return {
        kind: 'FINAL_REVIEW' as const,
        settledPlayer,
        winningTeam,
      };
    }

    const liveCount = await tx.auctionPlayer.count({
      where: {
        auctionId,
        status: 'LIVE',
      },
    });

    if (liveCount !== 0) {
      throw new ConflictException(
        'Unexpected live player after settlement.',
      );
    }

    const nextPlayer = await tx.auctionPlayer.findFirst({
      where: {
        auctionId,
        status: 'QUEUED',
      },
      orderBy: { queueOrder: 'asc' },
    });

    // Exhaustion is not legacy automatic completion.
    // Preserve the settled result and leave recovery to
    // the dedicated Fresh Squad exhaustion workflow.
    if (!nextPlayer) {
      return {
        kind: 'POOL_EXHAUSTED' as const,
        settledPlayer,
        winningTeam,
      };
    }

    if (
      nextPlayer.teamId !== null ||
      nextPlayer.soldPrice !== null ||
      nextPlayer.biddingStartedAt !== null ||
      nextPlayer.biddingEndsAt !== null ||
      nextPlayer.completedAt !== null
    ) {
      throw new ConflictException(
        'Next queued player is not pristine.',
      );
    }

    if (
      auction.queueMode !== 'ALL_PLAYERS' &&
      auction.queueMode !== 'SET_WISE'
    ) {
      throw new ConflictException('Invalid queue mode.');
    }

    if (
      auction.queueMode === 'SET_WISE' &&
      (
        auction.currentSetNumber === null ||
        nextPlayer.setNumber === null ||
        nextPlayer.setNumber < auction.currentSetNumber
      )
    ) {
      throw new ConflictException('Invalid queue set.');
    }

    const transition = planFreshSquadQueueProgression(
      auction.queueMode,
      auction.currentSetNumber ?? null,
      nextPlayer,
      new Date(),
    );

    if (transition.phase === 'SET_PREPARATION') {
      const updated = await tx.auction.updateMany({
        where: {
          id: auctionId,
          status: 'ACTIVE',
          phase: 'BIDDING',
          currentSetNumber: auction.currentSetNumber,
          emergencyPausedAt: null,
          emergencyPauseRemainingMs: null,
          emergencyPausePhase: null,
          emergencyPausePlayerId: null,
        },
        data: {
          phase: 'SET_PREPARATION',
          currentSetNumber: transition.currentSetNumber,
          setPreparationEndsAt: transition.preparationEndsAt,
        },
      });

      if (updated.count !== 1) {
        throw new ConflictException(
          'Could not enter set preparation.',
        );
      }

      return {
        kind: 'SET_PREPARATION' as const,
        settledPlayer,
        winningTeam,
      };
    }

    if (
      transition.phase !== 'BIDDING' ||
      !transition.biddingStartedAt ||
      !transition.biddingEndsAt
    ) {
      throw new ConflictException(
        'Invalid next player transition.',
      );
    }

    const activated = await tx.auctionPlayer.updateMany({
      where: {
        id: nextPlayer.id,
        auctionId,
        status: 'QUEUED',
        teamId: null,
        soldPrice: null,
        biddingStartedAt: null,
        biddingEndsAt: null,
        completedAt: null,
      },
      data: {
        status: 'LIVE',
        biddingStartedAt: transition.biddingStartedAt,
        biddingEndsAt: transition.biddingEndsAt,
      },
    });

    if (activated.count !== 1) {
      throw new ConflictException(
        'Could not activate next player.',
      );
    }

    return {
      kind: 'NEXT_PLAYER' as const,
      settledPlayer,
      winningTeam,
      nextPlayerId: nextPlayer.id,
    };
  }

  private async validateAutomaticWinningPurchase(
    tx: Prisma.TransactionClient,
    auction: {
      format: string | null;
      mode?: string | null;
    },
    auctionId: string,
    auctionPlayerId: string,
    winningBid: {
      teamId: string;
      amount: Prisma.Decimal;
    },
  ): Promise<void> {
    if (auction.format === null) {
      return;
    }

    if (
      auction.format !== 'FRESH_SQUAD' ||
      auction.mode !== 'EXISTING_LEAGUE'
    ) {
      throw new BadRequestException(
        'Unsupported formatted auction settlement.',
      );
    }

    try {
      const amount = Number(winningBid.amount);

      // Never silently round a persisted winning bid.
      if (!winningBid.amount.equals(amount)) {
        throw new Error('Winning bid precision mismatch.');
      }

      const expectedAmount = auctionBidAmountToMinorUnits(amount);

      const validatedAmount =
        await validateOfficialFreshSquadSettlementTransaction(
          tx,
          {
            auctionId,
            auctionPlayerId,
            teamId: winningBid.teamId,
            amount,
          },
        );

      if (validatedAmount !== expectedAmount) {
        throw new Error('Validated winning amount mismatch.');
      }
    } catch {
      throw new BadRequestException(
        'Settlement rejected by verified auction rules.',
      );
    }
  }

  /**
   * Validate UNSOLD before mutating the expired player.
   * Legacy behavior remains unchanged.
   */
  private async validateAutomaticUnsoldSettlement(
    tx: Prisma.TransactionClient,
    auction: {
      format: string | null;
      mode?: string | null;
    },
    auctionId: string,
    auctionPlayerId: string,
  ): Promise<void> {
    if (auction.format === null) {
      return;
    }

    if (
      auction.format !== 'FRESH_SQUAD' ||
      auction.mode !== 'EXISTING_LEAGUE'
    ) {
      throw new BadRequestException(
        'Unsupported formatted auction settlement.',
      );
    }

    try {
      await validateOfficialFreshSquadUnsoldTransaction(
        tx,
        { auctionId, auctionPlayerId },
      );
    } catch {
      throw new BadRequestException(
        'UNSOLD settlement rejected by verified auction rules.',
      );
    }
  }

  async processExpiredBiddingTimers(): Promise<void> {
    const now = new Date();

    const expiredPlayers = await this.prisma.auctionPlayer.findMany({
      where: {
        status: 'LIVE',
        biddingEndsAt: {
          lte: now,
        },
        auction: {
          format: null,
          status: 'ACTIVE',
          phase: 'BIDDING',
        },
      },
      select: {
        id: true,
        auctionId: true,
      },
    });

    for (const candidate of expiredPlayers) {
      try {
        const outcome = await this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

          await tx.$queryRaw`
            SELECT "id"
            FROM "Auction"
            WHERE "id" = ${candidate.auctionId}
            FOR UPDATE
          `;

          const auction = await tx.auction.findUnique({
            where: { id: candidate.auctionId },
            select: {
              format: true,
              mode: true,
              status: true,
              phase: true,
              currentSetNumber: true,
            },
          });
          if (
            !auction ||
            !isSharedAuctionSchedulerEligible(
              auction, 'BIDDING',
            )
          ) {
            return null;
          }

          await tx.$queryRaw`
            SELECT "id"
            FROM "AuctionPlayer"
            WHERE "id" = ${candidate.id}
            FOR UPDATE
          `;

          const livePlayer = await tx.auctionPlayer.findFirst({
            where: {
              id: candidate.id,
              auctionId: candidate.auctionId,
              status: 'LIVE',
              biddingEndsAt: { lte: new Date() },
            },
          });
          if (!livePlayer) {
            return null;
          }

          if (
            auction.currentSetNumber != null &&
            livePlayer.setNumber !== auction.currentSetNumber
          ) {
            throw new BadRequestException(
              'The LIVE player does not belong to the current auction set.',
            );
          }

          const highestBid = await tx.bid.findFirst({
            where: {
              auctionId: candidate.auctionId,
              auctionPlayerId: livePlayer.id,
              status: 'VALID',
            },
            orderBy: [
              { amount: 'desc' },
              { createdAt: 'asc' },
              { id: 'asc' },
            ],
          });

          let winningTeam = null;
          if (!highestBid) {
            await this.validateAutomaticUnsoldSettlement(
              tx,
              auction,
              candidate.auctionId,
              livePlayer.id,
            );

            const unsoldUpdate = await tx.auctionPlayer.updateMany({
              where: {
                id: livePlayer.id,
                auctionId: candidate.auctionId,
                status: 'LIVE',
              },
              data: {
                status: 'UNSOLD',
                completedAt: new Date(),
                teamId: null,
                soldPrice: null,
              },
            });
            if (unsoldUpdate.count !== 1) {
              throw new BadRequestException(
                'Could not automatically mark the expired player as UNSOLD.',
              );
            }
          } else {
            await this.validateAutomaticWinningPurchase(
              tx,
              auction,
              candidate.auctionId,
              livePlayer.id,
              highestBid,
            );

            const purseUpdate = await tx.auctionTeam.updateMany({
              where: {
                id: highestBid.teamId,
                auctionId: candidate.auctionId,
                remainingPurse: { gte: highestBid.amount },
              },
              data: { remainingPurse: { decrement: highestBid.amount } },
            });
            if (purseUpdate.count !== 1) {
              throw new BadRequestException(
                'The winning team does not have enough remaining purse.',
              );
            }

            const soldUpdate = await tx.auctionPlayer.updateMany({
              where: {
                id: livePlayer.id,
                auctionId: candidate.auctionId,
                status: 'LIVE',
              },
              data: {
                status: 'SOLD',
                completedAt: new Date(),
                teamId: highestBid.teamId,
                soldPrice: highestBid.amount,
              },
            });
            if (soldUpdate.count !== 1) {
              throw new BadRequestException(
                'Could not automatically sell the expired player.',
              );
            }

            // Complete eligible full squads inside the same
            // transaction, before queue progression.
            // Legacy auctions retain their existing behaviour.
            await this.completeAutomaticWinningSquad(
              tx,
              auction,
              candidate.auctionId,
              highestBid.teamId,
              livePlayer.id,
            );

            winningTeam = await tx.auctionTeam.findUnique({
              where: { id: highestBid.teamId },
            });
          }

          const settledPlayer = await tx.auctionPlayer.findUnique({
            where: { id: livePlayer.id },
            include: { player: true, team: true },
          });
          if (!settledPlayer) {
            throw new BadRequestException(
              'Could not load the automatically settled player.',
            );
          }

          const allowNewPlayerActivation =
            await this.evaluateAutomaticSettlementLifecycle(
              tx,
              auction,
              candidate.auctionId,
              livePlayer.id,
            );

          if (!allowNewPlayerActivation) {
            return {
              settledPlayer,
              winningTeam,
              nextPlayer: null,
              nextSetPreparation: null,
              auctionCompleted: false,
            };
          }

          const existingLivePlayer = await tx.auctionPlayer.findFirst({
            where: {
              auctionId: candidate.auctionId,
              status: 'LIVE',
            },
          });
          if (existingLivePlayer) {
            return {
              settledPlayer,
              winningTeam,
              nextPlayer: null,
              nextSetPreparation: null,
              auctionCompleted: false,
            };
          }

          const nextPlayer = await tx.auctionPlayer.findFirst({
            where: {
              auctionId: candidate.auctionId,
              status: 'QUEUED',
            },
            orderBy: { queueOrder: 'asc' },
          });

          const transition = planFreshSquadQueueProgression(
            auction.currentSetNumber == null
              ? 'ALL_PLAYERS'
              : 'SET_WISE',
            auction.currentSetNumber ?? null,
            nextPlayer,
            new Date(),
          );

          if (!nextPlayer) {
            assertLegacyAutomaticCompletionAllowed(auction);

            if (transition.phase !== 'FINISHED') {
              throw new ConflictException(
                'Invalid shared completion transition.',
              );
            }

            const remainingPlayers = await tx.auctionPlayer.count({
              where: {
                auctionId: candidate.auctionId,
                status: { in: ['QUEUED', 'LIVE'] },
              },
            });
            const completion =
              remainingPlayers === 0
                ? await tx.auction.updateMany({
                    where: {
                      id: candidate.auctionId,
                      status: 'ACTIVE',
                    },
                    data: { status: 'COMPLETED', phase: 'FINISHED' },
                  })
                : { count: 0 };

            return {
              settledPlayer,
              winningTeam,
              nextPlayer: null,
              nextSetPreparation: null,
              auctionCompleted: completion.count === 1,
            };
          }

          if (auction.currentSetNumber != null) {
            if (
              nextPlayer.setNumber == null ||
              nextPlayer.setNumber < auction.currentSetNumber
            ) {
              throw new BadRequestException(
                'The next queued player has invalid auction set metadata.',
              );
            }

            if (nextPlayer.setNumber > auction.currentSetNumber) {
              if (
                transition.phase !== 'SET_PREPARATION' ||
                !transition.preparationEndsAt ||
                transition.currentSetNumber !== nextPlayer.setNumber
              ) {
                throw new ConflictException(
                  'Invalid shared next-set transition.',
                );
              }

              const preparationEndsAt =
                transition.preparationEndsAt;

              const nextSetPreparation = {
                currentSetNumber: nextPlayer.setNumber,
                preparationEndsAt,
              };

              const preparationUpdate = await tx.auction.updateMany({
                where: {
                  id: candidate.auctionId,
                  status: 'ACTIVE',
                  phase: 'BIDDING',
                  currentSetNumber: auction.currentSetNumber,
                },
                data: {
                  phase: 'SET_PREPARATION',
                  ...nextSetPreparation,
                },
              });

              if (preparationUpdate.count !== 1) {
                throw new ConflictException(
                  'The auction state changed during next-set preparation.',
                );
              }

              return {
                settledPlayer,
                winningTeam,
                nextPlayer: null,
                nextSetPreparation,
                auctionCompleted: false,
              };
            }
          }

          if (
            transition.phase !== 'BIDDING' ||
            transition.livePlayerId !== nextPlayer.id ||
            !transition.biddingStartedAt ||
            !transition.biddingEndsAt
          ) {
            throw new ConflictException(
              'Invalid shared next-player transition.',
            );
          }

          const nextStartTime = transition.biddingStartedAt;
          const nextEndTime = transition.biddingEndsAt;
          const nextPlayerUpdate = await tx.auctionPlayer.updateMany({
            where: {
              id: nextPlayer.id,
              auctionId: candidate.auctionId,
              status: 'QUEUED',
            },
            data: {
              status: 'LIVE',
              biddingStartedAt: nextStartTime,
              biddingEndsAt: nextEndTime,
            },
          });
          if (nextPlayerUpdate.count !== 1) {
            throw new BadRequestException(
              'Could not automatically start the next queued player.',
            );
          }

          await tx.auction.updateMany({
            where: {
              id: candidate.auctionId,
              status: 'ACTIVE',
            },
            data: { phase: 'BIDDING' },
          });

          const activatedPlayer = await tx.auctionPlayer.findUnique({
            where: { id: nextPlayer.id },
            include: { player: true, team: true },
          });

          return {
            settledPlayer,
            winningTeam,
            nextPlayer: activatedPlayer,
            nextSetPreparation: null,
            auctionCompleted: false,
          };
        });

        if (!outcome) {
          continue;
        }

        if (outcome.settledPlayer.status === 'SOLD' && outcome.winningTeam) {
          this.auctionsGateway.emitPlayerSold(candidate.auctionId, {
            player: outcome.settledPlayer.player,
            team: outcome.winningTeam,
            soldPrice: outcome.settledPlayer.soldPrice,
            result: {
              id: outcome.settledPlayer.id,
              status: outcome.settledPlayer.status,
              queueOrder: outcome.settledPlayer.queueOrder,
              setNumber: outcome.settledPlayer.setNumber,
              setCode: outcome.settledPlayer.setCode,
              setAssignmentSource: outcome.settledPlayer.setAssignmentSource,
              completedAt: outcome.settledPlayer.completedAt,
              basePrice: outcome.settledPlayer.basePrice,
              soldPrice: outcome.settledPlayer.soldPrice,
              player: outcome.settledPlayer.player,
              team: outcome.winningTeam,
            },
          });
          this.auctionsGateway.emitTeamUpdated(candidate.auctionId, {
            teamName: outcome.winningTeam.teamName,
            remainingPurse: outcome.winningTeam.remainingPurse,
            team: outcome.winningTeam,
          });
        } else {
          this.auctionsGateway.emitPlayerUnsold(candidate.auctionId, {
            player: outcome.settledPlayer,
          });
        }

        if (outcome.nextPlayer) {
          this.auctionsGateway.emitPlayerLive(candidate.auctionId, {
            phase: 'BIDDING',
            player: outcome.nextPlayer,
            biddingEndsAt: outcome.nextPlayer.biddingEndsAt,
          });
        }

        if (outcome.nextSetPreparation) {
          this.auctionsGateway.emitAuctionStatus(candidate.auctionId, {
            status: 'ACTIVE',
            phase: 'SET_PREPARATION',
            auction: {
              id: candidate.auctionId,
              status: 'ACTIVE',
              phase: 'SET_PREPARATION',
              ...outcome.nextSetPreparation,
            },
          });
        }

        if (outcome.auctionCompleted) {
          this.auctionsGateway.emitAuctionStatus(candidate.auctionId, {
            status: 'COMPLETED',
            phase: 'FINISHED',
            auction: {
              id: candidate.auctionId,
              status: 'COMPLETED',
              phase: 'FINISHED',
            },
          });
        }
      } catch (error) {
        if (this.isAuctionConcurrencyConflict(error)) {
          this.logger.warn(
            `Automatic expiry deferred due to database contention for auction player ${candidate.id}.`,
          );
          continue;
        }

        const message =
          error instanceof Error
            ? error.stack ?? error.message
            : String(error);

        this.logger.error(
          `Automatic expiry failed for auction player ${candidate.id}: ${message}`,
        );
      }
    }
  }


}
