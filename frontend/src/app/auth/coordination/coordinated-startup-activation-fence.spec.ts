import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserAuthCoordinationService } from './browser-auth-coordination.service';

import { BrowserRevocationRestriction } from './browser-revocation-restriction.service';

import { CoordinatedAuthStartupService } from './coordinated-auth-startup.service';

describe('coordinated startup activation fence', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  function fixture() {
    const revision = signal(0n);

    const coordination = {
      invalidationRevision: revision.asReadonly(),
      isAvailable: vi.fn(() => true),
      isCurrent: vi.fn((expected: bigint) => revision() === expected),
      inspectStartup: vi.fn(async (): Promise<unknown> => ({
        kind: 'UNAVAILABLE',
      })),
    };

    TestBed.configureTestingModule({
      providers: [
        {
          provide: BrowserAuthCoordinationService,
          useValue: coordination,
        },
      ],
    });

    const restriction = TestBed.inject(BrowserRevocationRestriction);

    const startup = TestBed.inject(CoordinatedAuthStartupService);

    return {
      revision,
      coordination,
      restriction,
      startup,
    };
  }

  it('restricts synchronously before runtime inspection', async () => {
    const f = fixture();

    expect(f.restriction.required()).toBe(false);

    const result = f.startup.initialize();

    expect(f.restriction.required()).toBe(true);
    expect(f.coordination.isAvailable).not.toHaveBeenCalled();
    expect(f.coordination.inspectStartup).not.toHaveBeenCalled();

    await result;

    expect(f.restriction.required()).toBe(true);
  });

  it('keeps the restriction when runtime is unavailable', async () => {
    const f = fixture();

    f.coordination.isAvailable.mockReturnValue(false);

    expect(await f.startup.initialize()).toBe('UNAVAILABLE');

    expect(f.coordination.inspectStartup).not.toHaveBeenCalled();
    expect(f.restriction.required()).toBe(true);
  });

  it('keeps the restriction when runtime availability throws', async () => {
    const f = fixture();

    f.coordination.isAvailable.mockImplementation(() => {
      throw new Error('Runtime unavailable');
    });

    expect(await f.startup.initialize()).toBe('UNCONFIRMED');

    expect(f.restriction.required()).toBe(true);
  });

  for (const kind of ['BUSY', 'UNAVAILABLE', 'UNCONFIRMED'] as const) {
    it(`preserves the restriction for ${kind}`, async () => {
      const f = fixture();

      f.coordination.inspectStartup.mockResolvedValue({
        kind,
      });

      expect(await f.startup.initialize()).toBe(kind);
      expect(f.restriction.required()).toBe(true);
    });
  }

  it('preserves the restriction when inspection rejects', async () => {
    const f = fixture();

    f.coordination.inspectStartup.mockRejectedValue(new Error('Inspection failed'));

    expect(await f.startup.initialize()).toBe('UNCONFIRMED');
    expect(f.restriction.required()).toBe(true);
  });

  it('does not release restriction based on readiness alone', async () => {
    const f = fixture();

    f.coordination.inspectStartup.mockResolvedValue({
      kind: 'COMPLETED',
      value: 'CONTEXT_AVAILABLE',
    });

    expect(await f.startup.initialize()).toBe('CONTEXT_AVAILABLE');

    expect(f.restriction.required()).toBe(true);
  });

  it('preserves the restriction for unresolved recovery', async () => {
    const f = fixture();

    f.coordination.inspectStartup.mockResolvedValue({
      kind: 'COMPLETED',
      value: 'RECOVERY_REQUIRED',
    });

    expect(await f.startup.initialize()).toBe('RECOVERY_REQUIRED');

    expect(f.restriction.required()).toBe(true);
  });

  it('preserves one-shot startup without replacing its fence', async () => {
    const f = fixture();

    const first = f.startup.initialize();
    const second = f.startup.initialize();

    expect(second).toBe(first);
    expect(f.restriction.required()).toBe(true);

    await first;

    expect(f.coordination.inspectStartup).toHaveBeenCalledTimes(1);
  });

  it('permits only the verified lower-level fence confirmation', async () => {
    const f = fixture();

    f.coordination.inspectStartup.mockImplementation(async () => {
      const inspection = f.restriction.beginStartupInspection(f.revision.asReadonly());

      expect(f.restriction.required()).toBe(true);

      expect(f.restriction.confirmStartupInspection(inspection)).toBe(true);

      return {
        kind: 'COMPLETED',
        value: 'CONTEXT_AVAILABLE',
      };
    });

    expect(await f.startup.initialize()).toBe('CONTEXT_AVAILABLE');

    expect(f.restriction.required()).toBe(false);

    f.revision.set(1n);

    expect(f.restriction.required()).toBe(true);
    expect(f.startup.result()).toBe('SUPERSEDED');
  });

  it('establishes a fresh fence synchronously on explicit reinspection', async () => {
    const f = fixture();

    f.coordination.inspectStartup.mockImplementationOnce(async () => {
      const inspection = f.restriction.beginStartupInspection(f.revision.asReadonly());

      expect(f.restriction.confirmStartupInspection(inspection)).toBe(true);

      return {
        kind: 'COMPLETED',
        value: 'CONTEXT_AVAILABLE',
      };
    });

    await f.startup.initialize();

    expect(f.restriction.required()).toBe(false);

    const retry = f.startup.reinspect();

    expect(f.restriction.required()).toBe(true);

    await retry;

    expect(f.restriction.required()).toBe(true);
  });
});
