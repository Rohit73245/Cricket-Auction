import { AuctionsService as UnsoldService } from './auctions.service.js';
import type { Prisma as UnsoldPrisma } from '../../generated/prisma/client.js';
import {
  validateOfficialFreshSquadUnsoldTransaction as unsoldValidator,
} from './shared-auction-transactional-bid.js';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '../../generated/prisma/client.js';
import { AuctionsService } from './auctions.service.js';
import {
  validateOfficialFreshSquadSettlementTransaction,
} from './shared-auction-transactional-bid.js';

vi.mock('./shared-auction-transactional-bid.js', () => ({
  validateOfficialFreshSquadBidTransaction: vi.fn(),
  validateOfficialFreshSquadSettlementTransaction: vi.fn(),
  validateOfficialFreshSquadUnsoldTransaction: vi.fn(),
}));

type SettlementHarness = {
  validateAutomaticWinningPurchase(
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
  ): Promise<void>;
};

describe('formatted settlement service safeguard', () => {
  const service = Object.create(
    AuctionsService.prototype,
  ) as SettlementHarness;

  const tx = {} as Prisma.TransactionClient;

  const auction = {
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
  };

  const winningBid = {
    teamId: 'team-1',
    amount: new Prisma.Decimal('100.00'),
  };

  const validator = vi.mocked(
    validateOfficialFreshSquadSettlementTransaction,
  );

  beforeEach(() => {
    vi.resetAllMocks();
    validator.mockResolvedValue(10000n);
  });

  function validate(
    state: {
      format: string | null;
      mode?: string | null;
    } = auction,
    bid = winningBid,
  ) {
    return service.validateAutomaticWinningPurchase(
      tx,
      state,
      'auction-1',
      'player-1',
      bid,
    );
  }

  it('preserves legacy settlement without formatted validation', async () => {
    await expect(
      validate({ format: null }),
    ).resolves.toBeUndefined();

    expect(validator).not.toHaveBeenCalled();
  });

  it('validates official Fresh Squad settlement', async () => {
    await expect(validate()).resolves.toBeUndefined();

    expect(validator).toHaveBeenCalledExactlyOnceWith(
      tx,
      {
        auctionId: 'auction-1',
        auctionPlayerId: 'player-1',
        teamId: 'team-1',
        amount: 100,
      },
    );
  });

  it.each([
    { format: 'OFFICIAL_RETENTION', mode: 'EXISTING_LEAGUE' },
    { format: 'CUSTOM_RETENTION', mode: 'EXISTING_LEAGUE' },
    { format: 'FRESH_SQUAD', mode: 'FULLY_CUSTOMISED' },
    { format: 'FRESH_SQUAD', mode: null },
    { format: 'UNKNOWN', mode: 'EXISTING_LEAGUE' },
  ])('rejects unsupported formatted settlement: %j', async state => {
    await expect(validate(state)).rejects.toThrow(
      'Unsupported formatted auction settlement.',
    );

    expect(validator).not.toHaveBeenCalled();
  });

  it('rejects settlement when transactional validation fails', async () => {
    validator.mockRejectedValueOnce(
      new Error('Invalid winning team'),
    );

    await expect(validate()).rejects.toThrow(
      'Settlement rejected by verified auction rules.',
    );
  });

  it('preserves an exact fractional monetary amount', async () => {
    validator.mockResolvedValueOnce(10001n);

    await expect(
      validate(auction, {
        ...winningBid,
        amount: new Prisma.Decimal('100.01'),
      }),
    ).resolves.toBeUndefined();

    expect(validator).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ amount: 100.01 }),
    );
  });

  it('rejects a persisted amount that would silently round', async () => {
    await expect(
      validate(auction, {
        ...winningBid,
        amount: new Prisma.Decimal('100.00000000000000001'),
      }),
    ).rejects.toThrow(
      'Settlement rejected by verified auction rules.',
    );

    expect(validator).not.toHaveBeenCalled();
  });

  it('rejects excessive persisted monetary precision', async () => {
    await expect(
      validate(auction, {
        ...winningBid,
        amount: new Prisma.Decimal('100.001'),
      }),
    ).rejects.toThrow(
      'Settlement rejected by verified auction rules.',
    );

    expect(validator).not.toHaveBeenCalled();
  });

  it('rejects a validated amount different from the winning bid', async () => {
    validator.mockResolvedValueOnce(9999n);

    await expect(validate()).rejects.toThrow(
      'Settlement rejected by verified auction rules.',
    );
  });
});


type UnsoldServiceHarness = {
  validateAutomaticUnsoldSettlement(
    tx: UnsoldPrisma.TransactionClient,
    auction: {
      format: string | null;
      mode?: string | null;
    },
    auctionId: string,
    auctionPlayerId: string,
  ): Promise<void>;
};

describe('formatted UNSOLD service safeguards', () => {
  const validator = vi.mocked(unsoldValidator);

  const harness =
    UnsoldService.prototype as unknown as UnsoldServiceHarness;

  const tx = {} as UnsoldPrisma.TransactionClient;

  const official = {
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
  };

  const auctionId = 'unsold-auction';
  const playerId = 'unsold-player';

  beforeEach(() => {
    validator.mockReset();
    validator.mockResolvedValue(undefined);
  });

  it('preserves legacy UNSOLD settlement behavior', async () => {
    await expect(
      harness.validateAutomaticUnsoldSettlement(
        tx, { format: null }, auctionId, playerId,
      ),
    ).resolves.toBeUndefined();

    expect(validator).not.toHaveBeenCalled();
  });

  it('delegates official Fresh Squad UNSOLD validation', async () => {
    await expect(
      harness.validateAutomaticUnsoldSettlement(
        tx, official, auctionId, playerId,
      ),
    ).resolves.toBeUndefined();

    expect(validator).toHaveBeenCalledTimes(1);
  });

  it('preserves the original locked transaction identity', async () => {
    await harness.validateAutomaticUnsoldSettlement(
      tx, official, auctionId, playerId,
    );

    expect(validator.mock.calls[0]?.[0]).toBe(tx);
  });

  it('forwards exact auction and player identifiers', async () => {
    await harness.validateAutomaticUnsoldSettlement(
      tx, official, auctionId, playerId,
    );

    expect(validator).toHaveBeenCalledWith(
      tx,
      {
        auctionId,
        auctionPlayerId: playerId,
      },
    );
  });

  it('rejects unsupported custom Fresh Squad settlement', async () => {
    await expect(
      harness.validateAutomaticUnsoldSettlement(
        tx,
        {
          format: 'FRESH_SQUAD',
          mode: 'FULLY_CUSTOMISED',
        },
        auctionId,
        playerId,
      ),
    ).rejects.toThrow(
      'Unsupported formatted auction settlement.',
    );

    expect(validator).not.toHaveBeenCalled();
  });

  it('rejects unsupported official retention settlement', async () => {
    await expect(
      harness.validateAutomaticUnsoldSettlement(
        tx,
        {
          format: 'OFFICIAL_RETENTION',
          mode: 'EXISTING_LEAGUE',
        },
        auctionId,
        playerId,
      ),
    ).rejects.toThrow(
      'Unsupported formatted auction settlement.',
    );

    expect(validator).not.toHaveBeenCalled();
  });

  it('rejects formatted settlement without an auction mode', async () => {
    await expect(
      harness.validateAutomaticUnsoldSettlement(
        tx,
        { format: 'FRESH_SQUAD' },
        auctionId,
        playerId,
      ),
    ).rejects.toThrow(
      'Unsupported formatted auction settlement.',
    );

    expect(validator).not.toHaveBeenCalled();
  });

  it('fails closed when transactional UNSOLD validation fails', async () => {
    validator.mockRejectedValueOnce(
      new Error('Inventory verification failed'),
    );

    await expect(
      harness.validateAutomaticUnsoldSettlement(
        tx, official, auctionId, playerId,
      ),
    ).rejects.toThrow(
      'UNSOLD settlement rejected by verified auction rules.',
    );

    expect(validator).toHaveBeenCalledTimes(1);
  });
});
