import { describe, it, expect, vi } from 'vitest';
import { PlayersService } from './players.service.js';

describe('Player statistics selection', () => {
  const cutoff = new Date('2025-12-15T00:00:00Z');

  function record(sourceType: string, overrides = {}) {
    return {
      sourceType,
      verified: true,
      careerComplete: true,
      asOfDate: cutoff,
      statistics: { matches: 10, runs: 200 },
      ...overrides,
    };
  }

  async function select(records: any[]) {
    const prisma = {
      player: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'test-player',
          name: 'Test Player',
        }),
      },
      playerSeasonStats: {
        findMany: vi.fn().mockResolvedValue(records),
      },
      auctionSeasonConfig: {
        findUnique: vi.fn().mockResolvedValue({
          iplStatsCutoffDate: cutoff,
          domesticStatsCutoffDate: cutoff,
        }),
      },
    };

    const service = new PlayersService(prisma as any);
    return service.getSeasonStats('test-player', '2026');
  }

  it.each(['U19_T20', 'U19_ODI'])(
    'selects %s when available',
    async source => {
      expect((await select([record(source)])).sourceType)
        .toBe(source);
    },
  );

  it('prefers U19 T20 over U19 ODI', async () => {
    const result = await select([
      record('U19_ODI'),
      record('U19_T20'),
    ]);

    expect(result.sourceType).toBe('U19_T20');
  });

  it.each([
    'IPL', 'T20', 'SMAT', 'DOMESTIC_T20',
    'VIJAY_HAZARE', 'LIST_A', 'ODI',
  ])('prefers %s over U19 statistics', async source => {
    const result = await select([
      record('U19_T20'),
      record('U19_ODI'),
      record(source),
    ]);

    expect(result.sourceType).toBe(source);
  });

  it('ignores unverified U19 statistics', async () => {
    const result = await select([
      record('U19_T20', { verified: false }),
    ]);

    expect(result.displayStatus).toBe('N/A');
  });

  it('ignores statistics beyond the cutoff', async () => {
    const result = await select([
      record('U19_T20', {
        asOfDate: new Date('2025-12-16T00:00:00Z'),
      }),
    ]);

    expect(result.displayStatus).toBe('N/A');
  });

  it('ignores records with zero matches', async () => {
    const result = await select([
      record('U19_ODI', {
        statistics: { matches: 0 },
      }),
    ]);

    expect(result.displayStatus).toBe('N/A');
  });

  it('falls back to verified U19 ODI', async () => {
    const result = await select([
      record('U19_T20', { verified: false }),
      record('U19_ODI'),
    ]);

    expect(result.sourceType).toBe('U19_ODI');
  });

  it('accepts verified partial U19 records', async () => {
    const result = await select([
      record('U19_T20', { careerComplete: false }),
    ]);

    expect(result.sourceType).toBe('U19_T20');
    expect(result.careerComplete).toBe(false);
  });

  it('returns N/A when no statistics exist', async () => {
    const result = await select([]);

    expect(result.sourceType).toBeNull();
    expect(result.statistics).toBeNull();
    expect(result.displayStatus).toBe('N/A');
  });
});

describe('U19 statistics write validation', () => {
  const cutoff = new Date('2025-12-15T00:00:00Z');

  function setup() {
    const prisma = {
      player: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'test-player',
        }),
      },
      auctionSeasonConfig: {
        findUnique: vi.fn().mockResolvedValue({
          iplStatsCutoffDate: cutoff,
          domesticStatsCutoffDate: cutoff,
        }),
      },
      playerSeasonStats: {
        upsert: vi.fn().mockResolvedValue({ id: 'test-stats' }),
      },
    };

    return {
      prisma,
      service: new PlayersService(prisma as any),
    };
  }

  const data = {
    playerId: 'test-player',
    season: '2026',
    sourceType: 'U19_T20' as const,
    asOfDate: '2025-12-15',
    statistics: { matches: 10, runs: 250 },
  };

  it.each(['U19_T20', 'U19_ODI'] as const)(
    'accepts %s statistics',
    async sourceType => {
      const { service, prisma } = setup();

      await service.saveSeasonStats({ ...data, sourceType });

      expect(prisma.playerSeasonStats.upsert)
        .toHaveBeenCalledTimes(1);
    },
  );

  it('rejects statistics beyond the cutoff', async () => {
    const { service, prisma } = setup();

    await expect(service.saveSeasonStats({
      ...data,
      asOfDate: '2025-12-16',
    })).rejects.toThrow('Statistics exceed the season cutoff date');

    expect(prisma.playerSeasonStats.upsert)
      .not.toHaveBeenCalled();
  });

  it('rejects negative match counts', async () => {
    const { service } = setup();

    await expect(service.saveSeasonStats({
      ...data,
      statistics: { matches: -1 },
    })).rejects.toThrow();
  });

  it('rejects missing match counts', async () => {
    const { service } = setup();

    await expect(service.saveSeasonStats({
      ...data,
      statistics: { runs: 250 },
    })).rejects.toThrow('Matches must be a non-negative integer');
  });

  it('rejects missing cutoff dates', async () => {
    const { service } = setup();

    await expect(service.saveSeasonStats({
      ...data,
      asOfDate: undefined,
    })).rejects.toThrow('Statistics cutoff date is required');
  });
});


describe('Global player catalog inventory isolation', () => {
  function setup() {
    const prisma = {
      player: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue(null),
      },
      playerSeasonStats: {
        findMany: vi.fn(),
        upsert: vi.fn(),
      },
      auctionSeasonConfig: {
        findUnique: vi.fn(),
      },
    };

    return {
      prisma,
      service: new PlayersService(prisma as any),
    };
  }

  const globalScope = {
    customRetentionInventoryIdentity: { is: null },
    customFreshInventoryIdentity: { is: null },
  };

  it('applies authoritative scope to the shared catalog', async () => {
    const { service, prisma } = setup();

    await service.findAll();

    expect(prisma.player.findMany).toHaveBeenCalledWith({
      where: globalScope,
      orderBy: { name: 'asc' },
    });
  });

  it('preserves ordinary global player lookup', async () => {
    const { service, prisma } = setup();

    const player = { id: 'ordinary-player', name: 'Ordinary' };

    prisma.player.findUnique.mockResolvedValue(player);

    await expect(service.findOne(player.id)).resolves.toEqual(player);

    expect(prisma.player.findUnique).toHaveBeenCalledWith({
      where: { id: player.id, ...globalScope },
    });
  });

  it('does not disclose scoped player details', async () => {
    const { service, prisma } = setup();

    await expect(
      service.findOne('scoped-player')
    ).rejects.toThrow('Player not found');

    expect(prisma.player.findUnique).toHaveBeenCalledWith({
      where: { id: 'scoped-player', ...globalScope },
    });
  });

  it('does not read global statistics for a scoped player', async () => {
    const { service, prisma } = setup();

    await expect(
      service.getSeasonStats('scoped-player', '2026')
    ).rejects.toThrow('Player not found');

    expect(prisma.player.findUnique).toHaveBeenCalledWith({
      where: { id: 'scoped-player', ...globalScope },
    });

    expect(prisma.playerSeasonStats.findMany).not.toHaveBeenCalled();
    expect(prisma.auctionSeasonConfig.findUnique).not.toHaveBeenCalled();
  });

  it('does not write global statistics for a scoped player', async () => {
    const { service, prisma } = setup();

    await expect(service.saveSeasonStats({
      playerId: 'scoped-player',
      season: '2026',
      sourceType: 'IPL',
      statistics: { matches: 1 },
    })).rejects.toThrow('Player not found');

    expect(prisma.player.findUnique).toHaveBeenCalledWith({
      where: { id: 'scoped-player', ...globalScope },
    });

    expect(prisma.playerSeasonStats.upsert).not.toHaveBeenCalled();
  });
});
