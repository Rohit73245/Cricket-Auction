const MAX_REVISION = 9223372036854775807n;

function validId(value: unknown): value is string {
  return typeof value === 'string' &&
    value.length === 36 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
      .test(value);
}

function positiveRevision(value: unknown): bigint | null {
  if (
    typeof value !== 'string' ||
    value.length > 19 ||
    !/^[1-9][0-9]*$/.test(value)
  ) {
    return null;
  }

  const parsed = BigInt(value);

  return parsed <= MAX_REVISION ? parsed : null;
}

export interface RestorationSuccessorCandidate {
  readonly operationId: string;
  readonly originalRevision: string;
  readonly preparedRevision: string;
  readonly committedRevision: string;
  readonly localPhase: 'PREPARED_REVISION' | 'COMMITTED_REVISION';
}

/**
 * Structural candidate selection only.
 *
 * Does not establish server commitment, cookie ownership,
 * session identity or authorization to adopt credentials.
 */
export function selectRestorationSuccessorCandidate(
  predecessorOperationId: unknown,
  originalRevision: unknown,
  successorOperationId: unknown,
  successorKind: unknown,
  localRevision: unknown,
  refreshGeneration: unknown,
): Readonly<RestorationSuccessorCandidate> | null {
  if (
    !validId(predecessorOperationId) ||
    !validId(successorOperationId) ||
    predecessorOperationId === successorOperationId ||
    successorKind !== 'SESSION_RESTORE'
  ) {
    return null;
  }

  const original = positiveRevision(originalRevision);
  const local = positiveRevision(localRevision);

  if (
    original === null ||
    local === null ||
    original > MAX_REVISION - 2n
  ) {
    return null;
  }

  const prepared = original + 1n;
  const committed = original + 2n;

  if (
    local === prepared &&
    refreshGeneration === '0'
  ) {
    return Object.freeze({
      operationId: successorOperationId,
      originalRevision: original.toString(),
      preparedRevision: prepared.toString(),
      committedRevision: committed.toString(),
      localPhase: 'PREPARED_REVISION',
    });
  }

  if (
    local === committed &&
    refreshGeneration === '1'
  ) {
    return Object.freeze({
      operationId: successorOperationId,
      originalRevision: original.toString(),
      preparedRevision: prepared.toString(),
      committedRevision: committed.toString(),
      localPhase: 'COMMITTED_REVISION',
    });
  }

  return null;
}
