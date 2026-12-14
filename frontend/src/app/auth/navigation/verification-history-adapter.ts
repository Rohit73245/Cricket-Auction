import {
  inspectVerificationHistory,
} from './verification-history.policy';

import type {
  OneTimeTokenBrowser,
} from '../validation/one-time-token-capture.policy';

export type VerificationHistoryCleanupResult =
  | Readonly<{ kind: 'UNCHANGED' }>
  | Readonly<{
      kind: 'SANITIZED';
      state: unknown;
    }>
  | Readonly<{ kind: 'FAILED' }>;

export interface VerificationHistoryHandoff {
  discard(): void;
}

/**
 * Sanitize the current browser history entry.
 *
 * This adapter never captures a credential.
 * Unsafe entries invalidate the existing handoff.
 * A failed cleanup must not be forwarded to routing.
 */
export function sanitizeVerificationHistory(
  browser: OneTimeTokenBrowser,
  handoff: VerificationHistoryHandoff,
  ...event: [] | [unknown]
): VerificationHistoryCleanupResult {
  try {
    const location = {
      pathname: browser.location.pathname,
      search: browser.location.search,
      hash: browser.location.hash,
    };

    const historyState = browser.history.state;
    const hasEvent = event.length === 1;

    // Actual browser history and incoming event state
    // are separate sources of navigation metadata.
    const historyDecision = inspectVerificationHistory({
      ...location,
      state: historyState,
    });

    const eventDecision = hasEvent
      ? inspectVerificationHistory({
          ...location,
          state: event[0],
        })
      : { kind: 'UNCHANGED' } as const;

    if (
      historyDecision.kind === 'UNCHANGED' &&
      eventDecision.kind === 'UNCHANGED'
    ) {
      return { kind: 'UNCHANGED' };
    }

    handoff.discard();

    const expectedUrl =
      historyDecision.kind === 'SANITIZE'
        ? historyDecision.url
        : location.pathname + location.search + location.hash;

    // Never write incoming event metadata into actual
    // browser history.
    if (historyDecision.kind === 'SANITIZE') {
      browser.history.replaceState(
        historyDecision.state,
        '',
        historyDecision.url,
      );
    }

    const actualLocation = {
      pathname: browser.location.pathname,
      search: browser.location.search,
      hash: browser.location.hash,
    };

    const actualUrl =
      actualLocation.pathname +
      actualLocation.search +
      actualLocation.hash;

    if (actualUrl !== expectedUrl) {
      return { kind: 'FAILED' };
    }

    const actualState = browser.history.state;

    if (
      inspectVerificationHistory({
        ...actualLocation,
        state: actualState,
      }).kind !== 'UNCHANGED'
    ) {
      return { kind: 'FAILED' };
    }

    const forwardedState = hasEvent
      ? eventDecision.kind === 'SANITIZE'
        ? eventDecision.state
        : event[0]
      : actualState;

    if (
      inspectVerificationHistory({
        ...actualLocation,
        state: forwardedState,
      }).kind !== 'UNCHANGED'
    ) {
      return { kind: 'FAILED' };
    }

    return {
      kind: 'SANITIZED',
      state: forwardedState,
    };
  } catch {
    handoff.discard();

    return { kind: 'FAILED' };
  }
}
