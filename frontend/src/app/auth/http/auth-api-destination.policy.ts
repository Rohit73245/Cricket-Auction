const ALLOWED_RESOURCES = Object.freeze([
  'auctions',
  'players',
]);

/**
 * Accepts only canonical absolute HTTP(S) URLs.
 *
 * Ambiguous paths, credentials, fragments, encoded
 * paths and URL normalization are rejected.
 */
function parseCanonicalUrl(
  value: unknown,
): URL | null {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    /[\s\\\u0000-\u001f\u007f]/u.test(value) ||
    !/^https?:\/\//u.test(value)
  ) {
    return null;
  }

  try {
    const url = new URL(value);

    if (
      url.username !== '' ||
      url.password !== '' ||
      value.includes('#') ||
      url.pathname.includes('%') ||
      url.pathname.includes('//') ||
      url.href !== value
    ) {
      return null;
    }

    return url;
  } catch {
    return null;
  }
}

/**
 * Determines whether a request may receive an
 * automatically attached access token.
 *
 * The trusted authentication base URL must come
 * from application configuration, never the request.
 *
 * This policy does not itself attach credentials
 * or authorize any backend operation.
 */
export function isTrustedProtectedApiDestination(
  requestUrl: unknown,
  authBaseUrl: unknown,
): boolean {
  const request = parseCanonicalUrl(requestUrl);

  const base = parseCanonicalUrl(authBaseUrl);

  if (
    request === null ||
    base === null ||
    base.href.includes('?') ||
    request.origin !== base.origin
  ) {
    return false;
  }

  const basePath = base.pathname.endsWith('/')
    ? base.pathname.slice(0, -1)
    : base.pathname;

  if (!basePath.endsWith('/auth')) {
    return false;
  }

  const apiPath = basePath.slice(
    0,
    -'/auth'.length,
  );

  if (apiPath !== '/api/v1') {
    return false;
  }

  return ALLOWED_RESOURCES.some((resource) => {
    const resourcePath =
      `${apiPath}/${resource}`;

    return (
      request.pathname === resourcePath ||
      request.pathname.startsWith(
        `${resourcePath}/`,
      )
    );
  });
}
