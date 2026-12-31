import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../../generated/prisma/client.js';

vi.mock('./fresh-squad-bound-snapshot.js', () => ({
  loadBoundFinalReviewFreshSquadSnapshots: vi.fn(),
  loadBoundLiveFreshSquadSnapshots: vi.fn(),
  loadBoundPausedFreshSquadSnapshots: vi.fn(),
}));

import {
  loadBoundFinalReviewFreshSquadSnapshots,
  loadBoundLiveFreshSquadSnapshots,
  loadBoundPausedFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  readLockedFinalReviewReauctionEligibility,
} from './fresh-squad-reauction-eligibility-prisma.js';

const auctionId = '10000000-0000-4000-8000-000000000001';

describe('Final review reauction accounting entry point', () => {
  function fixture() {
    vi.clearAllMocks();

    const now = Date.now();

    const auction = {
      id: auctionId,
      format: 'FRESH_SQUAD',
      mode: 'EXISTING_LEAGUE',
      status: 'ACTIVE',
      phase: 'FINAL_REVIEW',
      configurationLockedAt: new Date(now - 180000),
      queueFinalizedAt: new Date(now - 120000),
      finalReviewStartedAt: new Date(now - 1000),
      finalReviewEndsAt: new Date(now + 59000),
      currentSetNumber: null as number | null,
      emergencyPausedAt: null as Date | null,
      emergencyPauseRemainingMs: null,
      emergencyPausePhase: null,
      emergencyPausePlayerId: null,
      preparationEndsAt: null as Date | null,
    };

    const loader = vi.mocked(
      loadBoundFinalReviewFreshSquadSnapshots,
    );

    loader.mockResolvedValue(
      {} as Awaited<ReturnType<typeof loader>>,
    );

    const findUnique = vi.fn().mockResolvedValue(auction);

    const tx = {
      auction: { findUnique },
    } as unknown as Prisma.TransactionClient;

    return { auction, loader, findUnique, tx };
  }

  it('rejects an invalid auction identifier before loading snapshots',
    async () => {
      const f = fixture();

      await expect(
        readLockedFinalReviewReauctionEligibility(
          f.tx, 'invalid',
        ),
      ).rejects.toThrow();

      expect(f.loader).not.toHaveBeenCalled();
      expect(f.findUnique).not.toHaveBeenCalled();
    });

  it('fails closed when the bound snapshot cannot be verified',
    async () => {
      const f = fixture();

      f.loader.mockRejectedValueOnce(
        new Error('snapshot verification failed'),
      );

      await expect(
        readLockedFinalReviewReauctionEligibility(
          f.tx, auctionId,
        ),
      ).rejects.toThrow('snapshot verification failed');

      expect(f.findUnique).not.toHaveBeenCalled();
      expect(
        loadBoundLiveFreshSquadSnapshots,
      ).not.toHaveBeenCalled();

      expect(
        loadBoundPausedFreshSquadSnapshots,
      ).not.toHaveBeenCalled();
    });

  it.each([
    'BIDDING',
    'SET_PREPARATION',
    'FINISHED',
    'IDLE',
  ])('rejects phase %s', async phase => {
    const f = fixture();
    f.auction.phase = phase;

    await expect(
      readLockedFinalReviewReauctionEligibility(
        f.tx, auctionId,
      ),
    ).rejects.toThrow('invalid exhausted auction state');

    expect(f.loader).toHaveBeenCalledWith(
      f.tx, auctionId,
    );
  });

  it.each([
    'PAUSED',
    'DRAFT',
    'COMPLETED',
  ])('rejects status %s', async status => {
    const f = fixture();
    f.auction.status = status;

    await expect(
      readLockedFinalReviewReauctionEligibility(
        f.tx, auctionId,
      ),
    ).rejects.toThrow('invalid exhausted auction state');
  });

  it('rejects a noncanonical final review duration',
    async () => {
      const f = fixture();

      f.auction.finalReviewEndsAt = new Date(
        f.auction.finalReviewStartedAt.getTime() + 59999,
      );

      await expect(
        readLockedFinalReviewReauctionEligibility(
          f.tx, auctionId,
        ),
      ).rejects.toThrow('invalid exhausted auction state');
    });

  it('rejects a future final review start', async () => {
    const f = fixture();

    f.auction.finalReviewStartedAt =
      new Date(Date.now() + 60000);

    f.auction.finalReviewEndsAt = new Date(
      f.auction.finalReviewStartedAt.getTime() + 60000,
    );

    await expect(
      readLockedFinalReviewReauctionEligibility(
        f.tx, auctionId,
      ),
    ).rejects.toThrow('invalid exhausted auction state');
  });

  it('rejects final review before queue finalization',
    async () => {
      const f = fixture();

      f.auction.finalReviewStartedAt = new Date(
        f.auction.queueFinalizedAt.getTime() - 1,
      );

      f.auction.finalReviewEndsAt = new Date(
        f.auction.finalReviewStartedAt.getTime() + 60000,
      );

      await expect(
        readLockedFinalReviewReauctionEligibility(
          f.tx, auctionId,
        ),
      ).rejects.toThrow('invalid exhausted auction state');
    });

  it('rejects a remaining active set', async () => {
    const f = fixture();
    f.auction.currentSetNumber = 1;

    await expect(
      readLockedFinalReviewReauctionEligibility(
        f.tx, auctionId,
      ),
    ).rejects.toThrow('invalid exhausted auction state');
  });

  it('rejects remaining emergency pause metadata',
    async () => {
      const f = fixture();
      f.auction.emergencyPausedAt = new Date();

      await expect(
        readLockedFinalReviewReauctionEligibility(
          f.tx, auctionId,
        ),
      ).rejects.toThrow('invalid exhausted auction state');
    });

  it('rejects a remaining preparation deadline',
    async () => {
      const f = fixture();

      f.auction.preparationEndsAt =
        new Date(Date.now() + 30000);

      await expect(
        readLockedFinalReviewReauctionEligibility(
          f.tx, auctionId,
        ),
      ).rejects.toThrow('invalid exhausted auction state');
    });
});
