import { BrowserRevocationRestriction } from './browser-revocation-restriction.service';

import type { BrowserSessionExecutionResult } from './browser-session-execution';
import { of } from 'rxjs';
import { BrowserSessionExecution } from './browser-session-execution';
import { BrowserSessionReconciliation } from './browser-session-reconciliation';

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserAuthCoordinationService } from './browser-auth-coordination.service';

import { BrowserAuthRuntimeService } from './browser-auth-runtime.service';

import { CoordinatedAuthApiService } from '../services/coordinated-auth-api.service';

import { CoordinatedRuntimeAdoptionService } from './coordinated-runtime-adoption.service';

import type { SessionAdoptionTarget } from './coordinated-session-adoption.service';

import type {
  BrowserGoogleChallengeEvidence,
  BrowserGoogleEnrollmentEvidence,
} from './browser-session-execution';

function fixture(available = true) {
  const revision = signal(0n);

  const lock = { run: vi.fn() };

  const storage = {
    read: vi.fn(),
    write: vi.fn(),
  };

  const notification = {
    publish: vi.fn(),
  };

  const newRequestId = vi.fn();

  const runtime = {
    lock,
    storage,
    notification,
    newRequestId,
    close: vi.fn(),
  };

  const initialize = vi.fn(() =>
    available ? { kind: 'AVAILABLE', runtime } : { kind: 'UNAVAILABLE' },
  );

  const isCurrent = vi.fn((value: bigint) => available && value === revision());

  const api = {
    prepareContext: vi.fn(),
    confirmContext: vi.fn(),
    prepareDurableOperation: vi.fn(),
    confirmOperation: vi.fn(),
    preparationStatus: vi.fn(),
    cancelPreparationRequest: vi.fn(),
    login: vi.fn(),
    refresh: vi.fn(),
    restore: vi.fn(),
    status: vi.fn(),
    recover: vi.fn(),
    acknowledge: vi.fn(),
    reconcileSession: vi.fn(),
    issueGoogleChallenge: vi.fn(),
    acknowledgeGoogleChallenge: vi.fn(),
    googleLogin: vi.fn(),
    verifyGoogleEnrollmentSuccessor: vi.fn(),
    completeGoogleEnrollment: vi.fn(),
    continueGoogleEnrollment: vi.fn(),
  };

  const runtimeAdoption = {
    executeRecovery: vi.fn(
      async (): ReturnType<
        BrowserAuthCoordinationService['executeAcknowledgedLoginRestoration']
      > => ({
        kind: 'BUSY' as const,
      }),
    ),
    execute: vi.fn(async () => ({
      kind: 'BUSY' as const,
    })),
  };

  TestBed.configureTestingModule({
    providers: [
      {
        provide: CoordinatedRuntimeAdoptionService,
        useValue: runtimeAdoption,
      },
      {
        provide: BrowserAuthRuntimeService,
        useValue: {
          initialize,
          invalidationRevision: revision.asReadonly(),
          isCurrent,
        },
      },
      {
        provide: CoordinatedAuthApiService,
        useValue: api,
      },
    ],
  });

  const service = TestBed.inject(BrowserAuthCoordinationService);

  return {
    service,
    runtimeAdoption,
    revision,
    initialize,
    isCurrent,
    api,
    runtime,
    lock,
    storage,
    notification,
    newRequestId,
    closeRuntime() {
      available = false;
      revision.update((value) => value + 1n);
    },
  };
}

afterEach(() => TestBed.resetTestingModule());

describe('Shared browser authentication coordination', () => {
  it('is a single Angular root service', () => {
    const f = fixture();

    expect(TestBed.inject(BrowserAuthCoordinationService)).toBe(f.service);
  });

  it('does not initialize the runtime during injection', () => {
    const f = fixture();

    expect(f.initialize).not.toHaveBeenCalled();
  });

  it('reports an available coordination runtime', () => {
    const f = fixture();

    expect(f.service.isAvailable()).toBe(true);
    expect(f.initialize).toHaveBeenCalledTimes(1);
  });

  it('fails closed when the runtime is unavailable', () => {
    const f = fixture(false);

    expect(f.service.isAvailable()).toBe(false);
    expect(f.service.isCurrent(0n)).toBe(false);
  });

  it('supports repeated availability checks', () => {
    const f = fixture();

    expect(f.service.isAvailable()).toBe(true);
    expect(f.service.isAvailable()).toBe(true);
  });

  it('does not perform authentication requests during composition', () => {
    const f = fixture();

    f.service.isAvailable();
    f.service.isAvailable();

    for (const method of Object.values(f.api)) {
      expect(method).not.toHaveBeenCalled();
    }
  });

  it('does not acquire locks or mutate storage during composition', () => {
    const f = fixture();

    f.service.isAvailable();

    expect(f.lock.run).not.toHaveBeenCalled();
    expect(f.storage.read).not.toHaveBeenCalled();
    expect(f.storage.write).not.toHaveBeenCalled();
    expect(f.notification.publish).not.toHaveBeenCalled();
    expect(f.newRequestId).not.toHaveBeenCalled();
  });

  it('exposes the runtime invalidation revision', () => {
    const f = fixture();

    expect(f.service.invalidationRevision()).toBe(0n);

    f.revision.set(3n);

    expect(f.service.invalidationRevision()).toBe(3n);
  });

  it('rejects stale invalidation revisions', () => {
    const f = fixture();

    f.service.isAvailable();
    f.revision.set(1n);

    expect(f.service.isCurrent(0n)).toBe(false);
    expect(f.service.isCurrent(1n)).toBe(true);
  });

  it('fails closed after runtime closure', () => {
    const f = fixture();

    expect(f.service.isAvailable()).toBe(true);

    f.closeRuntime();

    expect(f.service.isAvailable()).toBe(false);
    expect(f.service.isCurrent(0n)).toBe(false);
    expect(f.service.isCurrent(1n)).toBe(false);
  });

  it('does not expose internal execution components publicly', () => {
    const f = fixture();

    f.service.isAvailable();

    expect(Object.keys(f.service)).toEqual([]);

    for (const key of [
      'runtime',
      'api',
      'preparation',
      'sessionExecution',
      'googleChallenge',
      'operationRecovery',
      'sessionReconciliation',
    ]) {
      expect(key in f.service).toBe(false);
    }
  });
});

describe('Shared startup inspection', () => {
  it('fails closed without an available runtime', async () => {
    const f = fixture(false);

    expect(await f.service.inspectStartup()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.lock.run).not.toHaveBeenCalled();
    expect(f.storage.read).not.toHaveBeenCalled();
  });

  it('uses the shared lock and storage', async () => {
    const f = fixture();

    f.storage.read.mockReturnValue({
      kind: 'EMPTY',
    });

    f.lock.run.mockImplementation(async (action: () => Promise<unknown>) => ({
      kind: 'COMPLETED',
      value: await action(),
    }));

    expect(await f.service.inspectStartup()).toEqual({
      kind: 'COMPLETED',
      value: 'CONTEXT_REQUIRED',
    });

    expect(f.lock.run).toHaveBeenCalledTimes(1);
    expect(f.storage.read).toHaveBeenCalledTimes(1);
    expect(f.storage.write).not.toHaveBeenCalled();
    expect(f.notification.publish).not.toHaveBeenCalled();

    for (const method of Object.values(f.api)) {
      expect(method).not.toHaveBeenCalled();
    }
  });

  it.each(['BUSY', 'UNAVAILABLE', 'UNCONFIRMED'] as const)(
    'preserves lock result %s',
    async (kind) => {
      const f = fixture();

      f.lock.run.mockResolvedValue({ kind });

      expect(await f.service.inspectStartup()).toEqual({
        kind,
      });

      expect(f.storage.read).not.toHaveBeenCalled();
      expect(f.storage.write).not.toHaveBeenCalled();
    },
  );

  it('does not reuse stale startup classifications', async () => {
    const f = fixture();

    f.lock.run.mockImplementation(async (action: () => Promise<unknown>) => ({
      kind: 'COMPLETED',
      value: await action(),
    }));

    f.storage.read.mockReturnValue({
      kind: 'EMPTY',
    });

    expect(await f.service.inspectStartup()).toEqual({
      kind: 'COMPLETED',
      value: 'CONTEXT_REQUIRED',
    });

    f.storage.read.mockReturnValue({
      kind: 'INVALID',
    });

    expect(await f.service.inspectStartup()).toEqual({
      kind: 'COMPLETED',
      value: 'RECOVERY_REQUIRED',
    });

    expect(f.storage.read).toHaveBeenCalledTimes(2);
    expect(f.storage.write).not.toHaveBeenCalled();
  });

  it('blocks inspection after runtime closure', async () => {
    const f = fixture();

    expect(f.service.isAvailable()).toBe(true);

    f.closeRuntime();

    expect(await f.service.inspectStartup()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.lock.run).not.toHaveBeenCalled();
  });
});

describe('Controlled authentication execution targets', () => {
  const establish: SessionAdoptionTarget = {
    generation: 7,
    lifecycleId: null,
    mode: 'ESTABLISH',
  };

  const refresh: SessionAdoptionTarget = {
    generation: 7,
    lifecycleId: 3,
    mode: 'REFRESH',
  };

  // Synthetic placeholders never reach the network.
  const challenge = {} as BrowserGoogleChallengeEvidence;
  const enrollment = {} as BrowserGoogleEnrollmentEvidence;

  type Service = BrowserAuthCoordinationService;

  const operations = [
    {
      name: 'email login',
      target: establish,
      wrong: refresh,
      invoke: (s: Service, t: SessionAdoptionTarget) =>
        s.executeLogin(t, 'test-user', 'synthetic-password'),
    },
    {
      name: 'session refresh',
      target: refresh,
      wrong: establish,
      invoke: (s: Service, t: SessionAdoptionTarget) =>
        s.executeRefresh(t, 'synthetic-evidence', 'test-user', 'test-session'),
    },
    {
      name: 'session restoration',
      target: establish,
      wrong: refresh,
      invoke: (s: Service, t: SessionAdoptionTarget) => s.executeRestore(t),
    },
    {
      name: 'Google login',
      target: establish,
      wrong: refresh,
      invoke: (s: Service, t: SessionAdoptionTarget) =>
        s.executeGoogleLogin(t, challenge, 'synthetic-token'),
    },
    {
      name: 'Google enrollment',
      target: establish,
      wrong: refresh,
      invoke: (s: Service, t: SessionAdoptionTarget) =>
        s.executeGoogleEnrollment(t, enrollment, 'test-user', null),
    },
    {
      name: 'Google enrollment continuation',
      target: establish,
      wrong: refresh,
      invoke: (s: Service, t: SessionAdoptionTarget) =>
        s.executeGoogleEnrollmentContinuation(t, 'test-operation'),
    },
  ];

  function expectNoExecution(f: ReturnType<typeof fixture>) {
    expect(f.initialize).not.toHaveBeenCalled();
    expect(f.runtimeAdoption.execute).not.toHaveBeenCalled();
    expect(f.lock.run).not.toHaveBeenCalled();
    expect(f.storage.read).not.toHaveBeenCalled();
    expect(f.storage.write).not.toHaveBeenCalled();
    expect(f.notification.publish).not.toHaveBeenCalled();
    expect(f.newRequestId).not.toHaveBeenCalled();

    for (const method of Object.values(f.api)) {
      expect(method).not.toHaveBeenCalled();
    }
  }

  for (const operation of operations) {
    it(`forwards exact eligibility for ${operation.name}`, async () => {
      const f = fixture();

      const adoption = vi.fn(async () => false);
      const eligibility = vi.fn(() => false);

      const methods = {
        'email login': 'login',
        'session refresh': 'refresh',
        'session restoration': 'restore',
        'Google login': 'googleLogin',
        'Google enrollment': 'completeGoogleEnrollment',
        'Google enrollment continuation': 'continueGoogleEnrollment',
      } as const;

      const method = methods[operation.name as keyof typeof methods];

      const spy = vi
        .spyOn(BrowserSessionExecution.prototype, method)
        .mockResolvedValue({ kind: 'BUSY' });

      try {
        f.runtimeAdoption.execute.mockImplementation(async () => {
          const calls = f.runtimeAdoption.execute.mock.calls as unknown as [
            SessionAdoptionTarget,
            (adopt: typeof adoption, eligible: typeof eligibility) => Promise<unknown>,
          ][];

          await calls[0][1](adoption, eligibility);

          return { kind: 'BUSY' as const };
        });

        expect(await operation.invoke(f.service, operation.target)).toEqual({ kind: 'BUSY' });

        expect(spy).toHaveBeenCalledTimes(1);

        const args = spy.mock.calls[0];

        expect(args[args.length - 2]).toBe(adoption);
        expectGuardedRevocationEligibility(args[args.length - 1], eligibility);

        expect(f.storage.write).not.toHaveBeenCalled();

        for (const method of Object.values(f.api)) {
          expect(method).not.toHaveBeenCalled();
        }
      } finally {
        spy.mockRestore();
      }
    });
    it(`rejects an incompatible target for ${operation.name}`, async () => {
      const f = fixture();

      expect(await operation.invoke(f.service, operation.wrong)).toEqual({ kind: 'UNAVAILABLE' });

      expectNoExecution(f);
    });

    it(`forwards an immutable target for ${operation.name}`, async () => {
      const f = fixture();

      expect(await operation.invoke(f.service, operation.target)).toEqual({ kind: 'BUSY' });

      expect(f.runtimeAdoption.execute).toHaveBeenCalledTimes(1);
      expect(f.runtimeAdoption.execute).toHaveBeenCalledWith(
        operation.target,
        expect.any(Function),
        ...(operation.target.mode === 'REFRESH'
          ? [
              expect.objectContaining({
                userId: expect.any(String),
                sessionId: expect.any(String),
                signedEvidence: expect.any(String),
              }),
            ]
          : []),
      );

      const forwarded = (
        f.runtimeAdoption.execute.mock.calls as unknown as [SessionAdoptionTarget, unknown][]
      )[0][0];

      expect(forwarded).not.toBe(operation.target);
      expect(Object.isFrozen(forwarded)).toBe(true);
    });

    it(`rejects an invalid lifecycle for ${operation.name}`, async () => {
      const f = fixture();

      const invalid: SessionAdoptionTarget = {
        ...operation.target,
        lifecycleId: operation.target.mode === 'REFRESH' ? null : 3,
      };

      expect(await operation.invoke(f.service, invalid)).toEqual({ kind: 'UNAVAILABLE' });

      expectNoExecution(f);
    });

    it(`rejects an invalid generation for ${operation.name}`, async () => {
      const f = fixture();

      expect(
        await operation.invoke(f.service, {
          ...operation.target,
          generation: -1,
        }),
      ).toEqual({ kind: 'UNAVAILABLE' });

      expectNoExecution(f);
    });

    it(`fails closed without runtime for ${operation.name}`, async () => {
      const f = fixture(false);

      expect(await operation.invoke(f.service, operation.target)).toEqual({ kind: 'UNAVAILABLE' });

      expect(f.runtimeAdoption.execute).not.toHaveBeenCalled();
      expect(f.lock.run).not.toHaveBeenCalled();
    });
  }

  it.each([NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects malformed generation %s',
    async (generation) => {
      const f = fixture();

      expect(
        await f.service.executeRestore({
          ...establish,
          generation,
        }),
      ).toEqual({ kind: 'UNAVAILABLE' });

      expectNoExecution(f);
    },
  );

  it.each([-1, NaN, Infinity, 1.5])(
    'rejects malformed refresh lifecycle %s',
    async (lifecycleId) => {
      const f = fixture();

      expect(
        await f.service.executeRefresh(
          { ...refresh, lifecycleId },
          'synthetic-evidence',
          'test-user',
          'test-session',
        ),
      ).toEqual({ kind: 'UNAVAILABLE' });

      expectNoExecution(f);
    },
  );
});

describe('Exact refresh identity composition', () => {
  const target: SessionAdoptionTarget = Object.freeze({
    generation: 7,
    lifecycleId: 3,
    mode: 'REFRESH',
  });

  const userId = '18000000-0000-4000-8000-000000000001';

  const sessionId = '18000000-0000-4000-8000-000000000004';

  const signedEvidence = 'synthetic-signed-evidence';

  it('forwards the exact immutable refresh identity', async () => {
    const f = fixture();

    expect(await f.service.executeRefresh(target, signedEvidence, userId, sessionId)).toEqual({
      kind: 'BUSY',
    });

    expect(f.runtimeAdoption.execute).toHaveBeenCalledTimes(1);

    const calls = f.runtimeAdoption.execute.mock.calls as unknown as [
      SessionAdoptionTarget,
      unknown,
      unknown,
    ][];

    expect(calls[0][0]).toEqual(target);

    expect(calls[0][2]).toEqual({
      userId,
      sessionId,
      signedEvidence,
    });

    expect(Object.isFrozen(calls[0][2])).toBe(true);
  });

  it('forwards the same identity to runtime and execution', async () => {
    const f = fixture();

    const adoption = vi.fn(async () => false);
    const eligibility = vi.fn(() => true);

    const spy = vi
      .spyOn(BrowserSessionExecution.prototype, 'refresh')
      .mockResolvedValue({ kind: 'BUSY' });

    try {
      f.runtimeAdoption.execute.mockImplementation(async () => {
        const calls = f.runtimeAdoption.execute.mock.calls as unknown as [
          SessionAdoptionTarget,
          (adopt: typeof adoption, eligible: typeof eligibility) => Promise<unknown>,
          unknown,
        ][];

        await calls[0][1](adoption, eligibility);

        return { kind: 'BUSY' as const };
      });

      expect(await f.service.executeRefresh(target, signedEvidence, userId, sessionId)).toEqual({
        kind: 'BUSY',
      });

      expect(spy).toHaveBeenCalledExactlyOnceWith(
        signedEvidence,
        userId,
        sessionId,
        adoption,
        expect.any(Function),
      );

      expectGuardedRevocationEligibility(spy.mock.calls[0]?.[4], eligibility);
    } finally {
      spy.mockRestore();
    }
  });

  it('does not attach refresh identity to email login', async () => {
    const f = fixture();

    const establishment: SessionAdoptionTarget = {
      generation: 7,
      lifecycleId: null,
      mode: 'ESTABLISH',
    };

    expect(
      await f.service.executeLogin(establishment, 'fixture-user', 'synthetic-password'),
    ).toEqual({ kind: 'BUSY' });

    expect(f.runtimeAdoption.execute).toHaveBeenCalledExactlyOnceWith(
      establishment,
      expect.any(Function),
    );
  });

  it('does not attach refresh identity to restoration', async () => {
    const f = fixture();

    const establishment: SessionAdoptionTarget = {
      generation: 7,
      lifecycleId: null,
      mode: 'ESTABLISH',
    };

    expect(await f.service.executeRestore(establishment)).toEqual({ kind: 'BUSY' });

    expect(f.runtimeAdoption.execute).toHaveBeenCalledExactlyOnceWith(
      establishment,
      expect.any(Function),
    );
  });
});

describe('Acknowledged login restoration composition', () => {
  function restorationFixture() {
    const f = fixture();

    const now = Date.now();
    const createdAt = now - 1000;
    const expiry = new Date(createdAt + 30 * 86400000).toISOString();
    const operationExpiry = new Date(createdAt + 86400000).toISOString();

    const original = {
      version: 2 as const,
      preparation: null,
      context: {
        slot: 'a'.repeat(64),
        revision: '2',
        expiresAt: expiry,
      },
      operation: {
        id: operationId,
        kind: 'EMAIL_LOGIN' as const,
        slot: 'b'.repeat(64),
        expiresAt: operationExpiry,
      },
      refresh: null,
    };

    const userId = '18000000-0000-4000-8000-000000000003';

    const sessionId = '18000000-0000-4000-8000-000000000004';

    const candidate = {
      ...original,
      context: {
        ...original.context,
        revision: '3',
      },
      operation: null,
      refresh: {
        slot: 'c'.repeat(64),
        generation: '0',
        expiresAt: expiry,
      },
    };

    const restored = {
      ...candidate,
      context: {
        ...candidate.context,
        revision: '4',
      },
      refresh: {
        ...candidate.refresh,
        slot: 'd'.repeat(64),
        generation: '1',
      },
    };

    let stored: unknown = original;

    f.storage.read.mockImplementation(() => ({
      kind: 'AVAILABLE',
      metadata: stored,
    }));

    f.storage.write.mockImplementation((value) => {
      stored = value;
      return 'SAVED';
    });

    f.notification.publish.mockReturnValue(true);

    f.lock.run.mockImplementation(async (action: () => Promise<unknown>) => ({
      kind: 'COMPLETED',
      value: await action(),
    }));

    f.api.status.mockReturnValue(
      of({
        outcome: 'ACKNOWLEDGED',
        contextRevision: '3',
        originalRevision: '2',
      }),
    );

    f.api.reconcileSession.mockReturnValue(
      of({
        operationId,
        userId,
        sessionId,
        contextRevision: '3',
        contextExpiresAt: expiry,
        sessionCreatedAt: new Date(createdAt).toISOString(),
        sessionExpiresAt: expiry,
        refreshCookieSlot: candidate.refresh.slot,
        refreshGeneration: '0',
      }),
    );

    const finalized = Object.freeze({
      kind: 'SESSION_FINALIZED' as const,
      session: Object.freeze({
        userId,
        sessionId,
      }),
      receivedAt: now,
      metadata: restored,
    }) as unknown as Extract<BrowserSessionExecutionResult, { kind: 'SESSION_FINALIZED' }>;

    const execution = vi
      .spyOn(BrowserSessionExecution.prototype, 'restoreAcknowledgedLogin')
      .mockImplementation(async () => {
        stored = restored;

        return {
          kind: 'COMPLETED',
          value: finalized,
        };
      });

    const reconcile = async () => {
      expect(await f.service.reconcileSession(operationId, '2')).toEqual({
        kind: 'COMPLETED',
        value: {
          kind: 'SESSION_METADATA_RECONCILED',
          operationId,
          contextRevision: '3',
        },
      });
    };

    const execute = () => f.service.executeAcknowledgedLoginRestoration(7, operationId, '2');

    return {
      ...f,
      reconcile,
      execute,
      execution,
      finalized,
      candidate,
      restored,
      replaceMetadata(value: unknown) {
        stored = value;
      },
    };
  }

  async function interruptedSuccessorFixture(committed = false) {
    const f = restorationFixture();

    await f.reconcile();

    const successor = {
      ...f.candidate,
      context: {
        ...f.candidate.context,
        revision: committed ? '4' : '3',
      },
      operation: {
        id: '18000000-0000-4000-8000-000000000099',
        kind: 'SESSION_RESTORE',
        slot: 'e'.repeat(64),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      refresh: committed ? f.restored.refresh : f.candidate.refresh,
    };

    f.replaceMetadata(successor);

    return { ...f, successor };
  }

  it.each([false, true])('recognizes an interrupted successor, committed=%s', async (committed) => {
    const f = await interruptedSuccessorFixture(committed);

    expect(f.service.hasInterruptedRestorationSuccessor(operationId, '2')).toBe(true);

    expect(await f.execute()).toEqual({
      kind: 'BUSY',
    });

    expect(f.runtimeAdoption.executeRecovery).toHaveBeenCalledTimes(1);

    expect(f.execution).not.toHaveBeenCalled();
  });

  it('rejects successor routing for another predecessor', async () => {
    const f = await interruptedSuccessorFixture();

    expect(
      f.service.hasInterruptedRestorationSuccessor('18000000-0000-4000-8000-000000000098', '2'),
    ).toBe(false);

    expect(f.runtimeAdoption.executeRecovery).not.toHaveBeenCalled();
  });

  it('rejects successor routing for another original revision', async () => {
    const f = await interruptedSuccessorFixture();

    expect(f.service.hasInterruptedRestorationSuccessor(operationId, '3')).toBe(false);
  });

  it('preserves the original receipt during successor lock contention', async () => {
    const f = await interruptedSuccessorFixture();

    expect(await f.execute()).toEqual({
      kind: 'BUSY',
    });

    expect(await f.execute()).toEqual({
      kind: 'BUSY',
    });

    expect(f.service.hasInterruptedRestorationSuccessor(operationId, '2')).toBe(true);

    expect(f.runtimeAdoption.executeRecovery).toHaveBeenCalledTimes(2);
  });

  it('rejects successor routing after metadata replacement', async () => {
    const f = await interruptedSuccessorFixture();

    f.replaceMetadata(f.restored);

    expect(f.service.hasInterruptedRestorationSuccessor(operationId, '2')).toBe(false);

    expect(await f.execute()).toEqual({
      kind: 'UNAVAILABLE',
    });
  });

  async function confirmedRestorationFixture() {
    const f = restorationFixture();

    await f.reconcile();

    f.runtimeAdoption.executeRecovery.mockImplementation(async () => {
      f.replaceMetadata(f.restored);

      return {
        kind: 'COMPLETED',
        value: f.finalized,
      };
    });

    expect(await f.execute()).toEqual({
      kind: 'COMPLETED',
      value: f.finalized,
    });

    expect(f.service.hasConfirmedAcknowledgedRestoration(operationId, '2', f.finalized)).toBe(true);

    return f;
  }

  it('confirms and consumes the exact restoration result once', async () => {
    const f = await confirmedRestorationFixture();

    expect(
      f.service.consumeConfirmedAcknowledgedRestoration(operationId, '2', f.finalized, () => true),
    ).toBe(true);

    expect(f.service.hasConfirmedAcknowledgedRestoration(operationId, '2', f.finalized)).toBe(
      false,
    );

    expect(
      f.service.consumeConfirmedAcknowledgedRestoration(operationId, '2', f.finalized, () => true),
    ).toBe(false);
  });

  it('rejects copied successful restoration evidence', async () => {
    const f = await confirmedRestorationFixture();

    const copied = Object.freeze({ ...f.finalized });

    expect(f.service.hasConfirmedAcknowledgedRestoration(operationId, '2', copied)).toBe(false);

    expect(
      f.service.consumeConfirmedAcknowledgedRestoration(operationId, '2', copied, () => true),
    ).toBe(false);

    expect(f.service.hasConfirmedAcknowledgedRestoration(operationId, '2', f.finalized)).toBe(true);
  });

  it('preserves confirmed evidence when ownership is denied', async () => {
    const f = await confirmedRestorationFixture();

    expect(
      f.service.consumeConfirmedAcknowledgedRestoration(operationId, '2', f.finalized, () => false),
    ).toBe(false);

    expect(f.service.hasConfirmedAcknowledgedRestoration(operationId, '2', f.finalized)).toBe(true);
  });

  it('rejects confirmed evidence after metadata supersession', async () => {
    const f = await confirmedRestorationFixture();

    f.replaceMetadata(f.candidate);

    expect(f.service.hasConfirmedAcknowledgedRestoration(operationId, '2', f.finalized)).toBe(
      false,
    );

    expect(
      f.service.consumeConfirmedAcknowledgedRestoration(operationId, '2', f.finalized, () => true),
    ).toBe(false);
  });

  it('rejects consumption after ownership withdrawal', async () => {
    const f = await confirmedRestorationFixture();

    const owns = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);

    expect(
      f.service.consumeConfirmedAcknowledgedRestoration(operationId, '2', f.finalized, owns),
    ).toBe(false);

    expect(f.service.hasConfirmedAcknowledgedRestoration(operationId, '2', f.finalized)).toBe(true);
  });

  it('rejects consumption for a different original revision', async () => {
    const f = await confirmedRestorationFixture();

    expect(
      f.service.consumeConfirmedAcknowledgedRestoration(operationId, '3', f.finalized, () => true),
    ).toBe(false);

    expect(f.service.hasConfirmedAcknowledgedRestoration(operationId, '2', f.finalized)).toBe(true);
  });

  it('retains acknowledged recovery evidence after a busy result', async () => {
    const f = restorationFixture();

    await f.reconcile();

    expect(await f.execute()).toEqual({
      kind: 'BUSY',
    });

    expect(await f.execute()).toEqual({
      kind: 'BUSY',
    });

    expect(f.execution).not.toHaveBeenCalled();

    expect(f.runtimeAdoption.executeRecovery).toHaveBeenCalledTimes(2);
  });

  it('rejects a different original revision', async () => {
    const f = restorationFixture();

    await f.reconcile();

    expect(await f.service.executeAcknowledgedLoginRestoration(7, operationId, '3')).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.runtimeAdoption.executeRecovery).not.toHaveBeenCalled();
  });

  it('rejects a different recovery operation', async () => {
    const f = restorationFixture();

    await f.reconcile();

    expect(
      await f.service.executeAcknowledgedLoginRestoration(
        7,
        '18000000-0000-4000-8000-000000000099',
        '2',
      ),
    ).toEqual({ kind: 'UNAVAILABLE' });

    expect(f.runtimeAdoption.executeRecovery).not.toHaveBeenCalled();
  });

  it('rejects superseded persisted recovery metadata', async () => {
    const f = restorationFixture();

    await f.reconcile();

    f.replaceMetadata(f.restored);

    expect(await f.execute()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.runtimeAdoption.executeRecovery).not.toHaveBeenCalled();
  });

  it('does not accept fabricated restoration completion evidence', async () => {
    const f = restorationFixture();

    await f.reconcile();

    expect(f.service.hasConfirmedAcknowledgedRestoration(operationId, '2', f.finalized)).toBe(
      false,
    );

    expect(
      f.service.consumeConfirmedAcknowledgedRestoration(operationId, '2', f.finalized, () => true),
    ).toBe(false);
  });

  it('preserves the receipt when runtime adoption throws', async () => {
    const f = restorationFixture();

    await f.reconcile();

    f.runtimeAdoption.executeRecovery.mockRejectedValueOnce(new Error('Interrupted adoption'));

    expect(await f.execute()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(await f.execute()).toEqual({
      kind: 'BUSY',
    });
  });

  it('does not consume evidence without authenticated ownership', async () => {
    const f = restorationFixture();

    await f.reconcile();

    expect(
      f.service.consumeConfirmedAcknowledgedRestoration(operationId, '2', f.finalized, () => false),
    ).toBe(false);

    expect(await f.execute()).toEqual({
      kind: 'BUSY',
    });
  });

  const operationId = '18000000-0000-4000-8000-000000000001';

  afterEach(() => vi.restoreAllMocks());

  it('rejects an unavailable runtime', async () => {
    const f = fixture(false);

    expect(await f.service.executeAcknowledgedLoginRestoration(7, operationId, '2')).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.runtimeAdoption.executeRecovery).not.toHaveBeenCalled();
  });

  it.each([-1, NaN, Infinity, 1.5])('rejects invalid generation %s', async (generation) => {
    const f = fixture();

    expect(
      await f.service.executeAcknowledgedLoginRestoration(generation, operationId, '2'),
    ).toEqual({ kind: 'UNAVAILABLE' });

    expect(f.runtimeAdoption.executeRecovery).not.toHaveBeenCalled();

    expect(f.initialize).not.toHaveBeenCalled();
  });

  it('rejects missing exact restoration evidence', async () => {
    const f = fixture();

    const evidence = vi
      .spyOn(BrowserSessionReconciliation.prototype, 'acknowledgedRestorationEvidence')
      .mockReturnValue(null);

    expect(await f.service.executeAcknowledgedLoginRestoration(7, operationId, '2')).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(evidence).toHaveBeenCalledExactlyOnceWith(operationId, '2');

    expect(f.runtimeAdoption.executeRecovery).not.toHaveBeenCalled();

    expect(f.runtimeAdoption.execute).not.toHaveBeenCalled();
  });

  it('sanitizes restoration evidence failure', async () => {
    const f = fixture();

    vi.spyOn(
      BrowserSessionReconciliation.prototype,
      'acknowledgedRestorationEvidence',
    ).mockImplementation(() => {
      throw new Error('Evidence unavailable');
    });

    expect(await f.service.executeAcknowledgedLoginRestoration(7, operationId, '2')).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.runtimeAdoption.executeRecovery).not.toHaveBeenCalled();

    expect(f.runtimeAdoption.execute).not.toHaveBeenCalled();
  });
});

function expectGuardedRevocationEligibility(actual: unknown, original: () => boolean): void {
  expect(typeof actual).toBe('function');
  expect(actual).not.toBe(original);

  const guarded = actual as () => boolean;
  const originalMock = vi.mocked(original);

  const restriction = TestBed.inject(BrowserRevocationRestriction);

  expect(restriction.required()).toBe(false);

  originalMock.mockReturnValueOnce(true);
  expect(guarded()).toBe(true);

  originalMock.mockReturnValueOnce(false);
  expect(guarded()).toBe(false);

  const owner = restriction.claim({
    kind: 'LOGOUT',
    generation: 10,
    lifecycleId: 8,
    userId: 'synthetic-account',
    sessionId: '11111111-1111-4111-8111-111111111111',
    contextSlot: 'a'.repeat(64),
    originalRevision: '7',
    requestId: '22222222-2222-4222-8222-222222222222',
  });

  if (owner === null) {
    throw new Error('Restriction ownership unavailable');
  }

  try {
    expect(restriction.required()).toBe(true);

    const previousCalls = originalMock.mock.calls.length;

    expect(guarded()).toBe(false);

    expect(originalMock.mock.calls.length).toBe(previousCalls);
  } finally {
    expect(restriction.releaseFinalized(owner)).toBe(true);
  }

  expect(restriction.required()).toBe(false);

  originalMock.mockReturnValueOnce(true);
  expect(guarded()).toBe(true);
}
