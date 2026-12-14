import {
  InjectionToken,
  type Provider,
} from '@angular/core';

import {
  OneTimeTokenHandoff,
} from './one-time-token-handoff';

import type {
  OneTimeTokenBrowser,
} from '../validation/one-time-token-capture.policy';

import {
  sanitizeVerificationHistory,
} from './verification-history-adapter';

export const VERIFICATION_TOKEN_HANDOFF =
  new InjectionToken<OneTimeTokenHandoff>(
    'VERIFICATION_TOKEN_HANDOFF',
    {
      providedIn: 'root',
      factory: () => new OneTimeTokenHandoff(),
    },
  );

export interface VerificationBootstrapContext {
  readonly provider: Provider;
  readonly discard: () => void;
}

export type VerificationBootstrapResult =
  | Readonly<{
      kind: 'READY';
      context: VerificationBootstrapContext;
    }>
  | Readonly<{
      kind: 'UNSAFE_URL';
    }>;

/**
 * Prepare the initial email-token handoff
 * before Angular begins application bootstrap.
 *
 * Both dedicated email-token routes are protected.
 * Credentials remain inside the handoff instance.
 */
export function prepareVerificationBootstrap(
  browser: OneTimeTokenBrowser,
): VerificationBootstrapResult {
  const handoff = new OneTimeTokenHandoff();

  try {
    const initialPath = browser.location.pathname;

    handoff.initialize(browser);

    const historyCleanup =
      sanitizeVerificationHistory(browser, handoff);

    if (historyCleanup.kind === 'FAILED') {
      handoff.discard();
      return { kind: 'UNSAFE_URL' };
    }


    if (
      initialPath === '/auth/verify-email' ||
      initialPath === '/auth/reset-password'
    ) {
      if (
        browser.location.pathname !== initialPath ||
        browser.location.search !== '' ||
        browser.location.hash !== ''
      ) {
        handoff.discard();

        return { kind: 'UNSAFE_URL' };
      }
    }

    return {
      kind: 'READY',
      context: {
        provider: {
          provide: VERIFICATION_TOKEN_HANDOFF,
          useValue: handoff,
        },
        discard: () => handoff.discard(),
      },
    };
  } catch {
    handoff.discard();

    return { kind: 'UNSAFE_URL' };
  }
}
