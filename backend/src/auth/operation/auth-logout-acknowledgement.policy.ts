import {
  classifyLogoutStatus,
  type LogoutStatusEvidence,
} from './auth-logout-status.policy.js';

export type LogoutAcknowledgementOutcome =
  'ACKNOWLEDGE' | 'ALREADY_ACKNOWLEDGED' | 'UNAVAILABLE';

export function classifyLogoutAcknowledgement(
  evidence: LogoutStatusEvidence,
): LogoutAcknowledgementOutcome {
  if (!evidence) {
    return 'UNAVAILABLE';
  }

  if (evidence.status === 'COMMITTED') {
    return classifyLogoutStatus(evidence) === 'LOGOUT_COMMITTED'
      ? 'ACKNOWLEDGE'
      : 'UNAVAILABLE';
  }

  if (evidence.status !== 'ACKNOWLEDGED') {
    return 'UNAVAILABLE';
  }

  const acknowledgedAt = evidence.acknowledgedAt;
  const committedAt = evidence.committedAt;

  if (
    !(acknowledgedAt instanceof Date) ||
    !Number.isFinite(acknowledgedAt.getTime()) ||
    !(committedAt instanceof Date) ||
    !Number.isFinite(committedAt.getTime()) ||
    acknowledgedAt < committedAt ||
    acknowledgedAt >= evidence.expiresAt ||
    acknowledgedAt > evidence.now
  ) {
    return 'UNAVAILABLE';
  }

  return classifyLogoutStatus({
    ...evidence,
    status: 'COMMITTED',
    acknowledgedAt: null,
  }) === 'LOGOUT_COMMITTED'
    ? 'ALREADY_ACKNOWLEDGED'
    : 'UNAVAILABLE';
}
