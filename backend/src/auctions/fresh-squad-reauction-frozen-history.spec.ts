import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  readLockedPausedReauctionHistory,
} from './fresh-squad-reauction-history-prisma.js';

const AUCTION = '10000000-0000-4000-8000-000000000001';
const ROUND = '10000000-0000-4000-8000-000000000002';
const PLAYER = '10000000-0000-4000-8000-000000000003';

const NOW = new Date('2026-12-31T09:00:00.000Z');
const PAUSED = new Date(NOW.getTime() - 60000);

type Input = Parameters<
  typeof readLockedPausedReauctionHistory
>[1];

function fixture() {
  const input: Input = {
    auctionId: AUCTION,
    expectedActiveRoundId: ROUND,
    originalResults: [],
    teams: [],
  };

  const auction = {
    id: AUCTION,
    status: 'PAUSED',
    phase: 'BIDDING',
    mode: 'EXISTING_LEAGUE',
    format: 'FRESH_SQUAD',
    emergencyPausedAt: PAUSED,
    emergencyPausePhase: 'BIDDING',
    emergencyPauseRemainingMs: 15000,
    emergencyPausePlayerId: PLAYER,
    preparationEndsAt: null,
    finalReviewStartedAt: null,
    finalReviewEndsAt: null,
  };

  const db = {
    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
    },
    reauctionRound: {
      findMany: vi.fn().mockResolvedValue([]),
    },
  };

  const tx = db as unknown as Prisma.TransactionClient;

  return { input, auction, db, tx };
}

describe('Frozen historical recovery context', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    new Date(NaN),
    new Date(0),
    new Date(-1),
    new Date(NOW.getTime() + 1),
  ])('rejects invalid frozen time %s', async pausedAt => {
    const f = fixture();

    await expect(
      readLockedPausedReauctionHistory(
        f.tx, f.input, pausedAt,
      ),
    ).rejects.toThrow('Invalid frozen historical recovery context');

    expect(f.db.auction.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    { auctionId: 'invalid' },
    { expectedActiveRoundId: undefined },
    { expectedActiveRoundId: 'invalid' },
    { allowCurrentDraft: true },
    { expectedFinalizedRoundId: ROUND },
  ])('rejects incompatible recovery context %j', async patch => {
    const f = fixture();

    await expect(
      readLockedPausedReauctionHistory(
        f.tx,
        { ...f.input, ...patch },
        PAUSED,
      ),
    ).rejects.toThrow('Invalid frozen historical recovery context');

    expect(f.db.auction.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    { id: ROUND },
    { status: 'ACTIVE' },
    { status: 'COMPLETED' },
    { phase: 'SET_PREPARATION' },
    { mode: 'FULLY_CUSTOMISED' },
    { format: 'OFFICIAL_RETENTION' },
    { emergencyPausedAt: null },
    { emergencyPausedAt: new Date(PAUSED.getTime() + 1) },
    { emergencyPausePhase: null },
    { emergencyPausePhase: 'SET_PREPARATION' },
    { emergencyPausePlayerId: null },
    { emergencyPausePlayerId: 'invalid' },
    { emergencyPauseRemainingMs: null },
    { emergencyPauseRemainingMs: 0 },
    { emergencyPauseRemainingMs: -1 },
    { emergencyPauseRemainingMs: 1.5 },
    { emergencyPauseRemainingMs: 30001 },
    { preparationEndsAt: PAUSED },
    { finalReviewStartedAt: PAUSED },
    { finalReviewEndsAt: PAUSED },
  ])('rejects inconsistent persisted state %j', async patch => {
    const f = fixture();

    f.db.auction.findUnique.mockResolvedValue({
      ...f.auction,
      ...patch,
    });

    await expect(
      readLockedPausedReauctionHistory(
        f.tx, f.input, PAUSED,
      ),
    ).rejects.toThrow('Invalid persisted frozen historical state');

    expect(f.db.reauctionRound.findMany).not.toHaveBeenCalled();
  });

  it('rejects a missing auction', async () => {
    const f = fixture();

    f.db.auction.findUnique.mockResolvedValue(null);

    await expect(
      readLockedPausedReauctionHistory(
        f.tx, f.input, PAUSED,
      ),
    ).rejects.toThrow('Invalid persisted frozen historical state');

    expect(f.db.reauctionRound.findMany).not.toHaveBeenCalled();
  });

  it('requires the expected active round to exist', async () => {
    const f = fixture();

    await expect(
      readLockedPausedReauctionHistory(
        f.tx, f.input, PAUSED,
      ),
    ).rejects.toThrow('Expected active round is missing');

    expect(f.db.reauctionRound.findMany).toHaveBeenCalledOnce();
  });

  it('rejects a round activated after the pause', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValue([{
      id: ROUND,
      auctionId: AUCTION,
      roundNumber: 1,
      status: 'ACTIVE',
      createdAt: new Date(PAUSED.getTime() - 10000),
      finalizedAt: new Date(PAUSED.getTime() - 5000),
      startedAt: new Date(PAUSED.getTime() + 1),
      completedAt: null,
    }]);

    await expect(
      readLockedPausedReauctionHistory(
        f.tx, f.input, PAUSED,
      ),
    ).rejects.toThrow('Invalid current active round');
  });
});
