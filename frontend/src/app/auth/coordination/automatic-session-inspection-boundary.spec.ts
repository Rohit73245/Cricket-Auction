import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  BrowserRevocationRestriction,
} from './browser-revocation-restriction.service';

import {
  BrowserAuthCoordinationService,
} from './browser-auth-coordination.service';

import {
  CoordinatedAuthStartupService,
} from './coordinated-auth-startup.service';

describe('Automatic session inspection boundary', () => {
  let restriction: BrowserRevocationRestriction;
  let currentRevision: bigint;

  beforeEach(() => {
    restriction = new BrowserRevocationRestriction();
    currentRevision = 1n;
  });

  function begin() {
    return restriction.beginStartupInspection(
      () => currentRevision,
    );
  }

  function confirm() {
    expect(
      restriction.confirmStartupInspection(begin()),
    ).toBe(true);
  }

  it('rejects missing startup evidence', () => {
    expect(
      restriction.canInspectInvalidatedStartup(),
    ).toBe(false);

    expect(
      restriction.confirmInvalidatedStartup(1n),
    ).toBe(false);
  });

  it('never releases an unconfirmed startup fence', () => {
    begin();
    currentRevision = 2n;

    expect(
      restriction.canInspectInvalidatedStartup(),
    ).toBe(false);

    expect(
      restriction.confirmInvalidatedStartup(2n),
    ).toBe(false);

    expect(restriction.required()).toBe(true);
  });

  it('does not re-inspect an unchanged fence', () => {
    confirm();

    expect(
      restriction.canInspectInvalidatedStartup(),
    ).toBe(false);
  });

  it('allows replacement of exactly invalidated confirmed fence', () => {
    confirm();
    currentRevision = 2n;

    expect(restriction.required()).toBe(true);

    expect(
      restriction.canInspectInvalidatedStartup(),
    ).toBe(true);

    expect(
      restriction.confirmInvalidatedStartup(2n),
    ).toBe(true);

    expect(restriction.required()).toBe(false);
  });

  it('rejects stale revision', () => {
    confirm();
    currentRevision = 3n;

    expect(
      restriction.confirmInvalidatedStartup(2n),
    ).toBe(false);

    expect(restriction.required()).toBe(true);
  });

  it('rejects a future revision', () => {
    confirm();
    currentRevision = 2n;

    expect(
      restriction.confirmInvalidatedStartup(3n),
    ).toBe(false);

    expect(restriction.required()).toBe(true);
  });

  it('rejects a backwards runtime revision', () => {
    confirm();
    currentRevision = 0n;

    expect(
      restriction.canInspectInvalidatedStartup(),
    ).toBe(false);

    expect(restriction.required()).toBe(true);
  });

  it('re-invalidates a replacement fence after another notification', () => {
    confirm();
    currentRevision = 2n;

    expect(
      restriction.confirmInvalidatedStartup(2n),
    ).toBe(true);

    currentRevision = 3n;

    expect(restriction.required()).toBe(true);
    expect(
      restriction.canInspectInvalidatedStartup(),
    ).toBe(true);
  });

  it('preserves independent logout ownership', () => {
    confirm();

    const owner = restriction.claim({
      kind: 'LOGOUT',
      generation: 1,
      lifecycleId: 1,
      userId: 'user',
      sessionId: 'session',
      contextSlot: 'a'.repeat(64),
      originalRevision: '1',
      requestId: null,
    });

    expect(owner).not.toBeNull();

    currentRevision = 2n;

    expect(
      restriction.canInspectInvalidatedStartup(),
    ).toBe(false);

    expect(
      restriction.confirmInvalidatedStartup(2n),
    ).toBe(false);

    expect(restriction.required()).toBe(true);
  });

  it('preserves independent reconciliation ownership', () => {
    confirm();

    expect(
      restriction.claim({
        kind: 'RECONCILIATION',
        generation: 1,
        lifecycleId: 1,
        userId: 'user',
        sessionId: 'session',
        contextSlot: 'a'.repeat(64),
        originalRevision: '1',
        requestId: null,
      }),
    ).not.toBeNull();

    currentRevision = 2n;

    expect(
      restriction.confirmInvalidatedStartup(2n),
    ).toBe(false);

    expect(restriction.required()).toBe(true);
  });
});

describe('Authoritative startup reinspection publication', () => {
  let startup: CoordinatedAuthStartupService;
  let restriction: BrowserRevocationRestriction;
  let revision: ReturnType<typeof signal<bigint>>;
  let available: boolean;

  beforeEach(() => {
    revision = signal(1n);
    available = true;
    restriction = new BrowserRevocationRestriction();

    const coordination = {
      invalidationRevision: revision.asReadonly(),
      isAvailable: () => available,
      isCurrent: (value: bigint) =>
        available && revision() === value,
      inspectStartup: async () => {
        const inspection =
          restriction.beginStartupInspection(revision);

        restriction.confirmStartupInspection(inspection);

        return {
          kind: 'COMPLETED',
          value: 'CONTEXT_AVAILABLE',
        };
      },
    };

    TestBed.configureTestingModule({
      providers: [
        {
          provide: BrowserRevocationRestriction,
          useValue: restriction,
        },
        {
          provide: BrowserAuthCoordinationService,
          useValue: coordination,
        },
      ],
    });

    startup = TestBed.inject(
      CoordinatedAuthStartupService,
    );
  });

  it('refuses publication before initial inspection', () => {
    expect(
      startup.confirmAuthoritativeReinspection(
        1n,
        'CONTEXT_AVAILABLE',
      ),
    ).toBe(false);
  });

  it('publishes exact current confirmed readiness', async () => {
    await startup.initialize();

    revision.set(2n);

    expect(startup.result()).toBe('SUPERSEDED');

    expect(
      startup.confirmAuthoritativeReinspection(
        2n,
        'CONTEXT_AVAILABLE',
      ),
    ).toBe(true);

    expect(startup.result()).toBe('CONTEXT_AVAILABLE');
    expect(restriction.required()).toBe(false);
  });

  it('preserves readiness invalidation after a newer event', async () => {
    await startup.initialize();

    revision.set(2n);

    expect(
      startup.confirmAuthoritativeReinspection(
        2n,
        'RESTORATION_REQUIRED',
      ),
    ).toBe(true);

    revision.set(3n);

    expect(startup.result()).toBe('SUPERSEDED');
    expect(restriction.required()).toBe(true);
  });

  it('rejects superseded publication', async () => {
    await startup.initialize();

    revision.set(3n);

    expect(
      startup.confirmAuthoritativeReinspection(
        2n,
        'CONTEXT_AVAILABLE',
      ),
    ).toBe(false);

    expect(startup.result()).toBe('SUPERSEDED');
    expect(restriction.required()).toBe(true);
  });

  it('rejects unavailable coordination', async () => {
    await startup.initialize();

    revision.set(2n);
    available = false;

    expect(
      startup.confirmAuthoritativeReinspection(
        2n,
        'CONTEXT_AVAILABLE',
      ),
    ).toBe(false);

    expect(restriction.required()).toBe(true);
  });
});
