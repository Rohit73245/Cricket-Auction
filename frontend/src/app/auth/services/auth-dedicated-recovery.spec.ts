import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { of, Subject, throwError } from 'rxjs';

import { AuthRecoveryService } from './auth-recovery.service';
import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';
import { AuthStateService } from '../state/auth-state.service';

describe('Dedicated authentication recovery', () => {
  let recovery: AuthRecoveryService;
  let status: string;
  let generation: number;
  let lifecycle: number | null;

  const recoverSession = vi.fn();

  const exclusive = vi.fn(
    async (operation: () => Promise<unknown>) => ({
      kind: 'COMPLETED',
      value: await operation(),
    }),
  );

  beforeEach(() => {
    vi.clearAllMocks();

    status = 'ANONYMOUS';
    generation = 1;
    lifecycle = null;

    recoverSession.mockReturnValue(of(undefined));

    exclusive.mockImplementation(
      async (operation) => ({
        kind: 'COMPLETED',
        value: await operation(),
      }),
    );

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthApiService,
          useValue: { recoverSession },
        },
        {
          provide: AuthSessionService,
          useValue: {
            runExclusiveSessionOperation: exclusive,
          },
        },
        {
          provide: AuthStateService,
          useValue: {
            status: () => status,
            getGeneration: () => generation,
            getSessionLifecycleId: () => lifecycle,
            isCurrentGeneration: (value: number) =>
              value === generation,
          },
        },
      ],
    });

    recovery = TestBed.inject(AuthRecoveryService);
  });

  it('does not recover without a restriction', async () => {
    expect(await recovery.retryRecovery())
      .toBe('NOT_REQUIRED');

    expect(recoverSession).not.toHaveBeenCalled();
  });

  it('retains the exact failed-session credential', () => {
    recovery.requireRecovery('first.payload.signature');

    expect(recovery.required()).toBe(true);
    expect(recovery.hasRecoveryCredential()).toBe(true);
  });

  it.each([
    '',
    'invalid',
    'a.b',
    'a.b.c.d',
    ' a.b.c',
    'a.b.c ',
    'a.b.c\n',
    'Bearer a.b.c',
    `${'a'.repeat(4096)}.b.c`,
  ])('fails closed for malformed credential %#', async (token) => {
    recovery.requireRecovery(token);

    expect(recovery.required()).toBe(true);
    expect(recovery.hasRecoveryCredential()).toBe(false);

    expect(await recovery.retryRecovery())
      .toBe('NO_CREDENTIAL');

    expect(recoverSession).not.toHaveBeenCalled();
  });

  it('does not replace the original recovery target', async () => {
    recovery.requireRecovery('first.payload.signature');
    recovery.requireRecovery('second.payload.signature');

    expect(await recovery.retryRecovery())
      .toBe('RECOVERED');

    expect(recoverSession)
      .toHaveBeenCalledExactlyOnceWith(
        'first.payload.signature',
      );
  });

  it('discards the credential after verified recovery', async () => {
    recovery.requireRecovery('a.b.c');

    expect(await recovery.retryRecovery())
      .toBe('RECOVERED');

    expect(recovery.required()).toBe(false);
    expect(recovery.hasRecoveryCredential()).toBe(false);
    expect(recovery.retrying()).toBe(false);

    expect(await recovery.retryRecovery())
      .toBe('NOT_REQUIRED');

    expect(recoverSession).toHaveBeenCalledTimes(1);
  });

  it('preserves the restriction after transport failure', async () => {
    recovery.requireRecovery('a.b.c');

    recoverSession.mockReturnValueOnce(
      throwError(() => new Error('Unavailable')),
    );

    expect(await recovery.retryRecovery())
      .toBe('UNCONFIRMED');

    expect(recovery.required()).toBe(true);
    expect(recovery.hasRecoveryCredential()).toBe(true);
    expect(recovery.retrying()).toBe(false);

    expect(recoverSession).toHaveBeenCalledTimes(1);

    expect(await recovery.retryRecovery())
      .toBe('RECOVERED');
  });

  it('does not interfere with an authenticated session', async () => {
    recovery.requireRecovery('a.b.c');

    status = 'AUTHENTICATED';
    lifecycle = 2;

    expect(await recovery.retryRecovery())
      .toBe('STATE_CHANGED');

    expect(recoverSession).not.toHaveBeenCalled();
    expect(recovery.required()).toBe(true);
  });

  it('does not release restriction after a generation change', async () => {
    recovery.requireRecovery('a.b.c');

    const response = new Subject<void>();

    recoverSession.mockReturnValue(response);

    const pending = recovery.retryRecovery();

    generation++;

    response.next(undefined);
    response.complete();

    expect(await pending).toBe('STATE_CHANGED');
    expect(recovery.required()).toBe(true);
    expect(recovery.hasRecoveryCredential()).toBe(true);
  });

  it('prevents concurrent recovery requests', async () => {
    recovery.requireRecovery('a.b.c');

    const response = new Subject<void>();

    recoverSession.mockReturnValue(response);

    const pending = recovery.retryRecovery();

    expect(await recovery.retryRecovery()).toBe('BUSY');

    response.next(undefined);
    response.complete();

    expect(await pending).toBe('RECOVERED');
    expect(recoverSession).toHaveBeenCalledTimes(1);
  });

  it('does not release a credential-less restriction', async () => {
    recovery.requireRecovery();

    expect(await recovery.retryRecovery())
      .toBe('NO_CREDENTIAL');

    expect(recovery.required()).toBe(true);
    expect(recoverSession).not.toHaveBeenCalled();
  });
});
