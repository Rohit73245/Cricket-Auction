import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { readFileSync } from 'node:fs';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import { AuctionsService } from './auctions.service.js';

import {
  enterFreshSquadFinalReview,
  type FinalReviewEntryResult,
} from './shared-auction-final-review-prisma.js';

vi.mock('./shared-auction-final-review-prisma.js', () => ({
  enterFreshSquadFinalReview: vi.fn(),
}));

type Harness = {
  evaluateAutomaticSettlementLifecycle(
    tx: Prisma.TransactionClient,
    auction: {
      format: string | null;
      mode: string;
    },
    auctionId: string,
    settledPlayerId: string,
  ): Promise<boolean>;
};

const service = Object.create(
  AuctionsService.prototype,
) as Harness;

const tx = {} as Prisma.TransactionClient;

const auctionId = 'auction-1';
const playerId = 'player-1';

const adapter = vi.mocked(enterFreshSquadFinalReview);

function run(
  format: string | null = 'FRESH_SQUAD',
  mode = 'EXISTING_LEAGUE',
) {
  return service.evaluateAutomaticSettlementLifecycle(
    tx,
    { format, mode },
    auctionId,
    playerId,
  );
}

function finalReview(
  action:
    | 'ENTER_FINAL_REVIEW'
    | 'ALREADY_IN_FINAL_REVIEW' = 'ENTER_FINAL_REVIEW',
): Extract<
  FinalReviewEntryResult,
  { phase: 'FINAL_REVIEW' }
> {
  return {
    action,
    allowNewPlayerActivation: false,
    auctionId,
    phase: 'FINAL_REVIEW',
    finalReviewStartedAt: '2026-12-30T09:00:00.000Z',
    finalReviewEndsAt: '2026-12-30T09:01:00.000Z',
    durationMs: 60_000,
  };
}

describe('Automatic settlement lifecycle service', () => {
  beforeEach(() => {
    vi.resetAllMocks();

    adapter.mockResolvedValue({
      action: 'CONTINUE',
      allowNewPlayerActivation: true,
    });
  });

  it('uses the original transaction and settled player', async () => {
    await expect(run()).resolves.toBe(true);

    expect(adapter).toHaveBeenCalledExactlyOnceWith(
      tx,
      auctionId,
      {
        kind: 'POST_SETTLEMENT',
        settledPlayerId: playerId,
      },
    );
  });

  it.each([
    'EXISTING_LEAGUE',
    'CUSTOM',
  ])('preserves legacy progression for %s', async mode => {
    await expect(run(null, mode)).resolves.toBe(true);

    expect(adapter).not.toHaveBeenCalled();
  });

  it.each([
    ['FRESH_SQUAD', 'CUSTOM'],
    ['OFFICIAL_RETENTION', 'EXISTING_LEAGUE'],
    ['CUSTOM_RETENTION', 'EXISTING_LEAGUE'],
    ['CUSTOM_RETENTION', 'CUSTOM'],
    ['UNKNOWN', 'EXISTING_LEAGUE'],
  ])(
    'rejects unsupported format %s in mode %s',
    async (format, mode) => {
      await expect(run(format, mode))
        .rejects.toThrow(
          'Unsupported automatic settlement lifecycle format',
        );

      expect(adapter).not.toHaveBeenCalled();
    },
  );

  it.each([
    'ENTER_FINAL_REVIEW',
    'ALREADY_IN_FINAL_REVIEW',
  ] as const)(
    'blocks new player activation for %s',
    async action => {
      adapter.mockResolvedValue(finalReview(action));

      await expect(run()).resolves.toBe(false);
    },
  );

  it('rejects unresolved obligations after settlement', async () => {
    adapter.mockResolvedValue({
      action: 'RESOLVE_OUTSTANDING',
      allowNewPlayerActivation: false,
    });

    await expect(run()).rejects.toThrow(
      'Unexpected outstanding obligation',
    );
  });

  it('propagates lifecycle failure to the transaction caller', async () => {
    const failure = new Error('Lifecycle failed');

    adapter.mockRejectedValue(failure);

    await expect(run()).rejects.toBe(failure);
  });

  it('rejects final review belonging to another auction', async () => {
    adapter.mockResolvedValue({
      ...finalReview(),
      auctionId: 'another-auction',
    });

    await expect(run()).rejects.toThrow(
      'Invalid settlement final review result',
    );
  });

  it.each([
    {
      action: 'CONTINUE',
      allowNewPlayerActivation: false,
    },
    {
      action: 'UNKNOWN',
      allowNewPlayerActivation: true,
    },
    {
      ...finalReview(),
      allowNewPlayerActivation: true,
    },
    {
      ...finalReview(),
      phase: 'BIDDING',
    },
  ])('rejects malformed lifecycle result %#', async result => {
    adapter.mockResolvedValue(
      result as FinalReviewEntryResult,
    );

    await expect(run()).rejects.toThrow();
  });
});

describe('Settlement lifecycle source ordering', () => {
  const source = readFileSync(
    new URL('./auctions.service.ts', import.meta.url),
    'utf8',
  );

  const scheduler = source.slice(
    source.indexOf('async processExpiredBiddingTimers('),
  );

  const lifecycle = scheduler.indexOf(
    'await this.evaluateAutomaticSettlementLifecycle(',
  );

  it('contains one shared lifecycle invocation', () => {
    expect(lifecycle).toBeGreaterThan(-1);

    expect(
      scheduler.match(
        /await this\.evaluateAutomaticSettlementLifecycle\(/g,
      ),
    ).toHaveLength(1);
  });

  it('evaluates lifecycle after the UNSOLD update', () => {
    const unsold = scheduler.indexOf(
      'if (unsoldUpdate.count !== 1)',
    );

    expect(unsold).toBeGreaterThan(-1);
    expect(lifecycle).toBeGreaterThan(unsold);
  });

  it('evaluates lifecycle after SOLD and squad completion', () => {
    const sold = scheduler.indexOf(
      'if (soldUpdate.count !== 1)',
    );

    const completion = scheduler.indexOf(
      'await this.completeAutomaticWinningSquad(',
    );

    expect(sold).toBeGreaterThan(-1);
    expect(completion).toBeGreaterThan(sold);
    expect(lifecycle).toBeGreaterThan(completion);
  });

  it('evaluates lifecycle before selecting the next player', () => {
    const next = scheduler.indexOf(
      'const nextPlayer = await tx.auctionPlayer.findFirst',
    );

    expect(next).toBeGreaterThan(lifecycle);
  });

  it('returns without activation or legacy closure when blocked', () => {
    const guard = scheduler.indexOf(
      'if (!allowNewPlayerActivation)',
    );

    const next = scheduler.indexOf(
      'const existingLivePlayer =',
    );

    expect(guard).toBeGreaterThan(lifecycle);
    expect(next).toBeGreaterThan(guard);

    const block = scheduler.slice(guard, next);

    expect(block).toContain('return {');
    expect(block).toContain('nextPlayer: null');
    expect(block).toContain('nextSetPreparation: null');
    expect(block).toContain('auctionCompleted: false');
  });

  it('preserves formatted scheduler restrictions', () => {
    expect(
      scheduler.slice(0, lifecycle),
    ).toContain('format: null,');

    expect(
      scheduler.slice(0, lifecycle),
    ).toContain('isSharedAuctionSchedulerEligible(');

    expect(
      scheduler.slice(lifecycle),
    ).toContain('assertLegacyAutomaticCompletionAllowed(auction)');
  });
});
