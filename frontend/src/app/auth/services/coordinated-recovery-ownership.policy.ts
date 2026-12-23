export interface CoordinatedEmailRecoveryTarget {
  readonly kind: 'EMAIL_LOGIN';
  readonly operationId: string;
  readonly contextRevision: string;
  readonly generation: number;
}

function validOperationId(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    value.length === 36 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
  );
}

function validRevision(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 19 &&
    /^[1-9][0-9]*$/.test(value) &&
    BigInt(value) <= 9223372036854775807n
  );
}

function validGeneration(
  value: unknown,
): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

/**
 * Immutable identity for an exact coordinated
 * email-login recovery restriction.
 *
 * This policy does not establish server authority,
 * release restrictions or mutate authentication state.
 */
export function createCoordinatedEmailRecoveryTarget(
  operationId: unknown,
  contextRevision: unknown,
  generation: unknown,
): CoordinatedEmailRecoveryTarget | null {
  if (
    !validOperationId(operationId) ||
    !validRevision(contextRevision) ||
    !validGeneration(generation)
  ) {
    return null;
  }

  return Object.freeze({
    kind: 'EMAIL_LOGIN' as const,
    operationId,
    contextRevision,
    generation,
  });
}
