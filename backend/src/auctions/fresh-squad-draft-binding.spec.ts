import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { Prisma } from '../../generated/prisma/client.js';

const mocks = vi.hoisted(() => ({
  selection: vi.fn(),
  resolve: vi.fn(),
}));

vi.mock('./fresh-squad-snapshot-resolver.js', () => ({
  createPrismaSnapshotSelection: mocks.selection,
  resolveFreshSquadSnapshotPair: mocks.resolve,
}));

import {
  bindFreshSquadDraft,
  type FreshSquadDraftBindingInput,
} from './fresh-squad-draft-binding.js';

const rulebookId = '10000000-0000-4000-8000-000000000001';
const datasetId = '10000000-0000-4000-8000-000000000002';
const auctionId = '10000000-0000-4000-8000-000000000003';

const input = Object.freeze({
  name: 'Fresh Squad Test',
  leagueId: 'IPL',
  season: '2026',
});

const pair = Object.freeze({
  format: 'FRESH_SQUAD' as const,
  leagueId: 'IPL',
  season: '2026',
  rulebookId,
  datasetId,
  rulebookVersion: 2,
  datasetVersion: 3,
  rulebookDigest: 'a'.repeat(64),
  datasetDigest: 'b'.repeat(64),
});

const persisted = Object.freeze({
  id: auctionId,
  name: input.name,
  mode: 'EXISTING_LEAGUE',
  format: 'FRESH_SQUAD',
  status: 'DRAFT',
  phase: 'IDLE',
  visibility: 'PRIVATE',
  leagueId: input.leagueId,
  season: input.season,
  rulebookId,
  datasetId,
  leagueRulesId: null,
});

const selection = Object.freeze({
  marker: 'caller-owned-selection',
});

const create = vi.fn();

const tx = {
  auction: { create },
} as unknown as Prisma.TransactionClient;

describe('permanent Fresh Squad draft binding', () => {
  beforeEach(() => {
    vi.resetAllMocks();

    mocks.selection.mockResolvedValue(selection);
    mocks.resolve.mockResolvedValue(pair);
    create.mockResolvedValue(persisted);
  });

  it('resolves snapshots and inserts the exact private draft in the same transaction', async () => {
    const result = await bindFreshSquadDraft(tx, input);

    expect(mocks.selection).toHaveBeenCalledExactlyOnceWith(tx);

    expect(mocks.resolve).toHaveBeenCalledExactlyOnceWith(
      selection,
      {
        leagueId: 'IPL',
        season: '2026',
      },
    );

    expect(create).toHaveBeenCalledTimes(1);

    expect(create.mock.calls[0][0].data).toEqual({
      name: 'Fresh Squad Test',
      mode: 'EXISTING_LEAGUE',
      format: 'FRESH_SQUAD',
      status: 'DRAFT',
      phase: 'IDLE',
      visibility: 'PRIVATE',
      leagueId: 'IPL',
      season: '2026',
      rulebookId,
      datasetId,
    });

    expect(result.auction.id).toBe(auctionId);
    expect(result.snapshots).toBe(pair);
    expect(Object.isFrozen(result)).toBe(true);

    expect(
      mocks.resolve.mock.invocationCallOrder[0],
    ).toBeLessThan(
      create.mock.invocationCallOrder[0],
    );
  });

  it('normalizes the draft name consistently with existing name rules', async () => {
    await bindFreshSquadDraft(tx, {
      ...input,
      name: '  Fresh Squad Test  ',
    });

    expect(create.mock.calls[0][0].data.name).toBe(
      'Fresh Squad Test',
    );
  });

  it.each([
    null,
    '',
    'ab',
    'a'.repeat(41),
    123,
  ])('rejects invalid draft name: %s', async (name) => {
    await expect(
      bindFreshSquadDraft(tx, {
        ...input,
        name,
      } as unknown as FreshSquadDraftBindingInput),
    ).rejects.toThrow();

    expect(mocks.selection).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects caller-supplied snapshot IDs and privileged properties', async () => {
    await expect(
      bindFreshSquadDraft(tx, {
        ...input,
        rulebookId,
        datasetId,
        status: 'ACTIVE',
        visibility: 'PUBLIC',
      } as unknown as FreshSquadDraftBindingInput),
    ).rejects.toThrow('Unexpected');

    expect(mocks.selection).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('does not write if consistent transaction verification fails', async () => {
    mocks.selection.mockRejectedValue(
      new Error('Invalid transaction isolation'),
    );

    await expect(
      bindFreshSquadDraft(tx, input),
    ).rejects.toThrow('Invalid transaction isolation');

    expect(mocks.resolve).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('does not write if verified snapshot resolution fails', async () => {
    mocks.resolve.mockRejectedValue(
      new Error('Invalid latest snapshot'),
    );

    await expect(
      bindFreshSquadDraft(tx, input),
    ).rejects.toThrow('Invalid latest snapshot');

    expect(create).not.toHaveBeenCalled();
  });

  it('rejects a mismatched resolved league-season scope before insertion', async () => {
    mocks.resolve.mockResolvedValue({
      ...pair,
      season: '2027',
    });

    await expect(
      bindFreshSquadDraft(tx, input),
    ).rejects.toThrow('scope mismatch');

    expect(create).not.toHaveBeenCalled();
  });

  it('rejects an inconsistent persisted snapshot binding', async () => {
    create.mockResolvedValue({
      ...persisted,
      datasetId: 'unexpected-dataset',
    });

    await expect(
      bindFreshSquadDraft(tx, input),
    ).rejects.toThrow('Persisted Fresh Squad draft binding mismatch');

    expect(create).toHaveBeenCalledTimes(1);
  });

  it('propagates insertion failure without retry or fallback', async () => {
    create.mockRejectedValue(
      new Error('Database insertion rejected'),
    );

    await expect(
      bindFreshSquadDraft(tx, input),
    ).rejects.toThrow('Database insertion rejected');

    expect(create).toHaveBeenCalledTimes(1);
  });
});
