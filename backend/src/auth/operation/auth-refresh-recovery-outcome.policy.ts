export type RefreshRecoveryDisposition =
  | 'ROTATED'
  | 'REVOKED'
  | 'UNAVAILABLE';

export function classifyRefreshRecoveryOutcome(
  kind: unknown,
  status: unknown,
  outcome: unknown,
): RefreshRecoveryDisposition {
  if (
    kind !== 'SESSION_REFRESH' &&
    kind !== 'SESSION_RESTORE'
  ) {
    return 'UNAVAILABLE';
  }

  if (
    status !== 'COMMITTED' &&
    status !== 'ACKNOWLEDGED' &&
    status !== 'RECOVERY_REQUIRED' &&
    status !== 'RECOVERED'
  ) {
    return 'UNAVAILABLE';
  }

  if (outcome === 'REFRESH_REPLAY_REVOKED') {
    return 'REVOKED';
  }

  if (outcome === 'REFRESH_ROTATED') {
    return 'ROTATED';
  }

  return 'UNAVAILABLE';
}

/**
 * Outcome classification alone never authorizes
 * credential issuance, acknowledgement or recovery.
 * Those actions require separately verified context,
 * operation and current session evidence.
 */
