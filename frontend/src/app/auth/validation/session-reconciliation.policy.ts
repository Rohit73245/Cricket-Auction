export type SessionValidationOutcome =
  | 'VALID'
  | 'REJECTED'
  | 'EXPIRED'
  | 'UNCONFIRMED';

export type SessionReconciliationDecision =
  | 'NO_SESSION'
  | 'SUPERSEDED'
  | 'PRESERVE'
  | 'CLEAR_MATCHING_SESSION'
  | 'RESTRICT';

export interface SessionReconciliationInput {
  readonly expectedLifecycleId: number | null;
  readonly currentLifecycleId: number | null;
  readonly expectedGeneration: number;
  readonly currentGeneration: number;
  readonly expectedAccountId: string | null;
  readonly currentAccountId: string | null;
  readonly validatedAccountId: string | null;
  readonly outcome: SessionValidationOutcome;
}

function validIdentifier(
  value: unknown,
): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function validAccountId(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
  );
}

/**
 * Pure decision policy.
 *
 * REJECTED must represent authoritative rejection
 * of the bound session, not merely an HTTP 401.
 *
 * This policy performs no authentication mutation,
 * credential retrieval, HTTP request or cookie action.
 */
export function decideSessionReconciliation(
  input: SessionReconciliationInput,
): SessionReconciliationDecision {
  if (
    !validIdentifier(input.expectedGeneration) ||
    !validIdentifier(input.currentGeneration)
  ) {
    return 'RESTRICT';
  }

  if (
    input.expectedLifecycleId !== null &&
    !validIdentifier(input.expectedLifecycleId)
  ) {
    return 'RESTRICT';
  }

  if (
    input.currentLifecycleId !== null &&
    !validIdentifier(input.currentLifecycleId)
  ) {
    return 'RESTRICT';
  }

  if (
    input.expectedLifecycleId !==
      input.currentLifecycleId ||
    input.expectedGeneration !==
      input.currentGeneration
  ) {
    return 'SUPERSEDED';
  }

  if (input.expectedLifecycleId === null) {
    return (
      input.expectedAccountId === null &&
      input.currentAccountId === null
    )
      ? 'NO_SESSION'
      : 'RESTRICT';
  }

  if (
    !validAccountId(input.expectedAccountId) ||
    !validAccountId(input.currentAccountId) ||
    input.expectedAccountId !== input.currentAccountId
  ) {
    return 'RESTRICT';
  }

  switch (input.outcome) {
    case 'VALID':
      return (
        input.validatedAccountId ===
        input.expectedAccountId
      )
        ? 'PRESERVE'
        : 'RESTRICT';

    case 'REJECTED':
      return input.validatedAccountId === null
        ? 'CLEAR_MATCHING_SESSION'
        : 'RESTRICT';

    case 'EXPIRED':
    case 'UNCONFIRMED':
    default:
      return 'RESTRICT';
  }
}
