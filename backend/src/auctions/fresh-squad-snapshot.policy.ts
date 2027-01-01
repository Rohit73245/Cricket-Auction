/**
 * Internal metadata eligibility policy.
 *
 * A successful result does not establish source authenticity,
 * recompute a digest, authorize a user or activate an auction.
 * These remain separate mandatory application boundaries.
 */

export interface FreshSquadScope {
  leagueId: string;
  season: string;
}

export interface VerifiedSnapshotMetadata {
  id: string;
  leagueId: string;
  season: string;
  version: number;
  verifiedAt: Date | null;
  contentDigest: string | null;
}

export interface FreshSquadRulebookMetadata
  extends VerifiedSnapshotMetadata {
  format: string;
}

export interface FreshSquadDatasetMetadata
  extends VerifiedSnapshotMetadata {
  freshSquadReady: boolean;
}

function isCanonicalNonEmptyString(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value
  );
}

function matchesScope(
  metadata: VerifiedSnapshotMetadata,
  scope: FreshSquadScope,
): boolean {
  return (
    metadata.leagueId === scope.leagueId &&
    metadata.season === scope.season
  );
}

function hasVerifiedMetadata(
  metadata: VerifiedSnapshotMetadata,
): boolean {
  return (
    isCanonicalNonEmptyString(metadata.id) &&
    Number.isSafeInteger(metadata.version) &&
    metadata.version > 0 &&
    metadata.verifiedAt instanceof Date &&
    Number.isFinite(metadata.verifiedAt.getTime()) &&
    typeof metadata.contentDigest === 'string' &&
    /^[a-f0-9]{64}$/i.test(metadata.contentDigest)
  );
}

export function hasFreshSquadSnapshotMetadata(
  scope: FreshSquadScope,
  rulebook: FreshSquadRulebookMetadata | null | undefined,
  dataset: FreshSquadDatasetMetadata | null | undefined,
): boolean {
  if (
    !isCanonicalNonEmptyString(scope.leagueId) ||
    !isCanonicalNonEmptyString(scope.season) ||
    !rulebook ||
    !dataset
  ) {
    return false;
  }

  return (
    rulebook.format === 'FRESH_SQUAD' &&
    dataset.freshSquadReady === true &&
    matchesScope(rulebook, scope) &&
    matchesScope(dataset, scope) &&
    hasVerifiedMetadata(rulebook) &&
    hasVerifiedMetadata(dataset)
  );
}


export interface OfficialRetentionDatasetMetadata
  extends VerifiedSnapshotMetadata {
  officialRetentionReady: boolean;
}

/**
 * Official retention requires its own verified readiness.
 * Fresh Squad or Custom Retention readiness is insufficient.
 */
export function hasOfficialRetentionSnapshotMetadata(
  scope: FreshSquadScope,
  rulebook: FreshSquadRulebookMetadata | null | undefined,
  dataset: OfficialRetentionDatasetMetadata | null | undefined,
): boolean {
  if (
    !isCanonicalNonEmptyString(scope.leagueId) ||
    !isCanonicalNonEmptyString(scope.season) ||
    !rulebook ||
    !dataset
  ) {
    return false;
  }

  return (
    rulebook.format === 'OFFICIAL_RETENTION' &&
    dataset.officialRetentionReady === true &&
    matchesScope(rulebook, scope) &&
    matchesScope(dataset, scope) &&
    hasVerifiedMetadata(rulebook) &&
    hasVerifiedMetadata(dataset)
  );
}


export interface CustomRetentionDatasetMetadata
  extends VerifiedSnapshotMetadata {
  customRetentionReady: boolean;
}

/**
 * Existing League Custom Retention requires its own verified
 * dataset readiness. Other auction-format readiness is insufficient.
 */
export function hasCustomRetentionSnapshotMetadata(
  scope: FreshSquadScope,
  rulebook: FreshSquadRulebookMetadata | null | undefined,
  dataset: CustomRetentionDatasetMetadata | null | undefined,
): boolean {
  if (
    !isCanonicalNonEmptyString(scope.leagueId) ||
    !isCanonicalNonEmptyString(scope.season) ||
    !rulebook ||
    !dataset
  ) {
    return false;
  }

  return (
    rulebook.format === 'CUSTOM_RETENTION' &&
    dataset.customRetentionReady === true &&
    matchesScope(rulebook, scope) &&
    matchesScope(dataset, scope) &&
    hasVerifiedMetadata(rulebook) &&
    hasVerifiedMetadata(dataset)
  );
}
