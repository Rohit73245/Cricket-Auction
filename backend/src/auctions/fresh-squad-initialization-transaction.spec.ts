import { describe, expect, it, vi } from 'vitest';

import {
  initializeFreshSquadDraft,
  type FreshSquadInitializationStore,
  type FreshSquadInitializationTransaction,
  type LockedInitializationInput,
} from './fresh-squad-initialization-transaction.js';

const auctionId =
  '10000000-0000-4000-8000-000000000001';

const actorId =
  '10000000-0000-4000-8000-000000000002';

function harness(
  load: () => Promise<LockedInitializationInput>,
) {
  const tx = {
    lockAuthorizeAndLoad: vi.fn(load),
    persistTeams: vi.fn(async () => 2),
    persistPlayers: vi.fn(async () => 1),
  };

  const transaction = vi.fn(
    async (
      operation: (
        tx: FreshSquadInitializationTransaction,
      ) => Promise<unknown>,
    ) => operation(tx),
  );

  const store = {
    transaction,
  } as FreshSquadInitializationStore;

  return { tx, transaction, store };
}

function locked(
  overrides: Partial<LockedInitializationInput> = {},
): LockedInitializationInput {
  return {
    auctionId,
    status: 'IDLE',
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    existingTeamCount: 0,
    existingPlayerCount: 0,
    existingBidCount: 0,
    teamInput: {
      datasetId: auctionId,
    } as LockedInitializationInput['teamInput'],
    playerInput: {
      datasetId: auctionId,
    } as LockedInitializationInput['playerInput'],
    ...overrides,
  };
}

describe('Fresh Squad initialization transaction guards', () => {
  it('rejects invalid auction identity before transaction', async () => {
    const h = harness(async () => locked());

    await expect(initializeFreshSquadDraft(
      h.store, 'invalid', actorId,
    )).rejects.toThrow(/identity/i);

    expect(h.transaction).not.toHaveBeenCalled();
  });

  it('rejects invalid actor identity before transaction', async () => {
    const h = harness(async () => locked());

    await expect(initializeFreshSquadDraft(
      h.store, auctionId, 'invalid',
    )).rejects.toThrow(/identity/i);

    expect(h.transaction).not.toHaveBeenCalled();
  });

  it('propagates authorization failure without writes', async () => {
    const h = harness(async () => {
      throw new Error('Unauthorized auction actor');
    });

    await expect(initializeFreshSquadDraft(
      h.store, auctionId, actorId,
    )).rejects.toThrow(/unauthorized/i);

    expect(h.tx.lockAuthorizeAndLoad)
      .toHaveBeenCalledWith(auctionId, actorId);

    expect(h.tx.persistTeams).not.toHaveBeenCalled();
    expect(h.tx.persistPlayers).not.toHaveBeenCalled();
  });

  it('rejects an incorrect locked auction identity', async () => {
    const h = harness(async () => locked({
      auctionId: actorId,
    }));

    await expect(initializeFreshSquadDraft(
      h.store, auctionId, actorId,
    )).rejects.toThrow(/auction/i);

    expect(h.tx.persistTeams).not.toHaveBeenCalled();
  });

  it('rejects non-idle auctions', async () => {
    const h = harness(async () => locked({
      status: 'LIVE' as never,
    }));

    await expect(initializeFreshSquadDraft(
      h.store, auctionId, actorId,
    )).rejects.toThrow(/auction/i);

    expect(h.tx.persistTeams).not.toHaveBeenCalled();
  });

  it('rejects incompatible auction formats', async () => {
    const h = harness(async () => locked({
      format: 'OFFICIAL_RETENTION' as never,
    }));

    await expect(initializeFreshSquadDraft(
      h.store, auctionId, actorId,
    )).rejects.toThrow(/auction/i);

    expect(h.tx.persistTeams).not.toHaveBeenCalled();
  });

  it('rejects incompatible auction modes', async () => {
    const h = harness(async () => locked({
      mode: 'CUSTOM' as never,
    }));

    await expect(initializeFreshSquadDraft(
      h.store, auctionId, actorId,
    )).rejects.toThrow(/auction/i);

    expect(h.tx.persistTeams).not.toHaveBeenCalled();
  });

  it('rejects previously initialized teams', async () => {
    const h = harness(async () => locked({
      existingTeamCount: 1,
    }));

    await expect(initializeFreshSquadDraft(
      h.store, auctionId, actorId,
    )).rejects.toThrow(/initialized/i);

    expect(h.tx.persistTeams).not.toHaveBeenCalled();
  });

  it('rejects previously initialized players', async () => {
    const h = harness(async () => locked({
      existingPlayerCount: 1,
    }));

    await expect(initializeFreshSquadDraft(
      h.store, auctionId, actorId,
    )).rejects.toThrow(/initialized/i);

    expect(h.tx.persistPlayers).not.toHaveBeenCalled();
  });

  it('rejects auctions containing bids', async () => {
    const h = harness(async () => locked({
      existingBidCount: 1,
    }));

    await expect(initializeFreshSquadDraft(
      h.store, auctionId, actorId,
    )).rejects.toThrow(/initialized/i);

    expect(h.tx.persistTeams).not.toHaveBeenCalled();
  });

  it('rejects inconsistent dataset identities', async () => {
    const h = harness(async () => locked({
      playerInput: {
        datasetId: actorId,
      } as LockedInitializationInput['playerInput'],
    }));

    await expect(initializeFreshSquadDraft(
      h.store, auctionId, actorId,
    )).rejects.toThrow(/dataset mismatch/i);

    expect(h.tx.persistTeams).not.toHaveBeenCalled();
    expect(h.tx.persistPlayers).not.toHaveBeenCalled();
  });
});
