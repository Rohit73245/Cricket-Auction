import {
  isVerificationRelatedUrl,
} from './verification-url-boundary.policy';

const VERIFICATION_ROUTE = '/auth/verify-email';

// Angular 22.2.3 uses this history-state property
// for alternate Router URLs.
const ROUTER_URL_KEY = 'ɵrouterUrl';

export interface VerificationHistoryInput {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
  readonly state: unknown;
}

export type VerificationHistoryDecision =
  | Readonly<{ kind: 'UNCHANGED' }>
  | Readonly<{
      kind: 'SANITIZE';
      url: string;
      state: unknown;
    }>;

function isRecord(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  );
}

/**
 * Decide whether a browser history entry requires
 * verification-specific sanitization.
 *
 * This policy never captures or returns a verification
 * credential. It does not perform browser operations,
 * HTTP requests or session mutations.
 */
export function inspectVerificationHistory(
  input: VerificationHistoryInput,
): VerificationHistoryDecision {
  const currentUrl =
    input.pathname + input.search + input.hash;

  const state = input.state;

  const alternateUrl = isRecord(state)
    ? state[ROUTER_URL_KEY]
    : undefined;

  const verificationLocation =
    isVerificationRelatedUrl(currentUrl);

  const verificationAlternate =
    isVerificationRelatedUrl(alternateUrl);

  const unsafeLocation =
    verificationLocation &&
    currentUrl !== VERIFICATION_ROUTE;

  const unsafeAlternate =
    verificationAlternate &&
    alternateUrl !== VERIFICATION_ROUTE;

  if (!unsafeLocation && !unsafeAlternate) {
    return { kind: 'UNCHANGED' };
  }

  let safeState: unknown = state;

  if (isRecord(state)) {
    const copy = { ...state };

    if (unsafeAlternate || unsafeLocation) {
      delete copy[ROUTER_URL_KEY];
    }

    safeState = copy;
  }

  return {
    kind: 'SANITIZE',
    url: unsafeLocation
      ? VERIFICATION_ROUTE
      : currentUrl,
    state: safeState,
  };
}
