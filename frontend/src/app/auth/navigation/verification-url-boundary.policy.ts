import type {
  OneTimeTokenRoute,
} from '../validation/one-time-token-capture.policy';

const ROUTES: readonly OneTimeTokenRoute[] = [
  '/auth/verify-email',
  '/auth/reset-password',
];

function matchRoute(
  value: string,
): OneTimeTokenRoute | null {
  return ROUTES.find(route =>
    value === route ||
    ['#', '?', ';', '/', '('].some(
      suffix => value.startsWith(route + suffix),
    )
  ) ?? null;
}

/**
 * Return only the canonical protected route.
 * Never return a credential suffix.
 */
export function getProtectedTokenRoute(
  value: unknown,
): OneTimeTokenRoute | null {
  if (typeof value !== 'string') {
    return null;
  }

  const direct = matchRoute(value);

  if (direct !== null) {
    return direct;
  }

  const boundary = value.search(/[?#;(]/);

  const path = boundary === -1
    ? value
    : value.slice(0, boundary);

  try {
    return matchRoute(decodeURIComponent(path));
  } catch {
    return null;
  }
}

/**
 * Compatibility predicate for shared email-token protection.
 */
export function isVerificationRelatedUrl(
  value: unknown,
): value is string {
  return getProtectedTokenRoute(value) !== null;
}
