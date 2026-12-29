import { describe, expect, it } from 'vitest';

import {
  parseReviewedBowlingEvidence,
} from './fresh-squad-bowling-evidence.policy.js';

function fixture(
  changes: Record<string, unknown> = {},
) {
  return {
    bowlingClassification: {
      version: 1,
      playerId: 'synthetic-player',
      status: 'REVIEWED',
      category: 'PACE',
      bowlingStyle: 'Right arm fast',
      sourceReference: 'synthetic-source',
      sourceLocator: 'synthetic-row-1',
      sourceSha256: 'a'.repeat(64),
      reviewReference: 'synthetic-review',
      ...changes,
    },
  };
}

describe('Fresh Squad bowling evidence', () => {
  it.each(['PACE', 'SPIN'])(
    'accepts structurally reviewed %s evidence',
    category => {
      expect(parseReviewedBowlingEvidence(
        'synthetic-player',
        fixture({ category }),
      ).category).toBe(category);
    },
  );

  it.each([null, undefined, [], 'PACE', 1, {}])(
    'rejects invalid evidence container %s',
    evidence => {
      expect(() => parseReviewedBowlingEvidence(
        'synthetic-player',
        evidence,
      )).toThrow(/evidence/i);
    },
  );

  it.each([0, 2, '1', null])(
    'rejects unsupported evidence version %s',
    version => {
      expect(() => parseReviewedBowlingEvidence(
        'synthetic-player',
        fixture({ version }),
      )).toThrow(/version/i);
    },
  );

  it('rejects mismatched player identity', () => {
    expect(() => parseReviewedBowlingEvidence(
      'different-player',
      fixture(),
    )).toThrow(/identity mismatch/i);
  });

  it.each([
    'PROVISIONAL',
    'HISTORICAL_MATCH',
    'UNVERIFIED',
    null,
  ])(
    'rejects unreviewed status %s',
    status => {
      expect(() => parseReviewedBowlingEvidence(
        'synthetic-player',
        fixture({ status }),
      )).toThrow(/reviewed/i);
    },
  );

  it.each(['UNKNOWN', 'FAST', null])(
    'rejects unsupported category %s',
    category => {
      expect(() => parseReviewedBowlingEvidence(
        'synthetic-player',
        fixture({ category }),
      )).toThrow(/category/i);
    },
  );

  it.each([
    'bowlingStyle',
    'sourceReference',
    'sourceLocator',
    'reviewReference',
  ])(
    'rejects missing %s',
    field => {
      expect(() => parseReviewedBowlingEvidence(
        'synthetic-player',
        fixture({ [field]: '' }),
      )).toThrow(/evidence/i);
    },
  );

  it.each([
    '',
    'abc',
    'g'.repeat(64),
    'a'.repeat(63),
    'a'.repeat(65),
  ])(
    'rejects malformed source digest %s',
    sourceSha256 => {
      expect(() => parseReviewedBowlingEvidence(
        'synthetic-player',
        fixture({ sourceSha256 }),
      )).toThrow(/digest/i);
    },
  );

  it('rejects blank player identity', () => {
    expect(() => parseReviewedBowlingEvidence(
      '',
      fixture(),
    )).toThrow(/identity/i);
  });

  it('returns an immutable evidence record', () => {
    expect(Object.isFrozen(
      parseReviewedBowlingEvidence(
        'synthetic-player',
        fixture(),
      ),
    )).toBe(true);
  });

  it('does not mutate input evidence', () => {
    const input = fixture();
    const original = structuredClone(input);

    parseReviewedBowlingEvidence(
      'synthetic-player',
      input,
    );

    expect(input).toEqual(original);
  });
});
