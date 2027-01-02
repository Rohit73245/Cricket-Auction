import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../../generated/prisma/client.js';

import {
  openStoredRtmDecision,
  advanceStoredRtmDecision,
  decodeStoredRtmDecision,
} from './custom-retention-rtm-store.js';

const binding = {
  auctionId: 'auction-1',
  auctionPlayerId: 'player-1',
  acceptedBidId: 'bid-1',
  originDigest: 'a'.repeat(64),
};

const startInput = {
  ...binding,
  formerTeamId: 'former',
  highestBidderTeamId: 'bidder',
  highestBidPrice: '100.00',
};

function fixture() {
  const row = {
    ...binding,
    formerTeamId: 'former',
    highestBidderTeamId: 'bidder',
    initialPrice: new Prisma.Decimal('100.00'),
    currentPrice: new Prisma.Decimal('100.00'),
    phase: 'FORMER_TEAM_EXERCISE',
    revision: 0,
    createdAtMs: 1000n,
    openedAtMs: 1000n,
    deadlineAtMs: 16000n,
    outcome: null,
    winningTeamId: null,
    settledAt: null,
  };

  const mock = {
    $queryRaw: vi.fn()
      .mockResolvedValueOnce([{ id: binding.auctionId }])
      .mockResolvedValueOnce([{ nowMs: 2000n }]),
    auctionCustomRetentionRtmDecision: {
      findUnique: vi.fn(async () => row),
      createMany: vi.fn(async () => ({ count: 1 })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  };

  const tx = mock as unknown as Prisma.TransactionClient;
  const authorize = vi.fn(async () => undefined);

  return { row, mock, tx, authorize };
}

describe('Persistent RTM state adapter', () => {
  it('decodes exact monetary values and database timestamps', () => {
    const f = fixture();
    const state = decodeStoredRtmDecision(f.row);

    expect(state.currentPrice).toBe('100.00');
    expect(state.openedAtMs).toBe(1000);
    expect(state.deadlineAtMs).toBe(16000);
    expect(state.revision).toBe(0);
  });

  it('creates the first decision using the database clock', async () => {
    const f = fixture();

    const state = await openStoredRtmDecision(
      f.tx, startInput, f.authorize,
    );

    expect(f.authorize).toHaveBeenCalledOnce();
    expect(state.revision).toBe(0);
    expect(state.deadlineAtMs).toBe(17000);

    expect(
      f.mock.auctionCustomRetentionRtmDecision.createMany,
    ).toHaveBeenCalledOnce();
  });

  it('does not persist an unauthorized opening', async () => {
    const f = fixture();

    const reject = vi.fn(async () => {
      throw new Error('authorization denied');
    });

    await expect(
      openStoredRtmDecision(f.tx, startInput, reject),
    ).rejects.toThrow('authorization denied');

    expect(
      f.mock.auctionCustomRetentionRtmDecision.createMany,
    ).not.toHaveBeenCalled();
  });

  it('advances the decision under its expected revision', async () => {
    const f = fixture();

    const state = await advanceStoredRtmDecision(
      f.tx,
      binding,
      {
        kind: 'EXERCISE',
        actorTeamId: 'former',
        expectedRevision: 0,
      },
      f.authorize,
    );

    expect(state.phase).toBe('HIGHEST_BIDDER_FINAL_PRICE');
    expect(state.revision).toBe(1);
    expect(state.deadlineAtMs).toBe(17000);

    expect(
      f.mock.auctionCustomRetentionRtmDecision.updateMany,
    ).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        revision: 0,
        phase: 'FORMER_TEAM_EXERCISE',
        settledAt: null,
      }),
      data: expect.objectContaining({
        revision: 1,
        phase: 'HIGHEST_BIDDER_FINAL_PRICE',
      }),
    }));
  });

  it('rejects stale revisions before attempting a write', async () => {
    const f = fixture();

    await expect(
      advanceStoredRtmDecision(f.tx, binding, {
        kind: 'EXERCISE',
        actorTeamId: 'former',
        expectedRevision: 1,
      }, f.authorize),
    ).rejects.toThrow('stale or unavailable decision binding');

    expect(f.authorize).not.toHaveBeenCalled();

    expect(
      f.mock.auctionCustomRetentionRtmDecision.updateMany,
    ).not.toHaveBeenCalled();
  });

  it('rejects a changed authoritative origin binding', async () => {
    const f = fixture();

    await expect(
      advanceStoredRtmDecision(f.tx, {
        ...binding,
        originDigest: 'b'.repeat(64),
      }, {
        kind: 'EXERCISE',
        actorTeamId: 'former',
        expectedRevision: 0,
      }, f.authorize),
    ).rejects.toThrow('stale or unavailable decision binding');

    expect(
      f.mock.auctionCustomRetentionRtmDecision.updateMany,
    ).not.toHaveBeenCalled();
  });

  it('rejects a failed compare-and-swap update', async () => {
    const f = fixture();

    f.mock.auctionCustomRetentionRtmDecision.updateMany
      .mockResolvedValueOnce({ count: 0 });

    await expect(
      advanceStoredRtmDecision(f.tx, binding, {
        kind: 'EXERCISE',
        actorTeamId: 'former',
        expectedRevision: 0,
      }, f.authorize),
    ).rejects.toThrow('concurrent revision update rejected');
  });
});
