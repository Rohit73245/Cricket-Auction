const ROUTE = '/auth/verify-email';

function matchesRoute(value: string): boolean {
  return (
    value === ROUTE ||
    ['#', '?', ';', '/', '('].some(
      suffix => value.startsWith(ROUTE + suffix),
    )
  );
}

/**
 * Recognize verification-related URLs before Angular
 * parses their query or fragment contents.
 *
 * Decode only the path prefix. Never decode, retain
 * or return a verification credential.
 */
export function isVerificationRelatedUrl(
  value: unknown,
): value is string {
  if (typeof value !== 'string') {
    return false;
  }

  if (matchesRoute(value)) {
    return true;
  }

  const boundary = value.search(/[?#;(]/);

  const path = boundary === -1
    ? value
    : value.slice(0, boundary);

  try {
    const decoded = decodeURIComponent(path);

    return matchesRoute(decoded);
  } catch {
    return false;
  }
}
