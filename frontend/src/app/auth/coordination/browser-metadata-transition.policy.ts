import {
  parseCoordinatedSessionReconciliationResponse,
} from '../models/auth-response.validation';

import {
  parseBrowserCoordinationMetadata,
  type BrowserCoordinationMetadata,
  type BrowserOperationMetadata,
  type BrowserPreparationKind,
} from './browser-coordination-metadata.policy';

export class BrowserMetadataTransitionError extends Error {
  constructor() {
    super('Invalid browser coordination transition.');
    this.name = 'BrowserMetadataTransitionError';
  }
}

function invalid(): never {
  throw new BrowserMetadataTransitionError();
}

export function contextReference(
  value: BrowserCoordinationMetadata,
) {
  const metadata = parseBrowserCoordinationMetadata(value);

  if (BigInt(metadata.context.revision) < 1n) {
    return invalid();
  }

  return Object.freeze({
    contextSlot: metadata.context.slot,
    contextRevision: metadata.context.revision,
  });
}

export function operationReference(
  value: BrowserCoordinationMetadata,
) {
  const metadata = parseBrowserCoordinationMetadata(value);

  if (metadata.operation === null) {
    return invalid();
  }

  return Object.freeze({
    ...contextReference(metadata),
    operationSlot: metadata.operation.slot,
  });
}

export function createPreparedContextMetadata(
  response: {
    contextSlot: string;
    contextRevision: string;
    expiresAt: string;
  },
): BrowserCoordinationMetadata {
  if (response.contextRevision !== '0') {
    return invalid();
  }

  return parseBrowserCoordinationMetadata({
    version: 1,
    context: {
      slot: response.contextSlot,
      revision: response.contextRevision,
      expiresAt: response.expiresAt,
    },
    operation: null,
    refresh: null,
  });
}

export function confirmContextMetadata(
  value: BrowserCoordinationMetadata,
  response: {
    contextSlot: string;
    contextRevision: string;
    expiresAt: string;
  },
): BrowserCoordinationMetadata {
  const metadata = parseBrowserCoordinationMetadata(value);

  if (
    metadata.context.revision !== '0' ||
    metadata.operation !== null ||
    metadata.preparation != null ||
    metadata.refresh !== null ||
    response.contextSlot !== metadata.context.slot ||
    response.contextRevision !== '1' ||
    response.expiresAt !== metadata.context.expiresAt
  ) {
    return invalid();
  }

  return parseBrowserCoordinationMetadata({
    ...metadata,
    context: {
      ...metadata.context,
      revision: '1',
    },
  });
}

export function attachPreparedOperationMetadata(
  value: BrowserCoordinationMetadata,
  operation: BrowserOperationMetadata,
  expectedKind: Exclude<
    BrowserOperationMetadata['kind'],
    'GOOGLE_ENROLLMENT'
  >,
): BrowserCoordinationMetadata {
  const metadata = parseBrowserCoordinationMetadata(value);

  contextReference(metadata);

  if (
    metadata.operation !== null ||
    metadata.preparation != null ||
    operation.kind === 'GOOGLE_ENROLLMENT' ||
    operation.kind !== expectedKind
  ) {
    return invalid();
  }

  return parseBrowserCoordinationMetadata({
    ...metadata,
    operation,
  });
}

export function assertOperationConfirmation(
  value: BrowserCoordinationMetadata,
  response: {
    operationId: string;
    confirmed: boolean;
  },
): void {
  const metadata = parseBrowserCoordinationMetadata(value);

  operationReference(metadata);

  if (
    metadata.operation === null ||
    response.confirmed !== true ||
    response.operationId !== metadata.operation.id
  ) {
    return invalid();
  }
}

/**
 * Compare exact validated snapshots.
 *
 * This is a local consistency check, not proof of
 * server-side authentication or operation completion.
 */
export function sameBrowserMetadata(
  first: unknown,
  second: unknown,
): boolean {
  try {
    return JSON.stringify(
      parseBrowserCoordinationMetadata(first),
    ) === JSON.stringify(
      parseBrowserCoordinationMetadata(second),
    );
  } catch {
    return false;
  }
}


/**
 * Records the non-secret request identity before transmission.
 * The caller must persist and verify this snapshot under the lock.
 */
export function beginDurablePreparationMetadata(
  value: BrowserCoordinationMetadata,
  requestId: string,
  kind: BrowserPreparationKind,
): BrowserCoordinationMetadata {
  const metadata = parseBrowserCoordinationMetadata(value);

  contextReference(metadata);

  if (
    metadata.operation !== null ||
    metadata.preparation != null
  ) {
    return invalid();
  }

  return parseBrowserCoordinationMetadata({
    ...metadata,
    version: 2,
    preparation: {
      requestId,
      kind,
      contextRevision: metadata.context.revision,
    },
  });
}

/**
 * Atomically replaces the marker with the returned operation.
 * No operation confirmation or authentication is performed here.
 */
export function acceptDurablePreparationMetadata(
  value: BrowserCoordinationMetadata,
  response: {
    requestId: string;
    operationId: string;
    kind: BrowserPreparationKind;
    operationSlot: string;
    expiresAt: string;
  },
): BrowserCoordinationMetadata {
  const metadata = parseBrowserCoordinationMetadata(value);
  const marker = metadata.preparation;

  contextReference(metadata);

  if (
    marker == null ||
    metadata.operation !== null ||
    response.requestId !== marker.requestId ||
    response.kind !== marker.kind
  ) {
    return invalid();
  }

  return parseBrowserCoordinationMetadata({
    ...metadata,
    preparation: null,
    operation: {
      id: response.operationId,
      kind: response.kind,
      slot: response.operationSlot,
      expiresAt: response.expiresAt,
    },
  });
}

/**
 * Requires a validated, server-confirmed cancellation response.
 * A missing preparation status is not sufficient.
 */
export function acceptDurableCancellationMetadata(
  value: BrowserCoordinationMetadata,
  response: {
    requestId: string;
    cancelled: boolean;
  },
): BrowserCoordinationMetadata {
  const metadata = parseBrowserCoordinationMetadata(value);
  const marker = metadata.preparation;

  contextReference(metadata);

  if (
    marker == null ||
    metadata.operation !== null ||
    response.requestId !== marker.requestId ||
    response.cancelled !== true
  ) {
    return invalid();
  }

  return parseBrowserCoordinationMetadata({
    ...metadata,
    preparation: null,
  });
}

/**
 * Builds a candidate metadata snapshot after confirmed recovery.
 *
 * Callers must independently verify the authoritative response,
 * operation binding, current snapshot and lifetimes under the lock.
 *
 * This function does not persist metadata, authenticate a user,
 * release restrictions or issue credentials.
 */
export function acceptRecoveredOperationMetadata(
  value: BrowserCoordinationMetadata,
  response: {
    operationId: string;
    outcome: string;
    contextRevision: string;
  },
): BrowserCoordinationMetadata {
  const metadata = parseBrowserCoordinationMetadata(value);

  operationReference(metadata);

  if (
    metadata.operation === null ||
    metadata.preparation != null ||
    metadata.operation.kind === 'GOOGLE_CHALLENGE' ||
    response.operationId !== metadata.operation.id ||
    response.outcome !== 'RECOVERED' ||
    typeof response.contextRevision !== 'string' ||
    response.contextRevision.length > 19 ||
    !/^(?:0|[1-9][0-9]*)$(?![\s\S])/.test(
      response.contextRevision,
    )
  ) {
    return invalid();
  }

  const previous = BigInt(metadata.context.revision);
  const recovered = BigInt(response.contextRevision);

  if (
    recovered < previous ||
    recovered > previous + 2n ||
    recovered > 9223372036854775807n
  ) {
    return invalid();
  }

  return parseBrowserCoordinationMetadata({
    ...metadata,
    context: {
      ...metadata.context,
      revision: response.contextRevision,
    },
    operation: null,
    refresh: null,
  });
}

export interface BrowserSessionMetadataEvidence {
  readonly sessionCreatedAt: string;
  readonly sessionExpiresAt: string;
  readonly refreshCookieSlot: string;
  readonly refreshGeneration: string;
  readonly contextRevision: string;
}

/**
 * Builds a candidate from a validated session response.
 *
 * The caller must retain the exclusive browser lock and
 * verify the server operation, response identity, account
 * binding, current snapshot and acknowledgement.
 *
 * Never persists access credentials or authenticates a user.
 */
export function acceptCommittedSessionMetadata(
  value: BrowserCoordinationMetadata,
  operationId: string,
  response: BrowserSessionMetadataEvidence,
): BrowserCoordinationMetadata {
  const metadata = parseBrowserCoordinationMetadata(value);

  operationReference(metadata);

  const operation = metadata.operation;

  if (
    operation === null ||
    operation.id !== operationId ||
    operation.kind === 'GOOGLE_CHALLENGE' ||
    metadata.preparation != null
  ) {
    return invalid();
  }

  const candidate = parseBrowserCoordinationMetadata({
    ...metadata,
    context: {
      ...metadata.context,
      revision: response.contextRevision,
      expiresAt: response.sessionExpiresAt,
    },
    refresh: {
      slot: response.refreshCookieSlot,
      generation: response.refreshGeneration,
      expiresAt: response.sessionExpiresAt,
    },
  });

  const createdAt = Date.parse(response.sessionCreatedAt);
  const expiresAt = Date.parse(response.sessionExpiresAt);

  if (
    typeof response.sessionCreatedAt !== 'string' ||
    !Number.isFinite(createdAt) ||
    new Date(createdAt).toISOString() !==
      response.sessionCreatedAt ||
    expiresAt - createdAt !== 2592000000 ||
    BigInt(candidate.context.revision) !==
      BigInt(metadata.context.revision) + 1n ||
    candidate.refresh === null
  ) {
    return invalid();
  }

  if (
    metadata.refresh !== null &&
    candidate.refresh.slot === metadata.refresh.slot
  ) {
    return invalid();
  }

  const rotation =
    operation.kind === 'SESSION_REFRESH' ||
    operation.kind === 'SESSION_RESTORE';

  if (rotation) {
    if (
      metadata.refresh === null ||
      candidate.refresh.expiresAt !==
        metadata.refresh.expiresAt ||
      BigInt(candidate.refresh.generation) !==
        BigInt(metadata.refresh.generation) + 1n
    ) {
      return invalid();
    }
  } else if (candidate.refresh.generation !== '0') {
    return invalid();
  }

  // Keep the operation marker until verified acknowledgement.
  return candidate;
}

/**
 * Finalizes an acknowledged session candidate.
 *
 * This is a pure transition, not authorization.
 * Both snapshots must originate from the same lock-held
 * operation and verified server response.
 */
export function acceptAcknowledgedSessionMetadata(
  original: BrowserCoordinationMetadata,
  committed: BrowserCoordinationMetadata,
  evidence: {
    operationId: string;
    acknowledged: boolean;
    outcome: string;
    verifiedOutcome: string;
    contextRevision: string;
  },
): BrowserCoordinationMetadata {
  const before = parseBrowserCoordinationMetadata(original);
  const after = parseBrowserCoordinationMetadata(committed);

  if (
    before.operation === null ||
    after.operation === null ||
    after.refresh === null ||
    before.operation.id !== evidence.operationId ||
    evidence.acknowledged !== true ||
    evidence.outcome !== 'SESSION' ||
    evidence.verifiedOutcome !== 'ACKNOWLEDGED' ||
    evidence.contextRevision !== after.context.revision
  ) {
    return invalid();
  }

  const expiresAt = Date.parse(after.refresh.expiresAt);

  const expected = acceptCommittedSessionMetadata(
    before,
    evidence.operationId,
    {
      sessionCreatedAt: new Date(
        expiresAt - 2592000000,
      ).toISOString(),
      sessionExpiresAt: after.refresh.expiresAt,
      refreshCookieSlot: after.refresh.slot,
      refreshGeneration: after.refresh.generation,
      contextRevision: after.context.revision,
    },
  );

  if (!sameBrowserMetadata(expected, after)) {
    return invalid();
  }

  return parseBrowserCoordinationMetadata({
    ...after,
    operation: null,
  });
}


/**
 * Builds a candidate for the server-created enrollment successor.
 *
 * The caller must retain the exclusive browser lock, verify
 * the predecessor and successor server states, check lifetimes
 * and persist the candidate before delivering enrollment data.
 *
 * No enrollment credentials are persisted by this transition.
 */
export function acceptGoogleEnrollmentSuccessorMetadata(
  value: BrowserCoordinationMetadata,
  predecessorId: string,
  response: {
    operationId: string;
    operationSlot: string;
    operationExpiresAt: string;
    enrollmentSlot: string;
    enrollmentExpiresAt: string;
  },
): BrowserCoordinationMetadata {
  const metadata = parseBrowserCoordinationMetadata(value);

  operationReference(metadata);

  const predecessor = metadata.operation;

  if (
    predecessor === null ||
    predecessor.kind !== 'GOOGLE_LOGIN' ||
    predecessor.id !== predecessorId ||
    metadata.preparation != null ||
    response.operationId === predecessor.id ||
    response.operationSlot === predecessor.slot ||
    response.enrollmentSlot === predecessor.slot ||
    response.enrollmentSlot === metadata.context.slot ||
    response.enrollmentSlot === metadata.refresh?.slot ||
    response.enrollmentSlot === response.operationSlot ||
    typeof response.enrollmentSlot !== 'string' ||
    response.enrollmentSlot.length !== 64 ||
    !/^[0-9a-f]{64}$/.test(response.enrollmentSlot)
  ) {
    return invalid();
  }

  const candidate = parseBrowserCoordinationMetadata({
    ...metadata,
    operation: {
      id: response.operationId,
      kind: 'GOOGLE_ENROLLMENT',
      slot: response.operationSlot,
      expiresAt: response.operationExpiresAt,
    },
  });

  const enrollmentExpiry =
    Date.parse(response.enrollmentExpiresAt);

  if (
    typeof response.enrollmentExpiresAt !== 'string' ||
    !Number.isFinite(enrollmentExpiry) ||
    new Date(enrollmentExpiry).toISOString() !==
      response.enrollmentExpiresAt ||
    enrollmentExpiry >
      Date.parse(response.operationExpiresAt)
  ) {
    return invalid();
  }

  return candidate;
}


/**
 * Accepts authoritative acknowledged-session metadata.
 *
 * The caller must hold the browser lock, verify server
 * status, obtain the authoritative response, and compare
 * the current persisted snapshot before writing.
 *
 * This transition never establishes authentication.
 */
export function acceptReconciledSessionMetadata(
  value: BrowserCoordinationMetadata,
  rawResponse: unknown,
  now: number,
): BrowserCoordinationMetadata {
  const metadata = parseBrowserCoordinationMetadata(value);
  const response =
    parseCoordinatedSessionReconciliationResponse(rawResponse);

  operationReference(metadata);

  const operation = metadata.operation;

  if (
    operation === null ||
    operation.kind === 'GOOGLE_CHALLENGE' ||
    metadata.preparation != null ||
    operation.id !== response.operationId ||
    !Number.isFinite(now) ||
    now >= Date.parse(operation.expiresAt) ||
    now >= Date.parse(metadata.context.expiresAt) ||
    now >= Date.parse(response.contextExpiresAt) ||
    now < Date.parse(response.sessionCreatedAt) ||
    response.contextExpiresAt !== response.sessionExpiresAt
  ) {
    return invalid();
  }

  const previous = BigInt(metadata.context.revision);
  const authoritative = BigInt(response.contextRevision);

  if (
    authoritative < 2n ||
    (
      authoritative !== previous &&
      authoritative !== previous + 1n
    )
  ) {
    return invalid();
  }

  const rotation =
    operation.kind === 'SESSION_REFRESH' ||
    operation.kind === 'SESSION_RESTORE';

  if (
    rotation
      ? BigInt(response.refreshGeneration) < 1n
      : response.refreshGeneration !== '0'
  ) {
    return invalid();
  }

  if (authoritative === previous) {
    // A committed snapshot was already persisted.
    // It must agree exactly with the authoritative evidence.
    if (
      metadata.refresh === null ||
      metadata.context.expiresAt !== response.contextExpiresAt ||
      metadata.refresh.slot !== response.refreshCookieSlot ||
      metadata.refresh.generation !== response.refreshGeneration ||
      metadata.refresh.expiresAt !== response.sessionExpiresAt
    ) {
      return invalid();
    }

    return parseBrowserCoordinationMetadata({
      ...metadata,
      operation: null,
    });
  }

  // The browser still holds its pre-commit snapshot.
  // Reuse the existing strict session transition.
  const committed = acceptCommittedSessionMetadata(
    metadata,
    operation.id,
    response,
  );

  return parseBrowserCoordinationMetadata({
    ...committed,
    operation: null,
  });
}


/**
 * Builds a candidate after authoritative email-login failure.
 *
 * The caller must retain the exclusive browser lock, verify
 * the server response against the exact operation reference,
 * and compare the persisted snapshot before writing.
 *
 * Never establishes authentication, changes refresh metadata,
 * releases restrictions, or performs storage mutations.
 */
export function acceptFailedEmailLoginMetadata(
  value: BrowserCoordinationMetadata,
  evidence: Readonly<{
    operationId: string;
    outcome: string;
    contextRevision: string;
  }>,
  now: number,
): BrowserCoordinationMetadata {
  const metadata = parseBrowserCoordinationMetadata(value);

  operationReference(metadata);

  const operation = metadata.operation;

  if (
    operation === null ||
    operation.kind !== 'EMAIL_LOGIN' ||
    metadata.preparation != null ||
    evidence.operationId !== operation.id ||
    evidence.outcome !== 'FAILED' ||
    evidence.contextRevision !== metadata.context.revision ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    now >= Date.parse(metadata.context.expiresAt) ||
    now >= Date.parse(operation.expiresAt)
  ) {
    return invalid();
  }

  // Failure does not advance the context revision or
  // authorize removal of existing refresh metadata.
  return parseBrowserCoordinationMetadata({
    ...metadata,
    operation: null,
  });
}
