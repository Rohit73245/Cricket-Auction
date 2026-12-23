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
  BrowserGoogleExecutionResult,
  LockHeldSessionAdoption,
} from './browser-session-execution';

import type {
  BrowserAuthLockResult,
} from './browser-auth-lock';

type GoogleResult =
  BrowserAuthLockResult<BrowserGoogleExecutionResult>;

const enrollment = Object.freeze({
  kind: 'ENROLLMENT_AVAILABLE' as const,
  operationId: '18000000-0000-4000-8000-000000000001',
  contextSlot: '18000000-0000-4000-8000-000000000002',
  contextRevision: '1',
  enrollmentSlot: '18000000-0000-4000-8000-000000000003',
  enrollmentExpiresAt: '2026-12-17T05:00:00.000Z',
  token: 'synthetic-enrollment-test-token',
  fullName: 'Test Account',
});

const completed = Object.freeze({
  kind: 'COMPLETED' as const,
  value: enrollment,
});

function fixture() {
  const state = {
    status: vi.fn(() => 'ANONYMOUS'),
    getGeneration: vi.fn(() => 1),
    getSessionLifecycleId: vi.fn(() => null),
    isCurrentGeneration: vi.fn(() => true),
  };

  const restriction = {
    restrict: vi.fn(),
  };

  const adoption = vi.fn<LockHeldSessionAdoption>(
    async () => false,
  );

  TestBed.configureTestingModule({
    providers: [
      {
        provide: AuthStateService,
        useValue: state,
      },
      {
        provide: SessionValidationRestrictionService,
        useValue: restriction,
      },
    ],
  });

  return {
    service: TestBed.inject(
      CoordinatedAdoptionOutcomeService,
    ),
    state,
    restriction,
    adoption,
  };
}

afterEach(() => {
  TestBed.resetTestingModule();
});

describe('Coordinated Google enrollment outcomes', () => {
  it('preserves enrollment without adopting a session', async () => {
    const f = fixture();

    const result = await f.service.execute<
      BrowserGoogleExecutionResult
    >(
      f.adoption,
      async () => completed,
      () => true,
    );

    expect(result).toBe(completed);
    expect(f.adoption).not.toHaveBeenCalled();
    expect(f.restriction.restrict).not.toHaveBeenCalled();
    expect(f.state.getSessionLifecycleId)
      .not.toHaveBeenCalled();
  });

  it('rejects enrollment after runtime invalidation', async () => {
    const f = fixture();
    let current = true;

    const result = await f.service.execute<
      BrowserGoogleExecutionResult
    >(
      f.adoption,
      async () => {
        current = false;
        return completed;
      },
      () => current,
    );

    expect(result).toEqual({ kind: 'UNCONFIRMED' });
    expect(f.adoption).not.toHaveBeenCalled();
    expect(f.restriction.restrict).not.toHaveBeenCalled();
  });

  it('does not execute with a throwing runtime guard', async () => {
    const f = fixture();

    const operation = vi.fn(
      async (): Promise<GoogleResult> => completed,
    );

    const result = await f.service.execute<
      BrowserGoogleExecutionResult
    >(
      f.adoption,
      operation,
      () => {
        throw new Error('Synthetic runtime failure');
      },
    );

    expect(result).toEqual({ kind: 'UNAVAILABLE' });
    expect(operation).not.toHaveBeenCalled();
    expect(f.adoption).not.toHaveBeenCalled();
    expect(f.restriction.restrict).not.toHaveBeenCalled();
  });

  it('sanitizes interrupted Google execution', async () => {
    const f = fixture();

    const result = await f.service.execute<
      BrowserGoogleExecutionResult
    >(
      f.adoption,
      async () => {
        throw new Error('Synthetic execution failure');
      },
      () => true,
    );

    expect(result).toEqual({ kind: 'UNCONFIRMED' });
    expect(f.adoption).not.toHaveBeenCalled();
    expect(f.restriction.restrict).not.toHaveBeenCalled();
  });

  it('preserves recovery requirements without adoption', async () => {
    const f = fixture();

    const recovery = Object.freeze({
      kind: 'COMPLETED' as const,
      value: Object.freeze({
        kind: 'RECOVERY_REQUIRED' as const,
      }),
    });

    const result = await f.service.execute<
      BrowserGoogleExecutionResult
    >(
      f.adoption,
      async () => recovery,
      () => true,
    );

    expect(result).toBe(recovery);
    expect(f.adoption).not.toHaveBeenCalled();
    expect(f.restriction.restrict).not.toHaveBeenCalled();
  });

  it('preserves lock contention without adoption', async () => {
    const f = fixture();

    const result = await f.service.execute<
      BrowserGoogleExecutionResult
    >(
      f.adoption,
      async () => ({ kind: 'BUSY' }),
      () => true,
    );

    expect(result).toEqual({ kind: 'BUSY' });
    expect(f.adoption).not.toHaveBeenCalled();
    expect(f.restriction.restrict).not.toHaveBeenCalled();
  });
});
