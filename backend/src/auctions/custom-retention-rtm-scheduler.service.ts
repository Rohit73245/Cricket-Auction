import { Inject, Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '../prisma.service.js';
import { AuctionsGateway } from './auctions.gateway.js';
import {
  processExpiredRtmDecisions,
  type RtmExpiryOutcome,
} from './custom-retention-rtm-expiry.js';
import {
  resolveFullyCustomisedLiveRules,
} from './fully-customised-live-rules.js';
import {
  advanceQueueAfterRtmSettlement,
} from './custom-retention-rtm-api.service.js';

/**
 * System-only scheduler for expired Custom Retention RTM decision windows.
 *
 * Invoked from the single shared `AuctionsService.processAuctionTimers` cron
 * job (preserving the single-auction-cron architecture invariant).
 * Remains safely inert unless `RTM_SCHEDULER_ENABLED === 'true'` so it never
 * queries unmigrated databases before owner-authorized activation.
 * Publishes realtime events strictly after each per-decision Serializable
 * transaction commits.
 */
@Injectable()
export class CustomRetentionRtmSchedulerService {
  private readonly logger = new Logger(CustomRetentionRtmSchedulerService.name);
  private running = false;

  constructor(
    @Inject(PrismaService)
    private readonly prisma: PrismaService,
    @Inject(AuctionsGateway)
    private readonly gateway: AuctionsGateway,
  ) {}

  async handleExpiredRtmTick(): Promise<void> {
    if (process.env.RTM_SCHEDULER_ENABLED !== 'true') {
      return;
    }

    await this.runExpiryBatch();
  }

  async runExpiryBatch(batchLimit = 10): Promise<readonly RtmExpiryOutcome[]> {
    if (this.running) {
      return [];
    }

    this.running = true;
    try {
      const outcomes = await processExpiredRtmDecisions(this.prisma, {
        batchLimit,
        loadCustomRules: resolveFullyCustomisedLiveRules,
        afterSettlement: advanceQueueAfterRtmSettlement,
        afterCommit: outcome => {
          try {

        if (outcome.kind === 'ADVANCED_TO_MATCH') {
          this.gateway.emitRtmEvent(outcome.decision.auctionId, {
            kind: 'RTM_ADVANCED_TO_MATCH',
            auctionId: outcome.decision.auctionId,
            auctionPlayerId: outcome.decision.auctionPlayerId,
            decision: outcome.decision,
          });
        } else if (outcome.kind === 'SETTLED_EXPIRED') {
          this.gateway.emitRtmEvent(outcome.decision.auctionId, {
            kind: 'RTM_SETTLED_EXPIRED',
            auctionId: outcome.decision.auctionId,
            auctionPlayerId: outcome.decision.auctionPlayerId,
            decision: outcome.decision,
            settlement: outcome.settlement,
          });
        }
          } catch (error) {
            this.logger.warn(
              `Committed RTM event publication failed: ${
                error instanceof Error
                  ? error.message
                  : 'unknown error'
              }`,
            );
          }
        },

      });

      return outcomes;
    } catch (error) {
      this.logger.warn(
        `RTM expiry tick deferred: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      return [];
    } finally {
      this.running = false;
    }
  }
}
