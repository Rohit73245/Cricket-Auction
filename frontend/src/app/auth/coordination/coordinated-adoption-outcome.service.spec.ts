import { TestBed } from '@angular/core/testing';
import {
  afterEach, describe, expect, it, vi,
} from 'vitest';

import { AuthStateService } from '../state/auth-state.service';
import {
  SessionValidationRestrictionService,
} from '../services/session-validation-restriction.service';

import {
  CoordinatedAdoptionOutcomeService,
} from './coordinated-adoption-outcome.service';

import type {
  FinalizedSessionEvidence,
  LockHeldSessionAdoption,
} from './browser-session-execution';

const EVIDENCE = Object.freeze({
  kind: 'SESSION_FINALIZED',
}) as FinalizedSessionEvidence;

const SUCCESS = Object.freeze({
  kind: 'COMPLETED' as const,
  value: EVIDENCE,
});

const UNCONFIRMED = Object.freeze({
  kind: 'UNCONFIRMED' as const,
});

function fixture() {
  let generation = 7;
  let lifecycle: number | null = 3;

  const state = {
    getGeneration: vi.fn(() => generation),
    getSessionLifecycleId: vi.fn(() => lifecycle),
    isCurrentGeneration: vi.fn(
      (expected: number) => expected === generation,
    ),
    status: vi.fn(() => 'AUTHENTICATED'),
  };

  TestBed.configureTestingModule({
    providers: [
      { provide: AuthStateService, useValue: state },
    ],
  });

  const service = TestBed.inject(
    CoordinatedAdoptionOutcomeService,
  );

  const restriction = TestBed.inject(
    SessionValidationRestrictionService,
  );

  const adoption = vi.fn<LockHeldSessionAdoption>(
    async (_, isCurrent, onAdopted) => {
      if (!isCurrent()) {
        return false;
      }

      onAdopted?.();
      return true;
    },
  );

  return {
    service,
    restriction,
    adoption,
    state,
    changeGeneration: () => { generation++; },
    changeLifecycle: () => {
      generation++;
      lifecycle = 4;
    },
    logout: () => {
      generation++;
      lifecycle = null;
    },
  };
}

afterEach(() => TestBed.resetTestingModule());

describe('Coordinated adoption outcome protection', () => {
  it('accepts the exact confirmed adoption result', async () => {
    const f = fixture();

    expect(await f.service.execute(
      f.adoption,
      async adopt => {
        expect(await adopt(
          EVIDENCE, () => true,
        )).toBe(true);

        return SUCCESS;
      },
    )).toBe(SUCCESS);

    expect(f.restriction.isRestricted(3)).toBe(false);
  });

  it.each([
    'BUSY',
    'UNAVAILABLE',
    'UNCONFIRMED',
  ] as const)(
    'restricts the adopted lifecycle after %s',
    async kind => {
      const f = fixture();

      expect(await f.service.execute(
        f.adoption,
        async adopt => {
          await adopt(EVIDENCE, () => true);
          return { kind };
        },
      )).toEqual(UNCONFIRMED);

      expect(f.restriction.isRestricted(3)).toBe(true);
      expect(f.restriction.isRestricted(4)).toBe(false);
    },
  );

  it('restricts after an interrupted outer execution', async () => {
    const f = fixture();

    expect(await f.service.execute(
      f.adoption,
      async adopt => {
        await adopt(EVIDENCE, () => true);
        throw new Error('Interrupted execution');
      },
    )).toEqual(UNCONFIRMED);

    expect(f.restriction.isRestricted(3)).toBe(true);
  });

  it('rejects a finalized result without adoption', async () => {
    const f = fixture();

    expect(await f.service.execute(
      f.adoption,
      async () => SUCCESS,
    )).toEqual(UNCONFIRMED);

    expect(f.adoption).not.toHaveBeenCalled();
    expect(f.restriction.isRestricted(3)).toBe(false);
  });

  it('rejects substituted finalization evidence', async () => {
    const f = fixture();

    expect(await f.service.execute(
      f.adoption,
      async adopt => {
        await adopt(EVIDENCE, () => true);

        return {
          kind: 'COMPLETED',
          value: { ...EVIDENCE },
        };
      },
    )).toEqual(UNCONFIRMED);

    expect(f.restriction.isRestricted(3)).toBe(true);
  });

  it.each([
    'generation',
    'lifecycle',
    'logout',
  ])('preserves newer state after %s change', async reason => {
    const f = fixture();

    expect(await f.service.execute(
      f.adoption,
      async adopt => {
        await adopt(EVIDENCE, () => true);

        if (reason === 'generation') {
          f.changeGeneration();
        } else if (reason === 'lifecycle') {
          f.changeLifecycle();
        } else {
          f.logout();
        }

        return UNCONFIRMED;
      },
    )).toEqual(UNCONFIRMED);

    expect(f.restriction.restriction()).toBeNull();
  });

  it('does not restrict when adoption was rejected', async () => {
    const f = fixture();

    f.adoption.mockResolvedValueOnce(false);

    expect(await f.service.execute(
      f.adoption,
      async adopt => {
        expect(await adopt(
          EVIDENCE, () => true,
        )).toBe(false);

        return UNCONFIRMED;
      },
    )).toEqual(UNCONFIRMED);

    expect(f.restriction.restriction()).toBeNull();
  });

  it('never invokes adoption twice', async () => {
    const f = fixture();

    await f.service.execute(
      f.adoption,
      async adopt => {
        expect(await adopt(
          EVIDENCE, () => true,
        )).toBe(true);

        expect(await adopt(
          EVIDENCE, () => true,
        )).toBe(false);

        return SUCCESS;
      },
    );

    expect(f.adoption).toHaveBeenCalledTimes(1);
  });

  it('rejects an invalid lock guard before adoption', async () => {
    const f = fixture();

    await f.service.execute(
      f.adoption,
      async adopt => {
        expect(await adopt(
          EVIDENCE, () => false,
        )).toBe(false);

        return UNCONFIRMED;
      },
    );

    expect(f.adoption).not.toHaveBeenCalled();
  });

  it('rejects adoption after execution has returned', async () => {
    const f = fixture();
    const callbacks: LockHeldSessionAdoption[] = [];

    await f.service.execute(
      f.adoption,
      async adopt => {
        callbacks.push(adopt);
        return UNCONFIRMED;
      },
    );

    expect(await callbacks[0](
      EVIDENCE, () => true,
    )).toBe(false);

    expect(f.adoption).not.toHaveBeenCalled();
  });

  it('preserves ordinary lock contention without adoption', async () => {
    const f = fixture();

    expect(await f.service.execute(
      f.adoption,
      async () => ({ kind: 'BUSY' }),
    )).toEqual({ kind: 'BUSY' });

    expect(f.restriction.restriction()).toBeNull();
  });

  it('preserves an existing unresolved reset barrier', async () => {
    const f = fixture();

    f.restriction.retainAfterUnconfirmedReset(3, 3);

    await f.service.execute(
      f.adoption,
      async adopt => {
        await adopt(EVIDENCE, () => true);
        return UNCONFIRMED;
      },
    );

    expect(f.restriction.hasUnresolvedReset(3)).toBe(true);
    expect(f.restriction.isRestricted(3)).toBe(true);
  });
});


describe('Synchronous adoption receipt protection', () => {
  it('rejects successful adoption without a receipt', async () => {
    const f = fixture();

    f.adoption.mockResolvedValueOnce(true);

    expect(await f.service.execute(
      f.adoption,
      async adopt => {
        expect(await adopt(
          EVIDENCE, () => true,
        )).toBe(false);

        return SUCCESS;
      },
    )).toEqual(UNCONFIRMED);
  });

  it('does not capture a newer lifecycle after adoption', async () => {
    const f = fixture();

    f.adoption.mockImplementationOnce(
      async (_, __, onAdopted) => {
        onAdopted?.();
        f.changeLifecycle();
        return true;
      },
    );

    expect(await f.service.execute(
      f.adoption,
      async adopt => {
        await adopt(EVIDENCE, () => true);
        return UNCONFIRMED;
      },
    )).toEqual(UNCONFIRMED);

    expect(f.restriction.restriction()).toBeNull();
  });

  it('rejects confirmation after a newer lifecycle appears', async () => {
    const f = fixture();

    expect(await f.service.execute(
      f.adoption,
      async adopt => {
        await adopt(EVIDENCE, () => true);
        f.changeLifecycle();
        return SUCCESS;
      },
    )).toEqual(UNCONFIRMED);

    expect(f.restriction.restriction()).toBeNull();
  });

  it('restricts a recorded mutation even if adoption throws', async () => {
    const f = fixture();

    f.adoption.mockImplementationOnce(
      async (_, __, onAdopted) => {
        onAdopted?.();
        throw new Error('Interrupted after mutation');
      },
    );

    expect(await f.service.execute(
      f.adoption,
      async adopt => {
        await adopt(EVIDENCE, () => true);
        return SUCCESS;
      },
    )).toEqual(UNCONFIRMED);

    expect(f.restriction.isRestricted(3)).toBe(true);
  });

  it('invalidates a pending adoption when execution ends', async () => {
    const f = fixture();

    let resume!: () => void;

    const barrier = new Promise<void>(resolve => {
      resume = resolve;
    });

    f.adoption.mockImplementationOnce(
      async (_, isCurrent, onAdopted) => {
        await barrier;

        if (!isCurrent()) {
          return false;
        }

        onAdopted?.();
        return true;
      },
    );

    const pending: Promise<boolean>[] = [];

    expect(await f.service.execute(
      f.adoption,
      async adopt => {
        pending.push(adopt(EVIDENCE, () => true));
        return UNCONFIRMED;
      },
    )).toEqual(UNCONFIRMED);

    resume();

    expect(await pending[0]).toBe(false);
    expect(f.restriction.restriction()).toBeNull();
  });

  it('does not replace the original receipt on duplicate notification', async () => {
    const f = fixture();

    f.adoption.mockImplementationOnce(
      async (_, __, onAdopted) => {
        onAdopted?.();
        f.changeLifecycle();
        onAdopted?.();
        return true;
      },
    );

    expect(await f.service.execute(
      f.adoption,
      async adopt => {
        await adopt(EVIDENCE, () => true);
        return UNCONFIRMED;
      },
    )).toEqual(UNCONFIRMED);

    expect(f.restriction.restriction()).toBeNull();
  });
});


describe('Runtime invalidation protection', () => {
  it('does not execute when the runtime is unavailable', async () => {
    const f = fixture();
    const operation = vi.fn(async () => SUCCESS);

    expect(await f.service.execute(
      f.adoption,
      operation,
      () => false,
    )).toEqual({ kind: 'UNAVAILABLE' });

    expect(operation).not.toHaveBeenCalled();
    expect(f.adoption).not.toHaveBeenCalled();
  });

  it('sanitizes runtime guard exceptions', async () => {
    const f = fixture();
    const operation = vi.fn(async () => SUCCESS);

    expect(await f.service.execute(
      f.adoption,
      operation,
      () => {
        throw new Error('Runtime unavailable');
      },
    )).toEqual({ kind: 'UNAVAILABLE' });

    expect(operation).not.toHaveBeenCalled();
  });

  it('rejects adoption after runtime invalidation', async () => {
    const f = fixture();
    let current = true;

    expect(await f.service.execute(
      f.adoption,
      async adopt => {
        current = false;

        expect(await adopt(
          EVIDENCE, () => true,
        )).toBe(false);

        return UNCONFIRMED;
      },
      () => current,
    )).toEqual(UNCONFIRMED);

    expect(f.adoption).not.toHaveBeenCalled();
    expect(f.restriction.restriction()).toBeNull();
  });

  it('invalidates authorization during pending adoption', async () => {
    const f = fixture();
    let current = true;

    f.adoption.mockImplementationOnce(
      async (_, isCurrent, onAdopted) => {
        expect(isCurrent()).toBe(true);

        current = false;

        expect(isCurrent()).toBe(false);

        if (!isCurrent()) {
          return false;
        }

        onAdopted?.();
        return true;
      },
    );

    expect(await f.service.execute(
      f.adoption,
      async adopt => {
        expect(await adopt(
          EVIDENCE, () => true,
        )).toBe(false);

        return UNCONFIRMED;
      },
      () => current,
    )).toEqual(UNCONFIRMED);

    expect(f.restriction.restriction()).toBeNull();
  });

  it('restricts adopted state if the runtime changes before confirmation', async () => {
    const f = fixture();
    let current = true;

    expect(await f.service.execute(
      f.adoption,
      async adopt => {
        expect(await adopt(
          EVIDENCE, () => true,
        )).toBe(true);

        current = false;

        return SUCCESS;
      },
      () => current,
    )).toEqual(UNCONFIRMED);

    expect(f.restriction.isRestricted(3)).toBe(true);
  });

  it('preserves newer sessions after runtime invalidation', async () => {
    const f = fixture();
    let current = true;

    expect(await f.service.execute(
      f.adoption,
      async adopt => {
        await adopt(EVIDENCE, () => true);

        f.changeLifecycle();
        current = false;

        return SUCCESS;
      },
      () => current,
    )).toEqual(UNCONFIRMED);

    expect(f.restriction.restriction()).toBeNull();
  });

  it('preserves successful adoption while the runtime remains current', async () => {
    const f = fixture();

    expect(await f.service.execute(
      f.adoption,
      async adopt => {
        expect(await adopt(
          EVIDENCE, () => true,
        )).toBe(true);

        return SUCCESS;
      },
      () => true,
    )).toBe(SUCCESS);

    expect(f.restriction.restriction()).toBeNull();
  });

  it('rejects a non-adoption result after runtime invalidation', async () => {
    const f = fixture();
    let current = true;

    expect(await f.service.execute(
      f.adoption,
      async () => {
        current = false;
        return { kind: 'BUSY' };
      },
      () => current,
    )).toEqual(UNCONFIRMED);

    expect(f.adoption).not.toHaveBeenCalled();
  });
});
