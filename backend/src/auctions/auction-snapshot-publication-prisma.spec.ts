import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../prisma.service.js';

import {
  exactSnapshotDecimal,
  PrismaSnapshotPublicationStore,
} from './auction-snapshot-publication-prisma.js';

import type {
  SnapshotPublicationTransaction,
} from './auction-snapshot-publication.js';

function decimal(text: string, exact = true) {
  return {
    toFixed(places: number) {
      if (places !== 2) {
        throw new Error('Unexpected precision.');
      }

      return text;
    },

    equals(value: string) {
      return exact && value === text;
    },
  };
}

const publication = {
  verifiedAt: new Date('2026-12-23T00:00:00.000Z'),
  contentDigest: 'a'.repeat(64),
};

const datasetPublication = {
  ...publication,
  freshSquadReady: true,
  officialRetentionReady: false,
  customRetentionReady: false,
} as const;

function make(options: {
  lockFound?: boolean;
  count?: number;
} = {}) {
  const query = vi.fn(
    async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const sql = parts.join('?');

      if (sql.includes('set_config')) {
        return [];
      }

      if (sql.includes('FOR UPDATE')) {
        return options.lockFound === false
          ? []
          : [{ id: values[0] }];
      }

      throw new Error('Unexpected SQL.');
    },
  );

  const rulebookUpdate = vi.fn(async () => ({
    count: options.count ?? 1,
  }));

  const datasetUpdate = vi.fn(async () => ({
    count: options.count ?? 1,
  }));

  const tx = {
    $queryRaw: query,

    auctionRulebook: {
      findUnique: vi.fn(async () => ({
        id: 'r1',
        teamPurse: decimal('1250000000.00'),
      })),
      updateMany: rulebookUpdate,
    },

    auctionDataset: {
      findUnique: vi.fn(async () => ({
        id: 'd1',
        contentRevision: 4n,
      })),
      updateMany: datasetUpdate,
    },

    auctionDatasetTeam: {
      findMany: vi.fn(async () => [{
        teamCode: 'MI',
        officialTotalSpent: decimal('100.25'),
        officialRemainingPurse: null,
      }]),
    },

    auctionDatasetPlayer: {
      findMany: vi.fn(async () => [{
        playerId: 'p1',
        basePrice: decimal('2000000.00'),
        officialSalary: null,
        officialRetentionDeduction: decimal('100.50'),
      }]),
    },
  };

  const transaction = vi.fn(
    async (
      callback: (client: typeof tx) => Promise<unknown>,
      _options: unknown,
    ) => callback(tx),
  );

  const client = {
    $transaction: transaction,
  } as unknown as Pick<PrismaService, '$transaction'>;

  return {
    store: new PrismaSnapshotPublicationStore(client),
    query,
    transaction,
    rulebookUpdate,
    datasetUpdate,
  };
}

describe('Prisma snapshot publication adapter', () => {
  it('preserves exact decimal amounts and null values', () => {
    expect(exactSnapshotDecimal(decimal('100.25')))
      .toBe('100.25');

    expect(exactSnapshotDecimal(decimal('9999999999.99')))
      .toBe('9999999999.99');

    expect(exactSnapshotDecimal(null)).toBeNull();
  });

  it('rejects rounding and invalid monetary representations', () => {
    expect(() => exactSnapshotDecimal(decimal('1.23', false)))
      .toThrow('inexact');

    for (const value of [
      '1e2', '-1.00', '1.2', '10000000000.00',
    ]) {
      expect(() => exactSnapshotDecimal(decimal(value)))
        .toThrow();
    }
  });

  it('uses parameterized rulebook locking and conditional publication', async () => {
    const f = make();

    await f.store.transaction(async (tx) => {
      const row = await tx.lockRulebook('r1');

      expect(row?.teamPurse).toBe('1250000000.00');

      expect(await tx.publishRulebookIfDraft(
        'r1',
        publication,
      )).toBe(1);
    });

    const lock = f.query.mock.calls.find(
      ([parts]) => parts.join('?').includes('FOR UPDATE'),
    );

    expect(lock?.[0].join('?')).toContain('public."AuctionRulebook"');
    expect(lock?.[1]).toBe('r1');

    expect(f.query.mock.calls[0]?.[0].join('?'))
      .toContain("set_config('lock_timeout', '3s', true)");

    expect(f.rulebookUpdate).toHaveBeenCalledWith({
      where: {
        id: 'r1',
        format: 'FRESH_SQUAD',
        verifiedAt: null,
        contentDigest: null,
      },
      data: publication,
    });

    expect(f.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: 'ReadCommitted',
        maxWait: 5000,
        timeout: 15000,
      },
    );
  });

  it('locks dataset children consistently and binds expected revision', async () => {
    const f = make();

    await f.store.transaction(async (tx) => {
      const row = await tx.lockDataset('d1');

      expect(row?.contentRevision).toBe(4n);

      const teams = await tx.readDatasetTeams('d1');
      const players = await tx.readDatasetPlayers('d1');

      expect(teams[0]?.officialTotalSpent).toBe('100.25');
      expect(players[0]?.basePrice).toBe('2000000.00');

      expect(players[0]?.officialRetentionDeduction)
        .toBe('100.50');

      expect(await tx.publishDatasetIfDraft(
        'd1', 4n, datasetPublication,
      )).toBe(1);
    });

    expect(f.datasetUpdate).toHaveBeenCalledWith({
      where: {
        id: 'd1',
        contentRevision: 4n,
        verifiedAt: null,
        contentDigest: null,
        freshSquadReady: false,
        officialRetentionReady: false,
        customRetentionReady: false,
      },
      data: datasetPublication,
    });
  });

  it('rejects child reads and publication without a parent lock', async () => {
    const f = make();

    await expect(f.store.transaction(
      (tx) => tx.readDatasetPlayers('d1'),
    )).rejects.toThrow('lock is absent');

    await expect(f.store.transaction(
      (tx) => tx.publishRulebookIfDraft('r1', publication),
    )).rejects.toThrow('lock is absent');

    expect(f.rulebookUpdate).not.toHaveBeenCalled();
  });

  it('rejects publication against a different locked identity', async () => {
    const f = make();

    await expect(f.store.transaction(async (tx) => {
      await tx.lockDataset('d1');

      return tx.publishDatasetIfDraft(
        'd2', 4n, datasetPublication,
      );
    })).rejects.toThrow('lock is absent');

    expect(f.datasetUpdate).not.toHaveBeenCalled();
  });

  it('does not establish a publication lock for a missing row', async () => {
    const f = make({ lockFound: false });

    await expect(f.store.transaction(async (tx) => {
      expect(await tx.lockRulebook('r1')).toBeNull();

      return tx.publishRulebookIfDraft('r1', publication);
    })).rejects.toThrow('lock is absent');

    expect(f.rulebookUpdate).not.toHaveBeenCalled();
  });

  it('rejects a second snapshot lock attempt', async () => {
    const f = make();

    await expect(f.store.transaction(async (tx) => {
      await tx.lockRulebook('r1');
      return tx.lockDataset('d1');
    })).rejects.toThrow('lock already attempted');
  });

  it('rejects invalid publication metadata and revision values', async () => {
    const f = make();

    await expect(f.store.transaction(async (tx) => {
      await tx.lockRulebook('r1');

      return tx.publishRulebookIfDraft('r1', {
        ...publication,
        contentDigest: 'invalid',
      });
    })).rejects.toThrow('Invalid snapshot publication metadata');

    await expect(f.store.transaction(async (tx) => {
      await tx.lockDataset('d1');

      return tx.publishDatasetIfDraft(
        'd1', -1n, datasetPublication,
      );
    })).rejects.toThrow('Invalid dataset publication state');

    expect(f.rulebookUpdate).not.toHaveBeenCalled();
    expect(f.datasetUpdate).not.toHaveBeenCalled();
  });

  it('rejects multiple publication updates in one transaction', async () => {
    const f = make();

    await expect(f.store.transaction(async (tx) => {
      await tx.lockRulebook('r1');

      await tx.publishRulebookIfDraft('r1', publication);

      return tx.publishRulebookIfDraft('r1', publication);
    })).rejects.toThrow('update already attempted');

    expect(f.rulebookUpdate).toHaveBeenCalledTimes(1);
  });

  it('rejects adapter operations after transaction callback completion', async () => {
    const f = make();

    const captured: {
      tx?: SnapshotPublicationTransaction;
    } = {};

    await f.store.transaction(async (tx) => {
      captured.tx = tx;
      await tx.lockDataset('d1');
    });

    const escaped = captured.tx;

    if (!escaped) {
      throw new Error('Missing captured test adapter.');
    }

    await expect(
      escaped.readDatasetPlayers('d1'),
    ).rejects.toThrow('transaction is closed');
  });

  it('propagates conditional update counts and callback failures', async () => {
    const f = make({ count: 0 });

    const count = await f.store.transaction(async (tx) => {
      await tx.lockRulebook('r1');

      return tx.publishRulebookIfDraft('r1', publication);
    });

    expect(count).toBe(0);

    await expect(f.store.transaction(async () => {
      throw new Error('Synthetic transaction failure.');
    })).rejects.toThrow('Synthetic transaction failure');
  });
});
