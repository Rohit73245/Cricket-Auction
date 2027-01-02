import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../../generated/prisma/client.js';
import {
  processExpiredRtmDecisions,
  type RtmExpiryOutcome,
} from './custom-retention-rtm-expiry.js';

describe('RTM expiry post-commit publication', () => {
  const candidates = [
    { auctionId: 'auction-1', auctionPlayerId: 'player-1' },
    { auctionId: 'auction-2', auctionPlayerId: 'player-2' },
  ];

  const first: RtmExpiryOutcome = {
    kind: 'SKIPPED',
    auctionId: 'auction-1',
    auctionPlayerId: 'player-1',
    reason: 'NOT_EXPIRED',
  };

  const second: RtmExpiryOutcome = {
    kind: 'SKIPPED',
    auctionId: 'auction-2',
    auctionPlayerId: 'player-2',
    reason: 'ALREADY_RESOLVED',
  };

  function client(transaction: ReturnType<typeof vi.fn>) {
    return {
      $transaction: transaction,
      auctionCustomRetentionRtmDecision: {
        findMany: vi.fn().mockResolvedValue(candidates),
      },
    } as unknown as Pick<
      PrismaClient,
      '$transaction' | 'auctionCustomRetentionRtmDecision'
    >;
  }

  it('publishes each outcome after its transaction resolves', async () => {
    const order: string[] = [];

    const transaction = vi.fn()
      .mockImplementationOnce(async () => {
        order.push('commit-1');
        return first;
      })
      .mockImplementationOnce(async () => {
        order.push('commit-2');
        return second;
      });

    const afterCommit = vi.fn(async () => {
      order.push('publish');
    });

    const result = await processExpiredRtmDecisions(
      client(transaction),
      {
        afterSettlement: vi.fn(),
        afterCommit,
      },
    );

    expect(result).toEqual([first, second]);

    expect(order).toEqual([
      'commit-1',
      'publish',
      'commit-2',
      'publish',
    ]);

    expect(afterCommit).toHaveBeenNthCalledWith(1, first);
    expect(afterCommit).toHaveBeenNthCalledWith(2, second);
  });

  it('preserves earlier publication if a later transaction fails', async () => {
    const transaction = vi.fn()
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new Error('transaction failed'));

    const afterCommit = vi.fn();

    await expect(
      processExpiredRtmDecisions(client(transaction), {
        afterSettlement: vi.fn(),
        afterCommit,
      }),
    ).rejects.toThrow('transaction failed');

    expect(afterCommit).toHaveBeenCalledExactlyOnceWith(first);
  });

  it('does not publish an uncommitted transaction', async () => {
    const transaction = vi.fn()
      .mockRejectedValueOnce(new Error('rollback'));

    const afterCommit = vi.fn();

    await expect(
      processExpiredRtmDecisions(client(transaction), {
        afterSettlement: vi.fn(),
        afterCommit,
      }),
    ).rejects.toThrow('rollback');

    expect(afterCommit).not.toHaveBeenCalled();
  });

  it('preserves compatibility without a publication callback', async () => {
    const transaction = vi.fn()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);

    await expect(
      processExpiredRtmDecisions(client(transaction), {
        afterSettlement: vi.fn(),
      }),
    ).resolves.toEqual([first, second]);
  });
});
