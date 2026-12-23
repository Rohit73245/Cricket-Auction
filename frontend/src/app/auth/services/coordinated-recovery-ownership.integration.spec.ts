import { TestBed } from '@angular/core/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AuthRecoveryService } from './auth-recovery.service';
import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';
import { AuthStateService } from '../state/auth-state.service';

import {
  BrowserAuthCoordinationService,
} from '../coordination/browser-auth-coordination.service';

const ID = '18000000-0000-4000-8000-000000000001';
const OTHER = '18000000-0000-4000-8000-000000000002';

describe('Coordinated recovery ownership integration', () => {
  let recovery: AuthRecoveryService;

  let status: string;
  let generation: number;
  let lifecycle: number | null;

  let accountId: string | null;
  let serverSessionId: string | null;

  const hasInterruptedRestorationSuccessor = vi.fn();
  const executeAcknowledgedLoginRestoration = vi.fn();
  const hasConfirmedAcknowledgedRestoration = vi.fn();
  const consumeConfirmedAcknowledgedRestoration = vi.fn();

  const inspectOperation = vi.fn();
  const recoverAndFinalizeOperation = vi.fn();
  const reconcileSession = vi.fn();
  const acknowledgeAndReconcileSession = vi.fn();

  const recoverSession = vi.fn();
  const finalizeEmailLoginFailure = vi.fn();
  const acknowledgeReceipt = vi.fn();
  const confirmReceipt = vi.fn();
  const emailCompletionOutcome = vi.fn();
  const verifyEmailRecoveryCompletion = vi.fn();
  const hasConfirmedEmailRecoveryReceipt = vi.fn();
  const consumeConfirmedEmailRecoveryReceipt = vi.fn();
  const isAvailable = vi.fn();
  const invalidationRevision = vi.fn();
  const isCurrent = vi.fn();

  let runtimeAvailable: boolean;
  let runtimeRevision: bigint;
  const runExclusiveSessionOperation = vi.fn();

  beforeEach(() => {
    accountId = null;
    serverSessionId = null;

    hasInterruptedRestorationSuccessor.mockReset();
    hasInterruptedRestorationSuccessor.mockReturnValue(false);

    executeAcknowledgedLoginRestoration.mockReset();
    executeAcknowledgedLoginRestoration.mockResolvedValue({
      kind: 'UNCONFIRMED',
    });

    hasConfirmedAcknowledgedRestoration.mockReset();
    hasConfirmedAcknowledgedRestoration.mockReturnValue(false);

    consumeConfirmedAcknowledgedRestoration.mockReset();
    consumeConfirmedAcknowledgedRestoration.mockReturnValue(false);

    status = 'ANONYMOUS';
    generation = 5;
    lifecycle = null;

    inspectOperation.mockReset();
    recoverAndFinalizeOperation.mockReset();
    reconcileSession.mockReset();
    acknowledgeAndReconcileSession.mockReset();

    inspectOperation.mockResolvedValue({
      kind: 'COMPLETED',
      value: {
        kind: 'OPERATION_STATUS',
        operationId: ID,
        outcome: 'FAILED',
        contextRevision: '2',
      },
    });

    recoverSession.mockReset();
    runtimeAvailable = true;
    runtimeRevision = 0n;

    isAvailable.mockReset();
    isAvailable.mockImplementation(() => runtimeAvailable);

    invalidationRevision.mockReset();
    invalidationRevision.mockImplementation(
      () => runtimeRevision,
    );

    isCurrent.mockReset();
    isCurrent.mockImplementation(
      (revision: bigint) => revision === runtimeRevision,
    );

    confirmReceipt.mockReset();
    confirmReceipt.mockReturnValue(true);

    emailCompletionOutcome.mockReset();
    emailCompletionOutcome.mockReturnValue(null);

    verifyEmailRecoveryCompletion.mockReset();
    verifyEmailRecoveryCompletion.mockImplementation(
      async (
        operationId: string,
        contextRevision: string,
        current: () => boolean,
      ) => {
        const required = {
          kind: 'COMPLETED',
          value: { kind: 'RECOVERY_REQUIRED' },
        };

        if (!current()) {
          return required;
        }

        if (confirmReceipt(
          operationId, contextRevision,
        ) !== true || !current()) {
          return required;
        }

        return {
          kind: 'COMPLETED',
          value: {
            kind: 'COMPLETION_CONFIRMED',
            operationId,
            contextRevision,
            outcome: 'FAILED',
          },
        };
      },
    );

    hasConfirmedEmailRecoveryReceipt.mockReset();
    hasConfirmedEmailRecoveryReceipt.mockImplementation(
      (
        operationId: string,
        contextRevision: string,
        current: () => boolean,
      ) =>
        operationId === ID &&
        contextRevision === '2' &&
        current(),
    );

    consumeConfirmedEmailRecoveryReceipt.mockReset();
    consumeConfirmedEmailRecoveryReceipt.mockImplementation(
      (
        operationId: string,
        contextRevision: string,
        current: () => boolean,
      ) => {
        if (
          operationId !== ID ||
          contextRevision !== '2' ||
          !current()
        ) {
          return false;
        }

        try {
          return acknowledgeReceipt(
            operationId, contextRevision,
          ) === true;
        } catch {
          return false;
        }
      },
    );

    acknowledgeReceipt.mockReset();
    acknowledgeReceipt.mockReturnValue(true);

    finalizeEmailLoginFailure.mockReset();
    finalizeEmailLoginFailure.mockResolvedValue({
      kind: 'COMPLETED',
      value: {
        kind: 'FAILURE_FINALIZED',
        operationId: ID,
        contextRevision: '2',
      },
    });
    runExclusiveSessionOperation.mockReset();

    TestBed.configureTestingModule({
      providers: [
        {
          provide: BrowserAuthCoordinationService,
          useValue: {
            hasInterruptedRestorationSuccessor,
            executeAcknowledgedLoginRestoration,
            hasConfirmedAcknowledgedRestoration,
            consumeConfirmedAcknowledgedRestoration,
            inspectOperation,
            recoverAndFinalizeOperation,
            reconcileSession,
            acknowledgeAndReconcileSession,
            finalizeEmailLoginFailureWithReceipt:
              finalizeEmailLoginFailure,
            emailCompletionOutcome,
            verifyEmailRecoveryCompletion,
            hasConfirmedEmailRecoveryReceipt,
            consumeConfirmedEmailRecoveryReceipt,
            confirmEmailLoginFailureReceipt:
              confirmReceipt,
            acknowledgeEmailLoginFailureReceipt:
              acknowledgeReceipt,
            isAvailable,
            invalidationRevision,
            isCurrent,
          },
        },
        {
          provide: AuthStateService,
          useValue: {
            account: () => accountId === null
              ? null
              : { id: accountId },
            getServerSessionId: () => serverSessionId,
            status: () => status,
            getGeneration: () => generation,
            getSessionLifecycleId: () => lifecycle,
            isCurrentGeneration: (value: number) =>
              value === generation,
          },
        },
        {
          provide: AuthApiService,
          useValue: { recoverSession },
        },
        {
          provide: AuthSessionService,
          useValue: { runExclusiveSessionOperation },
        },
      ],
    });

    recovery = TestBed.inject(AuthRecoveryService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  function acquire(
    id = ID,
    revision = '2',
    expectedGeneration = 5,
  ): boolean {
    return recovery.requireCoordinatedEmailRecovery(
      id,
      revision,
      expectedGeneration,
    );
  }

  describe('Authenticated restoration ownership completion', () => {
    function arrangeRestoration() {
      expect(acquire()).toBe(true);

      emailCompletionOutcome.mockReturnValue('ACKNOWLEDGED');

      reconcileSession.mockResolvedValue({
        kind: 'COMPLETED',
        value: {
          kind: 'SESSION_METADATA_RECONCILED',
          operationId: ID,
          contextRevision: '3',
        },
      });

      const result = Object.freeze({
        kind: 'SESSION_FINALIZED',
        session: Object.freeze({
          userId: ID,
          sessionId: OTHER,
        }),
      });

      executeAcknowledgedLoginRestoration.mockImplementation(
        async () => {
          expect(recovery.required()).toBe(true);

          status = 'AUTHENTICATED';
          generation = 6;
          lifecycle = 1;
          accountId = ID;
          serverSessionId = OTHER;

          return { kind: 'COMPLETED', value: result };
        },
      );

      hasConfirmedAcknowledgedRestoration.mockReturnValue(true);

      consumeConfirmedAcknowledgedRestoration.mockImplementation(
        (
          operationId: string,
          revision: string,
          evidence: unknown,
          current: () => boolean,
        ) =>
          operationId === ID &&
          revision === '2' &&
          evidence === result &&
          recovery.required() &&
          current(),
      );

      return result;
    }

    it('releases exact ownership after interrupted successor restoration', async () => {
      const result = arrangeRestoration();

      hasInterruptedRestorationSuccessor.mockReturnValue(true);

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('RECOVERED');

      expect(hasInterruptedRestorationSuccessor)
        .toHaveBeenCalledExactlyOnceWith(ID, '2');

      expect(reconcileSession).not.toHaveBeenCalled();

      expect(executeAcknowledgedLoginRestoration)
        .toHaveBeenCalledExactlyOnceWith(5, ID, '2');

      expect(consumeConfirmedAcknowledgedRestoration)
        .toHaveBeenCalledExactlyOnceWith(
          ID, '2', result, expect.any(Function),
        );

      expect(recovery.required()).toBe(false);
      expect(recovery.coordinatedRecoveryTarget()).toBeNull();
      expect(recoverSession).not.toHaveBeenCalled();
    });

    it('preserves successor ownership during lock contention', async () => {
      arrangeRestoration();

      hasInterruptedRestorationSuccessor.mockReturnValue(true);

      executeAcknowledgedLoginRestoration.mockResolvedValue({
        kind: 'BUSY',
      });

      const original = recovery.coordinatedRecoveryTarget();

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('BUSY');

      expect(recovery.required()).toBe(true);
      expect(recovery.coordinatedRecoveryTarget()).toBe(original);
      expect(reconcileSession).not.toHaveBeenCalled();

      expect(consumeConfirmedAcknowledgedRestoration)
        .not.toHaveBeenCalled();

      expect(recoverSession).not.toHaveBeenCalled();
    });

    it('releases only the exact authenticated recovery owner', async () => {
      const result = arrangeRestoration();

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('RECOVERED');

      expect(recovery.required()).toBe(false);
      expect(recovery.coordinatedRecoveryTarget()).toBeNull();

      expect(executeAcknowledgedLoginRestoration)
        .toHaveBeenCalledExactlyOnceWith(5, ID, '2');

      expect(consumeConfirmedAcknowledgedRestoration)
        .toHaveBeenCalledExactlyOnceWith(
          ID, '2', result, expect.any(Function),
        );

      expect(recoverSession).not.toHaveBeenCalled();

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('NOT_REQUIRED');

      expect(consumeConfirmedAcknowledgedRestoration)
        .toHaveBeenCalledTimes(1);
    });

    it.each([
      'account',
      'session',
      'generation',
      'lifecycle',
      'runtime',
      'conflict',
    ])('preserves ownership after %s mismatch', async mismatch => {
      arrangeRestoration();

      const original = recovery.coordinatedRecoveryTarget();

      hasConfirmedAcknowledgedRestoration.mockImplementation(() => {
        switch (mismatch) {
          case 'account': accountId = OTHER; break;
          case 'session': serverSessionId = ID; break;
          case 'generation': generation += 1; break;
          case 'lifecycle': lifecycle = 2; break;
          case 'runtime': runtimeRevision += 1n; break;
          case 'conflict': recovery.requireRecovery(); break;
        }

        return true;
      });

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('UNCONFIRMED');

      expect(recovery.required()).toBe(true);
      expect(recovery.coordinatedRecoveryTarget()).toBe(original);

      expect(consumeConfirmedAcknowledgedRestoration)
        .not.toHaveBeenCalled();
    });

    it('preserves ownership when receipt consumption fails', async () => {
      arrangeRestoration();

      consumeConfirmedAcknowledgedRestoration.mockReturnValue(false);

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('UNCONFIRMED');

      expect(recovery.required()).toBe(true);
      expect(recovery.coordinatedRecoveryTarget()).not.toBeNull();
    });

    it('preserves ownership after post-consumption invalidation', async () => {
      arrangeRestoration();

      consumeConfirmedAcknowledgedRestoration.mockImplementation(() => {
        runtimeRevision += 1n;
        return true;
      });

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('UNCONFIRMED');

      expect(recovery.required()).toBe(true);
      expect(recovery.recoveryOwnershipConflict()).toBe(true);
      expect(recovery.coordinatedRecoveryTarget()).not.toBeNull();
    });
  });

  describe('Continuous coordinated completion restriction', () => {

    it.each(['BUSY', 'UNCONFIRMED', 'UNAVAILABLE'] as const)(
      'allows explicit retry after retained verification returns %s',
      async kind => {
        expect(acquire()).toBe(true);

        const original = recovery.coordinatedRecoveryTarget();

        verifyEmailRecoveryCompletion.mockImplementationOnce(
          async (
            operationId: string,
            contextRevision: string,
            current: () => boolean,
          ) => {
            expect(operationId).toBe(ID);
            expect(contextRevision).toBe('2');
            expect(current()).toBe(true);

            return { kind };
          },
        );

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe(kind === 'BUSY' ? 'BUSY' : 'UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(recovery.coordinatedRecoveryTarget())
          .toBe(original);
        expect(recovery.recoveryOwnershipConflict())
          .toBe(false);

        expect(acknowledgeReceipt)
          .not.toHaveBeenCalled();

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('RECOVERED');

        expect(recovery.required()).toBe(false);
        expect(recovery.retrying()).toBe(false);
        expect(recovery.coordinatedRecoveryTarget())
          .toBeNull();

        expect(verifyEmailRecoveryCompletion)
          .toHaveBeenCalledTimes(2);

        expect(acknowledgeReceipt)
          .toHaveBeenCalledExactlyOnceWith(ID, '2');

        expect(recoverSession)
          .not.toHaveBeenCalled();
      },
    );

    it.each([
      {
        operationId: OTHER,
        contextRevision: '2',
        outcome: 'FAILED',
      },
      {
        operationId: ID,
        contextRevision: '3',
        outcome: 'FAILED',
      },
      {
        operationId: ID,
        contextRevision: '2',
        outcome: 'RECOVERED',
      },
    ])('rejects mismatched retained completion %j',
      async evidence => {
        expect(acquire()).toBe(true);

        const original = recovery.coordinatedRecoveryTarget();

        verifyEmailRecoveryCompletion.mockImplementationOnce(
          async (
            _operationId: string,
            _contextRevision: string,
            current: () => boolean,
          ) => {
            expect(current()).toBe(true);

            return {
              kind: 'COMPLETED',
              value: {
                kind: 'COMPLETION_CONFIRMED',
                ...evidence,
              },
            };
          },
        );

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(recovery.retrying()).toBe(false);
        expect(recovery.coordinatedRecoveryTarget())
          .toBe(original);

        expect(verifyEmailRecoveryCompletion)
          .toHaveBeenCalledTimes(1);

        expect(acknowledgeReceipt)
          .not.toHaveBeenCalled();

        expect(recoverSession)
          .not.toHaveBeenCalled();
      },
    );


    it.each(['BUSY', 'UNCONFIRMED'] as const)(
      'preserves exact ownership when retained verification returns %s',
      async kind => {
        expect(acquire()).toBe(true);

        const original = recovery.coordinatedRecoveryTarget();

        verifyEmailRecoveryCompletion.mockImplementationOnce(
          async (
            operationId: string,
            contextRevision: string,
            current: () => boolean,
          ) => {
            expect(operationId).toBe(ID);
            expect(contextRevision).toBe('2');
            expect(current()).toBe(true);

            expect(recovery.required()).toBe(true);
            expect(recovery.coordinatedRecoveryTarget())
              .toBe(original);

            return { kind };
          },
        );

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe(kind);

        expect(recovery.required()).toBe(true);
        expect(recovery.retrying()).toBe(false);
        expect(recovery.coordinatedRecoveryTarget())
          .toBe(original);
        expect(recovery.recoveryOwnershipConflict())
          .toBe(false);

        expect(verifyEmailRecoveryCompletion)
          .toHaveBeenCalledTimes(1);
        expect(acknowledgeReceipt)
          .not.toHaveBeenCalled();
        expect(recoverSession)
          .not.toHaveBeenCalled();
      },
    );

    it('keeps restriction active until outer completion resolves', async () => {
      expect(acquire()).toBe(true);

      let finish: (() => void) | undefined;

      verifyEmailRecoveryCompletion.mockImplementationOnce(
        async (
          operationId: string,
          contextRevision: string,
          current: () => boolean,
        ) => {
          expect(current()).toBe(true);

          await new Promise<void>((resolve) => {
            finish = resolve;
          });

          return {
            kind: 'COMPLETED',
            value: {
              kind: 'COMPLETION_CONFIRMED',
              operationId,
              contextRevision,
              outcome: 'FAILED',
            },
          };
        },
      );

      const pending = recovery.retryCoordinatedEmailRecovery();

      await vi.waitFor(() => {
        expect(finish).toBeDefined();
      });

      expect(recovery.required()).toBe(true);
      expect(recovery.retrying()).toBe(true);
      expect(recovery.coordinatedRecoveryTarget()).not.toBeNull();
      expect(consumeConfirmedEmailRecoveryReceipt)
        .not.toHaveBeenCalled();

      finish!();

      expect(await pending).toBe('RECOVERED');
      expect(recovery.required()).toBe(false);
      expect(recovery.retrying()).toBe(false);
    });

    it.each([
      'coordinated-conflict',
      'legacy-conflict',
      'runtime-invalidated',
      'runtime-unavailable',
      'generation-changed',
    ])('keeps restriction after %s during completion',
      async (scenario) => {
        expect(acquire()).toBe(true);

        const original = recovery.coordinatedRecoveryTarget();

      verifyEmailRecoveryCompletion.mockImplementationOnce(
          async (
            operationId: string,
            contextRevision: string,
            current: () => boolean,
          ) => {
            expect(current()).toBe(true);
            expect(recovery.required()).toBe(true);

            switch (scenario) {
              case 'coordinated-conflict':
                expect(acquire(OTHER)).toBe(false);
                break;

              case 'legacy-conflict':
                recovery.requireRecovery();
                break;

              case 'runtime-invalidated':
                runtimeRevision += 1n;
                break;

              case 'runtime-unavailable':
                runtimeAvailable = false;
                break;

              case 'generation-changed':
                generation += 1;
                break;
            }

            expect(recovery.required()).toBe(true);

            return {
              kind: 'COMPLETED',
              value: {
                kind: 'COMPLETION_CONFIRMED',
                operationId,
                contextRevision,
                outcome: 'FAILED',
              },
            };
          },
        );

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe(
          scenario === 'coordinated-conflict' ||
          scenario === 'legacy-conflict' ||
          scenario === 'generation-changed'
            ? 'STATE_CHANGED'
            : 'UNCONFIRMED',
        );

        expect(recovery.required()).toBe(true);
        expect(recovery.retrying()).toBe(false);
        expect(recovery.recoveryOwnershipConflict()).toBe(
          scenario === 'coordinated-conflict' ||
          scenario === 'legacy-conflict',
        );
        expect(consumeConfirmedEmailRecoveryReceipt)
          .not.toHaveBeenCalled();
        expect(recovery.coordinatedRecoveryTarget()).toBe(original);
        expect(recoverSession).not.toHaveBeenCalled();
      },
    );
  });

  describe('Confirmed receipt consumption ownership', () => {
    it('does not consume an unconfirmed receipt', async () => {
      expect(acquire()).toBe(true);

      const original = recovery.coordinatedRecoveryTarget();

      hasConfirmedEmailRecoveryReceipt
        .mockReturnValueOnce(false);

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('UNCONFIRMED');

      expect(recovery.required()).toBe(true);
      expect(recovery.coordinatedRecoveryTarget()).toBe(original);
      expect(recovery.recoveryOwnershipConflict()).toBe(false);
      expect(consumeConfirmedEmailRecoveryReceipt)
        .not.toHaveBeenCalled();

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('RECOVERED');

      expect(recovery.required()).toBe(false);
    });

    it('preserves ownership when consumption is refused', async () => {
      expect(acquire()).toBe(true);

      const original = recovery.coordinatedRecoveryTarget();

      consumeConfirmedEmailRecoveryReceipt
        .mockReturnValueOnce(false);

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('UNCONFIRMED');

      expect(recovery.required()).toBe(true);
      expect(recovery.coordinatedRecoveryTarget()).toBe(original);
      expect(recovery.recoveryOwnershipConflict()).toBe(false);
      expect(acknowledgeReceipt).not.toHaveBeenCalled();

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('RECOVERED');

      expect(recovery.required()).toBe(false);
    });

    it.each([
      'runtime',
      'generation',
    ])('rejects %s change before consumption', async change => {
      expect(acquire()).toBe(true);

      const original = recovery.coordinatedRecoveryTarget();

      hasConfirmedEmailRecoveryReceipt
        .mockImplementationOnce(() => {
          if (change === 'runtime') {
            runtimeRevision += 1n;
          } else {
            generation += 1;
          }

          return true;
        });

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('UNCONFIRMED');

      expect(recovery.required()).toBe(true);
      expect(recovery.coordinatedRecoveryTarget()).toBe(original);
      expect(consumeConfirmedEmailRecoveryReceipt)
        .not.toHaveBeenCalled();
      expect(recoverSession).not.toHaveBeenCalled();
    });

    it.each([
      'runtime',
      'generation',
      'coordinated-conflict',
      'legacy-conflict',
    ])('fails closed after consumption with %s', async change => {
      expect(acquire()).toBe(true);

      const original = recovery.coordinatedRecoveryTarget();

      consumeConfirmedEmailRecoveryReceipt
        .mockImplementationOnce(() => {
          expect(recovery.required()).toBe(true);
          expect(recovery.coordinatedRecoveryTarget())
            .toBe(original);

          switch (change) {
            case 'runtime':
              runtimeRevision += 1n;
              break;
            case 'generation':
              generation += 1;
              break;
            case 'coordinated-conflict':
              expect(acquire(OTHER)).toBe(false);
              break;
            case 'legacy-conflict':
              recovery.requireRecovery();
              break;
          }

          return true;
        });

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('UNCONFIRMED');

      expect(recovery.required()).toBe(true);
      expect(recovery.retrying()).toBe(false);
      expect(recovery.recoveryOwnershipConflict()).toBe(true);
      expect(recovery.coordinatedRecoveryTarget()).toBe(original);
      expect(recoverSession).not.toHaveBeenCalled();
      expect(runExclusiveSessionOperation)
        .not.toHaveBeenCalled();

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).not.toBe('RECOVERED');

      expect(consumeConfirmedEmailRecoveryReceipt)
        .toHaveBeenCalledTimes(1);
    });

    it('verifies and consumes exactly once before release', async () => {
      expect(acquire()).toBe(true);

      const original = recovery.coordinatedRecoveryTarget();

      acknowledgeReceipt.mockImplementationOnce(() => {
        expect(recovery.required()).toBe(true);
        expect(recovery.retrying()).toBe(true);
        expect(recovery.coordinatedRecoveryTarget())
          .toBe(original);

        expect(verifyEmailRecoveryCompletion)
          .toHaveBeenCalledTimes(1);

        expect(hasConfirmedEmailRecoveryReceipt)
          .toHaveBeenCalledTimes(1);

        return true;
      });

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('RECOVERED');

      expect(recovery.required()).toBe(false);
      expect(recovery.retrying()).toBe(false);
      expect(recovery.coordinatedRecoveryTarget()).toBeNull();

      expect(consumeConfirmedEmailRecoveryReceipt)
        .toHaveBeenCalledExactlyOnceWith(
          ID, '2', expect.any(Function),
        );

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('NOT_REQUIRED');

      expect(verifyEmailRecoveryCompletion)
        .toHaveBeenCalledTimes(1);

      expect(consumeConfirmedEmailRecoveryReceipt)
        .toHaveBeenCalledTimes(1);

      expect(recoverSession).not.toHaveBeenCalled();
    });
  });

  describe('Retained email recovery completion', () => {
    it.each(['FAILED', 'RECOVERED'] as const)(
      'completes retained %s without repeating mutation',
      async outcome => {
        expect(acquire()).toBe(true);

        emailCompletionOutcome.mockReturnValue(outcome);

        verifyEmailRecoveryCompletion.mockResolvedValueOnce({
          kind: 'COMPLETED',
          value: {
            kind: 'COMPLETION_CONFIRMED',
            operationId: ID,
            contextRevision:
              outcome === 'RECOVERED' ? '4' : '2',
            outcome,
          },
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('RECOVERED');

        expect(recovery.required()).toBe(false);
        expect(recovery.coordinatedRecoveryTarget()).toBeNull();

        expect(emailCompletionOutcome)
          .toHaveBeenCalledExactlyOnceWith(ID, '2');

        expect(finalizeEmailLoginFailure)
          .not.toHaveBeenCalled();

        expect(inspectOperation).not.toHaveBeenCalled();
        expect(recoverAndFinalizeOperation)
          .not.toHaveBeenCalled();

        expect(consumeConfirmedEmailRecoveryReceipt)
          .toHaveBeenCalledExactlyOnceWith(
            ID, '2', expect.any(Function),
          );

        expect(recoverSession).not.toHaveBeenCalled();
      },
    );

    it('keeps acknowledged receipts restricted', async () => {
      expect(acquire()).toBe(true);

      const original = recovery.coordinatedRecoveryTarget();

      emailCompletionOutcome.mockReturnValue('ACKNOWLEDGED');

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('UNCONFIRMED');

      expect(recovery.required()).toBe(true);
      expect(recovery.coordinatedRecoveryTarget()).toBe(original);

      expect(finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();

      expect(verifyEmailRecoveryCompletion)
        .not.toHaveBeenCalled();

      expect(consumeConfirmedEmailRecoveryReceipt)
        .not.toHaveBeenCalled();
    });

    it.each([
      ['FAILED', '4'],
      ['RECOVERED', '2'],
      ['RECOVERED', '3'],
      ['RECOVERED', '5'],
    ])(
      'rejects recovered receipt result %s at revision %s',
      async (outcome, contextRevision) => {
        expect(acquire()).toBe(true);

        const original = recovery.coordinatedRecoveryTarget();

        emailCompletionOutcome.mockReturnValue('RECOVERED');

        verifyEmailRecoveryCompletion.mockResolvedValueOnce({
          kind: 'COMPLETED',
          value: {
            kind: 'COMPLETION_CONFIRMED',
            operationId: ID,
            contextRevision,
            outcome,
          },
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(recovery.coordinatedRecoveryTarget()).toBe(original);

        expect(finalizeEmailLoginFailure)
          .not.toHaveBeenCalled();

        expect(consumeConfirmedEmailRecoveryReceipt)
          .not.toHaveBeenCalled();
      },
    );

    it('preserves retained recovery after interrupted verification',
      async () => {
        expect(acquire()).toBe(true);

        const original = recovery.coordinatedRecoveryTarget();

        emailCompletionOutcome.mockReturnValue('RECOVERED');

        verifyEmailRecoveryCompletion.mockResolvedValueOnce({
          kind: 'UNCONFIRMED',
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(recovery.coordinatedRecoveryTarget()).toBe(original);

        expect(finalizeEmailLoginFailure)
          .not.toHaveBeenCalled();

        expect(consumeConfirmedEmailRecoveryReceipt)
          .not.toHaveBeenCalled();

        verifyEmailRecoveryCompletion.mockResolvedValueOnce({
          kind: 'COMPLETED',
          value: {
            kind: 'COMPLETION_CONFIRMED',
            operationId: ID,
            contextRevision: '4',
            outcome: 'RECOVERED',
          },
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('RECOVERED');

        expect(recovery.required()).toBe(false);
        expect(finalizeEmailLoginFailure)
          .not.toHaveBeenCalled();
      },
    );
  });

  describe('Fresh authoritative recovery routing', () => {
    it.each(['PENDING', 'FAILED'])(
      'finalizes exact %s operation',
      async outcome => {
        expect(acquire()).toBe(true);

        inspectOperation.mockResolvedValueOnce(
          inspectionEvidence(outcome, '2'),
        );

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('RECOVERED');

        expect(inspectOperation)
          .toHaveBeenCalledExactlyOnceWith({
            operationId: ID,
            contextRevision: '2',
          });

        expect(finalizeEmailLoginFailure)
          .toHaveBeenCalledExactlyOnceWith(ID, '2');

        expect(recoverAndFinalizeOperation)
          .not.toHaveBeenCalled();

        expect(recovery.required()).toBe(false);
      },
    );

    it.each([
      ['SESSION_COMMITTED', '3'],
      ['RECOVERED', '4'],
    ])(
      'completes exact %s recovery',
      async (outcome, revision) => {
        expect(acquire()).toBe(true);

        inspectOperation.mockResolvedValueOnce(
          inspectionEvidence(outcome, revision),
        );

        recoverAndFinalizeOperation.mockResolvedValueOnce({
          kind: 'COMPLETED',
          value: {
            kind: 'RECOVERY_FINALIZED',
            operationId: ID,
            contextRevision: '4',
          },
        });

        verifyEmailRecoveryCompletion.mockResolvedValueOnce({
          kind: 'COMPLETED',
          value: {
            kind: 'COMPLETION_CONFIRMED',
            operationId: ID,
            contextRevision: '4',
            outcome: 'RECOVERED',
          },
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('RECOVERED');

        expect(recoverAndFinalizeOperation)
          .toHaveBeenCalledExactlyOnceWith(ID, '2');

        expect(finalizeEmailLoginFailure)
          .not.toHaveBeenCalled();

        expect(consumeConfirmedEmailRecoveryReceipt)
          .toHaveBeenCalledExactlyOnceWith(
            ID, '2', expect.any(Function),
          );

        expect(recovery.required()).toBe(false);
        expect(recoverSession).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['SESSION_COMMITTED', '2'],
      ['SESSION_COMMITTED', '4'],
      ['RECOVERED', '3'],
      ['FAILED', '3'],
      ['ACKNOWLEDGED', '3'],
      ['SUPERSEDED', '4'],
    ])(
      'preserves restriction for %s at revision %s',
      async (outcome, revision) => {
        expect(acquire()).toBe(true);

        const original = recovery.coordinatedRecoveryTarget();

        inspectOperation.mockResolvedValueOnce(
          inspectionEvidence(outcome, revision),
        );

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(recovery.coordinatedRecoveryTarget()).toBe(original);

        expect(finalizeEmailLoginFailure)
          .not.toHaveBeenCalled();

        expect(recoverAndFinalizeOperation)
          .not.toHaveBeenCalled();

        expect(consumeConfirmedEmailRecoveryReceipt)
          .not.toHaveBeenCalled();
      },
    );

    it.each([
      'BUSY',
      'UNAVAILABLE',
      'UNCONFIRMED',
    ])(
      'does not mutate after inspection returns %s',
      async kind => {
        expect(acquire()).toBe(true);

        inspectOperation.mockResolvedValueOnce({ kind });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe(kind === 'BUSY' ? 'BUSY' : 'UNCONFIRMED');

        expect(recovery.required()).toBe(true);

        expect(finalizeEmailLoginFailure)
          .not.toHaveBeenCalled();

        expect(recoverAndFinalizeOperation)
          .not.toHaveBeenCalled();

        expect(verifyEmailRecoveryCompletion)
          .not.toHaveBeenCalled();
      },
    );

    it('rejects another operation during inspection', async () => {
      expect(acquire()).toBe(true);

      inspectOperation.mockResolvedValueOnce(
        inspectionEvidence('SESSION_COMMITTED', '3', OTHER),
      );

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('UNCONFIRMED');

      expect(recovery.required()).toBe(true);
      expect(recoverAndFinalizeOperation)
        .not.toHaveBeenCalled();
      expect(finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();
    });

    it('keeps acknowledgement-required recovery restricted',
      async () => {
        expect(acquire()).toBe(true);

        const original = recovery.coordinatedRecoveryTarget();

        inspectOperation.mockResolvedValueOnce(
          inspectionEvidence('SESSION_COMMITTED', '3'),
        );

        recoverAndFinalizeOperation.mockResolvedValueOnce({
          kind: 'COMPLETED',
          value: {
            kind: 'RECOVERY_RESPONSE',
            operationId: ID,
            contextRevision: '3',
            outcome: 'ACKNOWLEDGEMENT_REQUIRED',
          },
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(recovery.coordinatedRecoveryTarget()).toBe(original);

        expect(finalizeEmailLoginFailure)
          .not.toHaveBeenCalled();

        expect(verifyEmailRecoveryCompletion)
          .not.toHaveBeenCalled();

        expect(consumeConfirmedEmailRecoveryReceipt)
          .not.toHaveBeenCalled();
      },
    );

    it.each([
      [OTHER, '4'],
      [ID, '3'],
      [ID, '5'],
    ])(
      'rejects recovered result %s at revision %s',
      async (operationId, contextRevision) => {
        expect(acquire()).toBe(true);

        inspectOperation.mockResolvedValueOnce(
          inspectionEvidence('SESSION_COMMITTED', '3'),
        );

        recoverAndFinalizeOperation.mockResolvedValueOnce({
          kind: 'COMPLETED',
          value: {
            kind: 'RECOVERY_FINALIZED',
            operationId,
            contextRevision,
          },
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);

        expect(verifyEmailRecoveryCompletion)
          .not.toHaveBeenCalled();

        expect(consumeConfirmedEmailRecoveryReceipt)
          .not.toHaveBeenCalled();
      },
    );
  });

  describe('Acknowledged recovery reconciliation', () => {
    it('reconciles acknowledged metadata without releasing ownership',
      async () => {
        expect(acquire()).toBe(true);

        const original = recovery.coordinatedRecoveryTarget();

        inspectOperation.mockResolvedValueOnce(
          inspectionEvidence('ACKNOWLEDGED', '3'),
        );

        reconcileSession.mockResolvedValueOnce({
          kind: 'COMPLETED',
          value: {
            kind: 'SESSION_METADATA_RECONCILED',
            operationId: ID,
            contextRevision: '3',
          },
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(reconcileSession)
          .toHaveBeenCalledExactlyOnceWith(ID, '2');

        expect(recovery.required()).toBe(true);
        expect(recovery.coordinatedRecoveryTarget()).toBe(original);
        expect(finalizeEmailLoginFailure).not.toHaveBeenCalled();
        expect(recoverAndFinalizeOperation).not.toHaveBeenCalled();
        expect(consumeConfirmedEmailRecoveryReceipt)
          .not.toHaveBeenCalled();
        expect(recoverSession).not.toHaveBeenCalled();
      },
    );

    it('acknowledges exact committed recovery without releasing ownership',
      async () => {
        expect(acquire()).toBe(true);

        const original = recovery.coordinatedRecoveryTarget();

        inspectOperation.mockResolvedValueOnce(
          inspectionEvidence('SESSION_COMMITTED', '3'),
        );

        recoverAndFinalizeOperation.mockResolvedValueOnce({
          kind: 'COMPLETED',
          value: {
            kind: 'RECOVERY_RESPONSE',
            operationId: ID,
            contextRevision: '3',
            outcome: 'ACKNOWLEDGEMENT_REQUIRED',
          },
        });

        acknowledgeAndReconcileSession.mockResolvedValueOnce({
          kind: 'COMPLETED',
          value: {
            kind: 'SESSION_METADATA_RECONCILED',
            operationId: ID,
            contextRevision: '3',
          },
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(acknowledgeAndReconcileSession)
          .toHaveBeenCalledExactlyOnceWith(ID, '2');

        expect(recovery.required()).toBe(true);
        expect(recovery.coordinatedRecoveryTarget()).toBe(original);
        expect(reconcileSession).not.toHaveBeenCalled();
        expect(consumeConfirmedEmailRecoveryReceipt)
          .not.toHaveBeenCalled();
      },
    );

    it.each([
      [OTHER, '3'],
      [ID, '2'],
      [ID, '4'],
    ])(
      'rejects mismatched acknowledgement evidence %s at %s',
      async (operationId, contextRevision) => {
        expect(acquire()).toBe(true);

        inspectOperation.mockResolvedValueOnce(
          inspectionEvidence('SESSION_COMMITTED', '3'),
        );

        recoverAndFinalizeOperation.mockResolvedValueOnce({
          kind: 'COMPLETED',
          value: {
            kind: 'RECOVERY_RESPONSE',
            operationId,
            contextRevision,
            outcome: 'ACKNOWLEDGEMENT_REQUIRED',
          },
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(acknowledgeAndReconcileSession)
          .not.toHaveBeenCalled();
        expect(consumeConfirmedEmailRecoveryReceipt)
          .not.toHaveBeenCalled();
      },
    );

    it.each([
      'BUSY',
      'UNAVAILABLE',
      'UNCONFIRMED',
    ])(
      'preserves ownership when reconciliation returns %s',
      async kind => {
        expect(acquire()).toBe(true);

        const original = recovery.coordinatedRecoveryTarget();

        inspectOperation.mockResolvedValueOnce(
          inspectionEvidence('ACKNOWLEDGED', '3'),
        );

        reconcileSession.mockResolvedValueOnce({ kind });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe(kind === 'BUSY' ? 'BUSY' : 'UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(recovery.coordinatedRecoveryTarget()).toBe(original);
        expect(consumeConfirmedEmailRecoveryReceipt)
          .not.toHaveBeenCalled();
      },
    );

    it('preserves ownership after reconciliation runtime invalidation',
      async () => {
        expect(acquire()).toBe(true);

        const original = recovery.coordinatedRecoveryTarget();

        inspectOperation.mockResolvedValueOnce(
          inspectionEvidence('ACKNOWLEDGED', '3'),
        );

        reconcileSession.mockImplementationOnce(async () => {
          runtimeRevision += 1n;

          return {
            kind: 'COMPLETED',
            value: {
              kind: 'SESSION_METADATA_RECONCILED',
              operationId: ID,
              contextRevision: '3',
            },
          };
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(recovery.coordinatedRecoveryTarget()).toBe(original);
        expect(consumeConfirmedEmailRecoveryReceipt)
          .not.toHaveBeenCalled();
      },
    );
  });

  function inspectionEvidence(
    outcome: string,
    revision: string,
    operationId = ID,
  ) {
    return {
      kind: 'COMPLETED',
      value: {
        kind: 'OPERATION_STATUS',
        operationId,
        outcome,
        contextRevision: revision,
      },
    };
  }

  it.each([
    ['PENDING', '2', 'FINALIZE_FAILURE'],
    ['FAILED', '2', 'FINALIZE_FAILURE'],
    ['SESSION_COMMITTED', '3', 'RECOVER_SESSION'],
    ['ACKNOWLEDGED', '3', 'RECONCILE_SESSION'],
    ['RECOVERED', '4', 'FINALIZE_RECOVERY'],
  ])('routes %s without releasing ownership',
    async (outcome, revision, action) => {
      expect(acquire()).toBe(true);

      const original = recovery.coordinatedRecoveryTarget();

      inspectOperation.mockResolvedValue(
        inspectionEvidence(outcome, revision),
      );

      expect(
        await recovery.inspectCoordinatedEmailRecovery(),
      ).toEqual({
        kind: 'ACTION_AVAILABLE',
        action,
        operationId: ID,
        contextRevision: '2',
      });

      expect(inspectOperation)
        .toHaveBeenCalledExactlyOnceWith({
          operationId: ID,
          contextRevision: '2',
        });

      expect(recovery.required()).toBe(true);
      expect(recovery.coordinatedRecoveryTarget())
        .toBe(original);

      expect(finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();

      expect(recoverAndFinalizeOperation)
        .not.toHaveBeenCalled();

      expect(reconcileSession)
        .not.toHaveBeenCalled();

      expect(acknowledgeAndReconcileSession)
        .not.toHaveBeenCalled();

      expect(recoverSession).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['FAILED', '3'],
    ['SESSION_COMMITTED', '2'],
    ['SESSION_COMMITTED', '4'],
    ['ACKNOWLEDGED', '2'],
    ['RECOVERED', '3'],
    ['SUPERSEDED', '5'],
    ['ACCOUNT_COMMITTED', '2'],
    ['REPLAY_REVOKED', '3'],
    ['UNKNOWN', '2'],
  ])('preserves restriction for %s at revision %s',
    async (outcome, revision) => {
      acquire();

      inspectOperation.mockResolvedValue(
        inspectionEvidence(outcome, revision),
      );

      expect(
        await recovery.inspectCoordinatedEmailRecovery(),
      ).toEqual({ kind: 'KEEP_RESTRICTED' });

      expect(recovery.required()).toBe(true);
      expect(finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();
    },
  );

  it('rejects inspection for another operation', async () => {
    acquire();

    inspectOperation.mockResolvedValue(
      inspectionEvidence('FAILED', '2', OTHER),
    );

    expect(
      await recovery.inspectCoordinatedEmailRecovery(),
    ).toEqual({ kind: 'KEEP_RESTRICTED' });

    expect(recovery.required()).toBe(true);
  });

  it('does not inspect without owned recovery', async () => {
    expect(
      await recovery.inspectCoordinatedEmailRecovery(),
    ).toEqual({ kind: 'KEEP_RESTRICTED' });

    expect(inspectOperation).not.toHaveBeenCalled();
  });

  it('does not inspect conflicting ownership', async () => {
    acquire();
    expect(acquire(OTHER)).toBe(false);

    expect(
      await recovery.inspectCoordinatedEmailRecovery(),
    ).toEqual({ kind: 'KEEP_RESTRICTED' });

    expect(inspectOperation).not.toHaveBeenCalled();
    expect(recovery.required()).toBe(true);
  });

  it('rejects inspection with unavailable runtime', async () => {
    acquire();
    runtimeAvailable = false;

    expect(
      await recovery.inspectCoordinatedEmailRecovery(),
    ).toEqual({ kind: 'KEEP_RESTRICTED' });

    expect(inspectOperation).not.toHaveBeenCalled();
  });

  it.each([
    'BUSY',
    'UNAVAILABLE',
    'UNCONFIRMED',
  ])('preserves restriction for lock result %s',
    async kind => {
      acquire();
      inspectOperation.mockResolvedValue({ kind });

      expect(
        await recovery.inspectCoordinatedEmailRecovery(),
      ).toEqual({ kind: 'KEEP_RESTRICTED' });

      expect(recovery.required()).toBe(true);
    },
  );

  it('rejects inspection after runtime invalidation', async () => {
    acquire();

    inspectOperation.mockImplementation(async () => {
      runtimeRevision += 1n;
      return inspectionEvidence('FAILED', '2');
    });

    expect(
      await recovery.inspectCoordinatedEmailRecovery(),
    ).toEqual({ kind: 'KEEP_RESTRICTED' });

    expect(recovery.required()).toBe(true);
  });

  it('rejects inspection after generation changes', async () => {
    acquire();

    inspectOperation.mockImplementation(async () => {
      generation += 1;
      return inspectionEvidence('FAILED', '2');
    });

    expect(
      await recovery.inspectCoordinatedEmailRecovery(),
    ).toEqual({ kind: 'KEEP_RESTRICTED' });

    expect(recovery.required()).toBe(true);
  });

  it('preserves a newer authenticated session', async () => {
    acquire();

    inspectOperation.mockImplementation(async () => {
      status = 'AUTHENTICATED';
      lifecycle = 8;
      generation = 8;

      return inspectionEvidence('FAILED', '2');
    });

    expect(
      await recovery.inspectCoordinatedEmailRecovery(),
    ).toEqual({ kind: 'KEEP_RESTRICTED' });

    expect(recovery.required()).toBe(true);
    expect(recoverSession).not.toHaveBeenCalled();
  });

  it('rejects simultaneous recovery inspection', async () => {
    acquire();

    const first = recovery.inspectCoordinatedEmailRecovery();

    expect(
      await recovery.inspectCoordinatedEmailRecovery(),
    ).toEqual({ kind: 'KEEP_RESTRICTED' });

    expect(await first).toMatchObject({
      kind: 'ACTION_AVAILABLE',
      action: 'FINALIZE_FAILURE',
    });

    expect(inspectOperation).toHaveBeenCalledTimes(1);
  });

  it('preserves ownership after inspection exceptions', async () => {
    acquire();

    inspectOperation.mockRejectedValueOnce(
      new Error('Fixture inspection failure'),
    );

    expect(
      await recovery.inspectCoordinatedEmailRecovery(),
    ).toEqual({ kind: 'KEEP_RESTRICTED' });

    expect(recovery.required()).toBe(true);

    expect(
      await recovery.inspectCoordinatedEmailRecovery(),
    ).toMatchObject({
      kind: 'ACTION_AVAILABLE',
      action: 'FINALIZE_FAILURE',
    });
  });

  it('starts without coordinated ownership', () => {
    expect(recovery.required()).toBe(false);
    expect(recovery.coordinatedRecoveryTarget()).toBeNull();
  });

  it('acquires exact coordinated ownership', () => {
    expect(acquire()).toBe(true);
    expect(recovery.required()).toBe(true);

    expect(recovery.coordinatedRecoveryTarget()).toEqual({
      kind: 'EMAIL_LOGIN',
      operationId: ID,
      contextRevision: '2',
      generation: 5,
    });
  });

  it('does not retain an access credential', () => {
    acquire();

    expect(recovery.hasRecoveryCredential()).toBe(false);
  });

  it('exposes immutable ownership metadata', () => {
    acquire();

    expect(
      Object.isFrozen(recovery.coordinatedRecoveryTarget()),
    ).toBe(true);

    expect(
      'set' in recovery.coordinatedRecoveryTarget,
    ).toBe(false);
  });

  it('accepts repeated exact ownership without replacement', () => {
    acquire();

    const original = recovery.coordinatedRecoveryTarget();

    expect(acquire()).toBe(true);
    expect(recovery.coordinatedRecoveryTarget()).toBe(original);
  });

  it('rejects another operation', () => {
    acquire();

    const original = recovery.coordinatedRecoveryTarget();

    expect(acquire(OTHER)).toBe(false);
    expect(recovery.coordinatedRecoveryTarget()).toBe(original);
  });

  it('rejects another context revision', () => {
    acquire();

    const original = recovery.coordinatedRecoveryTarget();

    expect(acquire(ID, '3')).toBe(false);
    expect(recovery.coordinatedRecoveryTarget()).toBe(original);
  });

  it('rejects a stale authentication generation', () => {
    expect(acquire(ID, '2', 4)).toBe(false);
    expect(recovery.required()).toBe(false);
  });

  it('rejects a future authentication generation', () => {
    expect(acquire(ID, '2', 6)).toBe(false);
    expect(recovery.required()).toBe(false);
  });

  it('does not replace ownership after generation changes', () => {
    acquire();

    const original = recovery.coordinatedRecoveryTarget();

    generation = 6;

    expect(acquire(ID, '2', 6)).toBe(false);
    expect(recovery.coordinatedRecoveryTarget()).toBe(original);
    expect(recovery.required()).toBe(true);
  });

  it.each([
    'UNINITIALIZED',
    'RESTORING',
    'AUTHENTICATED',
  ])('rejects acquisition in state %s', value => {
    status = value;

    expect(acquire()).toBe(false);
    expect(recovery.required()).toBe(false);
  });

  it('rejects a non-null session lifecycle', () => {
    lifecycle = 7;

    expect(acquire()).toBe(false);
    expect(recovery.required()).toBe(false);
  });

  it('preserves ownership when a newer session exists', () => {
    acquire();

    const original = recovery.coordinatedRecoveryTarget();

    status = 'AUTHENTICATED';
    generation = 6;
    lifecycle = 6;

    expect(acquire(ID, '2', 6)).toBe(false);
    expect(recovery.coordinatedRecoveryTarget()).toBe(original);
    expect(recovery.required()).toBe(true);
  });

  it.each([
    '',
    'invalid',
    '18000000-0000-1000-8000-000000000001',
  ])('rejects invalid operation identity %s', value => {
    expect(acquire(value)).toBe(false);
    expect(recovery.required()).toBe(false);
  });

  it.each([
    '',
    '0',
    '-1',
    '02',
    '2.5',
    '9223372036854775808',
  ])('rejects invalid context revision %s', value => {
    expect(acquire(ID, value)).toBe(false);
    expect(recovery.required()).toBe(false);
  });

  it.each([
    NaN,
    Infinity,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
  ])('rejects invalid generation %s', value => {
    generation = value;

    expect(acquire(ID, '2', value)).toBe(false);
    expect(recovery.required()).toBe(false);
  });

  it('preserves an existing legacy restriction', () => {
    recovery.requireRecovery();

    expect(acquire()).toBe(false);
    expect(recovery.required()).toBe(true);
    expect(recovery.coordinatedRecoveryTarget()).toBeNull();
  });

  it('preserves an existing legacy recovery credential', () => {
    recovery.requireRecovery('fixture.header.signature');

    expect(acquire()).toBe(false);
    expect(recovery.hasRecoveryCredential()).toBe(true);
    expect(recovery.coordinatedRecoveryTarget()).toBeNull();
  });

  it('does not replace coordinated ownership with legacy recovery', () => {
    acquire();

    const original = recovery.coordinatedRecoveryTarget();

    recovery.requireRecovery('fixture.header.signature');

    expect(recovery.coordinatedRecoveryTarget()).toBe(original);
    expect(recovery.hasRecoveryCredential()).toBe(false);
    expect(recovery.required()).toBe(true);
  });

  it('never invokes legacy recovery for coordinated ownership', async () => {
    acquire();

    expect(await recovery.retryRecovery()).toBe('NO_CREDENTIAL');

    expect(recoverSession).not.toHaveBeenCalled();
    expect(runExclusiveSessionOperation).not.toHaveBeenCalled();
    expect(recovery.required()).toBe(true);
  });

  it('preserves ownership across repeated legacy retry requests', async () => {
    acquire();

    const original = recovery.coordinatedRecoveryTarget();

    await recovery.retryRecovery();
    await recovery.retryRecovery();

    expect(recovery.coordinatedRecoveryTarget()).toBe(original);
    expect(recovery.required()).toBe(true);
    expect(recoverSession).not.toHaveBeenCalled();
  });

  it('shares coordinated ownership application-wide', () => {
    acquire();

    const another = TestBed.inject(AuthRecoveryService);

    expect(another).toBe(recovery);
    expect(another.required()).toBe(true);
    expect(another.coordinatedRecoveryTarget())
      .toBe(recovery.coordinatedRecoveryTarget());
  });

  it('does not perform server requests during acquisition', () => {
    acquire();

    expect(recoverSession).not.toHaveBeenCalled();
    expect(runExclusiveSessionOperation).not.toHaveBeenCalled();
  });


  describe('Authoritative recovery release', () => {
    it('releases only the exact confirmed ownership', async () => {
      expect(acquire()).toBe(true);

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('RECOVERED');

      expect(finalizeEmailLoginFailure)
        .toHaveBeenCalledExactlyOnceWith(ID, '2');

      expect(recovery.required()).toBe(false);
      expect(recovery.coordinatedRecoveryTarget()).toBeNull();
      expect(recovery.hasRecoveryCredential()).toBe(false);
      expect(recovery.retrying()).toBe(false);
      expect(recoverSession).not.toHaveBeenCalled();
      expect(runExclusiveSessionOperation)
        .not.toHaveBeenCalled();
    });

    it('does not recover without ownership', async () => {
      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('NOT_REQUIRED');

      expect(finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();
    });

    it.each([
      undefined,
      'fixture.header.signature',
    ])('preserves legacy recovery: %s', async credential => {
      recovery.requireRecovery(credential);

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('NO_CREDENTIAL');

      expect(recovery.required()).toBe(true);
      expect(recovery.hasRecoveryCredential())
        .toBe(credential !== undefined);

      expect(finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();

      expect(recoverSession).not.toHaveBeenCalled();
    });

    it.each([
      ['BUSY', 'BUSY'],
      ['UNAVAILABLE', 'UNCONFIRMED'],
      ['UNCONFIRMED', 'UNCONFIRMED'],
    ])('preserves ownership on %s', async (kind, expected) => {
      acquire();

      const original = recovery.coordinatedRecoveryTarget();

      finalizeEmailLoginFailure.mockResolvedValue({ kind });

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe(expected);

      expect(recovery.required()).toBe(true);
      expect(recovery.coordinatedRecoveryTarget()).toBe(original);
      expect(recovery.retrying()).toBe(false);
    });

    it.each([
      { kind: 'RECOVERY_REQUIRED' },
      {
        kind: 'FAILURE_FINALIZED',
        operationId: OTHER,
        contextRevision: '2',
      },
      {
        kind: 'FAILURE_FINALIZED',
        operationId: ID,
        contextRevision: '1',
      },
      {
        kind: 'FAILURE_FINALIZED',
        operationId: ID,
        contextRevision: '3',
      },
      {
        kind: 'FAILURE_FINALIZED',
        operationId: ID,
        contextRevision: '02',
      },
      {
        kind: 'FAILURE_FINALIZED',
        operationId: ID,
      },
      {
        kind: 'FAILURE_FINALIZED',
        contextRevision: '2',
      },
      null,
      undefined,
    ])('rejects uncertain or mismatched evidence: %j', async value => {
      acquire();

      const original = recovery.coordinatedRecoveryTarget();

      finalizeEmailLoginFailure.mockResolvedValue({
        kind: 'COMPLETED',
        value,
      });

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('UNCONFIRMED');

      expect(recovery.required()).toBe(true);
      expect(recovery.coordinatedRecoveryTarget()).toBe(original);
      expect(recovery.retrying()).toBe(false);
      expect(recoverSession).not.toHaveBeenCalled();
    });

    it('preserves ownership after rejected requests', async () => {
      acquire();

      const original = recovery.coordinatedRecoveryTarget();

      finalizeEmailLoginFailure.mockRejectedValueOnce(
        new Error('Network unavailable'),
      );

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('UNCONFIRMED');

      expect(recovery.required()).toBe(true);
      expect(recovery.coordinatedRecoveryTarget()).toBe(original);
      expect(recovery.retrying()).toBe(false);
    });

    it('allows explicit retry after uncertainty', async () => {
      acquire();

      finalizeEmailLoginFailure.mockResolvedValueOnce({
        kind: 'UNCONFIRMED',
      });

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('UNCONFIRMED');

      expect(recovery.required()).toBe(true);

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('RECOVERED');

      expect(finalizeEmailLoginFailure).toHaveBeenCalledTimes(2);
      expect(recovery.required()).toBe(false);
    });

    it.each([
      'UNINITIALIZED',
      'RESTORING',
      'AUTHENTICATED',
    ])('rejects changed state before execution: %s', async value => {
      acquire();
      status = value;

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('STATE_CHANGED');

      expect(finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();

      expect(recovery.required()).toBe(true);
    });

    it('rejects changed generation before execution', async () => {
      acquire();
      generation = 6;

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('STATE_CHANGED');

      expect(finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();

      expect(recovery.required()).toBe(true);
    });

    it('rejects changed lifecycle before execution', async () => {
      acquire();
      lifecycle = 7;

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('STATE_CHANGED');

      expect(finalizeEmailLoginFailure)
        .not.toHaveBeenCalled();

      expect(recovery.required()).toBe(true);
    });

    it.each([
      'generation',
      'status',
      'lifecycle',
      'new-session',
    ])('preserves ownership after in-flight %s change', async change => {
      acquire();

      const original = recovery.coordinatedRecoveryTarget();

      finalizeEmailLoginFailure.mockImplementationOnce(async () => {
        if (change === 'generation') generation = 6;
        if (change === 'status') status = 'RESTORING';
        if (change === 'lifecycle') lifecycle = 7;

        if (change === 'new-session') {
          status = 'AUTHENTICATED';
          generation = 6;
          lifecycle = 7;
        }

        return {
          kind: 'COMPLETED',
          value: {
            kind: 'FAILURE_FINALIZED',
            operationId: ID,
            contextRevision: '2',
          },
        };
      });

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('STATE_CHANGED');

      expect(recovery.required()).toBe(true);
      expect(recovery.coordinatedRecoveryTarget()).toBe(original);
      expect(recovery.retrying()).toBe(false);
      expect(recoverSession).not.toHaveBeenCalled();
    });

    it('blocks concurrent coordinated and legacy recovery', async () => {
      acquire();

      let finish!: (value: unknown) => void;

      finalizeEmailLoginFailure.mockImplementationOnce(
        () => new Promise<unknown>(resolve => {
          finish = resolve;
        }),
      );

      const pending = recovery.retryCoordinatedEmailRecovery();

      expect(recovery.retrying()).toBe(true);

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('BUSY');

      expect(
        await recovery.retryRecovery(),
      ).toBe('BUSY');

      expect(finalizeEmailLoginFailure).toHaveBeenCalledTimes(1);

      finish({
        kind: 'COMPLETED',
        value: {
          kind: 'FAILURE_FINALIZED',
          operationId: ID,
          contextRevision: '2',
        },
      });

      expect(await pending).toBe('RECOVERED');
      expect(recovery.retrying()).toBe(false);
      expect(recovery.required()).toBe(false);
      expect(recoverSession).not.toHaveBeenCalled();
    });

    it('does not repeat finalization after confirmed release', async () => {
      acquire();

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('RECOVERED');

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('NOT_REQUIRED');

      expect(finalizeEmailLoginFailure).toHaveBeenCalledTimes(1);
    });
  });

  describe('Runtime-bound recovery release', () => {
    const confirmed = () => ({
      kind: 'COMPLETED',
      value: {
        kind: 'FAILURE_FINALIZED',
        operationId: ID,
        contextRevision: '2',
      },
    });

    it('keeps public restriction active during receipt cleanup',
      async () => {
        acquire();

        acknowledgeReceipt.mockClear();
        acknowledgeReceipt.mockImplementationOnce(() => {
          expect(recovery.required()).toBe(true);
          expect(recovery.coordinatedRecoveryTarget()).not.toBeNull();
          return true;
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('RECOVERED');

        expect(acknowledgeReceipt)
          .toHaveBeenCalledExactlyOnceWith(ID, '2');
      },
    );

    it('preserves receipt when runtime changes during recovery',
      async () => {
        acquire();
        acknowledgeReceipt.mockClear();

        finalizeEmailLoginFailure.mockImplementationOnce(async () => {
          runtimeRevision += 1n;
          return confirmed();
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(acknowledgeReceipt).not.toHaveBeenCalled();

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('RECOVERED');

        expect(acknowledgeReceipt)
          .toHaveBeenCalledExactlyOnceWith(ID, '2');
      },
    );

    it('preserves receipt after an ownership conflict',
      async () => {
        acquire();
        acknowledgeReceipt.mockClear();

        finalizeEmailLoginFailure.mockImplementationOnce(async () => {
          recovery.requireRecovery();
          return confirmed();
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('STATE_CHANGED');

        expect(recovery.required()).toBe(true);
        expect(acknowledgeReceipt).not.toHaveBeenCalled();
      },
    );

    it('preserves restriction when receipt cleanup throws',
      async () => {
        acquire();

        const original = recovery.coordinatedRecoveryTarget();

        expect(original).not.toBeNull();

        acknowledgeReceipt.mockClear();

        acknowledgeReceipt.mockImplementationOnce(() => {
          throw new Error('Cleanup interrupted');
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(recovery.recoveryOwnershipConflict()).toBe(false);
        expect(recovery.coordinatedRecoveryTarget()).toBe(original);
        expect(recoverSession).not.toHaveBeenCalled();
      },
    );

    it('preserves ownership after completion verification rejects',
      async () => {
        acquire();

        const original = recovery.coordinatedRecoveryTarget();

        expect(original).not.toBeNull();

      verifyEmailRecoveryCompletion.mockImplementationOnce(
          async (
            _operationId: string,
            _contextRevision: string,
            current: () => boolean,
          ) => {
            expect(current()).toBe(true);
            expect(recovery.required()).toBe(true);
            expect(recovery.coordinatedRecoveryTarget())
              .toBe(original);

            expect(recovery.required()).toBe(true);

            throw new Error('Completion interrupted');
          },
        );

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(recovery.recoveryOwnershipConflict()).toBe(false);
        expect(consumeConfirmedEmailRecoveryReceipt)
          .not.toHaveBeenCalled();
        expect(recovery.coordinatedRecoveryTarget()).toBe(original);
        expect(recoverSession).not.toHaveBeenCalled();
      },
    );

    it('preserves ownership after uncertain completion verification',
      async () => {
        acquire();

        const original = recovery.coordinatedRecoveryTarget();

        expect(original).not.toBeNull();

      verifyEmailRecoveryCompletion.mockImplementationOnce(
          async (
            _operationId: string,
            _contextRevision: string,
            current: () => boolean,
          ) => {
            expect(current()).toBe(true);
            expect(recovery.required()).toBe(true);
            expect(recovery.coordinatedRecoveryTarget())
              .toBe(original);

            expect(recovery.required()).toBe(true);

            return { kind: 'UNCONFIRMED' };
          },
        );

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(recovery.recoveryOwnershipConflict()).toBe(false);
        expect(consumeConfirmedEmailRecoveryReceipt)
          .not.toHaveBeenCalled();
        expect(recovery.coordinatedRecoveryTarget()).toBe(original);
        expect(recoverSession).not.toHaveBeenCalled();
      },
    );

    it('confirms receipt before releasing ownership',
      async () => {
        acquire();

        const original = recovery.coordinatedRecoveryTarget();

        confirmReceipt.mockImplementationOnce(() => {
          expect(recovery.required()).toBe(true);
          expect(recovery.coordinatedRecoveryTarget())
            .toBe(original);
          expect(acknowledgeReceipt).not.toHaveBeenCalled();
          return true;
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('RECOVERED');

        expect(confirmReceipt)
          .toHaveBeenCalledExactlyOnceWith(ID, '2');

        expect(hasConfirmedEmailRecoveryReceipt)
          .toHaveBeenCalledExactlyOnceWith(
            ID, '2', expect.any(Function),
          );

        expect(consumeConfirmedEmailRecoveryReceipt)
          .toHaveBeenCalledExactlyOnceWith(
            ID, '2', expect.any(Function),
          );

        expect(acknowledgeReceipt)
          .toHaveBeenCalledExactlyOnceWith(ID, '2');
      },
    );

    it.each([false, undefined, null])(
      'preserves ownership for uncertain confirmation: %s',
      async value => {
        acquire();

        const original = recovery.coordinatedRecoveryTarget();

        confirmReceipt.mockReturnValueOnce(value);

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(recovery.coordinatedRecoveryTarget())
          .toBe(original);

        expect(acknowledgeReceipt).not.toHaveBeenCalled();

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('RECOVERED');
      },
    );

    it('preserves receipt after confirmation exceptions',
      async () => {
        acquire();

        confirmReceipt.mockImplementationOnce(() => {
          throw new Error('Confirmation unavailable');
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(acknowledgeReceipt).not.toHaveBeenCalled();
      },
    );

    it('preserves receipt after confirmation invalidation',
      async () => {
        acquire();

        confirmReceipt.mockImplementationOnce(() => {
          runtimeRevision += 1n;
          return true;
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(acknowledgeReceipt).not.toHaveBeenCalled();

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('RECOVERED');
      },
    );

    it('preserves receipt after confirmation ownership change',
      async () => {
        acquire();

        const original = recovery.coordinatedRecoveryTarget();

        confirmReceipt.mockImplementationOnce(() => {
          generation += 1;
          return true;
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('STATE_CHANGED');

        expect(recovery.required()).toBe(true);
        expect(recovery.coordinatedRecoveryTarget())
          .toBe(original);

        expect(acknowledgeReceipt).not.toHaveBeenCalled();
      },
    );

    it('captures and verifies the exact runtime revision', async () => {
      acquire();
      runtimeRevision = 12n;

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('RECOVERED');

      expect(invalidationRevision).toHaveBeenCalledTimes(1);
      expect(isCurrent).toHaveBeenCalledWith(12n);
      expect(recovery.required()).toBe(false);
    });

    it('rejects an unavailable runtime before finalization', async () => {
      acquire();
      runtimeAvailable = false;

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('UNCONFIRMED');

      expect(finalizeEmailLoginFailure).not.toHaveBeenCalled();
      expect(recovery.required()).toBe(true);
      expect(recovery.retrying()).toBe(false);
    });

    it('rejects invalidation during revision capture', async () => {
      acquire();

      invalidationRevision.mockImplementationOnce(() => {
        const captured = runtimeRevision;
        runtimeRevision += 1n;
        return captured;
      });

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('UNCONFIRMED');

      expect(finalizeEmailLoginFailure).not.toHaveBeenCalled();
      expect(recovery.required()).toBe(true);
    });

    it.each([
      'invalidation',
      'closure',
      'both',
    ])('preserves ownership after runtime %s', async change => {
      acquire();
      const original = recovery.coordinatedRecoveryTarget();

      finalizeEmailLoginFailure.mockImplementationOnce(async () => {
        if (change !== 'closure') runtimeRevision += 1n;
        if (change !== 'invalidation') runtimeAvailable = false;
        return confirmed();
      });

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('UNCONFIRMED');

      expect(recovery.required()).toBe(true);
      expect(recovery.coordinatedRecoveryTarget()).toBe(original);
      expect(recovery.retrying()).toBe(false);
      expect(recoverSession).not.toHaveBeenCalled();
    });

    it.each([
      'availability',
      'revision',
      'current',
    ])('fails closed on runtime %s exceptions', async method => {
      acquire();

      const mock =
        method === 'availability' ? isAvailable :
        method === 'revision' ? invalidationRevision :
        isCurrent;

      mock.mockImplementationOnce(() => {
        throw new Error('Runtime unavailable');
      });

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('UNCONFIRMED');

      expect(finalizeEmailLoginFailure).not.toHaveBeenCalled();
      expect(recovery.required()).toBe(true);
      expect(recovery.retrying()).toBe(false);
    });

    it('rejects invalidation at the final release boundary',
      async () => {
        expect(acquire()).toBe(true);

        const original = recovery.coordinatedRecoveryTarget();

        hasConfirmedEmailRecoveryReceipt
          .mockImplementationOnce(() => {
            expect(recovery.required()).toBe(true);
            expect(recovery.coordinatedRecoveryTarget())
              .toBe(original);

            expect(finalizeEmailLoginFailure)
              .toHaveBeenCalledTimes(1);

            expect(verifyEmailRecoveryCompletion)
              .toHaveBeenCalledTimes(1);

            runtimeRevision += 1n;

            return true;
          });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(inspectOperation)
          .toHaveBeenCalledExactlyOnceWith({
            operationId: ID,
            contextRevision: '2',
          });

        expect(finalizeEmailLoginFailure)
          .toHaveBeenCalledTimes(1);

        expect(hasConfirmedEmailRecoveryReceipt)
          .toHaveBeenCalledTimes(1);

        expect(recovery.required()).toBe(true);
        expect(recovery.retrying()).toBe(false);

        expect(recovery.coordinatedRecoveryTarget())
          .toBe(original);

        expect(recovery.recoveryOwnershipConflict())
          .toBe(false);

        expect(consumeConfirmedEmailRecoveryReceipt)
          .not.toHaveBeenCalled();

        expect(acknowledgeReceipt)
          .not.toHaveBeenCalled();

        expect(recoverSession)
          .not.toHaveBeenCalled();
      },
    );

    it('does not use runtime recovery for legacy ownership', async () => {
      recovery.requireRecovery('fixture.header.signature');

      expect(
        await recovery.retryCoordinatedEmailRecovery(),
      ).toBe('NO_CREDENTIAL');

      expect(isAvailable).not.toHaveBeenCalled();
      expect(invalidationRevision).not.toHaveBeenCalled();
      expect(finalizeEmailLoginFailure).not.toHaveBeenCalled();
      expect(recovery.required()).toBe(true);
    });
  });

  describe('Independent recovery ownership conflicts', () => {
    it('starts without an ownership conflict', () => {
      expect(recovery.recoveryOwnershipConflict()).toBe(false);
    });

    it('exposes only read-only conflict state', () => {
      expect('set' in recovery.recoveryOwnershipConflict)
        .toBe(false);
    });

    it('does not mark repeated exact ownership as conflicting', () => {
      expect(acquire()).toBe(true);
      expect(acquire()).toBe(true);
      expect(recovery.recoveryOwnershipConflict()).toBe(false);
    });

    it.each([
      [OTHER, '2'],
      [ID, '3'],
    ])('blocks recovery for conflicting target %s %s',
      async (id, revision) => {
        acquire();

        const original = recovery.coordinatedRecoveryTarget();

        expect(acquire(id, revision)).toBe(false);
        expect(recovery.recoveryOwnershipConflict()).toBe(true);

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(recovery.coordinatedRecoveryTarget()).toBe(original);
        expect(finalizeEmailLoginFailure).not.toHaveBeenCalled();
      },
    );

    it.each([
      undefined,
      'fixture.header.signature',
    ])('preserves conflicting legacy requirement %s',
      async credential => {
        acquire();

        const original = recovery.coordinatedRecoveryTarget();

        recovery.requireRecovery(credential);

        expect(recovery.recoveryOwnershipConflict()).toBe(true);

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(recovery.coordinatedRecoveryTarget()).toBe(original);
        expect(finalizeEmailLoginFailure).not.toHaveBeenCalled();
        expect(recoverSession).not.toHaveBeenCalled();
      },
    );

    it('blocks legacy release after conflicting coordinated acquisition',
      async () => {
        recovery.requireRecovery('fixture.header.signature');

        expect(acquire()).toBe(false);
        expect(recovery.recoveryOwnershipConflict()).toBe(true);

        expect(await recovery.retryRecovery()).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(recovery.hasRecoveryCredential()).toBe(true);
        expect(runExclusiveSessionOperation).not.toHaveBeenCalled();
        expect(recoverSession).not.toHaveBeenCalled();
      },
    );

    it.each([
      'legacy',
      'operation',
      'revision',
    ])('preserves ownership after in-flight %s conflict',
      async conflict => {
        acquire();

        const original = recovery.coordinatedRecoveryTarget();

        finalizeEmailLoginFailure.mockImplementationOnce(async () => {
          if (conflict === 'legacy') {
            recovery.requireRecovery();
          }

          if (conflict === 'operation') {
            acquire(OTHER);
          }

          if (conflict === 'revision') {
            acquire(ID, '3');
          }

          return {
            kind: 'COMPLETED',
            value: {
              kind: 'FAILURE_FINALIZED',
              operationId: ID,
              contextRevision: '2',
            },
          };
        });

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('STATE_CHANGED');

        expect(recovery.required()).toBe(true);
        expect(recovery.recoveryOwnershipConflict()).toBe(true);
        expect(recovery.coordinatedRecoveryTarget()).toBe(original);
        expect(recovery.retrying()).toBe(false);
      },
    );

    it('cannot clear a conflict through repeated exact acquisition',
      async () => {
        acquire();
        acquire(OTHER);

        expect(acquire()).toBe(true);
        expect(recovery.recoveryOwnershipConflict()).toBe(true);

        expect(
          await recovery.retryCoordinatedEmailRecovery(),
        ).toBe('UNCONFIRMED');

        expect(recovery.required()).toBe(true);
        expect(finalizeEmailLoginFailure).not.toHaveBeenCalled();
      },
    );

    it('does not introduce conflicts for repeated legacy activation',
      () => {
        recovery.requireRecovery('fixture.header.signature');
        recovery.requireRecovery('another.header.signature');

        expect(recovery.recoveryOwnershipConflict()).toBe(false);
        expect(recovery.required()).toBe(true);
        expect(recovery.hasRecoveryCredential()).toBe(true);
      },
    );
  });
});
