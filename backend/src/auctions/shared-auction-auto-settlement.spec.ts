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
  completeFreshSquadAtMaximum,
} from './shared-auction-auto-completion.js';

vi.mock('./shared-auction-auto-completion.js', () => ({
  completeFreshSquadAtMaximum: vi.fn(),
}));

type Harness = {
  completeAutomaticWinningSquad(
    tx: Prisma.TransactionClient,
    auction: {
      format: string | null;
      mode: string;
    },
    auctionId: string,
    teamId: string,
    settledPlayerId: string,
  ): Promise<void>;
};

const service = Object.create(
  AuctionsService.prototype,
) as Harness;

const tx = {} as Prisma.TransactionClient;

const auctionId = 'auction-1';
const teamId = 'team-1';
const playerId = 'player-1';

const adapter = vi.mocked(completeFreshSquadAtMaximum);

function run(
  format: string | null = 'FRESH_SQUAD',
  mode = 'EXISTING_LEAGUE',
) {
  return service.completeAutomaticWinningSquad(
    tx,
    { format, mode },
    auctionId,
    teamId,
    playerId,
  );
}

describe('Automatic settlement completion service', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    adapter.mockResolvedValue(null);
  });

  it('uses the same transaction and settlement identifiers', async () => {
    await run();

    expect(adapter).toHaveBeenCalledExactlyOnceWith(
      tx,
      auctionId,
      teamId,
      playerId,
    );
  });

  it('allows an eligible squad below its maximum', async () => {
    await expect(run()).resolves.toBeUndefined();

    expect(adapter).toHaveBeenCalledTimes(1);
  });

  it('allows successful automatic completion', async () => {
    adapter.mockResolvedValue({
      auctionId,
      teamId,
      squadCompleted: true,
      squadCompletedAt: '2026-12-30T09:00:00.000Z',
      squadCompletionSource: 'AUTO_MAXIMUM',
      squadSize: 25,
      overseasCount: 8,
    });

    await expect(run()).resolves.toBeUndefined();

    expect(adapter).toHaveBeenCalledTimes(1);
  });

  it.each([
    'EXISTING_LEAGUE',
    'CUSTOM',
  ])(
    'preserves legacy settlement for %s',
    async mode => {
      await expect(run(null, mode))
        .resolves.toBeUndefined();

      expect(adapter).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['FRESH_SQUAD', 'CUSTOM'],
    ['OFFICIAL_RETENTION', 'EXISTING_LEAGUE'],
    ['CUSTOM_RETENTION', 'EXISTING_LEAGUE'],
    ['CUSTOM_RETENTION', 'CUSTOM'],
    ['UNKNOWN', 'EXISTING_LEAGUE'],
  ])(
    'rejects unsupported format %s in mode %s',
    async (format, mode) => {
      await expect(run(format, mode)).rejects.toThrow(
        'Unsupported automatic squad completion format',
      );

      expect(adapter).not.toHaveBeenCalled();
    },
  );

  it('propagates completion failure to the caller', async () => {
    const failure = new Error('Completion failed');

    adapter.mockRejectedValue(failure);

    await expect(run()).rejects.toBe(failure);
  });
});

describe('Automatic settlement source ordering', () => {
  const source = readFileSync(
    new URL('./auctions.service.ts', import.meta.url),
    'utf8',
  );

  const call = source.indexOf(
    'await this.completeAutomaticWinningSquad(',
  );

  it('contains exactly one settlement completion call', () => {
    expect(call).toBeGreaterThan(-1);

    expect(
      source.match(
        /await this\.completeAutomaticWinningSquad\(/g,
      ),
    ).toHaveLength(1);
  });

  it('calls completion only after checking the SOLD update', () => {
    const check = source.lastIndexOf(
      'if (soldUpdate.count !== 1)',
      call,
    );

    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(call);

    expect(source.slice(check, call)).toContain(
      'Could not automatically sell the expired player.',
    );

    expect(source.slice(check, call)).toContain(
      'throw new BadRequestException',
    );
  });

  it('deducts the purse before persisting SOLD and completion', () => {
    const purse = source.lastIndexOf(
      'const purseUpdate = await tx.auctionTeam.updateMany',
      call,
    );

    const sold = source.lastIndexOf(
      'const soldUpdate = await tx.auctionPlayer.updateMany',
      call,
    );

    expect(purse).toBeGreaterThan(-1);
    expect(sold).toBeGreaterThan(purse);
    expect(call).toBeGreaterThan(sold);
  });

  it('awaits completion before reloading the winning team', () => {
    const reload = source.indexOf(
      'winningTeam = await tx.auctionTeam.findUnique',
      call,
    );

    expect(reload).toBeGreaterThan(call);

    expect(source.slice(call, reload)).toContain(
      'highestBid.teamId',
    );
  });

  it('awaits completion before selecting the next player', () => {
    const next = source.indexOf(
      'const nextPlayer = await tx.auctionPlayer.findFirst',
      call,
    );

    expect(next).toBeGreaterThan(call);
  });
});
