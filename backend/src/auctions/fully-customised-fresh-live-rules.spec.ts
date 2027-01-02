import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Prisma } from '../../generated/prisma/client.js';

const mocks = vi.hoisted(() => ({
  draft: vi.fn(),
  normalize: vi.fn(),
}));

vi.mock('./fully-customised-fresh-squad-persistence.js', () => ({
  loadVerifiedCustomFreshQueueDraft: mocks.draft,
}));

vi.mock('./custom-retention-live-rules.policy.js', () => ({
  toSharedAuctionRulesForCustomRetention: mocks.normalize,
}));

import {
  resolveFullyCustomisedFreshSquadLiveRules,
} from './fully-customised-live-rules.js';

describe('Authoritative Custom Fresh Squad live rules', () => {
  const auctionId = '11111111-1111-4111-8111-111111111111';

  const money = (value: number) => ({
    toFixed: (digits: number) => value.toFixed(digits),
    equals: (other: number) => value === other,
    lessThan: (other: number) => value < other,
    greaterThan: (other: { toFixed: (n: number) => string }) =>
      value > Number(other.toFixed(2)),
  });

  const validAuction = () => ({
    id: auctionId,
    mode: 'CUSTOM',
    format: 'FRESH_SQUAD',
    configurationLockedAt: new Date(),
    rulebookId: null,
    datasetId: null,
    leagueRulesId: null,
    selectedTeams: ['A', 'B'],
  });

  const validTeam = (teamCode: string) => ({
    teamCode,
    ownerUserId: `owner-${teamCode}`,
    totalPurse: money(1000),
    remainingPurse: money(1000),
    retentionDeduction: money(0),
    retentionPurseAdjustment: money(0),
    retentionInitializedAt: null,
  });

  const findAuction = vi.fn();
  const findTeams = vi.fn();

  const tx = {
    auction: { findUnique: findAuction },
    auctionTeam: { findMany: findTeams },
  } as unknown as Prisma.TransactionClient;

  const resolve = () =>
    resolveFullyCustomisedFreshSquadLiveRules(tx, auctionId);

  const draft = {
    currency: 'INR',
    teamPurse: '1000.00',
    minimumSquadSize: 2,
    maximumSquadSize: 10,
    bidIncrements: { type: 'FIXED', amount: '10.00' },
  };

  const normalized = Object.freeze({ verified: true });

  beforeEach(() => {
    vi.resetAllMocks();
    findAuction.mockResolvedValue(validAuction());
    findTeams.mockResolvedValue([
      validTeam('A'),
      validTeam('B'),
    ]);
    mocks.draft.mockResolvedValue(draft);
    mocks.normalize.mockReturnValue(normalized);
  });

  it('uses verified persisted rules and shared normalization', async () => {
    await expect(resolve()).resolves.toBe(normalized);

    expect(mocks.draft).toHaveBeenCalledWith(tx, auctionId);

    expect(mocks.normalize).toHaveBeenCalledWith({
      currency: draft.currency,
      teamPurse: 100000n,
      minimumSquadSize: draft.minimumSquadSize,
      maximumSquadSize: draft.maximumSquadSize,
      bidIncrements: draft.bidIncrements,
    });
  });

  it('rejects missing auction', async () => {
    findAuction.mockResolvedValue(null);
    await expect(resolve()).rejects.toThrow();
    expect(mocks.normalize).not.toHaveBeenCalled();
  });

  it.each([
    ['mode', 'EXISTING_LEAGUE'],
    ['format', 'CUSTOM_RETENTION'],
    ['configurationLockedAt', null],
    ['rulebookId', 'unexpected'],
    ['datasetId', 'unexpected'],
    ['leagueRulesId', 'unexpected'],
  ])('rejects incompatible auction field %s', async (field, value) => {
    findAuction.mockResolvedValue({
      ...validAuction(),
      [field]: value,
    });

    await expect(resolve()).rejects.toThrow();
    expect(mocks.draft).not.toHaveBeenCalled();
    expect(mocks.normalize).not.toHaveBeenCalled();
  });

  it('propagates verified draft failure', async () => {
    mocks.draft.mockRejectedValue(
      new Error('Draft binding mismatch'),
    );

    await expect(resolve()).rejects.toThrow(
      'Draft binding mismatch',
    );

    expect(mocks.normalize).not.toHaveBeenCalled();
  });

  it.each([
    null,
    [],
    ['A'],
    ['A', 'A'],
    ['A', 'C'],
  ])('rejects inconsistent selected teams: %j', async selectedTeams => {
    findAuction.mockResolvedValue({
      ...validAuction(),
      selectedTeams,
    });

    await expect(resolve()).rejects.toThrow();
    expect(mocks.normalize).not.toHaveBeenCalled();
  });

  it('rejects duplicate materialized teams', async () => {
    findTeams.mockResolvedValue([
      validTeam('A'),
      validTeam('A'),
    ]);

    await expect(resolve()).rejects.toThrow();
  });

  it('rejects fewer than two materialized teams', async () => {
    findTeams.mockResolvedValue([validTeam('A')]);
    await expect(resolve()).rejects.toThrow();
  });

  it.each([
    ['ownerUserId', null],
    ['totalPurse', money(900)],
    ['remainingPurse', money(-1)],
    ['remainingPurse', money(1001)],
    ['retentionDeduction', money(10)],
    ['retentionPurseAdjustment', money(10)],
    ['retentionInitializedAt', new Date()],
  ])('rejects inconsistent team field %s', async (field, value) => {
    findTeams.mockResolvedValue([
      { ...validTeam('A'), [field]: value },
      validTeam('B'),
    ]);

    await expect(resolve()).rejects.toThrow();
    expect(mocks.normalize).not.toHaveBeenCalled();
  });

  it('permits legitimate purse spending during live auctions', async () => {
    findTeams.mockResolvedValue([
      { ...validTeam('A'), remainingPurse: money(500) },
      validTeam('B'),
    ]);

    await expect(resolve()).resolves.toBe(normalized);
  });

  it('propagates shared rule normalization failure', async () => {
    mocks.normalize.mockImplementation(() => {
      throw new Error('Invalid authoritative rules');
    });

    await expect(resolve()).rejects.toThrow(
      'Invalid authoritative rules',
    );
  });
});
