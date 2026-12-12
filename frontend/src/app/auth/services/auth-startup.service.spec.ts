import { TestBed } from '@angular/core/testing';

import {
  AuthSessionService,
  type SessionOperationResult,
} from './auth-session.service';

import {
  AuthStartupService,
} from './auth-startup.service';

describe('AuthStartupService', () => {
  let service: AuthStartupService;

  const restoreSession = vi.fn<
    () => Promise<SessionOperationResult>
  >();

  beforeEach(() => {
    restoreSession.mockReset();

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthSessionService,
          useValue: { restoreSession },
        },
      ],
    });

    service = TestBed.inject(AuthStartupService);
  });

  it('starts without initiating HTTP work', () => {
    expect(service.status()).toBe('NOT_STARTED');
    expect(service.result()).toBeNull();
    expect(restoreSession).not.toHaveBeenCalled();
  });

  const outcomes: SessionOperationResult[] = [
    { kind: 'AUTHENTICATED' },
    { kind: 'ANONYMOUS' },
    { kind: 'SUPERSEDED' },
    { kind: 'CONFLICT' },
    { kind: 'RATE_LIMITED' },
    { kind: 'UNAVAILABLE' },
    { kind: 'INVALID_RESPONSE' },
  ];

  for (const outcome of outcomes) {
    it(`completes with ${outcome.kind}`, async () => {
      restoreSession.mockResolvedValue(outcome);

      expect(await service.initialize())
        .toEqual(outcome);

      expect(service.status()).toBe('COMPLETED');
      expect(service.result()).toEqual(outcome);

      expect(restoreSession)
        .toHaveBeenCalledTimes(1);
    });
  }

  it('shares one pending startup operation', async () => {
    let resolve!: (
      result: SessionOperationResult,
    ) => void;

    restoreSession.mockImplementation(
      () => new Promise((done) => {
        resolve = done;
      }),
    );

    const first = service.initialize();
    const second = service.initialize();

    expect(first).toBe(second);
    expect(service.status()).toBe('RUNNING');
    expect(service.result()).toBeNull();

    await vi.waitFor(() => {
      expect(restoreSession)
        .toHaveBeenCalledTimes(1);
    });

    resolve({ kind: 'AUTHENTICATED' });

    expect(await first).toEqual({
      kind: 'AUTHENTICATED',
    });

    expect(await second).toEqual({
      kind: 'AUTHENTICATED',
    });
  });

  it('does not repeat a completed startup', async () => {
    restoreSession.mockResolvedValue({
      kind: 'ANONYMOUS',
    });

    const first = service.initialize();

    await first;

    expect(service.initialize()).toBe(first);

    expect(restoreSession)
      .toHaveBeenCalledTimes(1);
  });

  it('handles unexpected rejected promises', async () => {
    restoreSession.mockRejectedValue(
      new Error('Unexpected failure'),
    );

    expect(await service.initialize()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(service.status()).toBe('COMPLETED');
    expect(service.result()).toEqual({
      kind: 'UNAVAILABLE',
    });
  });

  it('handles synchronous restoration failures', async () => {
    restoreSession.mockImplementation(() => {
      throw new Error('Unexpected failure');
    });

    expect(await service.initialize()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(service.status()).toBe('COMPLETED');
  });

  it('does not retry after an unavailable result', async () => {
    restoreSession.mockResolvedValue({
      kind: 'UNAVAILABLE',
    });

    await service.initialize();
    await service.initialize();

    expect(restoreSession)
      .toHaveBeenCalledTimes(1);
  });

  it('supports non-blocking startup', async () => {
    let resolve!: (
      result: SessionOperationResult,
    ) => void;

    restoreSession.mockImplementation(
      () => new Promise((done) => {
        resolve = done;
      }),
    );

    expect(service.start()).toBeUndefined();
    expect(service.status()).toBe('RUNNING');

    await vi.waitFor(() => {
      expect(restoreSession)
        .toHaveBeenCalledTimes(1);
    });

    resolve({ kind: 'ANONYMOUS' });

    await service.initialize();

    expect(service.status()).toBe('COMPLETED');
  });

  it('shares startup across repeated start calls', async () => {
    restoreSession.mockResolvedValue({
      kind: 'AUTHENTICATED',
    });

    service.start();
    service.start();

    await service.initialize();

    expect(restoreSession)
      .toHaveBeenCalledTimes(1);
  });

  it('handles an undefined restoration result', async () => {
    restoreSession.mockResolvedValue(
      undefined as unknown as SessionOperationResult,
    );

    expect(await service.initialize()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(service.status()).toBe('COMPLETED');
  });

  it('handles a null restoration result', async () => {
    restoreSession.mockResolvedValue(
      null as unknown as SessionOperationResult,
    );

    expect(await service.initialize()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(service.status()).toBe('COMPLETED');
  });

  it('rejects an unknown restoration outcome', async () => {
    restoreSession.mockResolvedValue(
      {
        kind: 'UNKNOWN',
      } as unknown as SessionOperationResult,
    );

    expect(await service.initialize()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(service.status()).toBe('COMPLETED');
  });

  it('handles a restoration result accessor failure', async () => {
    const invalid = Object.defineProperty(
      {},
      'kind',
      {
        get() {
          throw new Error('Invalid result');
        },
      },
    );

    restoreSession.mockResolvedValue(
      invalid as SessionOperationResult,
    );

    expect(await service.initialize()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(service.status()).toBe('COMPLETED');
  });

  it('exposes an immutable startup result', async () => {
    restoreSession.mockResolvedValue({
      kind: 'AUTHENTICATED',
    });

    const result = await service.initialize();

    expect(Object.isFrozen(result)).toBe(true);
    expect(service.result()).toBe(result);
  });
});
