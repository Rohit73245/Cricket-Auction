import { describe, expect, it } from 'vitest';

import {
  canonicalSnapshotJson,
  calculateRulebookDigest,
  calculateDatasetDigest,
  matchesSnapshotDigest,
} from './auction-snapshot-digest.js';

function rulebook() {
  return {
    id: 'r1',
    leagueId: 'IPL',
    season: '2026',
    format: 'FRESH_SQUAD',
    version: 1,
    currency: 'INR',
    teamPurse: '1250000000',
    minimumSquadSize: 18,
    maximumSquadSize: 25,
    maximumOverseasPlayers: 8,
    maximumOverseasInXI: 4,
    minimumLocalPlayers: null,
    minimumUnder22Players: null,
    bidIncrements: [{ limit: '100.00', step: '10.00' }],
    retentionPolicy: null,
    rtmPolicy: null,
    eligibilityPolicy: { x: true },
    sourceEvidence: { url: 'fixture' },
  };
}

function dataset() {
  return {
    id: 'd1',
    leagueId: 'IPL',
    season: '2026',
    version: 1,
    sourceEvidence: { reference: 'fixture' },
    freshSquadReady: true,
    officialRetentionReady: false,
    customRetentionReady: false,
    contentRevision: 4n,
  };
}

function team(code = 'MI') {
  return {
    datasetId: 'd1',
    teamCode: code,
    teamName: code,
    officialTotalSpent: null,
    officialRemainingPurse: null,
    officialRetainedCount: null,
    officialOverseasCount: null,
    sourceEvidence: { reference: 'fixture-team' },
  };
}

function player(id = 'p1') {
  return {
    datasetId: 'd1',
    playerId: id,
    playerName: 'Fixture Player',
    nationality: 'Indian',
    role: 'BATSMAN',
    classification: null,
    isOverseas: false,
    isIndianUncapped: true,
    historicalTeamCode: 'MI',
    officialRetainedTeamCode: null,
    isOfficialAuctionListed: true,
    isEligibleReleasedPlayer: false,
    basePrice: '2000000',
    priceSource: null,
    officialSerial: 1,
    officialSetNumber: 1,
    officialSetCode: 'SET1',
    officialSalary: null,
    officialRetentionDeduction: null,
    sourceEvidence: { reference: 'fixture-player' },
  };
}

describe('Canonical auction snapshot digests', () => {
  it('sorts object keys and preserves array order', () => {
    expect(canonicalSnapshotJson({ b: 2, a: 1 }))
      .toBe('{"a":1,"b":2}');

    expect(canonicalSnapshotJson([2, 1])).toBe('[2,1]');

    expect(canonicalSnapshotJson({ x: { z: 1, a: true } }))
      .toBe('{"x":{"a":true,"z":1}}');
  });

  it('rejects unsupported or ambiguous canonical inputs', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;

    for (const value of [
      undefined, NaN, Infinity, -0, 1.5,
      Number.MAX_SAFE_INTEGER + 1,
      1n, new Date(), new Map(), cyclic,
      new Array(2), { x: undefined },
      { get x() { return 1; } },
    ]) {
      expect(() => canonicalSnapshotJson(value)).toThrow();
    }
  });

  it('matches an independently calculated rulebook digest vector', () => {
    expect(calculateRulebookDigest(rulebook())).toBe(
      'cef6759c85147252bc1a00f0ea07e470c23df16670230320b6c194956a57e067',
    );
  });

  it('normalizes monetary strings without using floating point', () => {
    const original = calculateRulebookDigest(rulebook());

    expect(calculateRulebookDigest({
      ...rulebook(), teamPurse: '1250000000.00',
    })).toBe(original);

    for (const value of [
      1250000000, '1e9', '12.001',
      '-12', '10000000000', null,
    ]) {
      expect(() => calculateRulebookDigest({
        ...rulebook(), teamPurse: value,
      })).toThrow();
    }
  });

  it('detects modified rulebook business data', () => {
    const original = calculateRulebookDigest(rulebook());

    for (const patch of [
      { id: 'r2' },
      { season: '2025' },
      { version: 2 },
      { format: 'OFFICIAL_RETENTION' },
      { currency: 'USD' },
      { teamPurse: '1250000001.00' },
      { minimumSquadSize: 19 },
      { maximumOverseasPlayers: 7 },
      { bidIncrements: [] },
      { eligibilityPolicy: { x: false } },
      { sourceEvidence: { url: 'changed' } },
    ]) {
      expect(calculateRulebookDigest({
        ...rulebook(), ...patch,
      })).not.toBe(original);
    }
  });

  it('excludes administrative publication metadata', () => {
    const original = calculateRulebookDigest(rulebook());

    expect(calculateRulebookDigest({
      ...rulebook(),
      verifiedAt: new Date(),
      createdAt: new Date(),
      contentDigest: 'a'.repeat(64),
    })).toBe(original);

    const d = calculateDatasetDigest(dataset(), [team()], [player()]);

    expect(calculateDatasetDigest({
      ...dataset(), verifiedAt: new Date(), contentDigest: 'existing',
    }, [team()], [player()])).toBe(d);
  });

  it('makes dataset digest independent of row ordering', () => {
    const teams = [team('MI'), team('CSK')];
    const players = [player('p2'), player('p1')];

    const first = calculateDatasetDigest(dataset(), teams, players);

    expect(calculateDatasetDigest(
      dataset(),
      [...teams].reverse(),
      [...players].reverse(),
    )).toBe(first);
  });

  it('detects changed readiness, teams, players and provenance', () => {
    const original = calculateDatasetDigest(
      dataset(), [team()], [player()],
    );

    const changes = [
      calculateDatasetDigest({
        ...dataset(), freshSquadReady: false,
      }, [team()], [player()]),
      calculateDatasetDigest({
        ...dataset(), contentRevision: 5n,
      }, [team()], [player()]),
      calculateDatasetDigest(
        dataset(), [{ ...team(), teamName: 'Changed' }], [player()],
      ),
      calculateDatasetDigest(
        dataset(), [team()], [{ ...player(), basePrice: '2000001.00' }],
      ),
      calculateDatasetDigest(
        dataset(), [team()], [{
          ...player(), isOfficialAuctionListed: false,
        }],
      ),
      calculateDatasetDigest(
        dataset(), [team()], [{
          ...player(), sourceEvidence: { reference: 'altered' },
        }],
      ),
      calculateDatasetDigest(dataset(), [team()], []),
    ];

    for (const changed of changes) {
      expect(changed).not.toBe(original);
    }
  });

  it('rejects duplicate and cross-dataset rows', () => {
    expect(() => calculateDatasetDigest(
      dataset(), [team(), team()], [player()],
    )).toThrow();

    expect(() => calculateDatasetDigest(
      dataset(), [team()], [player(), player()],
    )).toThrow();

    expect(() => calculateDatasetDigest(
      dataset(), [{ ...team(), datasetId: 'd2' }], [player()],
    )).toThrow();

    expect(() => calculateDatasetDigest(
      dataset(), [team()], [{ ...player(), datasetId: 'd2' }],
    )).toThrow();
  });

  it('preserves exact BigInt content revisions', () => {
    const first = calculateDatasetDigest({
      ...dataset(), contentRevision: 9007199254740993n,
    }, [team()], [player()]);

    expect(calculateDatasetDigest({
      ...dataset(), contentRevision: '9007199254740993',
    }, [team()], [player()])).toBe(first);

    for (const revision of [-1n, 4, '04', '4.1', '9223372036854775808']) {
      expect(() => calculateDatasetDigest({
        ...dataset(), contentRevision: revision,
      }, [team()], [player()])).toThrow();
    }
  });

  it('accepts only matching lowercase SHA-256 digests', () => {
    const hash = calculateRulebookDigest(rulebook());

    expect(matchesSnapshotDigest(hash, hash)).toBe(true);
    expect(matchesSnapshotDigest(hash, '0'.repeat(64))).toBe(false);
    expect(matchesSnapshotDigest(hash.toUpperCase(), hash)).toBe(false);
    expect(matchesSnapshotDigest('z'.repeat(64), hash)).toBe(false);
    expect(matchesSnapshotDigest(null, hash)).toBe(false);
  });

  it('rejects missing content fields instead of omitting them', () => {
    expect(() => calculateRulebookDigest({
      ...rulebook(), currency: undefined,
    })).toThrow();

    expect(() => calculateDatasetDigest(
      dataset(), [team()], [{ ...player(), sourceEvidence: undefined }],
    )).toThrow();

    expect(() => calculateDatasetDigest(
      dataset(), [team()], [{ ...player(), basePrice: 2000000 }],
    )).toThrow();
  });
});
