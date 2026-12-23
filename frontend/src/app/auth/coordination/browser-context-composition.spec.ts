import {
  BrowserEmailCompletionBoundary,
} from './browser-email-completion-boundary';

import {
  BrowserEmailLoginFailureFinalization,
} from './browser-email-login-failure-finalization';

import {
  BrowserPreparationRecovery,
} from './browser-preparation-recovery';

import {
  BrowserGoogleChallengeExecution,
} from './browser-google-challenge-execution';

import {
  BrowserOperationReconciliation,
} from './browser-operation-reconciliation';

import {
  BrowserOperationRecovery,
} from './browser-operation-recovery';

import {
  BrowserSessionReconciliation,
} from './browser-session-reconciliation';

import {
  createPreparedContextMetadata,
  confirmContextMetadata,
} from './browser-metadata-transition.policy';

import { TestBed } from '@angular/core/testing';
import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  BrowserAuthCoordinationService,
} from './browser-auth-coordination.service';

import {
  BrowserAuthRuntimeService,
} from './browser-auth-runtime.service';

import {
  BrowserContextInitialization,
} from './browser-context-initialization';

import {
  CoordinatedAuthApiService,
} from '../services/coordinated-auth-api.service';

import {
  CoordinatedRuntimeAdoptionService,
} from './coordinated-runtime-adoption.service';

function fixture(available = true) {
  const runtime = {
    lock: {
      run: vi.fn(),
    },
    storage: {
      read: vi.fn(),
      write: vi.fn(),
    },
    notification: {
      publish: vi.fn(),
    },
    newRequestId: vi.fn(),
  };

  const runtimeService = {
    initialize: vi.fn(() =>
      available
        ? { kind: 'AVAILABLE' as const, runtime }
        : { kind: 'UNAVAILABLE' as const },
    ),
    invalidationRevision: vi.fn(() => 0n),
    isCurrent: vi.fn(() => true),
  };

  const adoption = {
    execute: vi.fn(),
  };

  TestBed.configureTestingModule({
    providers: [
      BrowserAuthCoordinationService,
      {
        provide: BrowserAuthRuntimeService,
        useValue: runtimeService,
      },
      {
        provide: CoordinatedAuthApiService,
        useValue: {},
      },
      {
        provide: CoordinatedRuntimeAdoptionService,
        useValue: adoption,
      },
    ],
  });

  const service = TestBed.inject(
    BrowserAuthCoordinationService,
  );

  return {
    service,
    runtime,
    runtimeService,
    adoption,
  };
}

describe('Controlled context initialization', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('rejects unavailable runtime without initialization', async () => {
    const initialize = vi.spyOn(
      BrowserContextInitialization.prototype,
      'initialize',
    );

    const f = fixture(false);

    expect(
      await f.service.initializeContext(),
    ).toEqual({ kind: 'UNAVAILABLE' });

    expect(initialize).not.toHaveBeenCalled();
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  for (const kind of [
    'BUSY',
    'UNAVAILABLE',
    'UNCONFIRMED',
  ] as const) {
    it(`preserves the ${kind} outcome`, async () => {
      const result = Object.freeze({ kind });

      const initialize = vi.spyOn(
        BrowserContextInitialization.prototype,
        'initialize',
      ).mockResolvedValue(result);

      const f = fixture();

      expect(
        await f.service.initializeContext(),
      ).toBe(result);

      expect(initialize).toHaveBeenCalledTimes(1);
      expect(f.adoption.execute).not.toHaveBeenCalled();
    });
  }

  it('preserves successful context metadata without adopting a session', async () => {
    const preparedResponse = {
      contextSlot: 'a'.repeat(64),
      contextRevision: '0',
      expiresAt: '2027-01-01T00:00:00.000Z',
    };

    const prepared = createPreparedContextMetadata(
      preparedResponse,
    );

    const metadata = confirmContextMetadata(
      prepared,
      {
        ...preparedResponse,
        contextRevision: '1',
      },
    );

    const result = Object.freeze({
      kind: 'COMPLETED' as const,
      value: Object.freeze({
        kind: 'CONTEXT_AVAILABLE' as const,
        metadata,
      }),
    });

    const initialize = vi.spyOn(
      BrowserContextInitialization.prototype,
      'initialize',
    ).mockResolvedValue(result);

    const f = fixture();

    expect(
      await f.service.initializeContext(),
    ).toBe(result);

    expect(initialize).toHaveBeenCalledTimes(1);
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  it('preserves a completed recovery-required outcome', async () => {
    const result = Object.freeze({
      kind: 'COMPLETED' as const,
      value: Object.freeze({
        kind: 'RECOVERY_REQUIRED' as const,
      }),
    });

    const initialize = vi.spyOn(
      BrowserContextInitialization.prototype,
      'initialize',
    ).mockResolvedValue(result);

    const f = fixture();

    expect(
      await f.service.initializeContext(),
    ).toBe(result);

    expect(initialize).toHaveBeenCalledTimes(1);
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  it('fails closed after a rejected initialization', async () => {
    const initialize = vi.spyOn(
      BrowserContextInitialization.prototype,
      'initialize',
    ).mockRejectedValue(
      new Error('Synthetic interruption'),
    );

    const f = fixture();

    expect(
      await f.service.initializeContext(),
    ).toEqual({ kind: 'UNCONFIRMED' });

    expect(initialize).toHaveBeenCalledTimes(1);
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  it('fails closed after a synchronous exception', async () => {
    const initialize = vi.spyOn(
      BrowserContextInitialization.prototype,
      'initialize',
    ).mockImplementation(() => {
      throw new Error('Synthetic failure');
    });

    const f = fixture();

    expect(
      await f.service.initializeContext(),
    ).toEqual({ kind: 'UNCONFIRMED' });

    expect(initialize).toHaveBeenCalledTimes(1);
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });
});


describe('controlled recovery composition', () => {
  const operationId =
    '11111111-1111-4111-8111-111111111111';

  const operations = [
    {
      name: 'preparation discovery',
      invoke: (f: ReturnType<typeof fixture>) =>
        f.service.discoverPreparation(),
      spy: () => vi.spyOn(
        BrowserPreparationRecovery.prototype,
        'discover',
      ),
      args: [],
    },
    {
      name: 'explicit preparation cancellation',
      invoke: (f: ReturnType<typeof fixture>) =>
        f.service.cancelPreparation(operationId),
      spy: () => vi.spyOn(
        BrowserPreparationRecovery.prototype,
        'cancel',
      ),
      args: [operationId],
    },
    {
      name: 'Google challenge issuance',
      invoke: (f: ReturnType<typeof fixture>) =>
        f.service.issueGoogleChallenge(),
      spy: () => vi.spyOn(
        BrowserGoogleChallengeExecution.prototype,
        'issue',
      ),
      args: [],
    },
    {
      name: 'operation inspection',
      invoke: (f: ReturnType<typeof fixture>) =>
        f.service.inspectOperation(),
      spy: () => vi.spyOn(
        BrowserOperationReconciliation.prototype,
        'inspect',
      ),
      args: [],
    },
    {
      name: 'explicit recovery',
      invoke: (f: ReturnType<typeof fixture>) =>
        f.service.recoverOperation(operationId),
      spy: () => vi.spyOn(
        BrowserOperationRecovery.prototype,
        'recover',
      ),
      args: [operationId],
    },
    {
      name: 'session reconciliation',
      invoke: (f: ReturnType<typeof fixture>) =>
        f.service.reconcileSession(operationId),
      spy: () => vi.spyOn(
        BrowserSessionReconciliation.prototype,
        'reconcile',
      ),
      args: [operationId],
    },
    {
      name: 'acknowledgement and reconciliation',
      invoke: (f: ReturnType<typeof fixture>) =>
        f.service.acknowledgeAndReconcileSession(
          operationId,
        ),
      spy: () => vi.spyOn(
        BrowserSessionReconciliation.prototype,
        'acknowledgeAndReconcile',
      ),
      args: [operationId],
    },
  ];

  for (const operation of operations) {
    describe(operation.name, () => {
      it('preserves completed results and exact arguments', async () => {
        const result = Object.freeze({
          kind: 'COMPLETED' as const,
          value: Object.freeze({
            kind: 'RECOVERY_REQUIRED' as const,
          }),
        });

        const execute = operation.spy()
          .mockResolvedValue(result);

        const f = fixture();

        expect(await operation.invoke(f)).toBe(result);

        expect(execute).toHaveBeenCalledTimes(1);
        expect(execute).toHaveBeenCalledWith(
          ...operation.args,
        );

        expect(f.adoption.execute)
          .not.toHaveBeenCalled();
      });

      for (const kind of [
        'BUSY',
        'UNCONFIRMED',
      ] as const) {
        it(`preserves ${kind} without retry`, async () => {
          const result = Object.freeze({ kind });

          const execute = operation.spy()
            .mockResolvedValue(result);

          const f = fixture();

          expect(await operation.invoke(f)).toBe(result);

          expect(execute).toHaveBeenCalledTimes(1);
          expect(f.adoption.execute)
            .not.toHaveBeenCalled();
        });
      }

      it('blocks execution when runtime is unavailable', async () => {
        const execute = operation.spy();

        const f = fixture(false);

        expect(await operation.invoke(f)).toEqual({
          kind: 'UNAVAILABLE',
        });

        expect(execute).not.toHaveBeenCalled();
        expect(f.adoption.execute)
          .not.toHaveBeenCalled();
      });

      it('fails closed after asynchronous rejection', async () => {
        const execute = operation.spy()
          .mockRejectedValue(
            new Error('Synthetic interruption'),
          );

        const f = fixture();

        expect(await operation.invoke(f)).toEqual({
          kind: 'UNCONFIRMED',
        });

        expect(execute).toHaveBeenCalledTimes(1);
        expect(f.adoption.execute)
          .not.toHaveBeenCalled();
      });

      it('fails closed after synchronous exception', async () => {
        const execute = operation.spy()
          .mockImplementation(() => {
            throw new Error('Synthetic failure');
          });

        const f = fixture();

        expect(await operation.invoke(f)).toEqual({
          kind: 'UNCONFIRMED',
        });

        expect(execute).toHaveBeenCalledTimes(1);
        expect(f.adoption.execute)
          .not.toHaveBeenCalled();
      });
    });
  }
});


describe('controlled recovery finalization', () => {
  const operationId =
    '11111111-1111-4111-8111-111111111111';

  it('forwards the exact operation and shared notification', async () => {
    const result = Object.freeze({
      kind: 'COMPLETED' as const,
      value: Object.freeze({
        kind: 'RECOVERY_FINALIZED' as const,
        operationId,
        contextRevision: '2',
      }),
    });

    const execute = vi.spyOn(
      BrowserOperationRecovery.prototype,
      'recoverAndFinalize',
    ).mockResolvedValue(result);

    const f = fixture();

    expect(
      await f.service.recoverAndFinalizeOperation(
        operationId,
      ),
    ).toBe(result);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(
      operationId,
      f.runtime.notification,
    );

    expect(execute.mock.calls[0]?.[1])
      .toBe(f.runtime.notification);

    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  for (const kind of [
    'BUSY',
    'UNAVAILABLE',
    'UNCONFIRMED',
  ] as const) {
    it(`preserves ${kind} without retry`, async () => {
      const result = Object.freeze({ kind });

      const execute = vi.spyOn(
        BrowserOperationRecovery.prototype,
        'recoverAndFinalize',
      ).mockResolvedValue(result);

      const f = fixture();

      expect(
        await f.service.recoverAndFinalizeOperation(
          operationId,
        ),
      ).toBe(result);

      expect(execute).toHaveBeenCalledTimes(1);
      expect(f.adoption.execute).not.toHaveBeenCalled();
    });
  }

  it('blocks finalization without an available runtime', async () => {
    const execute = vi.spyOn(
      BrowserOperationRecovery.prototype,
      'recoverAndFinalize',
    );

    const f = fixture(false);

    expect(
      await f.service.recoverAndFinalizeOperation(
        operationId,
      ),
    ).toEqual({ kind: 'UNAVAILABLE' });

    expect(execute).not.toHaveBeenCalled();
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  it('fails closed after interrupted finalization', async () => {
    const execute = vi.spyOn(
      BrowserOperationRecovery.prototype,
      'recoverAndFinalize',
    ).mockRejectedValue(
      new Error('Synthetic interruption'),
    );

    const f = fixture();

    expect(
      await f.service.recoverAndFinalizeOperation(
        operationId,
      ),
    ).toEqual({ kind: 'UNCONFIRMED' });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  it('preserves the preparation recovery component instance', async () => {
    const instances: BrowserPreparationRecovery[] = [];

    const discover = vi.spyOn(
      BrowserPreparationRecovery.prototype,
      'discover',
    ).mockImplementation(function (
      this: BrowserPreparationRecovery,
    ) {
      instances.push(this);

      return Promise.resolve({
        kind: 'COMPLETED',
        value: { kind: 'NONE' },
      });
    });

    const cancel = vi.spyOn(
      BrowserPreparationRecovery.prototype,
      'cancel',
    ).mockImplementation(function (
      this: BrowserPreparationRecovery,
    ) {
      instances.push(this);

      return Promise.resolve({
        kind: 'COMPLETED',
        value: { kind: 'RECOVERY_REQUIRED' },
      });
    });

    const f = fixture();

    await f.service.discoverPreparation();
    await f.service.cancelPreparation(operationId);

    expect(discover).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith(operationId);

    expect(instances).toHaveLength(2);
    expect(instances[0]).toBe(instances[1]);

    expect(f.adoption.execute).not.toHaveBeenCalled();
  });
});


describe('controlled email-login failure finalization', () => {
  const operationId =
    '11111111-1111-4111-8111-111111111111';

  const anotherOperationId =
    '22222222-2222-4222-8222-222222222222';

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('preserves the exact successful finalization result', async () => {
    const result = Object.freeze({
      kind: 'COMPLETED' as const,
      value: Object.freeze({
        kind: 'FAILURE_FINALIZED' as const,
        operationId,
        contextRevision: '2',
      }),
    });

    const finalize = vi.spyOn(
      BrowserEmailLoginFailureFinalization.prototype,
      'finalize',
    ).mockResolvedValue(result);

    const f = fixture();

    expect(
      await f.service.finalizeEmailLoginFailure(operationId),
    ).toBe(result);

    expect(finalize).toHaveBeenCalledTimes(1);
    expect(finalize).toHaveBeenCalledWith(operationId);
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  it('forwards the exact expected context revision', async () => {
    const result = Object.freeze({
      kind: 'COMPLETED' as const,
      value: Object.freeze({
        kind: 'FAILURE_FINALIZED' as const,
        operationId,
        contextRevision: '2',
      }),
    });

    const finalize = vi.spyOn(
      BrowserEmailLoginFailureFinalization.prototype,
      'finalize',
    ).mockResolvedValue(result);

    const f = fixture();

    expect(
      await f.service.finalizeEmailLoginFailure(
        operationId,
        '2',
      ),
    ).toBe(result);

    expect(finalize)
      .toHaveBeenCalledExactlyOnceWith(operationId, '2');

    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  it.each([
    'BUSY',
    'UNAVAILABLE',
    'UNCONFIRMED',
  ] as const)(
    'preserves revision-bound %s without retry',
    async kind => {
      const result = Object.freeze({ kind });

      const finalize = vi.spyOn(
        BrowserEmailLoginFailureFinalization.prototype,
        'finalize',
      ).mockResolvedValue(result);

      const f = fixture();

      expect(
        await f.service.finalizeEmailLoginFailure(
          operationId,
          '2',
        ),
      ).toBe(result);

      expect(finalize)
        .toHaveBeenCalledExactlyOnceWith(operationId, '2');

      expect(f.adoption.execute).not.toHaveBeenCalled();
    },
  );

  it('preserves recovery-required without adopting a session', async () => {
    const result = Object.freeze({
      kind: 'COMPLETED' as const,
      value: Object.freeze({
        kind: 'RECOVERY_REQUIRED' as const,
      }),
    });

    const finalize = vi.spyOn(
      BrowserEmailLoginFailureFinalization.prototype,
      'finalize',
    ).mockResolvedValue(result);

    const f = fixture();

    expect(
      await f.service.finalizeEmailLoginFailure(operationId),
    ).toBe(result);

    expect(finalize).toHaveBeenCalledTimes(1);
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  for (const kind of [
    'BUSY',
    'UNAVAILABLE',
    'UNCONFIRMED',
  ] as const) {
    it(`preserves ${kind} without automatic retry`, async () => {
      const result = Object.freeze({ kind });

      const finalize = vi.spyOn(
        BrowserEmailLoginFailureFinalization.prototype,
        'finalize',
      ).mockResolvedValue(result);

      const f = fixture();

      expect(
        await f.service.finalizeEmailLoginFailure(operationId),
      ).toBe(result);

      expect(finalize).toHaveBeenCalledTimes(1);
      expect(finalize).toHaveBeenCalledWith(operationId);
      expect(f.adoption.execute).not.toHaveBeenCalled();
    });
  }

  it('blocks finalization when the runtime is unavailable', async () => {
    const finalize = vi.spyOn(
      BrowserEmailLoginFailureFinalization.prototype,
      'finalize',
    );

    const f = fixture(false);

    expect(
      await f.service.finalizeEmailLoginFailure(operationId),
    ).toEqual({ kind: 'UNAVAILABLE' });

    expect(finalize).not.toHaveBeenCalled();
    expect(f.adoption.execute).not.toHaveBeenCalled();
    expect(f.runtime.lock.run).not.toHaveBeenCalled();
  });

  it('fails closed when runtime initialization throws', async () => {
    const finalize = vi.spyOn(
      BrowserEmailLoginFailureFinalization.prototype,
      'finalize',
    );

    const f = fixture();

    f.runtimeService.initialize.mockImplementation(() => {
      throw new Error('Synthetic initialization failure');
    });

    expect(
      await f.service.finalizeEmailLoginFailure(operationId),
    ).toEqual({ kind: 'UNAVAILABLE' });

    expect(finalize).not.toHaveBeenCalled();
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  it('fails closed after asynchronous finalization rejection', async () => {
    const finalize = vi.spyOn(
      BrowserEmailLoginFailureFinalization.prototype,
      'finalize',
    ).mockRejectedValue(
      new Error('Synthetic interruption'),
    );

    const f = fixture();

    expect(
      await f.service.finalizeEmailLoginFailure(operationId),
    ).toEqual({ kind: 'UNCONFIRMED' });

    expect(finalize).toHaveBeenCalledTimes(1);
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  it('fails closed after synchronous finalization exception', async () => {
    const finalize = vi.spyOn(
      BrowserEmailLoginFailureFinalization.prototype,
      'finalize',
    ).mockImplementation(() => {
      throw new Error('Synthetic failure');
    });

    const f = fixture();

    expect(
      await f.service.finalizeEmailLoginFailure(operationId),
    ).toEqual({ kind: 'UNCONFIRMED' });

    expect(finalize).toHaveBeenCalledTimes(1);
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  it('reuses the same failure-finalization component', async () => {
    const instances: BrowserEmailLoginFailureFinalization[] = [];

    const finalize = vi.spyOn(
      BrowserEmailLoginFailureFinalization.prototype,
      'finalize',
    ).mockImplementation(function (
      this: BrowserEmailLoginFailureFinalization,
    ) {
      instances.push(this);

      return Promise.resolve({
        kind: 'COMPLETED',
        value: { kind: 'RECOVERY_REQUIRED' },
      });
    });

    const f = fixture();

    await f.service.finalizeEmailLoginFailure(operationId);

    await f.service.finalizeEmailLoginFailure(
      anotherOperationId,
    );

    expect(finalize).toHaveBeenCalledTimes(2);
    expect(finalize).toHaveBeenNthCalledWith(1, operationId);
    expect(finalize).toHaveBeenNthCalledWith(
      2, anotherOperationId,
    );

    expect(instances).toHaveLength(2);
    expect(instances[0]).toBe(instances[1]);
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  it('does not reuse an unavailable runtime component', async () => {
    const finalize = vi.spyOn(
      BrowserEmailLoginFailureFinalization.prototype,
      'finalize',
    ).mockResolvedValue({ kind: 'BUSY' });

    const f = fixture();

    expect(
      await f.service.finalizeEmailLoginFailure(operationId),
    ).toEqual({ kind: 'BUSY' });

    f.runtimeService.initialize.mockReturnValue({
      kind: 'UNAVAILABLE',
    });

    expect(
      await f.service.finalizeEmailLoginFailure(operationId),
    ).toEqual({ kind: 'UNAVAILABLE' });

    expect(finalize).toHaveBeenCalledTimes(1);
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  it('never invokes unrelated recovery or reconciliation', async () => {
    const recover = vi.spyOn(
      BrowserOperationRecovery.prototype,
      'recover',
    );

    const recoverAndFinalize = vi.spyOn(
      BrowserOperationRecovery.prototype,
      'recoverAndFinalize',
    );

    const reconcile = vi.spyOn(
      BrowserSessionReconciliation.prototype,
      'reconcile',
    );

    const acknowledge = vi.spyOn(
      BrowserSessionReconciliation.prototype,
      'acknowledgeAndReconcile',
    );

    const initialize = vi.spyOn(
      BrowserContextInitialization.prototype,
      'initialize',
    );

    const cancel = vi.spyOn(
      BrowserPreparationRecovery.prototype,
      'cancel',
    );

    const finalize = vi.spyOn(
      BrowserEmailLoginFailureFinalization.prototype,
      'finalize',
    ).mockResolvedValue({
      kind: 'COMPLETED',
      value: { kind: 'RECOVERY_REQUIRED' },
    });

    const f = fixture();

    expect(
      await f.service.finalizeEmailLoginFailure(operationId),
    ).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'RECOVERY_REQUIRED' },
    });

    expect(finalize).toHaveBeenCalledTimes(1);

    for (const unrelated of [
      recover,
      recoverAndFinalize,
      reconcile,
      acknowledge,
      initialize,
      cancel,
    ]) {
      expect(unrelated).not.toHaveBeenCalled();
    }

    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  it('delegates through the actual shared browser lock', async () => {
    const f = fixture();

    f.runtime.lock.run.mockResolvedValue({
      kind: 'BUSY',
    });

    expect(
      await f.service.finalizeEmailLoginFailure(operationId),
    ).toEqual({ kind: 'BUSY' });

    expect(f.runtime.lock.run).toHaveBeenCalledTimes(1);
    expect(f.runtime.storage.read).not.toHaveBeenCalled();
    expect(f.runtime.storage.write).not.toHaveBeenCalled();
    expect(f.runtime.notification.publish).not.toHaveBeenCalled();
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  it('does not acquire an additional coordination lock', async () => {
    const f = fixture();

    f.runtime.lock.run.mockImplementation(
      async (execute: () => Promise<unknown>) => ({
        kind: 'COMPLETED',
        value: await execute(),
      }),
    );

    f.runtime.storage.read.mockReturnValue({
      kind: 'EMPTY',
    });

    expect(
      await f.service.finalizeEmailLoginFailure(operationId),
    ).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'RECOVERY_REQUIRED' },
    });

    expect(f.runtime.lock.run).toHaveBeenCalledTimes(1);
    expect(f.runtime.storage.read).toHaveBeenCalledTimes(1);
    expect(f.runtime.storage.write).not.toHaveBeenCalled();
    expect(f.runtime.notification.publish).not.toHaveBeenCalled();
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });
});

describe('controlled email completion composition', () => {
  const operationId =
    '11111111-1111-4111-8111-111111111111';

  const originalRevision = '2';

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  function callbacks() {
    return {
      current: vi.fn(() => true),
      release: vi.fn(() => true),
    };
  }



  it.each([true, false])(
    'preserves exact receipt consumption result %s',
    consumed => {
      const consume = vi.spyOn(
        BrowserEmailCompletionBoundary.prototype,
        'consumeConfirmedReceipt',
      ).mockReturnValue(consumed);

      const f = fixture();
      const { current, release } = callbacks();

      expect(f.service.consumeConfirmedEmailRecoveryReceipt(
        operationId, originalRevision, current,
      )).toBe(consumed);

      expect(consume).toHaveBeenCalledExactlyOnceWith(
        operationId, originalRevision, current,
      );

      expect(release).not.toHaveBeenCalled();
      expect(f.adoption.execute).not.toHaveBeenCalled();
    },
  );

  it('rejects consumption without available coordination',
    () => {
      const consume = vi.spyOn(
        BrowserEmailCompletionBoundary.prototype,
        'consumeConfirmedReceipt',
      );

      const f = fixture(false);
      const { current } = callbacks();

      expect(f.service.consumeConfirmedEmailRecoveryReceipt(
        operationId, originalRevision, current,
      )).toBe(false);

      expect(consume).not.toHaveBeenCalled();
    },
  );

  it('fails closed when confirmed consumption throws',
    () => {
      vi.spyOn(
        BrowserEmailCompletionBoundary.prototype,
        'consumeConfirmedReceipt',
      ).mockImplementation(() => {
        throw new Error('Consumption interrupted');
      });

      const f = fixture();
      const { current } = callbacks();

      expect(f.service.consumeConfirmedEmailRecoveryReceipt(
        operationId, originalRevision, current,
      )).toBe(false);

      expect(f.adoption.execute).not.toHaveBeenCalled();
    },
  );

  it('shares the verified boundary with receipt consumption',
    async () => {
      const verify = vi.spyOn(
        BrowserEmailCompletionBoundary.prototype,
        'verifyCompletion',
      ).mockResolvedValue({ kind: 'UNCONFIRMED' });

      const consume = vi.spyOn(
        BrowserEmailCompletionBoundary.prototype,
        'consumeConfirmedReceipt',
      ).mockReturnValue(false);

      const f = fixture();
      const { current } = callbacks();

      await f.service.verifyEmailRecoveryCompletion(
        operationId, originalRevision, current,
      );

      f.service.consumeConfirmedEmailRecoveryReceipt(
        operationId, originalRevision, current,
      );

      expect(verify).toHaveBeenCalledTimes(1);
      expect(consume).toHaveBeenCalledTimes(1);

      expect(verify.mock.contexts[0])
        .toBe(consume.mock.contexts[0]);
    },
  );

  it('forwards exact non-destructive verification arguments',
    async () => {
      const result = Object.freeze({
        kind: 'COMPLETED' as const,
        value: Object.freeze({
          kind: 'COMPLETION_CONFIRMED' as const,
          operationId,
          contextRevision: originalRevision,
          outcome: 'FAILED' as const,
        }),
      });

      const verify = vi.spyOn(
        BrowserEmailCompletionBoundary.prototype,
        'verifyCompletion',
      ).mockResolvedValue(result);

      const f = fixture();
      const { current, release } = callbacks();

      expect(await f.service.verifyEmailRecoveryCompletion(
        operationId, originalRevision, current,
      )).toBe(result);

      expect(verify).toHaveBeenCalledExactlyOnceWith(
        operationId, originalRevision, current,
      );

      expect(release).not.toHaveBeenCalled();
      expect(f.adoption.execute).not.toHaveBeenCalled();
    },
  );

  it('rejects verification when coordination is unavailable',
    async () => {
      const verify = vi.spyOn(
        BrowserEmailCompletionBoundary.prototype,
        'verifyCompletion',
      );

      const f = fixture(false);
      const { current } = callbacks();

      expect(await f.service.verifyEmailRecoveryCompletion(
        operationId, originalRevision, current,
      )).toEqual({ kind: 'UNAVAILABLE' });

      expect(verify).not.toHaveBeenCalled();
    },
  );

  it.each([
    'BUSY', 'UNAVAILABLE', 'UNCONFIRMED',
  ] as const)(
    'preserves verification result %s without fallback',
    async kind => {
      const result = Object.freeze({ kind });

      vi.spyOn(
        BrowserEmailCompletionBoundary.prototype,
        'verifyCompletion',
      ).mockResolvedValue(result);

      const f = fixture();
      const { current } = callbacks();

      expect(await f.service.verifyEmailRecoveryCompletion(
        operationId, originalRevision, current,
      )).toBe(result);

      expect(f.adoption.execute).not.toHaveBeenCalled();
    },
  );

  it('fails closed after asynchronous verification failure',
    async () => {
      vi.spyOn(
        BrowserEmailCompletionBoundary.prototype,
        'verifyCompletion',
      ).mockRejectedValue(new Error('Verification interrupted'));

      const f = fixture();
      const { current } = callbacks();

      expect(await f.service.verifyEmailRecoveryCompletion(
        operationId, originalRevision, current,
      )).toEqual({ kind: 'UNCONFIRMED' });

      expect(f.adoption.execute).not.toHaveBeenCalled();
    },
  );

  it.each([true, false])(
    'preserves exact receipt confirmation result %s',
    confirmed => {
      const check = vi.spyOn(
        BrowserEmailCompletionBoundary.prototype,
        'hasConfirmedReceipt',
      ).mockReturnValue(confirmed);

      const f = fixture();
      const { current, release } = callbacks();

      expect(f.service.hasConfirmedEmailRecoveryReceipt(
        operationId, originalRevision, current,
      )).toBe(confirmed);

      expect(check).toHaveBeenCalledExactlyOnceWith(
        operationId, originalRevision, current,
      );

      expect(release).not.toHaveBeenCalled();
      expect(f.adoption.execute).not.toHaveBeenCalled();
    },
  );

  it('rejects receipt confirmation without coordination',
    () => {
      const check = vi.spyOn(
        BrowserEmailCompletionBoundary.prototype,
        'hasConfirmedReceipt',
      );

      const f = fixture(false);
      const { current } = callbacks();

      expect(f.service.hasConfirmedEmailRecoveryReceipt(
        operationId, originalRevision, current,
      )).toBe(false);

      expect(check).not.toHaveBeenCalled();
    },
  );

  it('fails closed after receipt confirmation throws',
    () => {
      vi.spyOn(
        BrowserEmailCompletionBoundary.prototype,
        'hasConfirmedReceipt',
      ).mockImplementation(() => {
        throw new Error('Receipt confirmation interrupted');
      });

      const f = fixture();
      const { current } = callbacks();

      expect(f.service.hasConfirmedEmailRecoveryReceipt(
        operationId, originalRevision, current,
      )).toBe(false);

      expect(f.adoption.execute).not.toHaveBeenCalled();
    },
  );

  it('uses the same boundary for verification and confirmation',
    async () => {
      const verify = vi.spyOn(
        BrowserEmailCompletionBoundary.prototype,
        'verifyCompletion',
      ).mockResolvedValue({ kind: 'UNCONFIRMED' });

      const check = vi.spyOn(
        BrowserEmailCompletionBoundary.prototype,
        'hasConfirmedReceipt',
      ).mockReturnValue(false);

      const f = fixture();
      const { current } = callbacks();

      await f.service.verifyEmailRecoveryCompletion(
        operationId, originalRevision, current,
      );

      f.service.hasConfirmedEmailRecoveryReceipt(
        operationId, originalRevision, current,
      );

      expect(verify).toHaveBeenCalledTimes(1);
      expect(check).toHaveBeenCalledTimes(1);

      expect(verify.mock.contexts[0])
        .toBe(check.mock.contexts[0]);
    },
  );


  it('rejects unavailable runtime without invoking completion', async () => {
    const complete = vi.spyOn(
      BrowserEmailCompletionBoundary.prototype,
      'complete',
    );

    const f = fixture(false);
    const { current, release } = callbacks();

    expect(await f.service.completeEmailRecovery(
      operationId, originalRevision, current, release,
    )).toEqual({ kind: 'UNAVAILABLE' });

    expect(complete).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  for (const kind of [
    'BUSY',
    'UNAVAILABLE',
    'UNCONFIRMED',
  ] as const) {
    it(`preserves ${kind} without fallback`, async () => {
      const result = Object.freeze({ kind });

      const complete = vi.spyOn(
        BrowserEmailCompletionBoundary.prototype,
        'complete',
      ).mockResolvedValue(result);

      const f = fixture();
      const { current, release } = callbacks();

      expect(await f.service.completeEmailRecovery(
        operationId, originalRevision, current, release,
      )).toBe(result);

      expect(complete).toHaveBeenCalledExactlyOnceWith(
        operationId, originalRevision, current, release,
      );

      expect(release).not.toHaveBeenCalled();
      expect(f.adoption.execute).not.toHaveBeenCalled();
    });
  }

  for (const outcome of [
    'FAILED',
    'RECOVERED',
  ] as const) {
    it(`preserves confirmed ${outcome} completion`, async () => {
      const result = Object.freeze({
        kind: 'COMPLETED' as const,
        value: Object.freeze({
          kind: 'COMPLETION_CONFIRMED' as const,
          operationId,
          contextRevision: outcome === 'FAILED' ? '2' : '4',
          outcome,
        }),
      });

      const complete = vi.spyOn(
        BrowserEmailCompletionBoundary.prototype,
        'complete',
      ).mockResolvedValue(result);

      const f = fixture();
      const { current, release } = callbacks();

      expect(await f.service.completeEmailRecovery(
        operationId, originalRevision, current, release,
      )).toBe(result);

      expect(complete).toHaveBeenCalledExactlyOnceWith(
        operationId, originalRevision, current, release,
      );

      expect(release).not.toHaveBeenCalled();
      expect(f.adoption.execute).not.toHaveBeenCalled();
    });
  }

  it('preserves recovery-required completion', async () => {
    const result = Object.freeze({
      kind: 'COMPLETED' as const,
      value: Object.freeze({
        kind: 'RECOVERY_REQUIRED' as const,
      }),
    });

    vi.spyOn(
      BrowserEmailCompletionBoundary.prototype,
      'complete',
    ).mockResolvedValue(result);

    const f = fixture();
    const { current, release } = callbacks();

    expect(await f.service.completeEmailRecovery(
      operationId, originalRevision, current, release,
    )).toBe(result);

    expect(release).not.toHaveBeenCalled();
  });

  it('preserves post-release cleanup uncertainty', async () => {
    const result = Object.freeze({
      kind: 'COMPLETED' as const,
      value: Object.freeze({
        kind: 'RELEASED_CLEANUP_UNCONFIRMED' as const,
        operationId,
        contextRevision: '2',
      }),
    });

    vi.spyOn(
      BrowserEmailCompletionBoundary.prototype,
      'complete',
    ).mockResolvedValue(result);

    const f = fixture();
    const { current, release } = callbacks();

    expect(await f.service.completeEmailRecovery(
      operationId, originalRevision, current, release,
    )).toBe(result);

    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  it('fails closed after asynchronous completion failure', async () => {
    vi.spyOn(
      BrowserEmailCompletionBoundary.prototype,
      'complete',
    ).mockRejectedValue(new Error('Interrupted completion'));

    const f = fixture();
    const { current, release } = callbacks();

    expect(await f.service.completeEmailRecovery(
      operationId, originalRevision, current, release,
    )).toEqual({ kind: 'UNCONFIRMED' });

    expect(release).not.toHaveBeenCalled();
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });

  it('fails closed after synchronous completion failure', async () => {
    vi.spyOn(
      BrowserEmailCompletionBoundary.prototype,
      'complete',
    ).mockImplementation(() => {
      throw new Error('Interrupted completion');
    });

    const f = fixture();
    const { current, release } = callbacks();

    expect(await f.service.completeEmailRecovery(
      operationId, originalRevision, current, release,
    )).toEqual({ kind: 'UNCONFIRMED' });

    expect(release).not.toHaveBeenCalled();
    expect(f.adoption.execute).not.toHaveBeenCalled();
  });
});
