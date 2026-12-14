import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  VerificationNavigationPolicy,
} from './verification-navigation.policy';

const ROUTE = '/auth/verify-email';

function setup() {
  const handoff = {
    discard: vi.fn(),
  };

  const policy =
    new VerificationNavigationPolicy(handoff);

  return { policy, handoff };
}

describe('VerificationNavigationPolicy', () => {
  it('preserves the initial clean verification navigation', () => {
    const { policy, handoff } = setup();

    policy.navigationStarted(ROUTE);

    expect(handoff.discard)
      .not.toHaveBeenCalled();
  });

  it.each([
    '/',
    '/login',
    '/register',
    '/player-stats',
    '/auth/reset-password',
    '/auth/verify-email/',
    '/AUTH/verify-email',
    '/auth/verify-email?unexpected=1',
    '/auth/verify-email#token=example',
    '/auth/verify-email;unexpected=1',
    '/auth/verify-email(aux:other)',
    'https://example.com/auth/verify-email',
    '//example.com/auth/verify-email',
    '/auth/%76erify-email',
    '',
    null,
    undefined,
    123,
    {},
    [],
  ])('discards on an unsupported initial destination', url => {
    const { policy, handoff } = setup();

    policy.navigationStarted(url);

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it.each([
    '/',
    '/login',
    '/register',
    '/player-stats',
    '/auth/reset-password',
    '/auth/verify-email',
    '/auth/verify-email?unexpected=1',
    '/auth/verify-email#token=example',
  ])('discards on subsequent navigation', url => {
    const { policy, handoff } = setup();

    policy.navigationStarted(ROUTE);
    policy.navigationStarted(url);

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('cannot recover a discarded credential by returning', () => {
    const { policy, handoff } = setup();

    policy.navigationStarted('/login');
    policy.navigationStarted(ROUTE);

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('discards when initial navigation is interrupted', () => {
    const { policy, handoff } = setup();

    policy.navigationStarted(ROUTE);
    policy.navigationInterrupted();

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('discards on interruption before navigation starts', () => {
    const { policy, handoff } = setup();

    policy.navigationInterrupted();
    policy.navigationStarted(ROUTE);

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('discards on application destruction', () => {
    const { policy, handoff } = setup();

    policy.navigationStarted(ROUTE);
    policy.destroy();

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('discards on destruction before navigation starts', () => {
    const { policy, handoff } = setup();

    policy.destroy();

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('makes repeated disposal idempotent', () => {
    const { policy, handoff } = setup();

    policy.navigationStarted(ROUTE);
    policy.navigationInterrupted();
    policy.navigationInterrupted();
    policy.destroy();
    policy.navigationStarted('/login');

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('isolates independent navigation instances', () => {
    const first = setup();
    const second = setup();

    first.policy.navigationStarted('/login');
    second.policy.navigationStarted(ROUTE);

    expect(first.handoff.discard)
      .toHaveBeenCalledTimes(1);

    expect(second.handoff.discard)
      .not.toHaveBeenCalled();
  });
});
