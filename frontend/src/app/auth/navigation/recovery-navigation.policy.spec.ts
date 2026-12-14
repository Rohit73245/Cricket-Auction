import { describe, expect, it, vi } from 'vitest';

import {
  VerificationNavigationPolicy,
} from './verification-navigation.policy';

import type {
  OneTimeTokenRoute,
} from '../validation/one-time-token-capture.policy';

const VERIFY = '/auth/verify-email';
const RESET = '/auth/reset-password';

function setup(route: OneTimeTokenRoute | null = RESET) {
  const handoff = {
    discard: vi.fn(),
  };

  const policy = new VerificationNavigationPolicy(
    handoff,
    route,
  );

  return { handoff, policy };
}

describe('Route-bound email-token navigation', () => {
  it.each([VERIFY, RESET] as OneTimeTokenRoute[])(
    'preserves the first clean navigation to %s',
    route => {
      const { handoff, policy } = setup(route);

      policy.navigationStarted(route);

      expect(handoff.discard).not.toHaveBeenCalled();
    },
  );

  it.each([
    '/',
    '/login',
    '/register',
    '/auth/forgot-password',
    '/auth/resend-verification',
    VERIFY,
    RESET + '/',
    RESET + '?unexpected=1',
    RESET + '#token=' + 'A'.repeat(43),
  ])('discards reset credentials on navigation to %s', url => {
    const { handoff, policy } = setup();

    policy.navigationStarted(url);

    expect(handoff.discard).toHaveBeenCalledTimes(1);
  });

  it('discards verification credentials on reset navigation', () => {
    const { handoff, policy } = setup(VERIFY);

    policy.navigationStarted(RESET);

    expect(handoff.discard).toHaveBeenCalledTimes(1);
  });

  it('discards credentials on a second navigation to the same route', () => {
    const { handoff, policy } = setup();

    policy.navigationStarted(RESET);
    policy.navigationStarted(RESET);

    expect(handoff.discard).toHaveBeenCalledTimes(1);
  });

  it('discards credentials when leaving the reset route', () => {
    const { handoff, policy } = setup();

    policy.navigationStarted(RESET);
    policy.navigationStarted('/login');

    expect(handoff.discard).toHaveBeenCalledTimes(1);
  });

  it('cannot restore a discarded credential by returning', () => {
    const { handoff, policy } = setup();

    policy.navigationStarted('/login');
    policy.navigationStarted(RESET);

    expect(handoff.discard).toHaveBeenCalledTimes(1);
  });

  it.each([VERIFY, RESET])(
    'does not preserve a credential without an original route: %s',
    url => {
      const { handoff, policy } = setup(null);

      policy.navigationStarted(url);

      expect(handoff.discard).toHaveBeenCalledTimes(1);
    },
  );

  it('discards on interrupted reset navigation', () => {
    const { handoff, policy } = setup();

    policy.navigationStarted(RESET);
    policy.navigationInterrupted();

    expect(handoff.discard).toHaveBeenCalledTimes(1);
  });

  it('discards on destruction before navigation', () => {
    const { handoff, policy } = setup();

    policy.destroy();

    expect(handoff.discard).toHaveBeenCalledTimes(1);
  });

  it('discards on destruction after initial navigation', () => {
    const { handoff, policy } = setup();

    policy.navigationStarted(RESET);
    policy.destroy();

    expect(handoff.discard).toHaveBeenCalledTimes(1);
  });

  it('supports repeated interruption and destruction safely', () => {
    const { handoff, policy } = setup();

    policy.navigationInterrupted();
    policy.destroy();
    policy.navigationInterrupted();

    expect(handoff.discard).toHaveBeenCalledTimes(1);
  });

  it.each([null, undefined, 123, {}, []])(
    'rejects non-string navigation inputs',
    url => {
      const { handoff, policy } = setup();

      policy.navigationStarted(url);

      expect(handoff.discard).toHaveBeenCalledTimes(1);
    },
  );
});
