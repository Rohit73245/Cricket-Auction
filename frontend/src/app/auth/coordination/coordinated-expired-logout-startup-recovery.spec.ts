import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BrowserAuthCoordinationService,
} from './browser-auth-coordination.service';

import {
  BrowserRevocationRestriction,
} from './browser-revocation-restriction.service';

import {
  CoordinatedAuthStartupService,
} from './coordinated-auth-startup.service';

const discovery = {
  kind: 'EXPIRED_LOGOUT_RESOLUTION_REQUIRED',
  operationId: '12345678-1234-4234-8234-123456789abc',
  originalRevision: '4',
  contextRevision: '4',
};

function fixture(
  readiness = 'RECOVERY_REQUIRED',
  restricted = true,
) {
  let revision = 1n;

  const restriction = {
    required: vi.fn(() => restricted),
    beginStartupInspection: vi.fn(),
  };

  const coordination = {
    isAvailable: vi.fn(() => true),

    invalidationRevision: vi.fn(() => revision),

    isCurrent: vi.fn(
      (expected: bigint) => expected === revision,
    ),

    inspectStartup: vi.fn(async (): Promise<unknown> => ({
      kind: 'COMPLETED',
      value: readiness,
    })),

    inspectExpiredCoordinatedLogout: vi.fn(
      async (): Promise<unknown> => ({
        kind: 'COMPLETED',
        value: discovery,
      }),
    ),

    inspectCoordinatedLogout: vi.fn(),

    resolveExpiredCoordinatedLogout: vi.fn(),
  };

  TestBed.configureTestingModule({
    providers: [
      {
        provide: BrowserAuthCoordinationService,
        useValue: coordination,
      },
      {
        provide: BrowserRevocationRestriction,
        useValue: restriction,
      },
    ],
  });

  return {
    startup: TestBed.inject(CoordinatedAuthStartupService),
    coordination,
    invalidate: () => {
      revision++;
    },
  };
}

afterEach(() => TestBed.resetTestingModule());

describe('expired logout startup discovery routing', () => {
  it('discovers an expired restricted marker only on explicit retry', async () => {
    const f = fixture();

    expect(await f.startup.inspectLogoutRecovery())
      .toEqual(discovery);

    expect(f.coordination.inspectExpiredCoordinatedLogout)
      .toHaveBeenCalledTimes(1);

    expect(f.coordination.inspectCoordinatedLogout)
      .not.toHaveBeenCalled();

    expect(f.coordination.resolveExpiredCoordinatedLogout)
      .not.toHaveBeenCalled();
  });

  it('preserves ordinary startup as read-only and restricted', async () => {
    const f = fixture();

    expect(await f.startup.initialize())
      .toBe('RECOVERY_REQUIRED');

    expect(f.coordination.inspectExpiredCoordinatedLogout)
      .not.toHaveBeenCalled();

    expect(f.coordination.resolveExpiredCoordinatedLogout)
      .not.toHaveBeenCalled();
  });

  it('rediscovers retained resolution after uncertain stable persistence', async () => {
    const f = fixture('CONTEXT_AVAILABLE', true);

    expect(await f.startup.inspectLogoutRecovery())
      .toEqual(discovery);

    expect(f.coordination.inspectExpiredCoordinatedLogout)
      .toHaveBeenCalledTimes(1);
  });

  it('does not inspect expired recovery for healthy ordinary context', async () => {
    const f = fixture('CONTEXT_AVAILABLE', false);

    expect(await f.startup.inspectLogoutRecovery()).toEqual({
      kind: 'NOT_APPLICABLE',
    });

    expect(f.coordination.inspectExpiredCoordinatedLogout)
      .not.toHaveBeenCalled();
  });

  it('keeps ineligible expired recovery restricted', async () => {
    const f = fixture();

    f.coordination.inspectExpiredCoordinatedLogout
      .mockResolvedValueOnce({
        kind: 'COMPLETED',
        value: { kind: 'NOT_ELIGIBLE' },
      });

    expect(await f.startup.inspectLogoutRecovery()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.coordination.inspectCoordinatedLogout)
      .not.toHaveBeenCalled();
  });

  it('preserves independent stable-context recovery routing', async () => {
    const f = fixture('CONTEXT_AVAILABLE', true);

    f.coordination.inspectExpiredCoordinatedLogout
      .mockResolvedValueOnce({
        kind: 'COMPLETED',
        value: { kind: 'NOT_ELIGIBLE' },
      });

    expect(await f.startup.inspectLogoutRecovery()).toEqual({
      kind: 'NOT_APPLICABLE',
    });

    expect(f.coordination.resolveExpiredCoordinatedLogout)
      .not.toHaveBeenCalled();
  });

  it.each([
    'BUSY',
    'UNAVAILABLE',
    'UNCONFIRMED',
  ])('preserves expired discovery failure %s', async kind => {
    const f = fixture();

    f.coordination.inspectExpiredCoordinatedLogout
      .mockResolvedValueOnce({ kind });

    expect(await f.startup.inspectLogoutRecovery()).toEqual({
      kind,
    });

    expect(f.coordination.resolveExpiredCoordinatedLogout)
      .not.toHaveBeenCalled();
  });

  it('rejects invalidation during expired operation discovery', async () => {
    const f = fixture();

    f.coordination.inspectExpiredCoordinatedLogout
      .mockImplementationOnce(async () => {
        f.invalidate();

        return {
          kind: 'COMPLETED',
          value: discovery,
        };
      });

    expect(await f.startup.inspectLogoutRecovery()).toEqual({
      kind: 'SUPERSEDED',
    });
  });
});
