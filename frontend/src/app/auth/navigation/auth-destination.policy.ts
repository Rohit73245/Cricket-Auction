/**
 * Internal destinations supported by the current application router.
 *
 * This policy validates navigation targets only. It does not grant
 * authorization or bypass any route guard.
 */

export const DEFAULT_AUTH_DESTINATION = '/';

const MAX_DESTINATION_LENGTH = 256;

const AUCTION_ID_PATTERN =
  '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

const AUCTION_DESTINATION_PATTERN = new RegExp(
  '^/auctions/' +
    AUCTION_ID_PATTERN +
    '(?:/(?:league|team-setup|player-pool|review))?$',
);

/**
 * Accept only explicitly supported internal application paths.
 *
 * Query parameters, fragments, encoded characters, matrix parameters,
 * auxiliary outlets and ambiguous URL syntax are intentionally excluded.
 */
export function isAllowedAuthDestination(
  value: unknown,
): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_DESTINATION_LENGTH
  ) {
    return false;
  }

  // Reject whitespace, control characters and all non-path syntax.
  if (/[^a-zA-Z0-9/_-]/u.test(value)) {
    return false;
  }

  if (value === '/' || value === '/player-stats') {
    return true;
  }

  return AUCTION_DESTINATION_PATTERN.test(value);
}

/**
 * Resolve an untrusted intended destination to an approved path.
 */
export function resolveAuthDestination(
  value: unknown,
): string {
  return isAllowedAuthDestination(value)
    ? value
    : DEFAULT_AUTH_DESTINATION;
}
