/**
 * Reviewed operational correction for the IPL 2026 source conflict.
 *
 * Only the specifically approved correction is supported.
 * The original official metadata must never be overwritten.
 *
 * Callers must load sourceEvidence from a verified, permanently
 * bound snapshot. This policy does not authenticate a snapshot
 * or independently authorize publication.
 */
const APPROVED = {
  "version": 1,
  "status": "REVIEWED_OPERATIONAL_ADJUSTMENT",
  "leagueId": "IPL",
  "season": "2026",
  "officialSerial": 360,
  "originalSetNumber": 31,
  "originalSetCode": "UBA4",
  "correctedSetNumber": 30,
  "correctedSetCode": "UBA4",
  "sourceSha256": "8ebbe68c4393ca06abb775eeaaa2aa423eec94f747a1c725e2d5b4338b15102d",
  "sourcePdfSha256": "bd1fbe5bbcff61dcfae5c7e30b12881f8b3bb90ac6603ca83046123910ece7c7",
  "sourceLocator": "official-serial:360",
  "reviewReference": "CP20-WP2-IPL2026-S360-APPROVAL"
} as const;

type Row = Readonly<Record<string, unknown>>;

export type ReviewedOfficialSetCorrection =
  Readonly<typeof APPROVED & { playerId: string }>;

function record(value: unknown): Row | null {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) {
    return null;
  }

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) {
    return null;
  }

  return value as Row;
}

export function parseReviewedOfficialSetCorrection(
  input: unknown,
  scope?: {
    readonly leagueId: unknown;
    readonly season: unknown;
  },
): ReviewedOfficialSetCorrection | null {
  const row = record(input);

  if (!row) {
    throw new Error('Invalid official set correction player.');
  }

  const source = record(row.sourceEvidence);

  const present =
    source !== null &&
    Object.prototype.hasOwnProperty.call(
      source, 'officialSetCorrection',
    );

  const correctScope =
    scope === undefined ||
    (
      scope.leagueId === APPROVED.leagueId &&
      scope.season === APPROVED.season
    );

  const target =
    correctScope &&
    row.playerName === 'Abhimanyu Easwaran' &&
    row.officialSerial === APPROVED.officialSerial;

  if (!present) {
    if (target) {
      throw new Error('Required official set correction missing.');
    }

    return null;
  }

  const evidence = record(source!.officialSetCorrection);

  if (
    !target ||
    !evidence ||
    typeof row.playerId !== 'string' ||
    !row.playerId.trim() ||
    evidence.playerId !== row.playerId ||
    row.officialSetNumber !== APPROVED.originalSetNumber ||
    row.officialSetCode !== APPROVED.originalSetCode ||
    row.officialRetainedTeamCode !== null ||
    row.isOfficialAuctionListed !== true ||
    row.role !== 'BATTER' ||
    row.classification !== 'UNCAPPED'
  ) {
    throw new Error('Official set correction identity mismatch.');
  }

  const keys = [...Object.keys(APPROVED), 'playerId'];

  if (
    Object.keys(evidence).length !== keys.length ||
    keys.some(key =>
      !Object.prototype.hasOwnProperty.call(evidence, key)
    )
  ) {
    throw new Error('Invalid official set correction fields.');
  }

  for (const [key, value] of Object.entries(APPROVED)) {
    if (evidence[key] !== value) {
      throw new Error(
        `Invalid official set correction evidence: ${key}`,
      );
    }
  }

  return Object.freeze({
    ...APPROVED,
    playerId: row.playerId,
  });
}
