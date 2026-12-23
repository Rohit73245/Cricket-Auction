import { describe, expect, it } from 'vitest';

import {
  ANONYMOUS_CONTEXT_TTL_MS,
  OPERATION_RECOVERY_TTL_MS,
  anonymousContextExpiry,
  operationRecoveryExpiry,
  isContextWithinLifetime,
  isContextConfirmationEligible,
  isContextActiveWithinLifetime,
} from './browser-context-lifecycle.policy.js';

import type {
  BrowserContextLifecycleSnapshot,
  BrowserContextLifecycleStatus,
} from './browser-context-lifecycle.policy.js';

describe('Browser context lifecycle policy', () => {
  const createdAt = new Date(
    '2026-12-14T00:00:00.000Z',
  );

  const expiresAt = new Date(
    '2026-12-15T00:00:00.000Z',
  );

  const now = new Date(
    '2026-12-14T12:00:00.000Z',
  );

  function snapshot(
    overrides: Partial<
      BrowserContextLifecycleSnapshot
    > = {},
  ): BrowserContextLifecycleSnapshot {
    return {
      status: 'PREPARED',
      revision: 0n,
      createdAt: new Date(createdAt),
      expiresAt: new Date(expiresAt),
      ...overrides,
    };
  }

  it('uses a fixed 24-hour anonymous context lifetime', () => {
    expect(ANONYMOUS_CONTEXT_TTL_MS).toBe(86400000);

    expect(
      anonymousContextExpiry(createdAt),
    ).toEqual(expiresAt);
  });

  it('uses a fixed 24-hour operation recovery lifetime', () => {
    expect(OPERATION_RECOVERY_TTL_MS).toBe(86400000);

    expect(
      operationRecoveryExpiry(createdAt),
    ).toEqual(expiresAt);
  });

  it('does not mutate the original timestamp', () => {
    const input = new Date(createdAt);

    anonymousContextExpiry(input);
    operationRecoveryExpiry(input);

    expect(input).toEqual(createdAt);
  });

  it.each([
    anonymousContextExpiry,
    operationRecoveryExpiry,
  ])('rejects invalid creation timestamps', (calculate) => {
    expect(() => calculate(new Date(NaN))).toThrow(
      'Invalid authentication timestamp',
    );
  });

  it.each([
    anonymousContextExpiry,
    operationRecoveryExpiry,
  ])('rejects expiry overflow', (calculate) => {
    expect(() =>
      calculate(new Date(8640000000000000)),
    ).toThrow('Invalid authentication expiry');
  });

  it('accepts the exact creation boundary', () => {
    expect(
      isContextWithinLifetime(snapshot(), createdAt),
    ).toBe(true);
  });

  it('accepts one millisecond before expiry', () => {
    expect(
      isContextWithinLifetime(
        snapshot(),
        new Date(expiresAt.getTime() - 1),
      ),
    ).toBe(true);
  });

  it('rejects the exact expiry boundary', () => {
    expect(
      isContextWithinLifetime(snapshot(), expiresAt),
    ).toBe(false);
  });

  it('rejects timestamps after expiry', () => {
    expect(
      isContextWithinLifetime(
        snapshot(),
        new Date(expiresAt.getTime() + 1),
      ),
    ).toBe(false);
  });

  it('rejects timestamps before creation', () => {
    expect(
      isContextWithinLifetime(
        snapshot(),
        new Date(createdAt.getTime() - 1),
      ),
    ).toBe(false);
  });

  it('rejects expiry equal to creation', () => {
    expect(
      isContextWithinLifetime(
        snapshot({ expiresAt: createdAt }),
        now,
      ),
    ).toBe(false);
  });

  it('rejects expiry earlier than creation', () => {
    expect(
      isContextWithinLifetime(
        snapshot({
          expiresAt: new Date(createdAt.getTime() - 1),
        }),
        now,
      ),
    ).toBe(false);
  });

  it('rejects negative context revisions', () => {
    expect(
      isContextWithinLifetime(
        snapshot({ revision: -1n }),
        now,
      ),
    ).toBe(false);
  });

  it('rejects invalid creation dates', () => {
    expect(
      isContextWithinLifetime(
        snapshot({ createdAt: new Date(NaN) }),
        now,
      ),
    ).toBe(false);
  });

  it('rejects invalid expiration dates', () => {
    expect(
      isContextWithinLifetime(
        snapshot({ expiresAt: new Date(NaN) }),
        now,
      ),
    ).toBe(false);
  });

  it('rejects invalid current timestamps', () => {
    expect(
      isContextWithinLifetime(
        snapshot(),
        new Date(NaN),
      ),
    ).toBe(false);
  });

  const statuses: BrowserContextLifecycleStatus[] = [
    'PREPARED',
    'ACTIVE',
    'SUPERSEDED',
    'EXPIRED',
    'REVOKED',
  ];

  it.each(statuses)(
    'evaluates confirmation eligibility for %s',
    (status) => {
      expect(
        isContextConfirmationEligible(
          snapshot({ status }),
          now,
        ),
      ).toBe(status === 'PREPARED');
    },
  );

  it.each(statuses)(
    'evaluates active lifetime for %s',
    (status) => {
      expect(
        isContextActiveWithinLifetime(
          snapshot({ status }),
          now,
        ),
      ).toBe(status === 'ACTIVE');
    },
  );

  it('rejects confirmation of an expired prepared context', () => {
    expect(
      isContextConfirmationEligible(
        snapshot(),
        expiresAt,
      ),
    ).toBe(false);
  });

  it('rejects an expired active context', () => {
    expect(
      isContextActiveWithinLifetime(
        snapshot({ status: 'ACTIVE' }),
        expiresAt,
      ),
    ).toBe(false);
  });
});
