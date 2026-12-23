import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import {
  afterEach, describe, expect, it, vi,
} from 'vitest';

import {
  BrowserAuthRuntimeService,
} from './browser-auth-runtime.service';

import {
  CoordinatedAdoptionOutcomeService,
} from './coordinated-adoption-outcome.service';

import {
  CoordinatedRuntimeAdoptionService,
} from './coordinated-runtime-adoption.service';

import {
  CoordinatedSessionAdoptionService,
  type SessionAdoptionTarget,
  type RefreshExecutionIdentity,
} from './coordinated-session-adoption.service';

import type {
  LockHeldSessionAdoption,
} from './browser-session-execution';

const BUSY = Object.freeze({
  kind: 'BUSY' as const,
});

function fixture(available = true) {
  const revision = signal(0n);

  const runtime = {
    initialize: vi.fn(() => ({
      kind: available ? 'AVAILABLE' : 'UNAVAILABLE',
    })),
    invalidationRevision: revision.asReadonly(),
    isCurrent: vi.fn(
      (expected: bigint) =>
        available && revision() === expected,
    ),
  };

  const outcome = {
    execute: vi.fn(async (
      _adoption: LockHeldSessionAdoption,
      _operation: unknown,
      _current: () => boolean,
    ) => BUSY),
  };

  const adoption = vi.fn<LockHeldSessionAdoption>(
    async () => true,
  );

  const adoptionService = {
    canExecute: vi.fn(
      (
        _target: SessionAdoptionTarget,
        current: () => boolean,
      ) => current(),
    ),
    canExecuteRefresh: vi.fn(
      (
        _target: SessionAdoptionTarget,
        current: () => boolean,
        _identity: RefreshExecutionIdentity,
      ) => current(),
    ),
    createAdoption: vi.fn(
      (_target: SessionAdoptionTarget) => adoption,
    ),
  };

  const target: SessionAdoptionTarget = Object.freeze({
    generation: 7,
    lifecycleId: null,
    mode: 'ESTABLISH',
  });

  TestBed.configureTestingModule({
    providers: [
      {
        provide: CoordinatedSessionAdoptionService,
        useValue: adoptionService,
      },
      {
        provide: BrowserAuthRuntimeService,
        useValue: runtime,
      },
      {
        provide: CoordinatedAdoptionOutcomeService,
        useValue: outcome,
      },
    ],
  });

  const service = TestBed.inject(
    CoordinatedRuntimeAdoptionService,
  );

  return {
    service,
    runtime,
    outcome,
    revision,
    adoption,
    adoptionService,
    target,
    operation: vi.fn(async () => BUSY),
    close() {
      available = false;
      revision.update(value => value + 1n);
    },
  };
}

afterEach(() => TestBed.resetTestingModule());

describe('Runtime-bound coordinated adoption', () => {
  it('does not initialize during injection', () => {
    const f = fixture();

    expect(f.runtime.initialize).not.toHaveBeenCalled();
    expect(f.outcome.execute).not.toHaveBeenCalled();
  });

  it('uses one root service instance', () => {
    const f = fixture();

    expect(TestBed.inject(
      CoordinatedRuntimeAdoptionService,
    )).toBe(f.service);
  });

  it('fails closed when the runtime is unavailable', async () => {
    const f = fixture(false);

    expect(await f.service.execute(
      f.target, f.operation,
    )).toEqual({ kind: 'UNAVAILABLE' });

    expect(f.outcome.execute).not.toHaveBeenCalled();
    expect(f.operation).not.toHaveBeenCalled();
  });

  it('sanitizes initialization failure', async () => {
    const f = fixture();

    f.runtime.initialize.mockImplementationOnce(() => {
      throw new Error('Runtime initialization failed');
    });

    expect(await f.service.execute(
      f.target, f.operation,
    )).toEqual({ kind: 'UNAVAILABLE' });

    expect(f.outcome.execute).not.toHaveBeenCalled();
  });

  it('rejects an invalid initial revision', async () => {
    const f = fixture();

    f.runtime.isCurrent.mockReturnValueOnce(false);

    expect(await f.service.execute(
      f.target, f.operation,
    )).toEqual({ kind: 'UNAVAILABLE' });

    expect(f.outcome.execute).not.toHaveBeenCalled();
  });

  it('delegates through the verified outcome guard', async () => {
    const f = fixture();

    expect(await f.service.execute(
      f.target, f.operation,
    )).toBe(BUSY);

    expect(f.outcome.execute)
      .toHaveBeenCalledExactlyOnceWith(
        f.adoption,
        expect.any(Function),
        expect.any(Function),
      );

    expect(f.operation).not.toHaveBeenCalled();
  });

  it('captures the current runtime revision', async () => {
    const f = fixture();
    f.revision.set(7n);

    await f.service.execute(
      f.target, f.operation,
    );

    const current = f.outcome.execute.mock.calls[0][2];

    expect(current()).toBe(true);
    expect(f.runtime.isCurrent).toHaveBeenCalledWith(7n);
  });

  it('invalidates authorization after a notification', async () => {
    const f = fixture();

    await f.service.execute(
      f.target, f.operation,
    );

    const current = f.outcome.execute.mock.calls[0][2];

    expect(current()).toBe(true);

    f.revision.update(value => value + 1n);

    expect(current()).toBe(false);
  });

  it('invalidates authorization after runtime closure', async () => {
    const f = fixture();

    await f.service.execute(
      f.target, f.operation,
    );

    const current = f.outcome.execute.mock.calls[0][2];

    f.close();

    expect(current()).toBe(false);
  });

  it('never refreshes an older authorization revision', async () => {
    const f = fixture();

    await f.service.execute(
      f.target, f.operation,
    );

    const previous = f.outcome.execute.mock.calls[0][2];

    f.revision.set(1n);

    await f.service.execute(
      f.target, f.operation,
    );

    const latest = f.outcome.execute.mock.calls[1][2];

    expect(previous()).toBe(false);
    expect(latest()).toBe(true);
  });
});


describe('Trusted runtime adoption creation', () => {
  it('creates adoption through the trusted service', async () => {
    const f = fixture();

    await f.service.execute(
      f.target, f.operation,
    );

    expect(f.adoptionService.createAdoption)
      .toHaveBeenCalledExactlyOnceWith(f.target);

    expect(f.outcome.execute)
      .toHaveBeenCalledExactlyOnceWith(
        f.adoption,
        expect.any(Function),
        expect.any(Function),
      );
  });

  it('does not create adoption for an unavailable runtime', async () => {
    const f = fixture(false);

    expect(await f.service.execute(
      f.target, f.operation,
    )).toEqual({ kind: 'UNAVAILABLE' });

    expect(f.adoptionService.createAdoption)
      .not.toHaveBeenCalled();
  });

  it('fails closed if trusted adoption creation fails', async () => {
    const f = fixture();

    f.adoptionService.createAdoption
      .mockImplementationOnce(() => {
        throw new Error('Adoption unavailable');
      });

    expect(await f.service.execute(
      f.target, f.operation,
    )).toEqual({ kind: 'UNAVAILABLE' });

    expect(f.outcome.execute).not.toHaveBeenCalled();
    expect(f.operation).not.toHaveBeenCalled();
  });

  it('creates independent adoption authorization for each execution', async () => {
    const f = fixture();

    const first = vi.fn<LockHeldSessionAdoption>(
      async () => true,
    );

    const second = vi.fn<LockHeldSessionAdoption>(
      async () => true,
    );

    f.adoptionService.createAdoption
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(second);

    await f.service.execute(
      f.target, f.operation,
    );

    await f.service.execute(
      f.target, f.operation,
    );

    expect(f.outcome.execute.mock.calls[0][0])
      .toBe(first);

    expect(f.outcome.execute.mock.calls[1][0])
      .toBe(second);
  });
});


describe('Pre-execution authentication eligibility', () => {
  it('checks eligibility before creating adoption', async () => {
    const f = fixture();

    await f.service.execute(f.target, f.operation);

    expect(f.adoptionService.canExecute)
      .toHaveBeenCalledExactlyOnceWith(
        f.target,
        expect.any(Function),
      );

    expect(
      f.adoptionService.canExecute.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.adoptionService.createAdoption.mock.invocationCallOrder[0],
    );
  });

  it('rejects an ineligible authentication target', async () => {
    const f = fixture();

    f.adoptionService.canExecute.mockReturnValue(false);

    expect(await f.service.execute(
      f.target, f.operation,
    )).toEqual({ kind: 'UNAVAILABLE' });

    expect(f.adoptionService.createAdoption)
      .not.toHaveBeenCalled();

    expect(f.outcome.execute).not.toHaveBeenCalled();
    expect(f.operation).not.toHaveBeenCalled();
  });

  it('fails closed when eligibility throws', async () => {
    const f = fixture();

    f.adoptionService.canExecute.mockImplementationOnce(() => {
      throw new Error('Eligibility unavailable');
    });

    expect(await f.service.execute(
      f.target, f.operation,
    )).toEqual({ kind: 'UNAVAILABLE' });

    expect(f.adoptionService.createAdoption)
      .not.toHaveBeenCalled();

    expect(f.outcome.execute).not.toHaveBeenCalled();
    expect(f.operation).not.toHaveBeenCalled();
  });

  it('rejects runtime invalidation during eligibility', async () => {
    const f = fixture();

    f.adoptionService.canExecute.mockImplementationOnce(
      (_target, current) => {
        f.revision.update(value => value + 1n);
        return current();
      },
    );

    expect(await f.service.execute(
      f.target, f.operation,
    )).toEqual({ kind: 'UNAVAILABLE' });

    expect(f.adoptionService.createAdoption)
      .not.toHaveBeenCalled();

    expect(f.outcome.execute).not.toHaveBeenCalled();
  });

  it('passes the same immutable target to both boundaries', async () => {
    const f = fixture();

    await f.service.execute(f.target, f.operation);

    const checked =
      f.adoptionService.canExecute.mock.calls[0][0];

    const adopted =
      f.adoptionService.createAdoption.mock.calls[0][0];

    expect(checked).toBe(adopted);
    expect(checked).toEqual(f.target);
    expect(Object.isFrozen(checked)).toBe(true);
  });
});


describe('Runtime execution eligibility callback', () => {
  it('revalidates eligibility before delegated execution', async () => {
    const f = fixture();

    await f.service.execute(f.target, f.operation);

    const delegated = f.outcome.execute.mock.calls[0][1] as
      (adoption: LockHeldSessionAdoption) => Promise<unknown>;

    f.adoptionService.canExecute.mockReturnValue(false);

    expect(await delegated(f.adoption))
      .toEqual({ kind: 'UNAVAILABLE' });

    expect(f.operation).not.toHaveBeenCalled();
  });

  it('rejects delegation after runtime invalidation', async () => {
    const f = fixture();

    await f.service.execute(f.target, f.operation);

    const delegated = f.outcome.execute.mock.calls[0][1] as
      (adoption: LockHeldSessionAdoption) => Promise<unknown>;

    f.revision.update(value => value + 1n);

    expect(await delegated(f.adoption))
      .toEqual({ kind: 'UNAVAILABLE' });

    expect(f.operation).not.toHaveBeenCalled();
  });

  it('fails closed when delegated eligibility throws', async () => {
    const f = fixture();

    await f.service.execute(f.target, f.operation);

    const delegated = f.outcome.execute.mock.calls[0][1] as
      (adoption: LockHeldSessionAdoption) => Promise<unknown>;

    f.adoptionService.canExecute.mockImplementationOnce(() => {
      throw new Error('Eligibility unavailable');
    });

    expect(await delegated(f.adoption))
      .toEqual({ kind: 'UNAVAILABLE' });

    expect(f.operation).not.toHaveBeenCalled();
  });

  it('supplies live eligibility without changing the runtime guard',
    async () => {
      const f = fixture();
      let eligibility: (() => boolean) | undefined;

      await f.service.execute(
        f.target,
        async (_adoption, check) => {
          eligibility = check;
          return BUSY;
        },
      );

      const delegated = f.outcome.execute.mock.calls[0][1] as
        (adoption: LockHeldSessionAdoption) => Promise<unknown>;

      const current = f.outcome.execute.mock.calls[0][2];

      expect(await delegated(f.adoption)).toBe(BUSY);
      expect(eligibility).toBeDefined();
      expect(eligibility!()).toBe(true);

      f.adoptionService.canExecute.mockReturnValue(false);

      expect(eligibility!()).toBe(false);
      expect(current()).toBe(true);

      f.revision.update(value => value + 1n);

      expect(eligibility!()).toBe(false);
      expect(current()).toBe(false);
    },
  );
});


describe('Runtime exact refresh identity authorization', () => {
  const target: SessionAdoptionTarget = Object.freeze({
    generation: 7,
    lifecycleId: 3,
    mode: 'REFRESH',
  });

  const identity: RefreshExecutionIdentity = Object.freeze({
    userId: '18000000-0000-4000-8000-000000000001',
    sessionId: '18000000-0000-4000-8000-000000000004',
    signedEvidence: 'synthetic-signed-evidence',
  });

  it('rejects refresh without exact identity', async () => {
    const f = fixture();

    expect(await f.service.execute(
      target, f.operation,
    )).toEqual({ kind: 'UNAVAILABLE' });

    expect(f.adoptionService.createAdoption)
      .not.toHaveBeenCalled();

    expect(f.outcome.execute).not.toHaveBeenCalled();
  });

  it('rejects refresh identity on establishment', async () => {
    const f = fixture();

    expect(await f.service.execute(
      f.target, f.operation, identity,
    )).toEqual({ kind: 'UNAVAILABLE' });

    expect(f.adoptionService.createAdoption)
      .not.toHaveBeenCalled();

    expect(f.outcome.execute).not.toHaveBeenCalled();
  });

  it('uses exact refresh authorization instead of general eligibility',
    async () => {
      const f = fixture();

      expect(await f.service.execute(
        target, f.operation, identity,
      )).toBe(BUSY);

      expect(f.adoptionService.canExecuteRefresh)
        .toHaveBeenCalledExactlyOnceWith(
          target,
          expect.any(Function),
          identity,
        );

      expect(f.adoptionService.canExecute)
        .not.toHaveBeenCalled();

      expect(f.adoptionService.createAdoption)
        .toHaveBeenCalledTimes(1);
    },
  );

  it('rejects an unauthorized refresh identity', async () => {
    const f = fixture();

    f.adoptionService.canExecuteRefresh.mockReturnValue(false);

    expect(await f.service.execute(
      target, f.operation, identity,
    )).toEqual({ kind: 'UNAVAILABLE' });

    expect(f.adoptionService.createAdoption)
      .not.toHaveBeenCalled();

    expect(f.outcome.execute).not.toHaveBeenCalled();
  });

  it('captures an immutable independent identity snapshot',
    async () => {
      const f = fixture();
      const supplied = { ...identity };

      await f.service.execute(
        target, f.operation, supplied,
      );

      const captured =
        f.adoptionService.canExecuteRefresh.mock.calls[0][2];

      expect(captured).not.toBe(supplied);
      expect(Object.isFrozen(captured)).toBe(true);

      supplied.sessionId = 'different-session';
      supplied.signedEvidence = 'different-evidence';

      expect(captured).toEqual(identity);

      const delegated = f.outcome.execute.mock.calls[0][1] as
        (adoption: LockHeldSessionAdoption) => Promise<unknown>;

      expect(await delegated(f.adoption)).toBe(BUSY);

      expect(
        f.adoptionService.canExecuteRefresh.mock.calls[1][2],
      ).toBe(captured);
    },
  );

  it('rejects identity invalidation before delegated execution',
    async () => {
      const f = fixture();

      await f.service.execute(
        target, f.operation, identity,
      );

      const delegated = f.outcome.execute.mock.calls[0][1] as
        (adoption: LockHeldSessionAdoption) => Promise<unknown>;

      f.adoptionService.canExecuteRefresh.mockReturnValue(false);

      expect(await delegated(f.adoption))
        .toEqual({ kind: 'UNAVAILABLE' });

      expect(f.operation).not.toHaveBeenCalled();
    },
  );

  it('rechecks exact identity through the live eligibility callback',
    async () => {
      const f = fixture();

      let eligibility: (() => boolean) | undefined;

      await f.service.execute(
        target,
        async (_adoption, check) => {
          eligibility = check;
          return BUSY;
        },
        identity,
      );

      const delegated = f.outcome.execute.mock.calls[0][1] as
        (adoption: LockHeldSessionAdoption) => Promise<unknown>;

      const current = f.outcome.execute.mock.calls[0][2];

      expect(await delegated(f.adoption)).toBe(BUSY);
      expect(eligibility!()).toBe(true);

      f.adoptionService.canExecuteRefresh.mockReturnValue(false);

      expect(eligibility!()).toBe(false);
      expect(current()).toBe(true);

      f.revision.update(value => value + 1n);

      expect(current()).toBe(false);
      expect(eligibility!()).toBe(false);
    },
  );

  it('fails closed when exact identity authorization throws',
    async () => {
      const f = fixture();

      f.adoptionService.canExecuteRefresh.mockImplementationOnce(
        () => {
          throw new Error('Identity unavailable');
        },
      );

      expect(await f.service.execute(
        target, f.operation, identity,
      )).toEqual({ kind: 'UNAVAILABLE' });

      expect(f.adoptionService.createAdoption)
        .not.toHaveBeenCalled();

      expect(f.outcome.execute).not.toHaveBeenCalled();
    },
  );

  it('rejects runtime invalidation during identity authorization',
    async () => {
      const f = fixture();

      f.adoptionService.canExecuteRefresh.mockImplementationOnce(
        () => {
          f.revision.update(value => value + 1n);
          return true;
        },
      );

      expect(await f.service.execute(
        target, f.operation, identity,
      )).toEqual({ kind: 'UNAVAILABLE' });

      expect(f.adoptionService.createAdoption)
        .not.toHaveBeenCalled();

      expect(f.outcome.execute).not.toHaveBeenCalled();
    },
  );

  it('fails closed when the supplied identity cannot be read',
    async () => {
      const f = fixture();

      const unreadable: RefreshExecutionIdentity = {
        ...identity,
        get sessionId(): string {
          throw new Error('Identity unavailable');
        },
      };

      expect(await f.service.execute(
        target, f.operation, unreadable,
      )).toEqual({ kind: 'UNAVAILABLE' });

      expect(f.adoptionService.canExecuteRefresh)
        .not.toHaveBeenCalled();

      expect(f.outcome.execute).not.toHaveBeenCalled();
    },
  );
});
