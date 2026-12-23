import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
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
} from './coordinated-session-adoption.service';

import type {
  FinalizedSessionEvidence,
} from './browser-session-execution';

const NOW = Date.parse('2026-12-15T12:00:00.000Z');
const USER = '18000000-0000-4000-8000-000000000003';
const OTHER = '18000000-0000-4000-8000-000000000005';
const SESSION = '18000000-0000-4000-8000-000000000004';
const OTHER_SESSION = '18000000-0000-4000-8000-000000000006';

const ACCOUNT = {
  id: USER,
  fullName: 'Fixture User',
  username: 'fixture_user',
  email: 'fixture@example.invalid',
  emailVerified: false,
  createdAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T00:00:00.000Z',
};

const CREDENTIALS = {
  userId: USER,
  accessToken: 'fixture.access.signature',
  tokenType: 'Bearer' as const,
  expiresIn: 900,
};

function evidence(
  receivedAt = NOW - 10000,
): FinalizedSessionEvidence {
  return {
    kind: 'SESSION_FINALIZED',
    receivedAt,
    metadata: {
      version: 2,
      preparation: null,
      context: {
        slot: 'a'.repeat(64),
        revision: '3',
        expiresAt: '2027-01-14T00:00:00.000Z',
      },
      operation: null,
      refresh: {
        slot: 'c'.repeat(64),
        generation: '0',
        expiresAt: '2027-01-14T00:00:00.000Z',
      },
    },
    session: {
      ...CREDENTIALS,
      sessionId: SESSION,
      sessionCreatedAt: '2026-12-15T00:00:00.000Z',
      sessionExpiresAt: '2027-01-14T00:00:00.000Z',
      refreshCookieSlot: 'c'.repeat(64),
      refreshGeneration: '0',
      contextRevision: '3',
    },
  };
}

import {
  CoordinatedAdoptionOutcomeService,
} from './coordinated-adoption-outcome.service';

function fixture(
  mode: 'LOGIN' | 'RESTORE' | 'REFRESH' = 'LOGIN',
  serverSessionId: string | null = SESSION,
) {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);

  const api = {
    me: vi.fn(() => of(ACCOUNT)),
  };

  const recovery = {
    required: vi.fn(() => false),
    authorizesCoordinatedRestoration: vi.fn(
      (_operationId: string, _revision: string, _generation: number) => false,
    ),
  };

  const restriction = {
    isRestricted: vi.fn(() => false),
    hasUnresolvedReset: vi.fn(() => false),
    restrict: vi.fn(),
  };

  TestBed.configureTestingModule({
    providers: [
      { provide: AuthApiService, useValue: api },
      { provide: AuthRecoveryService, useValue: recovery },
      {
        provide: SessionValidationRestrictionService,
        useValue: restriction,
      },
    ],
  });

  const state = TestBed.inject(AuthStateService);
  const service = TestBed.inject(
    CoordinatedSessionAdoptionService,
  );

  const generation = mode === 'RESTORE'
    ? state.beginRestoration()
    : state.beginAuthentication();

  if (mode === 'REFRESH') {
    state.establishSession(
      generation,
      {
        ...CREDENTIALS,
        accessToken: 'previous.access.signature',
      },
      ACCOUNT,
      NOW - 20000,
      serverSessionId,
    );
  }

  const adopt = service.createAdoption({
    generation: state.getGeneration(),
    lifecycleId: state.getSessionLifecycleId(),
    mode: mode === 'REFRESH' ? 'REFRESH' : 'ESTABLISH',
  });

  const guard = vi.fn(() => true);

  return {
    state, service, api, recovery, restriction,
    adopt, guard,
    outcome: TestBed.inject(
      CoordinatedAdoptionOutcomeService,
    ),
  };
}

afterEach(() => {
  TestBed.resetTestingModule();
  vi.restoreAllMocks();
});

describe('Coordinated adoption with actual authentication state', () => {
  it.each(['LOGIN', 'RESTORE'] as const)(
    'establishes a verified session through %s',
    async mode => {
      const f = fixture(mode);

      expect(await f.adopt(evidence(), f.guard)).toBe(true);

      expect(f.state.status()).toBe('AUTHENTICATED');
      expect(f.state.account()).toEqual(ACCOUNT);
      expect(f.state.getServerSessionId()).toBe(SESSION);
      expect(f.state.getAccessToken()).toBe(
        CREDENTIALS.accessToken,
      );
      expect(f.state.getAccessTokenExpiresAt()).toBe(
        NOW + 890000,
      );
      expect(f.state.isEmailVerified()).toBe(false);
      expect(f.api.me).toHaveBeenCalledExactlyOnceWith(
        CREDENTIALS.accessToken,
      );
    },
  );

  it('replaces credentials without changing the lifecycle', async () => {
    const f = fixture('REFRESH');
    const lifecycle = f.state.getSessionLifecycleId();

    expect(await f.adopt(evidence(), f.guard)).toBe(true);

    expect(f.state.getSessionLifecycleId()).toBe(lifecycle);
    expect(f.state.getServerSessionId()).toBe(SESSION);
    expect(f.state.getAccessToken()).toBe(
      CREDENTIALS.accessToken,
    );
    expect(f.state.getAccessTokenExpiresAt()).toBe(
      NOW + 890000,
    );
  });

  it('rejects another server session for the same account', async () => {
    const f = fixture('REFRESH');
    const value = evidence();
    const generation = f.state.getGeneration();
    const lifecycle = f.state.getSessionLifecycleId();

    expect(await f.adopt({
      ...value,
      session: {
        ...value.session,
        sessionId: OTHER_SESSION,
      },
    }, f.guard)).toBe(false);

    expect(f.api.me).not.toHaveBeenCalled();
    expect(f.state.getGeneration()).toBe(generation);
    expect(f.state.getSessionLifecycleId()).toBe(lifecycle);
    expect(f.state.getServerSessionId()).toBe(SESSION);
    expect(f.state.account()).toEqual(ACCOUNT);
    expect(f.state.getAccessToken()).toBe(
      'previous.access.signature',
    );
  });

  it('rejects coordinated refresh without established session identity', async () => {
    const f = fixture('REFRESH', null);
    const generation = f.state.getGeneration();
    const lifecycle = f.state.getSessionLifecycleId();

    expect(await f.adopt(evidence(), f.guard)).toBe(false);

    expect(f.api.me).not.toHaveBeenCalled();
    expect(f.state.getGeneration()).toBe(generation);
    expect(f.state.getSessionLifecycleId()).toBe(lifecycle);
    expect(f.state.getServerSessionId()).toBeNull();
    expect(f.state.getAccessToken()).toBe(
      'previous.access.signature',
    );
  });

  it('rejects a mismatched account response', async () => {
    const f = fixture();

    f.api.me.mockReturnValueOnce(of({
      ...ACCOUNT,
      id: OTHER,
    }));

    expect(await f.adopt(evidence(), f.guard)).toBe(false);
    expect(f.state.isAuthenticated()).toBe(false);
  });

  it('rejects refresh credentials for another account', async () => {
    const f = fixture('REFRESH');
    const value = evidence();

    expect(await f.adopt({
      ...value,
      session: {
        ...value.session,
        userId: OTHER,
      },
    }, f.guard)).toBe(false);

    expect(f.api.me).not.toHaveBeenCalled();
    expect(f.state.getAccessToken()).toBe(
      'previous.access.signature',
    );
  });

  it('rejects a failed account request', async () => {
    const f = fixture();

    f.api.me.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.adopt(evidence(), f.guard)).toBe(false);
    expect(f.state.isAuthenticated()).toBe(false);
  });

  it.each([
    NOW + 1,
    NOW - 900000,
    NOW - 900001,
    NaN,
    Infinity,
    0,
    -1,
  ])('rejects invalid receipt time %s', async receivedAt => {
    const f = fixture();

    expect(await f.adopt(
      evidence(receivedAt), f.guard,
    )).toBe(false);

    expect(f.api.me).not.toHaveBeenCalled();
    expect(f.state.isAuthenticated()).toBe(false);
  });

  it.each([
    { sessionExpiresAt: 'invalid' },
    { sessionExpiresAt: '2027-01-15T00:00:00.000Z' },
    { sessionId: 'invalid' },
    { refreshGeneration: '-1' },
    { refreshCookieSlot: 'invalid' },
    { contextRevision: 'invalid' },
    { unexpected: true },
    {
      sessionCreatedAt: '2026-12-16T00:00:00.000Z',
      sessionExpiresAt: '2027-01-15T00:00:00.000Z',
    },
  ])('rejects malformed session evidence %#', async patch => {
    const f = fixture();
    const value = evidence();

    expect(await f.adopt({
      ...value,
      session: { ...value.session, ...patch },
    }, f.guard)).toBe(false);

    expect(f.api.me).not.toHaveBeenCalled();
  });

  it.each([
    'logout',
    'newer-session',
    'expiry',
    'backwards-clock',
    'lock',
    'recovery',
    'restriction',
    'reset',
  ])('rejects interruption during account lookup: %s', async reason => {
    const f = fixture();
    const response = new Subject<typeof ACCOUNT>();

    f.api.me.mockReturnValueOnce(response);

    const pending = f.adopt(evidence(), f.guard);

    expect(f.api.me).toHaveBeenCalledTimes(1);

    switch (reason) {
      case 'logout':
        f.state.clearSession();
        break;
      case 'newer-session': {
        const generation = f.state.beginAuthentication();

        f.state.establishSession(
          generation,
          {
            ...CREDENTIALS,
            userId: OTHER,
            accessToken: 'newer.access.signature',
          },
          { ...ACCOUNT, id: OTHER },
          NOW,
        );
        break;
      }
      case 'expiry':
        vi.mocked(Date.now).mockReturnValue(NOW + 890000);
        break;
      case 'backwards-clock':
        vi.mocked(Date.now).mockReturnValue(NOW - 10001);
        break;
      case 'lock':
        f.guard.mockReturnValue(false);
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
    }

    response.next(ACCOUNT);
    response.complete();

    expect(await pending).toBe(false);

    if (reason === 'newer-session') {
      expect(f.state.account()?.id).toBe(OTHER);
      expect(f.state.getAccessToken()).toBe(
        'newer.access.signature',
      );
    } else {
      expect(f.state.isAuthenticated()).toBe(false);
    }
  });

  it('never persists access credentials', async () => {
    const f = fixture();
    const write = vi.spyOn(Storage.prototype, 'setItem');

    expect(await f.adopt(evidence(), f.guard)).toBe(true);

    expect(write).not.toHaveBeenCalled();
    expect(f.state.getServerSessionId()).toBe(SESSION);
    expect(JSON.stringify(f.state.state())).not.toContain(SESSION);
    expect(JSON.stringify(f.state.state())).not.toContain(
      CREDENTIALS.accessToken,
    );
  });

  it('cannot adopt the same evidence twice', async () => {
    const f = fixture();
    const value = evidence();

    expect(await f.adopt(value, f.guard)).toBe(true);
    expect(await f.adopt(value, f.guard)).toBe(false);
    expect(f.api.me).toHaveBeenCalledTimes(1);
  });
});


describe('Finalized session metadata binding', () => {
  it.each([
    'missing-metadata',
    'invalid-version',
    'unexpected-field',
    'context-revision',
    'context-expiry',
    'refresh-slot',
    'refresh-generation',
    'refresh-expiry',
    'missing-refresh',
    'unresolved-operation',
    'unresolved-preparation',
    'duplicate-cookie-slot',
  ])('rejects inconsistent metadata: %s', async reason => {
    const f = fixture();
    const value = evidence();

    const metadata = JSON.parse(
      JSON.stringify(value.metadata),
    );

    switch (reason) {
      case 'missing-metadata':
        break;
      case 'invalid-version':
        metadata.version = 99;
        break;
      case 'unexpected-field':
        metadata.accessToken = 'unexpected';
        break;
      case 'context-revision':
        metadata.context.revision = '4';
        break;
      case 'context-expiry':
        metadata.context.expiresAt =
          '2027-01-13T00:00:00.000Z';
        break;
      case 'refresh-slot':
        metadata.refresh.slot = 'd'.repeat(64);
        break;
      case 'refresh-generation':
        metadata.refresh.generation = '1';
        break;
      case 'refresh-expiry':
        metadata.refresh.expiresAt =
          '2027-01-13T00:00:00.000Z';
        break;
      case 'missing-refresh':
        metadata.refresh = null;
        break;
      case 'unresolved-operation':
        metadata.operation = {
          id: '18000000-0000-4000-8000-000000000008',
          kind: 'EMAIL_LOGIN',
          slot: 'b'.repeat(64),
          expiresAt: '2026-12-16T00:00:00.000Z',
        };
        break;
      case 'unresolved-preparation':
        metadata.preparation = {
          requestId: '18000000-0000-4000-8000-000000000009',
          kind: 'EMAIL_LOGIN',
          contextRevision: '3',
        };
        break;
      case 'duplicate-cookie-slot':
        metadata.context.slot = metadata.refresh.slot;
        break;
    }

    expect(await f.adopt({
      ...value,
      metadata: reason === 'missing-metadata'
        ? undefined
        : metadata,
    } as FinalizedSessionEvidence, f.guard)).toBe(false);

    expect(f.api.me).not.toHaveBeenCalled();
    expect(f.state.isAuthenticated()).toBe(false);
  });

  it('accepts consistent finalized metadata', async () => {
    const f = fixture();

    expect(await f.adopt(
      evidence(), f.guard,
    )).toBe(true);

    expect(f.state.isAuthenticated()).toBe(true);
  });

  it('preserves an existing session on metadata mismatch', async () => {
    const f = fixture('REFRESH');
    const value = evidence();
    const lifecycle = f.state.getSessionLifecycleId();

    expect(await f.adopt({
      ...value,
      session: {
        ...value.session,
        refreshGeneration: '2',
      },
    }, f.guard)).toBe(false);

    expect(f.api.me).not.toHaveBeenCalled();
    expect(f.state.getSessionLifecycleId()).toBe(lifecycle);
    expect(f.state.getAccessToken()).toBe(
      'previous.access.signature',
    );
  });
});


describe('Combined adoption outcome integration', () => {
  it.each(['LOGIN', 'RESTORE', 'REFRESH'] as const)(
    'confirms actual state adoption for %s',
    async mode => {
      const f = fixture(mode);
      const value = evidence();

      const result = await f.outcome.execute(
        f.adopt,
        async adopt => {
          expect(await adopt(
            value, f.guard,
          )).toBe(true);

          return {
            kind: 'COMPLETED',
            value,
          };
        },
      );

      expect(result).toEqual({
        kind: 'COMPLETED',
        value,
      });

      expect(f.state.isAuthenticated()).toBe(true);
      expect(f.state.getAccessToken()).toBe(
        CREDENTIALS.accessToken,
      );
      expect(f.state.getAccessTokenExpiresAt()).toBe(
        NOW + 890000,
      );
      expect(f.restriction.restrict)
        .not.toHaveBeenCalled();
    },
  );

  it.each(['LOGIN', 'RESTORE', 'REFRESH'] as const)(
    'restricts actual adopted state after unconfirmed %s',
    async mode => {
      const f = fixture(mode);
      const value = evidence();

      const result = await f.outcome.execute(
        f.adopt,
        async adopt => {
          expect(await adopt(
            value, f.guard,
          )).toBe(true);

          return { kind: 'UNCONFIRMED' };
        },
      );

      expect(result).toEqual({
        kind: 'UNCONFIRMED',
      });

      const lifecycle = f.state.getSessionLifecycleId();

      expect(lifecycle).not.toBeNull();
      expect(f.restriction.restrict)
        .toHaveBeenCalledExactlyOnceWith(
          lifecycle, lifecycle,
        );
    },
  );

  it('preserves a newer session after actual adoption', async () => {
    const f = fixture();
    const value = evidence();

    const result = await f.outcome.execute(
      f.adopt,
      async adopt => {
        expect(await adopt(
          value, f.guard,
        )).toBe(true);

        f.state.clearSession();

        const generation =
          f.state.beginAuthentication();

        expect(f.state.establishSession(
          generation,
          {
            ...CREDENTIALS,
            userId: OTHER,
            accessToken: 'newer.access.signature',
          },
          { ...ACCOUNT, id: OTHER },
          NOW,
        )).toBe(true);

        return { kind: 'UNCONFIRMED' };
      },
    );

    expect(result).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.state.account()?.id).toBe(OTHER);
    expect(f.state.getAccessToken()).toBe(
      'newer.access.signature',
    );
    expect(f.restriction.restrict)
      .not.toHaveBeenCalled();
  });

  it('prevents late adoption after outer execution ends', async () => {
    const f = fixture();
    const response = new Subject<typeof ACCOUNT>();
    const pending: Promise<boolean>[] = [];

    f.api.me.mockReturnValueOnce(response);

    expect(await f.outcome.execute(
      f.adopt,
      async adopt => {
        pending.push(adopt(evidence(), f.guard));

        return { kind: 'UNCONFIRMED' };
      },
    )).toEqual({
      kind: 'UNCONFIRMED',
    });

    response.next(ACCOUNT);
    response.complete();

    expect(await pending[0]).toBe(false);
    expect(f.state.isAuthenticated()).toBe(false);
    expect(f.restriction.restrict)
      .not.toHaveBeenCalled();
  });
});


describe('Acknowledged login recovery adoption', () => {
  const predecessor = Object.freeze({
    operationId: '18000000-0000-4000-8000-000000000001',
    originalRevision: '2',
    userId: USER,
    sessionId: SESSION,
  });

  function recoveryEvidence(): FinalizedSessionEvidence {
    const value = evidence();

    return {
      ...value,
      metadata: {
        ...value.metadata,
        context: {
          ...value.metadata.context,
          revision: '4',
        },
        refresh: {
          ...value.metadata.refresh!,
          generation: '1',
        },
      },
      session: {
        ...value.session,
        contextRevision: '4',
        refreshGeneration: '1',
      },
    };
  }

  function setup() {
    const f = fixture();

    f.recovery.required.mockReturnValue(true);
    f.recovery.authorizesCoordinatedRestoration.mockReturnValue(true);

    const target = {
      generation: f.state.getGeneration(),
      lifecycleId: null,
      mode: 'ESTABLISH' as const,
    };

    const adopt = f.service.createRecoveryAdoption(
      target, predecessor,
    );

    return { ...f, target, recoverAdopt: adopt };
  }

  it('adopts only the exact recovered session', async () => {
    const f = setup();

    expect(await f.recoverAdopt(
      recoveryEvidence(), f.guard,
    )).toBe(true);

    expect(f.state.status()).toBe('AUTHENTICATED');
    expect(f.state.account()?.id).toBe(USER);
    expect(f.state.getServerSessionId()).toBe(SESSION);
    expect(f.recovery.required()).toBe(true);

    expect(f.recovery.authorizesCoordinatedRestoration)
      .toHaveBeenCalledWith(
        predecessor.operationId,
        predecessor.originalRevision,
        f.target.generation,
      );
  });

  it('does not bypass ordinary adoption restrictions', async () => {
    const f = setup();

    expect(await f.adopt(
      recoveryEvidence(), f.guard,
    )).toBe(false);

    expect(f.api.me).not.toHaveBeenCalled();
  });

  it.each([
    { userId: OTHER },
    { sessionId: OTHER_SESSION },
    { contextRevision: '3' },
    { contextRevision: '5' },
    { refreshGeneration: '0' },
    { refreshGeneration: '2' },
  ])('rejects incorrect restoration evidence %#', async patch => {
    const f = setup();
    const value = recoveryEvidence();

    expect(await f.recoverAdopt({
      ...value,
      session: { ...value.session, ...patch },
    }, f.guard)).toBe(false);

    expect(f.api.me).not.toHaveBeenCalled();
    expect(f.state.isAuthenticated()).toBe(false);
    expect(f.recovery.required()).toBe(true);
  });

  it('rejects missing recovery ownership', async () => {
    const f = setup();

    f.recovery.authorizesCoordinatedRestoration
      .mockReturnValue(false);

    expect(await f.recoverAdopt(
      recoveryEvidence(), f.guard,
    )).toBe(false);

    expect(f.api.me).not.toHaveBeenCalled();
  });

  it('rejects missing recovery restriction', async () => {
    const f = setup();
    f.recovery.required.mockReturnValue(false);

    expect(await f.recoverAdopt(
      recoveryEvidence(), f.guard,
    )).toBe(false);

    expect(f.api.me).not.toHaveBeenCalled();
  });

  it('rejects mismatched account verification', async () => {
    const f = setup();

    f.api.me.mockReturnValueOnce(of({
      ...ACCOUNT,
      id: OTHER,
    }));

    expect(await f.recoverAdopt(
      recoveryEvidence(), f.guard,
    )).toBe(false);

    expect(f.state.isAuthenticated()).toBe(false);
  });

  it.each([
    'ownership',
    'runtime',
    'generation',
    'expiry',
    'restriction',
    'reset',
  ])('rejects interruption during recovery lookup: %s', async reason => {
    const f = setup();
    const response = new Subject<typeof ACCOUNT>();

    f.api.me.mockReturnValueOnce(response);

    const pending = f.recoverAdopt(
      recoveryEvidence(), f.guard,
    );

    expect(f.api.me).toHaveBeenCalledTimes(1);

    switch (reason) {
      case 'ownership':
        f.recovery.authorizesCoordinatedRestoration
          .mockReturnValue(false);
        break;
      case 'runtime':
        f.guard.mockReturnValue(false);
        break;
      case 'generation':
        f.state.clearSession();
        break;
      case 'expiry':
        vi.mocked(Date.now).mockReturnValue(NOW + 890000);
        break;
      case 'restriction':
        f.restriction.isRestricted.mockReturnValue(true);
        break;
      case 'reset':
        f.restriction.hasUnresolvedReset.mockReturnValue(true);
        break;
    }

    response.next(ACCOUNT);
    response.complete();

    expect(await pending).toBe(false);
    expect(f.state.isAuthenticated()).toBe(false);
    expect(f.recovery.required()).toBe(true);
  });

  it('consumes the adoption callback only once', async () => {
    const f = setup();

    expect(await f.recoverAdopt(
      recoveryEvidence(), f.guard,
    )).toBe(true);

    expect(await f.recoverAdopt(
      recoveryEvidence(), f.guard,
    )).toBe(false);

    expect(f.api.me).toHaveBeenCalledTimes(1);
  });

  it('does not persist recovered access credentials', async () => {
    const f = setup();
    const write = vi.spyOn(Storage.prototype, 'setItem');

    expect(await f.recoverAdopt(
      recoveryEvidence(), f.guard,
    )).toBe(true);

    expect(write).not.toHaveBeenCalled();
  });

  it('restricts the adopted lifecycle after unconfirmed execution', async () => {
    const f = setup();

    const result = await f.outcome.execute(
      f.recoverAdopt,
      async adopt => {
        expect(await adopt(
          recoveryEvidence(), f.guard,
        )).toBe(true);

        return { kind: 'UNCONFIRMED' };
      },
    );

    expect(result).toEqual({ kind: 'UNCONFIRMED' });

    const lifecycle = f.state.getSessionLifecycleId();

    expect(lifecycle).not.toBeNull();

    expect(f.restriction.restrict)
      .toHaveBeenCalledExactlyOnceWith(lifecycle, lifecycle);

    expect(f.recovery.required()).toBe(true);
  });

  it('confirms adoption without releasing recovery ownership', async () => {
    const f = setup();
    const value = recoveryEvidence();

    const result = await f.outcome.execute(
      f.recoverAdopt,
      async adopt => {
        expect(await adopt(value, f.guard)).toBe(true);

        return {
          kind: 'COMPLETED',
          value,
        };
      },
    );

    expect(result).toEqual({
      kind: 'COMPLETED',
      value,
    });

    expect(f.state.isAuthenticated()).toBe(true);
    expect(f.recovery.required()).toBe(true);
    expect(f.restriction.restrict).not.toHaveBeenCalled();
  });
});
