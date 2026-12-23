import { TestBed } from '@angular/core/testing';
import {
  afterEach, describe, expect, it, vi,
} from 'vitest';

import { AuthStateService } from '../state/auth-state.service';
import { AuthApiService } from '../services/auth-api.service';
import { AuthRecoveryService } from '../services/auth-recovery.service';
import {
  SessionValidationRestrictionService,
} from '../services/session-validation-restriction.service';

import {
  CoordinatedSessionAdoptionService,
  type RefreshExecutionIdentity,
  type SessionAdoptionTarget,
} from './coordinated-session-adoption.service';

import type {
  FinalizedSessionEvidence,
} from './browser-session-execution';

function fixture() {
  const state = {
    isCurrentGeneration: vi.fn(() => true),
    getSessionLifecycleId: vi.fn(() => null),
    status: vi.fn(() => 'ANONYMOUS'),
    account: vi.fn<{ (): { id: string } | null }>(() => null),
    getServerSessionId: vi.fn<() => string | null>(() => null),
    getAccessTokenForRefresh: vi.fn<() => string | null>(() => null),
    establishSession: vi.fn(() => true),
    replaceCredentials: vi.fn(() => true),
  };

  const api = {
    me: vi.fn(),
  };

  const recovery = {
    required: vi.fn(() => false),
    authorizesCoordinatedRestoration: vi.fn(
      (_operationId: string, _revision: string, _generation: number) =>
        false,
    ),
  };

  const restriction = {
    isRestricted: vi.fn(() => false),
    hasUnresolvedReset: vi.fn(() => false),
  };

  TestBed.configureTestingModule({
    providers: [
      { provide: AuthStateService, useValue: state },
      { provide: AuthApiService, useValue: api },
      { provide: AuthRecoveryService, useValue: recovery },
      {
        provide: SessionValidationRestrictionService,
        useValue: restriction,
      },
    ],
  });

  const service = TestBed.inject(
    CoordinatedSessionAdoptionService,
  );

  const adopt = service.createAdoption({
    generation: 1,
    lifecycleId: null,
    mode: 'ESTABLISH',
  });

  return {
    service, state, api, recovery, restriction, adopt,
  };
}

afterEach(() => TestBed.resetTestingModule());

describe('Coordinated session adoption restrictions', () => {
  const invalidEvidence = {} as FinalizedSessionEvidence;

  it('does not execute requests during construction', () => {
    const f = fixture();

    expect(f.api.me).not.toHaveBeenCalled();
    expect(f.state.establishSession).not.toHaveBeenCalled();
  });

  it.each([
    'lock',
    'generation',
    'lifecycle',
    'recovery',
    'restriction',
    'reset',
    'status',
  ])('rejects invalid %s before account requests', async reason => {
    const f = fixture();

    switch (reason) {
      case 'generation':
        f.state.isCurrentGeneration.mockReturnValue(false);
        break;
      case 'lifecycle':
        Object.assign(f.state, {
          getSessionLifecycleId: vi.fn(() => 7),
        });
        break;
      case 'recovery':
        f.recovery.required.mockReturnValue(true);
        break;
      case 'restriction':
        f.restriction.isRestricted.mockReturnValue(true);
        break;
      case 'reset':
        f.restriction.hasUnresolvedReset.mockReturnValue(true);
        break;
      case 'status':
        f.state.status.mockReturnValue('AUTHENTICATED');
        break;
    }

    expect(await f.adopt(
      invalidEvidence,
      () => reason !== 'lock',
    )).toBe(false);

    expect(f.api.me).not.toHaveBeenCalled();
    expect(f.state.establishSession).not.toHaveBeenCalled();
    expect(f.state.replaceCredentials).not.toHaveBeenCalled();
  });

  it('rejects malformed evidence', async () => {
    const f = fixture();

    expect(await f.adopt(
      invalidEvidence, () => true,
    )).toBe(false);

    expect(f.api.me).not.toHaveBeenCalled();
  });

  it('never reuses an adoption callback', async () => {
    const f = fixture();

    expect(await f.adopt(
      invalidEvidence, () => false,
    )).toBe(false);

    const guard = vi.fn(() => true);

    expect(await f.adopt(
      invalidEvidence, guard,
    )).toBe(false);

    expect(guard).not.toHaveBeenCalled();
  });

  it('sanitizes guard exceptions', async () => {
    const f = fixture();

    expect(await f.adopt(invalidEvidence, () => {
      throw new Error('Interrupted guard');
    })).toBe(false);

    expect(f.api.me).not.toHaveBeenCalled();
  });
});


describe('Read-only pre-execution eligibility', () => {
  const target = Object.freeze({
    generation: 1,
    lifecycleId: null,
    mode: 'ESTABLISH' as const,
  });

  it('permits an eligible anonymous authentication target', () => {
    const f = fixture();

    expect(f.service.canExecute(
      target, () => true,
    )).toBe(true);

    expect(f.api.me).not.toHaveBeenCalled();
    expect(f.state.establishSession).not.toHaveBeenCalled();
    expect(f.state.replaceCredentials).not.toHaveBeenCalled();
  });

  it.each([
    'runtime',
    'generation',
    'lifecycle',
    'recovery',
    'restriction',
    'reset',
    'status',
  ])('rejects invalid %s before execution', reason => {
    const f = fixture();

    switch (reason) {
      case 'generation':
        f.state.isCurrentGeneration.mockReturnValue(false);
        break;
      case 'lifecycle':
        Object.assign(f.state, {
          getSessionLifecycleId: vi.fn(() => 7),
        });
        break;
      case 'recovery':
        f.recovery.required.mockReturnValue(true);
        break;
      case 'restriction':
        f.restriction.isRestricted.mockReturnValue(true);
        break;
      case 'reset':
        f.restriction.hasUnresolvedReset.mockReturnValue(true);
        break;
      case 'status':
        f.state.status.mockReturnValue('AUTHENTICATED');
        break;
    }

    expect(f.service.canExecute(
      target,
      () => reason !== 'runtime',
    )).toBe(false);

    expect(f.api.me).not.toHaveBeenCalled();
    expect(f.state.establishSession).not.toHaveBeenCalled();
    expect(f.state.replaceCredentials).not.toHaveBeenCalled();
  });

  it('sanitizes eligibility exceptions', () => {
    const f = fixture();

    expect(f.service.canExecute(target, () => {
      throw new Error('Runtime unavailable');
    })).toBe(false);
  });

  it('permits an eligible authenticated refresh target', () => {
    const f = fixture();

    f.state.status.mockReturnValue('AUTHENTICATED');

    Object.assign(f.state, {
      getSessionLifecycleId: vi.fn(() => 7),
    });

    expect(f.service.canExecute({
      generation: 1,
      lifecycleId: 7,
      mode: 'REFRESH',
    }, () => true)).toBe(true);

    expect(f.api.me).not.toHaveBeenCalled();
    expect(f.state.replaceCredentials).not.toHaveBeenCalled();
  });

  it('rejects refresh without an authenticated lifecycle', () => {
    const f = fixture();

    expect(f.service.canExecute({
      generation: 1,
      lifecycleId: null,
      mode: 'REFRESH',
    }, () => true)).toBe(false);
  });

  it('rechecks eligibility during final adoption', async () => {
    const f = fixture();

    expect(f.service.canExecute(
      target, () => true,
    )).toBe(true);

    f.recovery.required.mockReturnValue(true);

    expect(await f.adopt(
      {} as FinalizedSessionEvidence,
      () => true,
    )).toBe(false);

    expect(f.api.me).not.toHaveBeenCalled();
    expect(f.state.establishSession).not.toHaveBeenCalled();
  });
});


describe('Exact refresh execution identity', () => {
  const identity: RefreshExecutionIdentity = Object.freeze({
    userId: '18000000-0000-4000-8000-000000000001',
    sessionId: '18000000-0000-4000-8000-000000000004',
    signedEvidence: 'synthetic-signed-evidence',
  });

  const target: SessionAdoptionTarget = Object.freeze({
    generation: 1,
    lifecycleId: 7,
    mode: 'REFRESH',
  });

  function authenticatedFixture() {
    const f = fixture();

    f.state.status.mockReturnValue('AUTHENTICATED');

    Object.assign(f.state, {
      getSessionLifecycleId: vi.fn(() => 7),
    });

    f.state.account.mockReturnValue({
      id: identity.userId,
    });

    f.state.getServerSessionId.mockReturnValue(
      identity.sessionId,
    );

    f.state.getAccessTokenForRefresh.mockReturnValue(
      identity.signedEvidence,
    );

    return f;
  }

  it('permits only the exact current refresh identity', () => {
    const f = authenticatedFixture();

    expect(f.service.canExecuteRefresh(
      target, () => true, identity,
    )).toBe(true);

    expect(f.api.me).not.toHaveBeenCalled();
    expect(f.state.establishSession).not.toHaveBeenCalled();
    expect(f.state.replaceCredentials).not.toHaveBeenCalled();
  });

  it.each([
    'userId',
    'sessionId',
    'signedEvidence',
  ] as const)('rejects a mismatched %s', field => {
    const f = authenticatedFixture();

    expect(f.service.canExecuteRefresh(
      target,
      () => true,
      { ...identity, [field]: 'different-value' },
    )).toBe(false);

    expect(f.state.replaceCredentials).not.toHaveBeenCalled();
  });

  it.each([
    'userId',
    'sessionId',
    'signedEvidence',
  ] as const)('rejects an empty %s', field => {
    const f = authenticatedFixture();

    expect(f.service.canExecuteRefresh(
      target,
      () => true,
      { ...identity, [field]: '' },
    )).toBe(false);
  });

  it('rejects an unknown current server session', () => {
    const f = authenticatedFixture();

    f.state.getServerSessionId.mockReturnValue(null);

    expect(f.service.canExecuteRefresh(
      target, () => true, identity,
    )).toBe(false);
  });

  it('rejects missing current signed evidence', () => {
    const f = authenticatedFixture();

    f.state.getAccessTokenForRefresh.mockReturnValue(null);

    expect(f.service.canExecuteRefresh(
      target, () => true, identity,
    )).toBe(false);
  });

  it('rejects a missing authenticated account', () => {
    const f = authenticatedFixture();

    f.state.account.mockReturnValue(null);

    expect(f.service.canExecuteRefresh(
      target, () => true, identity,
    )).toBe(false);
  });

  it('rejects oversized signed evidence', () => {
    const f = authenticatedFixture();
    const signedEvidence = 'x'.repeat(4097);

    f.state.getAccessTokenForRefresh.mockReturnValue(
      signedEvidence,
    );

    expect(f.service.canExecuteRefresh(
      target,
      () => true,
      { ...identity, signedEvidence },
    )).toBe(false);
  });

  it('rejects an establishment target', () => {
    const f = authenticatedFixture();

    expect(f.service.canExecuteRefresh(
      {
        generation: 1,
        lifecycleId: null,
        mode: 'ESTABLISH',
      },
      () => true,
      identity,
    )).toBe(false);
  });

  it('rejects an obsolete authentication generation', () => {
    const f = authenticatedFixture();

    f.state.isCurrentGeneration.mockReturnValue(false);

    expect(f.service.canExecuteRefresh(
      target, () => true, identity,
    )).toBe(false);
  });

  it('preserves recovery restrictions', () => {
    const f = authenticatedFixture();

    f.recovery.required.mockReturnValue(true);

    expect(f.service.canExecuteRefresh(
      target, () => true, identity,
    )).toBe(false);
  });

  it('rejects a session change between authorization checks', () => {
    const f = authenticatedFixture();

    expect(f.service.canExecuteRefresh(
      target, () => true, identity,
    )).toBe(true);

    f.state.getServerSessionId.mockReturnValue(
      '18000000-0000-4000-8000-000000000005',
    );

    expect(f.service.canExecuteRefresh(
      target, () => true, identity,
    )).toBe(false);
  });

  it('rejects signed evidence replacement', () => {
    const f = authenticatedFixture();

    expect(f.service.canExecuteRefresh(
      target, () => true, identity,
    )).toBe(true);

    f.state.getAccessTokenForRefresh.mockReturnValue(
      'new-synthetic-evidence',
    );

    expect(f.service.canExecuteRefresh(
      target, () => true, identity,
    )).toBe(false);
  });

  it('rejects runtime invalidation during authorization', () => {
    const f = authenticatedFixture();

    const current = vi.fn()
      .mockReturnValueOnce(true)
      .mockReturnValue(false);

    expect(f.service.canExecuteRefresh(
      target, current, identity,
    )).toBe(false);
  });

  it('fails closed when identity access throws', () => {
    const f = authenticatedFixture();

    f.state.getServerSessionId.mockImplementationOnce(() => {
      throw new Error('Identity unavailable');
    });

    expect(f.service.canExecuteRefresh(
      target, () => true, identity,
    )).toBe(false);
  });
});


describe('Exact recovery adoption authorization', () => {
  const target: SessionAdoptionTarget = Object.freeze({
    generation: 1,
    lifecycleId: null,
    mode: 'ESTABLISH',
  });

  const identity = Object.freeze({
    operationId: '18000000-0000-4000-8000-000000000001',
    originalRevision: '2',
    userId: '18000000-0000-4000-8000-000000000003',
    sessionId: '18000000-0000-4000-8000-000000000004',
  });

  function authorizedFixture() {
    const f = fixture();

    f.recovery.required.mockReturnValue(true);
    f.recovery.authorizesCoordinatedRestoration.mockReturnValue(true);

    return f;
  }

  it('permits only explicitly authorized recovery eligibility', () => {
    const f = authorizedFixture();

    expect(f.service.canExecuteRecovery(
      target, identity, () => true,
    )).toBe(true);

    expect(
      f.recovery.authorizesCoordinatedRestoration,
    ).toHaveBeenCalledExactlyOnceWith(
      identity.operationId,
      identity.originalRevision,
      target.generation,
    );

    expect(f.service.canExecute(target, () => true)).toBe(false);
    expect(f.api.me).not.toHaveBeenCalled();
    expect(f.state.establishSession).not.toHaveBeenCalled();
  });

  it.each([
    'ownership',
    'recovery',
    'runtime',
    'generation',
    'lifecycle',
    'status',
    'restriction',
    'reset',
  ])('rejects invalid recovery %s', reason => {
    const f = authorizedFixture();

    switch (reason) {
      case 'ownership':
        f.recovery.authorizesCoordinatedRestoration.mockReturnValue(false);
        break;
      case 'recovery':
        f.recovery.required.mockReturnValue(false);
        break;
      case 'generation':
        f.state.isCurrentGeneration.mockReturnValue(false);
        break;
      case 'lifecycle':
        Object.assign(f.state, {
          getSessionLifecycleId: vi.fn(() => 7),
        });
        break;
      case 'status':
        f.state.status.mockReturnValue('AUTHENTICATED');
        break;
      case 'restriction':
        f.restriction.isRestricted.mockReturnValue(true);
        break;
      case 'reset':
        f.restriction.hasUnresolvedReset.mockReturnValue(true);
        break;
    }

    expect(f.service.canExecuteRecovery(
      target,
      identity,
      () => reason !== 'runtime',
    )).toBe(false);

    expect(f.api.me).not.toHaveBeenCalled();
    expect(f.state.establishSession).not.toHaveBeenCalled();
  });

  it.each([
    { operationId: 'invalid' },
    { userId: 'invalid' },
    { sessionId: 'invalid' },
    { originalRevision: '0' },
    { originalRevision: '02' },
    { originalRevision: '-1' },
    { originalRevision: '9223372036854775807' },
  ])('rejects malformed recovery identity %j', patch => {
    const f = authorizedFixture();

    expect(f.service.canExecuteRecovery(
      target,
      { ...identity, ...patch },
      () => true,
    )).toBe(false);

    expect(
      f.recovery.authorizesCoordinatedRestoration,
    ).not.toHaveBeenCalled();
  });

  it('rejects a refresh target', () => {
    const f = authorizedFixture();

    expect(f.service.canExecuteRecovery(
      { ...target, mode: 'REFRESH' },
      identity,
      () => true,
    )).toBe(false);
  });

  it('rejects ownership validation exceptions', () => {
    const f = authorizedFixture();

    f.recovery.authorizesCoordinatedRestoration.mockImplementation(
      () => { throw new Error('Ownership unavailable'); },
    );

    expect(f.service.canExecuteRecovery(
      target, identity, () => true,
    )).toBe(false);
  });

  it('rechecks runtime after ownership validation', () => {
    const f = authorizedFixture();

    let current = true;

    f.recovery.authorizesCoordinatedRestoration.mockImplementation(
      () => {
        current = false;
        return true;
      },
    );

    expect(f.service.canExecuteRecovery(
      target, identity, () => current,
    )).toBe(false);
  });
});
