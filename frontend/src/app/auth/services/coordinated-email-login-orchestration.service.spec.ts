import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';

import {
  BrowserAuthCoordinationService,
} from '../coordination/browser-auth-coordination.service';

import {
  AuthStateService,
} from '../state/auth-state.service';

import {
  AuthRecoveryService,
} from './auth-recovery.service';

import {
  CoordinatedEmailLoginOrchestrationService,
} from './coordinated-email-login-orchestration.service';

const ID = '18000000-0000-4000-8000-000000000001';

const INTERRUPTED = {
  kind: 'COMPLETED',
  value: {
    kind: 'EMAIL_LOGIN_RECOVERY_REQUIRED',
    operationId: ID,
    contextRevision: '2',
  },
} as const;

function fixture() {
  let generation = 7;
  let status = 'ANONYMOUS';
  let lifecycle: number | null = null;
  let restricted = false;

  const coordination = {
    executeLogin: vi.fn(async (
      _target: unknown,
      _identifier: string,
      _password: string,
      _observeIdentity: (
        identity: Readonly<{
          operationId: string;
          contextRevision: string;
        }>,
      ) => void,
    ) => INTERRUPTED),
  };

  const state = {
    getGeneration: vi.fn(() => generation),
    status: vi.fn(() => status),
    getSessionLifecycleId: vi.fn(() => lifecycle),
  };

  const recovery = {
    required: vi.fn(() => restricted),
    requireCoordinatedEmailRecovery: vi.fn(
      (_id: string, _revision: string, _generation: number) => {
        restricted = true;
        return true;
      },
    ),
  };

  TestBed.resetTestingModule();

  TestBed.configureTestingModule({
    providers: [
      CoordinatedEmailLoginOrchestrationService,
      {
        provide: BrowserAuthCoordinationService,
        useValue: coordination,
      },
      {
        provide: AuthStateService,
        useValue: state,
      },
      {
        provide: AuthRecoveryService,
        useValue: recovery,
      },
    ],
  });

  const service = TestBed.inject(
    CoordinatedEmailLoginOrchestrationService,
  );

  return {
    service,
    coordination,
    state,
    recovery,
    execute: (target = 7) =>
      service.execute(target, 'fixture-user', 'fixture-password'),
    changeGeneration: () => { generation += 1; },
    setStatus: (value: string) => { status = value; },
    setLifecycle: (value: number | null) => {
      lifecycle = value;
    },
    restrict: () => { restricted = true; },
  };
}

describe('coordinated email login orchestration', () => {
  it('blocks another request after an uncertain exception',
    async () => {
      const f = fixture();

      f.coordination.executeLogin.mockRejectedValueOnce(
        new Error('Response interrupted'),
      );

      expect(await f.execute()).toEqual({
        kind: 'UNCONFIRMED',
      });

      expect(f.service.uncertainGeneration()).toBe(7);

      expect(await f.execute()).toEqual({
        kind: 'BLOCKED',
      });

      expect(f.coordination.executeLogin)
        .toHaveBeenCalledTimes(1);
    },
  );

  it('retains uncertainty across generation changes',
    async () => {
      const f = fixture();

      f.coordination.executeLogin.mockRejectedValueOnce(
        new Error('Response interrupted'),
      );

      await f.execute();

      f.changeGeneration();

      expect(await f.execute(8)).toEqual({
        kind: 'BLOCKED',
      });

      expect(f.service.uncertainGeneration()).toBe(7);

      expect(f.coordination.executeLogin)
        .toHaveBeenCalledTimes(1);
    },
  );

  it('retains uncertainty when ownership cannot be acquired',
    async () => {
      const f = fixture();

      f.recovery.requireCoordinatedEmailRecovery
        .mockReturnValueOnce(false);

      expect(await f.execute()).toEqual({
        kind: 'UNCONFIRMED',
      });

      expect(f.service.uncertainGeneration()).toBe(7);

      expect(await f.execute()).toEqual({
        kind: 'BLOCKED',
      });
    },
  );

  it('does not claim anonymous uncertainty over a newer session',
    async () => {
      const f = fixture();

      f.coordination.executeLogin.mockImplementationOnce(
        async () => {
          f.changeGeneration();
          f.setStatus('AUTHENTICATED');
          f.setLifecycle(12);

          throw new Error('Response interrupted');
        },
      );

      expect(await f.execute()).toEqual({
        kind: 'UNCONFIRMED',
      });

      expect(f.service.uncertainGeneration()).toBeNull();

      expect(f.recovery.requireCoordinatedEmailRecovery)
        .not.toHaveBeenCalled();
    },
  );

  it('keeps exact recovery separate from generic uncertainty',
    async () => {
      const f = fixture();

      expect(await f.execute()).toEqual({
        kind: 'RECOVERY_REQUIRED',
      });

      expect(f.service.uncertainGeneration()).toBeNull();
    },
  );

  it('rejects simultaneous execution without queuing',
    async () => {
      const f = fixture();

      let complete!: (value: typeof INTERRUPTED) => void;

      f.coordination.executeLogin.mockImplementationOnce(
        () => new Promise<typeof INTERRUPTED>(resolve => {
          complete = resolve;
        }),
      );

      const first = f.execute();

      expect(await f.execute()).toEqual({
        kind: 'BUSY',
      });

      expect(await f.execute()).toEqual({
        kind: 'BUSY',
      });

      expect(f.coordination.executeLogin)
        .toHaveBeenCalledTimes(1);

      complete(INTERRUPTED);

      expect(await first).toEqual({
        kind: 'RECOVERY_REQUIRED',
      });

      expect(await f.execute()).toEqual({
        kind: 'BLOCKED',
      });

      expect(f.coordination.executeLogin)
        .toHaveBeenCalledTimes(1);
    },
  );

  it('releases the execution guard after supersession',
    async () => {
      const f = fixture();

      f.coordination.executeLogin.mockImplementationOnce(
        async () => {
          f.changeGeneration();
          return INTERRUPTED;
        },
      );

      expect(await f.execute()).toEqual({
        kind: 'SUPERSEDED',
      });

      expect(await f.execute(8)).toEqual({
        kind: 'RECOVERY_REQUIRED',
      });

      expect(f.coordination.executeLogin)
        .toHaveBeenCalledTimes(2);
    },
  );

  it('blocks execution when an observer conflict is suppressed',
    async () => {
      const f = fixture();

      f.coordination.executeLogin.mockImplementationOnce(
        async (_target, _identifier, _password, observe) => {
          observe({
            operationId: ID,
            contextRevision: '2',
          });

          try {
            observe({
              operationId:
                '18000000-0000-4000-8000-000000000002',
              contextRevision: '3',
            });
          } catch {
            // Simulate an underlying component suppressing
            // the observer exception.
          }

          return INTERRUPTED;
        },
      );

      expect(await f.execute()).toEqual({
        kind: 'UNCONFIRMED',
      });

      expect(f.service.uncertainGeneration()).toBe(7);

      expect(f.recovery.requireCoordinatedEmailRecovery)
        .not.toHaveBeenCalled();
    },
  );

  it('retains captured identity when execution rejects',
    async () => {
      const f = fixture();

      f.coordination.executeLogin.mockImplementationOnce(
        async (_target, _identifier, _password, observe) => {
          observe({
            operationId: ID,
            contextRevision: '2',
          });

          throw new Error('Execution interrupted');
        },
      );

      expect(await f.execute()).toEqual({
        kind: 'RECOVERY_REQUIRED',
      });

      expect(f.recovery.requireCoordinatedEmailRecovery)
        .toHaveBeenCalledExactlyOnceWith(ID, '2', 7);

      expect(f.service.uncertainGeneration()).toBeNull();

      expect(await f.execute()).toEqual({
        kind: 'BLOCKED',
      });
    },
  );

  it('captures identity independently of caller mutation',
    async () => {
      const f = fixture();

      f.coordination.executeLogin.mockImplementationOnce(
        async (_target, _identifier, _password, observe) => {
          const identity = {
            operationId: ID,
            contextRevision: '2',
          };

          observe(identity);

          identity.operationId =
            '18000000-0000-4000-8000-000000000002';

          identity.contextRevision = '3';

          throw new Error('Execution interrupted');
        },
      );

      expect(await f.execute()).toEqual({
        kind: 'RECOVERY_REQUIRED',
      });

      expect(f.recovery.requireCoordinatedEmailRecovery)
        .toHaveBeenCalledExactlyOnceWith(ID, '2', 7);
    },
  );

  it('rejects conflicting captured identities',
    async () => {
      const f = fixture();

      f.coordination.executeLogin.mockImplementationOnce(
        async (_target, _identifier, _password, observe) => {
          observe({
            operationId: ID,
            contextRevision: '2',
          });

          observe({
            operationId:
              '18000000-0000-4000-8000-000000000002',
            contextRevision: '2',
          });

          return INTERRUPTED;
        },
      );

      expect(await f.execute()).toEqual({
        kind: 'UNCONFIRMED',
      });

      expect(f.service.uncertainGeneration()).toBe(7);

      expect(f.recovery.requireCoordinatedEmailRecovery)
        .not.toHaveBeenCalled();
    },
  );

  it('rejects disagreement between captured and returned identity',
    async () => {
      const f = fixture();

      f.coordination.executeLogin.mockImplementationOnce(
        async (_target, _identifier, _password, observe) => {
          observe({
            operationId: ID,
            contextRevision: '3',
          });

          return INTERRUPTED;
        },
      );

      expect(await f.execute()).toEqual({
        kind: 'UNCONFIRMED',
      });

      expect(f.service.uncertainGeneration()).toBe(7);

      expect(f.recovery.requireCoordinatedEmailRecovery)
        .not.toHaveBeenCalled();
    },
  );

  it('accepts repeated observation of the same identity',
    async () => {
      const f = fixture();

      f.coordination.executeLogin.mockImplementationOnce(
        async (_target, _identifier, _password, observe) => {
          const identity = {
            operationId: ID,
            contextRevision: '2',
          };

          observe(identity);
          observe(identity);

          return INTERRUPTED;
        },
      );

      expect(await f.execute()).toEqual({
        kind: 'RECOVERY_REQUIRED',
      });

      expect(f.recovery.requireCoordinatedEmailRecovery)
        .toHaveBeenCalledExactlyOnceWith(ID, '2', 7);
    },
  );

  it('does not acquire captured recovery after supersession',
    async () => {
      const f = fixture();

      f.coordination.executeLogin.mockImplementationOnce(
        async (_target, _identifier, _password, observe) => {
          observe({
            operationId: ID,
            contextRevision: '2',
          });

          f.changeGeneration();
          f.setStatus('AUTHENTICATED');
          f.setLifecycle(12);

          throw new Error('Execution interrupted');
        },
      );

      expect(await f.execute()).toEqual({
        kind: 'UNCONFIRMED',
      });

      expect(f.service.uncertainGeneration()).toBeNull();

      expect(f.recovery.requireCoordinatedEmailRecovery)
        .not.toHaveBeenCalled();
    },
  );

  it('retains generic uncertainty when captured ownership fails',
    async () => {
      const f = fixture();

      f.recovery.requireCoordinatedEmailRecovery
        .mockReturnValue(false);

      f.coordination.executeLogin.mockImplementationOnce(
        async (_target, _identifier, _password, observe) => {
          observe({
            operationId: ID,
            contextRevision: '2',
          });

          throw new Error('Execution interrupted');
        },
      );

      expect(await f.execute()).toEqual({
        kind: 'UNCONFIRMED',
      });

      expect(f.service.uncertainGeneration()).toBe(7);

      expect(await f.execute()).toEqual({
        kind: 'BLOCKED',
      });
    },
  );

  it('binds recovery to the exact interrupted operation',
    async () => {
      const f = fixture();

      expect(await f.execute()).toEqual({
        kind: 'RECOVERY_REQUIRED',
      });

      expect(f.coordination.executeLogin)
        .toHaveBeenCalledExactlyOnceWith(
          {
            generation: 7,
            lifecycleId: null,
            mode: 'ESTABLISH',
          },
          'fixture-user',
          'fixture-password',
          expect.any(Function),
        );

      expect(f.recovery.requireCoordinatedEmailRecovery)
        .toHaveBeenCalledExactlyOnceWith(ID, '2', 7);
    },
  );

  it('blocks another login after recovery acquisition',
    async () => {
      const f = fixture();

      await f.execute();

      expect(await f.execute()).toEqual({
        kind: 'BLOCKED',
      });

      expect(f.coordination.executeLogin)
        .toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    -1,
    6,
    8,
    7.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ])('rejects invalid or stale generation %s',
    async generation => {
      const f = fixture();

      expect(await f.execute(generation)).toEqual({
        kind: 'BLOCKED',
      });

      expect(f.coordination.executeLogin)
        .not.toHaveBeenCalled();

      expect(f.recovery.requireCoordinatedEmailRecovery)
        .not.toHaveBeenCalled();
    },
  );

  it.each([
    'AUTHENTICATED',
    'UNINITIALIZED',
    'RESTORING',
  ])('blocks login in state %s', async status => {
    const f = fixture();

    f.setStatus(status);

    expect(await f.execute()).toEqual({
      kind: 'BLOCKED',
    });

    expect(f.coordination.executeLogin)
      .not.toHaveBeenCalled();
  });

  it('blocks login with an existing lifecycle', async () => {
    const f = fixture();

    f.setLifecycle(12);

    expect(await f.execute()).toEqual({
      kind: 'BLOCKED',
    });

    expect(f.coordination.executeLogin)
      .not.toHaveBeenCalled();
  });

  it('preserves an existing recovery restriction', async () => {
    const f = fixture();

    f.restrict();

    expect(await f.execute()).toEqual({
      kind: 'BLOCKED',
    });

    expect(f.coordination.executeLogin)
      .not.toHaveBeenCalled();
  });

  it('rejects recovery ownership after generation change',
    async () => {
      const f = fixture();

      f.coordination.executeLogin.mockImplementationOnce(
        async () => {
          f.changeGeneration();
          return INTERRUPTED;
        },
      );

      expect(await f.execute()).toEqual({
        kind: 'SUPERSEDED',
      });

      expect(f.recovery.requireCoordinatedEmailRecovery)
        .not.toHaveBeenCalled();
    },
  );

  it('preserves a newer authenticated session', async () => {
    const f = fixture();

    f.coordination.executeLogin.mockImplementationOnce(
      async () => {
        f.setStatus('AUTHENTICATED');
        f.setLifecycle(12);
        return INTERRUPTED;
      },
    );

    expect(await f.execute()).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(f.recovery.requireCoordinatedEmailRecovery)
      .not.toHaveBeenCalled();
  });

  it('rejects ownership when lifecycle changes', async () => {
    const f = fixture();

    f.coordination.executeLogin.mockImplementationOnce(
      async () => {
        f.setLifecycle(12);
        return INTERRUPTED;
      },
    );

    expect(await f.execute()).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(f.recovery.requireCoordinatedEmailRecovery)
      .not.toHaveBeenCalled();
  });

  it('does not report recovery when acquisition fails',
    async () => {
      const f = fixture();

      f.recovery.requireCoordinatedEmailRecovery
        .mockReturnValueOnce(false);

      expect(await f.execute()).toEqual({
        kind: 'UNCONFIRMED',
      });

      expect(f.coordination.executeLogin)
        .toHaveBeenCalledTimes(1);
    },
  );

  it('does not repeat a rejected login request', async () => {
    const f = fixture();

    f.coordination.executeLogin.mockRejectedValueOnce(
      new Error('Interrupted'),
    );

    expect(await f.execute()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.coordination.executeLogin)
      .toHaveBeenCalledTimes(1);

    expect(f.recovery.requireCoordinatedEmailRecovery)
      .not.toHaveBeenCalled();
  });

  it('fails closed when recovery acquisition throws',
    async () => {
      const f = fixture();

      f.recovery.requireCoordinatedEmailRecovery
        .mockImplementationOnce(() => {
          throw new Error('Recovery unavailable');
        });

      expect(await f.execute()).toEqual({
        kind: 'UNCONFIRMED',
      });

      expect(f.coordination.executeLogin)
        .toHaveBeenCalledTimes(1);
    },
  );
});
