import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthRecoveryService } from './auth-recovery.service';
import { AuthWorkflowService } from './auth-workflow.service';
import { AuthSessionService } from './auth-session.service';
import { AuthApiService } from './auth-api.service';
import { ProductionAuthContextService } from './production-auth-context.service';
import { AuthStateService } from '../state/auth-state.service';

import {
  PRODUCTION_COORDINATED_AUTH,
} from '../config/production-coordinated-auth.config';

import {
  BrowserAuthCoordinationService,
} from '../coordination/browser-auth-coordination.service';

import {
  BrowserRevocationRestriction,
} from '../coordination/browser-revocation-restriction.service';

import {
  isDefinitiveEmailLoginRejection,
} from '../coordination/browser-session-execution';

const operationId = '12345678-1234-4234-8234-123456789abc';
const contextRevision = '2';

function setup(
  outcome = 'PENDING',
  credentialRejected = true,
) {
  let generation = 0;
  let status = 'ANONYMOUS';
  let lifecycle: number | null = null;

  const state = {
    status: () => status,
    getGeneration: () => generation,
    getSessionLifecycleId: () => lifecycle,
    isCurrentGeneration: (value: number) =>
      generation === value,
    beginAuthentication: () => ++generation,
  };

  const coordination = {
    executeLogin: vi.fn(async (
      _eligibility: unknown,
      _identifier: string,
      _password: string,
      observe: (identity: {
        operationId: string;
        contextRevision: string;
      }) => void,
    ) => {
      observe({ operationId, contextRevision });

      return {
        kind: 'COMPLETED',
        value: {
          kind: 'EMAIL_LOGIN_RECOVERY_REQUIRED',
          operationId,
          contextRevision,
          ...(credentialRejected
            ? { credentialRejected: true }
            : {}),
        },
      };
    }),

    isAvailable: vi.fn(() => true),
    invalidationRevision: vi.fn(() => 1),
    isCurrent: vi.fn(() => true),

    emailCompletionOutcome: vi.fn(
      (): string | null => null,
    ),

    inspectOperation: vi.fn(async () => ({
      kind: 'COMPLETED',
      value: {
        kind: 'OPERATION_STATUS',
        operationId,
        originalRevision: contextRevision,
        contextRevision:
          outcome === 'ACKNOWLEDGED' ||
          outcome === 'SESSION_COMMITTED'
            ? '3'
            : outcome === 'RECOVERED'
              ? '4'
              : contextRevision,
        outcome,
      },
    })),

    finalizeEmailLoginFailureWithReceipt: vi.fn(
      async () => ({
        kind: 'COMPLETED',
        value: {
          kind: 'FAILURE_FINALIZED',
          operationId,
          contextRevision,
        },
      }),
    ),

    verifyEmailRecoveryCompletion: vi.fn(async () => ({
      kind: 'COMPLETED',
      value: {
        kind: 'COMPLETION_CONFIRMED',
        operationId,
        contextRevision,
        outcome: 'FAILED',
      },
    })),

    hasConfirmedEmailRecoveryReceipt: vi.fn(() => true),
    consumeConfirmedEmailRecoveryReceipt: vi.fn(() => true),

    reconcileSession: vi.fn(),
    recoverAndFinalizeOperation: vi.fn(),
    executeAcknowledgedLoginRestoration: vi.fn(),
    acknowledgeAndReconcileSession: vi.fn(),
  };

  const legacyApi = {
    login: vi.fn(),
    logout: vi.fn(),
  };

  TestBed.configureTestingModule({
    providers: [
      {
        provide: PRODUCTION_COORDINATED_AUTH,
        useValue: true,
      },
      {
        provide: AuthStateService,
        useValue: state,
      },
      {
        provide: BrowserAuthCoordinationService,
        useValue: coordination,
      },
      {
        provide: BrowserRevocationRestriction,
        useValue: {
          required: () => false,
        },
      },
      {
        provide: AuthSessionService,
        useValue: {
          runExclusiveSessionOperation:
            async (callback: () => Promise<unknown>) => ({
              kind: 'COMPLETED',
              value: await callback(),
            }),
        },
      },
      {
        provide: AuthApiService,
        useValue: legacyApi,
      },
      {
        provide: ProductionAuthContextService,
        useValue: {
          prepare: async () => true,
        },
      },
    ],
  });

  const recovery = TestBed.inject(AuthRecoveryService);
  const workflow = TestBed.inject(AuthWorkflowService);

  return {
    coordination,
    recovery,
    workflow,
    legacyApi,
    state,
    establishNewerSession: () => {
      generation++;
      status = 'AUTHENTICATED';
      lifecycle = generation;
    },
    login: () => workflow.login({
      identifier: 'synthetic@example.test',
      password: 'SyntheticTestPassword',
    }),
  };
}

afterEach(() => {
  TestBed.resetTestingModule();
});

describe('Automatic definitive email-login failure recovery', () => {
  it('recognizes the exact sanitized credential rejection', () => {
    expect(isDefinitiveEmailLoginRejection(
      new HttpErrorResponse({
        status: 401,
        error: {
          message: 'Invalid authentication credentials.',
        },
      }),
    )).toBe(true);
  });

  it.each([0, 400, 403, 409, 429, 500, 503])(
    'does not classify HTTP %s as definitive rejection',
    (status) => {
      expect(isDefinitiveEmailLoginRejection(
        new HttpErrorResponse({
          status,
          error: {
            message: 'Invalid authentication credentials.',
          },
        }),
      )).toBe(false);
    },
  );

  it('rejects arbitrary or mismatched error objects', () => {
    expect(isDefinitiveEmailLoginRejection({
      status: 401,
    })).toBe(false);

    expect(isDefinitiveEmailLoginRejection(
      new HttpErrorResponse({
        status: 401,
        error: { message: 'Other authentication error' },
      }),
    )).toBe(false);
  });

  it.each(['PENDING', 'FAILED'])(
    'finalizes exact %s failure without manual recovery',
    async (outcome) => {
      const f = setup(outcome);

      expect(await f.login()).toEqual({
        kind: 'INVALID_CREDENTIALS',
      });

      expect(f.recovery.required()).toBe(false);

      expect(
        f.coordination.finalizeEmailLoginFailureWithReceipt,
      ).toHaveBeenCalledExactlyOnceWith(
        operationId,
        contextRevision,
      );

      expect(
        f.coordination.consumeConfirmedEmailRecoveryReceipt,
      ).toHaveBeenCalledTimes(1);

      expect(f.coordination.executeLogin)
        .toHaveBeenCalledTimes(1);

      expect(f.legacyApi.login).not.toHaveBeenCalled();
      expect(f.legacyApi.logout).not.toHaveBeenCalled();
    },
  );

  it('permits another explicit login after confirmed failure',
    async () => {
      const f = setup();

      expect((await f.login()).kind)
        .toBe('INVALID_CREDENTIALS');

      expect((await f.login()).kind)
        .toBe('INVALID_CREDENTIALS');

      expect(f.coordination.executeLogin)
        .toHaveBeenCalledTimes(2);
    },
  );

  it('keeps ambiguous failures restricted', async () => {
    const f = setup('PENDING', false);

    expect((await f.login()).kind)
      .toBe('SESSION_CLEANUP_UNCONFIRMED');

    expect(f.recovery.required()).toBe(true);

    expect(f.coordination.inspectOperation)
      .not.toHaveBeenCalled();
  });

  it.each([
    'SESSION_COMMITTED',
    'ACKNOWLEDGED',
    'RECOVERED',
    'UNAVAILABLE',
    'SUPERSEDED',
  ])(
    'never performs automatic session recovery for %s',
    async (outcome) => {
      const f = setup(outcome);

      expect((await f.login()).kind)
        .toBe('SESSION_CLEANUP_UNCONFIRMED');

      expect(f.recovery.required()).toBe(true);

      expect(
        f.coordination.finalizeEmailLoginFailureWithReceipt,
      ).not.toHaveBeenCalled();

      expect(f.coordination.reconcileSession)
        .not.toHaveBeenCalled();

      expect(f.coordination.recoverAndFinalizeOperation)
        .not.toHaveBeenCalled();

      expect(
        f.coordination.executeAcknowledgedLoginRestoration,
      ).not.toHaveBeenCalled();
    },
  );

  it.each(['ACKNOWLEDGED', 'RECOVERED'])(
    'preserves a retained %s completion receipt',
    async (outcome) => {
      const f = setup();

      f.coordination.emailCompletionOutcome
        .mockReturnValue(outcome);

      expect((await f.login()).kind)
        .toBe('SESSION_CLEANUP_UNCONFIRMED');

      expect(f.recovery.required()).toBe(true);
      expect(f.coordination.inspectOperation)
        .not.toHaveBeenCalled();

      expect(f.coordination.reconcileSession)
        .not.toHaveBeenCalled();

      expect(f.coordination.recoverAndFinalizeOperation)
        .not.toHaveBeenCalled();
    },
  );

  it('retains recovery after lost finalization response',
    async () => {
      const f = setup();

      f.coordination.finalizeEmailLoginFailureWithReceipt
        .mockRejectedValueOnce(new Error('Synthetic failure'));

      expect((await f.login()).kind)
        .toBe('SESSION_CLEANUP_UNCONFIRMED');

      expect(f.recovery.required()).toBe(true);

      expect(f.coordination.executeLogin)
        .toHaveBeenCalledTimes(1);
    },
  );

  it('retains recovery when authoritative receipt is missing',
    async () => {
      const f = setup();

      f.coordination.hasConfirmedEmailRecoveryReceipt
        .mockReturnValue(false);

      expect((await f.login()).kind)
        .toBe('SESSION_CLEANUP_UNCONFIRMED');

      expect(f.recovery.required()).toBe(true);

      expect(
        f.coordination.consumeConfirmedEmailRecoveryReceipt,
      ).not.toHaveBeenCalled();
    },
  );

  it('retains recovery after completion revision mismatch',
    async () => {
      const f = setup();

      f.coordination.verifyEmailRecoveryCompletion
        .mockResolvedValue({
          kind: 'COMPLETED',
          value: {
            kind: 'COMPLETION_CONFIRMED',
            operationId,
            contextRevision: '99',
            outcome: 'FAILED',
          },
        });

      expect((await f.login()).kind)
        .toBe('SESSION_CLEANUP_UNCONFIRMED');

      expect(f.recovery.required()).toBe(true);

      expect(
        f.coordination.consumeConfirmedEmailRecoveryReceipt,
      ).not.toHaveBeenCalled();
    },
  );

  it('preserves a newer authenticated session',
    async () => {
      const f = setup();

      f.coordination.inspectOperation.mockImplementation(
        async () => {
          f.establishNewerSession();

          return {
            kind: 'COMPLETED',
            value: {
              kind: 'OPERATION_STATUS',
              operationId,
              originalRevision: contextRevision,
              contextRevision,
              outcome: 'PENDING',
            },
          };
        },
      );

      expect((await f.login()).kind).toBe('SUPERSEDED');

      expect(f.state.status()).toBe('AUTHENTICATED');

      expect(
        f.coordination.finalizeEmailLoginFailureWithReceipt,
      ).not.toHaveBeenCalled();

      expect(f.legacyApi.logout).not.toHaveBeenCalled();
    },
  );

  it('preserves existing manual recovery as a fallback',
    async () => {
      const f = setup('PENDING', false);

      expect((await f.login()).kind)
        .toBe('SESSION_CLEANUP_UNCONFIRMED');

      expect(await f.recovery.retryCoordinatedEmailRecovery())
        .toBe('RECOVERED');

      expect(f.recovery.required()).toBe(false);
    },
  );
});
