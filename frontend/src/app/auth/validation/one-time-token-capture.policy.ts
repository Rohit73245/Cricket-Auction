import {
  parseOneTimeTokenFragment,
} from './one-time-token.policy';

export type OneTimeTokenRoute =
  | '/auth/verify-email'
  | '/auth/reset-password';

export type OneTimeTokenCaptureResult =
  | Readonly<{
      kind: 'CAPTURED';
      token: string;
    }>
  | Readonly<{
      kind: 'MISSING';
    }>
  | Readonly<{
      kind: 'INVALID';
    }>
  | Readonly<{
      kind: 'WRONG_ROUTE';
    }>
  | Readonly<{
      kind: 'CLEANUP_FAILED';
    }>;

export interface OneTimeTokenBrowser {
  readonly location: Pick<
    Location,
    'pathname' | 'search' | 'hash'
  >;

  readonly history: Pick<
    History,
    'state' | 'replaceState'
  >;
}

/**
 * Capture a one-time token from its dedicated route.
 *
 * No token is returned unless URL cleanup succeeds.
 * No storage, network requests or session mutations.
 *
 * The caller must keep the returned credential
 * in memory only and discard it when no longer needed.
 */
export function captureOneTimeToken(
  browser: OneTimeTokenBrowser,
  expectedRoute: OneTimeTokenRoute,
): OneTimeTokenCaptureResult {
  if (
    expectedRoute !== '/auth/verify-email' &&
    expectedRoute !== '/auth/reset-password'
  ) {
    return { kind: 'WRONG_ROUTE' };
  }

  try {
    const location = browser.location;

    if (location.pathname !== expectedRoute) {
      return { kind: 'WRONG_ROUTE' };
    }

    const fragment = location.hash;
    const search = location.search;

    const token = search === ''
      ? parseOneTimeTokenFragment(fragment)
      : null;

    if (fragment !== '' || search !== '') {
      browser.history.replaceState(
        browser.history.state,
        '',
        expectedRoute,
      );

      if (
        browser.location.pathname !== expectedRoute ||
        browser.location.search !== '' ||
        browser.location.hash !== ''
      ) {
        return { kind: 'CLEANUP_FAILED' };
      }
    }

    if (search !== '') {
      return { kind: 'INVALID' };
    }

    if (fragment === '') {
      return { kind: 'MISSING' };
    }

    if (token === null) {
      return { kind: 'INVALID' };
    }

    return {
      kind: 'CAPTURED',
      token,
    };
  } catch {
    return { kind: 'CLEANUP_FAILED' };
  }
}
