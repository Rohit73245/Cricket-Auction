export type BowlingCategory = 'PACE' | 'SPIN';

export interface ReviewedBowlingEvidence {
  readonly version: 1;
  readonly playerId: string;
  readonly status: 'REVIEWED';
  readonly category: BowlingCategory;
  readonly bowlingStyle: string;
  readonly sourceReference: string;
  readonly sourceLocator: string;
  readonly sourceSha256: string;
  readonly reviewReference: string;
}

function record(
  value: unknown,
): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) {
    throw new Error('Invalid bowling evidence object.');
  }

  return value as Record<string, unknown>;
}

function requiredText(
  value: unknown,
  field: string,
): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value !== value.trim()
  ) {
    throw new Error(`Invalid bowling evidence ${field}.`);
  }

  return value;
}

/**
 * Validates the structure and player identity of a reviewed
 * bowling evidence record.
 *
 * This parser does not authenticate external source documents
 * or independently establish that a review occurred.
 *
 * Runtime callers must obtain evidence from a verified,
 * permanently bound snapshot. Maintainer publication must
 * independently verify source material and review provenance.
 */
export function parseReviewedBowlingEvidence(
  playerId: string,
  sourceEvidence: unknown,
): ReviewedBowlingEvidence {
  requiredText(playerId, 'player identity');

  const source = record(sourceEvidence);
  const evidence = record(source.bowlingClassification);

  if (evidence.version !== 1) {
    throw new Error('Unsupported bowling evidence version.');
  }

  if (evidence.playerId !== playerId) {
    throw new Error('Bowling evidence player identity mismatch.');
  }

  if (evidence.status !== 'REVIEWED') {
    throw new Error('Bowling evidence has not been reviewed.');
  }

  if (
    evidence.category !== 'PACE' &&
    evidence.category !== 'SPIN'
  ) {
    throw new Error('Invalid bowling evidence category.');
  }

  const sourceSha256 = requiredText(
    evidence.sourceSha256,
    'source digest',
  );

  if (!/^[a-f0-9]{64}$/.test(sourceSha256)) {
    throw new Error('Invalid bowling evidence source digest.');
  }

  return Object.freeze({
    version: 1,
    playerId,
    status: 'REVIEWED',
    category: evidence.category,
    bowlingStyle: requiredText(
      evidence.bowlingStyle,
      'bowling style',
    ),
    sourceReference: requiredText(
      evidence.sourceReference,
      'source reference',
    ),
    sourceLocator: requiredText(
      evidence.sourceLocator,
      'source locator',
    ),
    sourceSha256,
    reviewReference: requiredText(
      evidence.reviewReference,
      'review reference',
    ),
  });
}
