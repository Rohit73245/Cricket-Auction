import type {
  BrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

import {
  acceptCommittedSessionMetadata,
  acceptAcknowledgedSessionMetadata,
  sameBrowserMetadata,
} from './browser-metadata-transition.policy';

import {
  selectRestorationSuccessorCandidate,
} from './restoration-successor-recovery.policy';

type SessionEvidence = Parameters<
  typeof acceptCommittedSessionMetadata
>[2];

type RecoveryEvidence = SessionEvidence & Readonly<{
  operationId: string;
  userId: string;
  sessionId: string;
  contextExpiresAt: string;
}>;

/**
 * Pure metadata transition after authenticated server recovery
 * and independent acknowledgement verification.
 *
 * Does not authorize recovery, adoption or storage mutation.
 */
export function acceptRecoveredRestorationMetadata(
  original: BrowserCoordinationMetadata,
  current: BrowserCoordinationMetadata,
  predecessor: Readonly<{
    operationId: string;
    userId: string;
    sessionId: string;
  }>,
  originalRevision: string,
  response: RecoveryEvidence,
  verified: Readonly<{
    outcome: string;
    contextRevision: string;
  }>,
): BrowserCoordinationMetadata {
  function invalid(): never {
    throw new Error('Invalid restoration recovery metadata');
  }

  const operation = current.operation;
  const refresh = original.refresh;
  const currentRefresh = current.refresh;

  if (
    operation === null ||
    refresh === null ||
    currentRefresh === null ||
    original.operation !== null ||
    original.preparation != null ||
    current.preparation != null ||
    refresh.generation !== '0' ||
    current.version !== original.version ||
    current.context.slot !== original.context.slot ||
    current.context.expiresAt !== original.context.expiresAt ||
    currentRefresh.expiresAt !== refresh.expiresAt ||
    response.operationId !== operation.id ||
    response.userId !== predecessor.userId ||
    response.sessionId !== predecessor.sessionId ||
    response.contextExpiresAt !== original.context.expiresAt ||
    response.sessionExpiresAt !== refresh.expiresAt ||
    response.refreshGeneration !== '1' ||
    verified.outcome !== 'ACKNOWLEDGED'
  ) {
    return invalid();
  }

  const candidate = selectRestorationSuccessorCandidate(
    predecessor.operationId,
    originalRevision,
    operation.id,
    operation.kind,
    current.context.revision,
    currentRefresh.generation,
  );

  if (
    candidate === null ||
    original.context.revision !== candidate.preparedRevision ||
    response.contextRevision !== candidate.committedRevision ||
    verified.contextRevision !== candidate.committedRevision
  ) {
    return invalid();
  }

  // Reconstruct the expected prepared metadata from the
  // retained original receipt and current operation marker.
  const prepared: BrowserCoordinationMetadata = {
    ...original,
    operation,
  };

  const committed = acceptCommittedSessionMetadata(
    prepared,
    operation.id,
    response,
  );

  const expectedCurrent =
    candidate.localPhase === 'PREPARED_REVISION'
      ? prepared
      : committed;

  if (!sameBrowserMetadata(expectedCurrent, current)) {
    return invalid();
  }

  return acceptAcknowledgedSessionMetadata(
    prepared,
    committed,
    {
      operationId: operation.id,
      acknowledged: true,
      outcome: 'SESSION',
      verifiedOutcome: verified.outcome,
      contextRevision: verified.contextRevision,
    },
  );
}
