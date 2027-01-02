import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../../generated/prisma/client.js';

import {
  loadBoundLiveCustomRetentionSnapshots,
} from './fresh-squad-bound-snapshot.js';

vi.mock('./fresh-squad-snapshot-resolver.js', () => ({
  createPrismaSnapshotSelection: vi.fn(async () => ({})),
}));

const auctionId = '00000000-0000-4000-8000-000000000001';

function fixture(
  status: string,
  phase: string,
  format = 'CUSTOM_RETENTION',
) {
  const findUnique = vi.fn(async () => ({
    id: auctionId,
    mode: 'EXISTING_LEAGUE',
    format,
    status,
    phase,
    leagueId: 'IPL',
    season: '2025',
    rulebookId: null,
    datasetId: null,
    leagueRulesId: null,
  }));

  const tx = {
    auction: { findUnique },
  } as unknown as Prisma.TransactionClient;

  return { tx, findUnique };
}

describe('Custom Retention live snapshot boundary', () => {
  it('rejects invalid auction identity', async () => {
    const f = fixture('ACTIVE', 'BIDDING');

    await expect(
      loadBoundLiveCustomRetentionSnapshots(f.tx, 'invalid'),
    ).rejects.toThrow('Invalid auction identity');

    expect(f.findUnique).not.toHaveBeenCalled();
  });

  it('rejects a draft auction', async () => {
    const f = fixture('DRAFT', 'IDLE');

    await expect(
      loadBoundLiveCustomRetentionSnapshots(f.tx, auctionId),
    ).rejects.toThrow('Invalid Fresh Squad live auction state');
  });

  it('rejects a paused auction', async () => {
    const f = fixture('PAUSED', 'BIDDING');

    await expect(
      loadBoundLiveCustomRetentionSnapshots(f.tx, auctionId),
    ).rejects.toThrow('Invalid Fresh Squad live auction state');
  });

  it('rejects Official Retention through the custom RTM reader', async () => {
    const f = fixture('ACTIVE', 'BIDDING', 'OFFICIAL_RETENTION');

    await expect(
      loadBoundLiveCustomRetentionSnapshots(f.tx, auctionId),
    ).rejects.toThrow('Invalid Fresh Squad live auction state');
  });

  it('requires immutable bound snapshots in a live context', async () => {
    const f = fixture('ACTIVE', 'BIDDING');

    await expect(
      loadBoundLiveCustomRetentionSnapshots(f.tx, auctionId),
    ).rejects.toThrow('Missing permanent snapshot binding');
  });
});
