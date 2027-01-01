import { describe, it, expect } from 'vitest';
import {
  customRetentionGeneratedReleaseIds,
} from './custom-retention-generated-release.policy.js';
import {
  planFreshSquadSetQueue,
} from './fresh-squad-set-queue.policy.js';
import {
  buildFreshSquadQueuePersistencePlan,
} from './fresh-squad-queue-persistence.policy.js';
import {
  buildFreshSquadAllPlayersPersistencePlan,
} from './fresh-squad-all-players-persistence.policy.js';

const released = {
  playerId: '00000000-0000-4000-8000-000000000001',
  datasetId: '00000000-0000-4000-8000-000000000099',
  playerName: 'Synthetic released player',
  role: 'BATTER' as const,
  classification: 'CAPPED' as const,
  isOverseas: false,
  isIndianUncapped: false,
  historicalTeamCode: 'MI',
  officialRetainedTeamCode: null,
  isOfficialAuctionListed: false,
  isEligibleReleasedPlayer: true,
  officialSerial: null,
  officialSetNumber: null,
  officialSetCode: null,
  basePrice: '2.00',
  priceSource: 'RETAINED_FALLBACK' as const,
};

describe('Custom retention scoped released-player queues', () => {
  it('preserves strict default All Players validation', () => {
    expect(() =>
      buildFreshSquadAllPlayersPersistencePlan([released]),
    ).toThrow();
  });

  it('preserves strict default Set-wise validation', () => {
    expect(() => planFreshSquadSetQueue([released])).toThrow();
  });

  it('includes verified released-only All Players inventory', () => {
    const ids = customRetentionGeneratedReleaseIds([released]);
    const rows = buildFreshSquadAllPlayersPersistencePlan([released], ids);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      playerId: released.playerId,
      queueOrder: 1,
      officialSerial: null,
      basePrice: '2.00',
    });
  });

  it('generates a set without inventing official metadata', () => {
    const ids = customRetentionGeneratedReleaseIds([released]);
    const queue = planFreshSquadSetQueue([released], undefined, ids);
    const rows = buildFreshSquadQueuePersistencePlan([released], queue, ids);

    expect(rows[0]).toMatchObject({
      officialSerial: null,
      setNumber: 1,
      setCode: 'FS-CAPPED-BATTER-1',
      setAssignmentSource: 'MOCK_ADJUSTMENT',
    });
  });

  it('rejects an unverified player even when explicitly scoped', () => {
    const invalid = { ...released, isEligibleReleasedPlayer: false };
    expect(() => buildFreshSquadAllPlayersPersistencePlan(
      [invalid], new Set([invalid.playerId]),
    )).toThrow();
  });

  it('rejects fabricated official metadata', () => {
    expect(() => customRetentionGeneratedReleaseIds([
      { ...released, officialSerial: 1 },
    ])).toThrow();
  });
});
