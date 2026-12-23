import {
  isValidGoogleSubject,
} from './google-credential.policy.js';

export interface GoogleEnrollmentHandoffSnapshot {
  readonly contextId: string;
  readonly loginOperationId: string;
  readonly consumptionOperationId: string;
  readonly issuanceContextId: string;
  readonly contextRevision: bigint;
  readonly issuanceRevision: bigint;
  readonly loginRevision: bigint;
  readonly loginKind: string;
  readonly loginStatus: string;
  readonly issuanceStatus: string;
  readonly consumedAt: Date | null;
  readonly challengeExpiresAt: Date;
  readonly verifiedSubject: string;
  readonly consumedSubject: string | null;
  readonly now: Date;
}

function validDate(value: unknown): value is Date {
  return value instanceof Date &&
    Number.isFinite(value.getTime());
}

export function isGoogleEnrollmentHandoffEligible(
  snapshot: GoogleEnrollmentHandoffSnapshot,
): boolean {
  if (!snapshot) return false;

  return (
    typeof snapshot.contextId === 'string' &&
    snapshot.contextId.length > 0 &&
    typeof snapshot.loginOperationId === 'string' &&
    snapshot.loginOperationId.length > 0 &&
    snapshot.contextId === snapshot.issuanceContextId &&
    snapshot.loginOperationId ===
      snapshot.consumptionOperationId &&
    typeof snapshot.contextRevision === 'bigint' &&
    snapshot.contextRevision >= 0n &&
    snapshot.contextRevision === snapshot.issuanceRevision &&
    snapshot.contextRevision === snapshot.loginRevision &&
    snapshot.loginKind === 'GOOGLE_LOGIN' &&
    snapshot.loginStatus === 'PROCESSING' &&
    snapshot.issuanceStatus === 'ACKNOWLEDGED' &&
    isValidGoogleSubject(snapshot.verifiedSubject) &&
    snapshot.verifiedSubject === snapshot.consumedSubject &&
    validDate(snapshot.consumedAt) &&
    validDate(snapshot.challengeExpiresAt) &&
    validDate(snapshot.now) &&
    snapshot.consumedAt <= snapshot.now &&
    snapshot.consumedAt < snapshot.challengeExpiresAt
  );
}
