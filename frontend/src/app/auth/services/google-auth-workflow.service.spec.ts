import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { of, Subject, throwError } from 'rxjs';

import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';
import { AuthStateService } from '../state/auth-state.service';
import { GoogleAuthWorkflowService } from './google-auth-workflow.service';

describe('Google challenge workflow', () => {
  const NOW = Date.parse('2026-12-12T10:00:00.000Z');

  const CHALLENGE = Object.freeze({
    nonce: 'A'.repeat(43),
    expiresAt: new Date(NOW + 120_000).toISOString(),
  });

  const api = {
    googleChallenge: vi.fn(),
  };

  let workflow: GoogleAuthWorkflowService;
  let state: AuthStateService;
  let session: AuthSessionService;

  function initializeAnonymous(): void {
    const generation = state.beginRestoration();
    state.finishAsAnonymous(generation);
    expect(state.status()).toBe('ANONYMOUS');
  }

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);

    api.googleChallenge.mockReset();
    api.googleChallenge.mockReturnValue(of(CHALLENGE));

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthApiService,
          useValue: api,
        },
      ],
    });

    workflow = TestBed.inject(GoogleAuthWorkflowService);
    state = TestBed.inject(AuthStateService);
    session = TestBed.inject(AuthSessionService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('creates the workflow without requesting a challenge', () => {
    expect(workflow).toBeTruthy();
    expect(workflow.hasPendingChallenge()).toBe(false);
    expect(api.googleChallenge).not.toHaveBeenCalled();
  });

  it('rejects requests before authentication initialization', async () => {
    expect(await workflow.requestChallenge()).toEqual({
      kind: 'NOT_INITIALIZED',
    });

    expect(api.googleChallenge).not.toHaveBeenCalled();
  });

  it('rejects requests during session restoration', async () => {
    state.beginRestoration();

    expect(await workflow.requestChallenge()).toEqual({
      kind: 'BUSY',
    });

    expect(api.googleChallenge).not.toHaveBeenCalled();
  });

  it('issues a challenge for an anonymous user', async () => {
    initializeAnonymous();

    expect(await workflow.requestChallenge()).toEqual({
      kind: 'CHALLENGE_READY',
      ...CHALLENGE,
    });

    expect(api.googleChallenge).toHaveBeenCalledTimes(1);
    expect(workflow.hasPendingChallenge()).toBe(true);
    expect(state.status()).toBe('ANONYMOUS');
  });

  it('returns an immutable challenge result', async () => {
    initializeAnonymous();

    const result = await workflow.requestChallenge();

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('preserves the authentication generation', async () => {
    initializeAnonymous();

    const generation = state.getGeneration();

    await workflow.requestChallenge();

    expect(state.getGeneration()).toBe(generation);
  });

  it('releases the exclusive gate after success', async () => {
    initializeAnonymous();

    await workflow.requestChallenge();

    expect(session.isExclusiveOperationPending()).toBe(false);
  });

  it('rejects an already expired challenge', async () => {
    initializeAnonymous();

    api.googleChallenge.mockReturnValue(of({
      ...CHALLENGE,
      expiresAt: new Date(NOW - 1).toISOString(),
    }));

    expect(await workflow.requestChallenge()).toEqual({
      kind: 'EXPIRED',
    });

    expect(workflow.hasPendingChallenge()).toBe(false);
  });

  it('rejects a challenge expiring at the current time', async () => {
    initializeAnonymous();

    api.googleChallenge.mockReturnValue(of({
      ...CHALLENGE,
      expiresAt: new Date(NOW).toISOString(),
    }));

    expect(await workflow.requestChallenge()).toEqual({
      kind: 'EXPIRED',
    });
  });

  it('invalidates a pending challenge after expiry', async () => {
    initializeAnonymous();

    await workflow.requestChallenge();

    vi.mocked(Date.now).mockReturnValue(NOW + 120_000);

    expect(workflow.hasPendingChallenge()).toBe(false);
  });

  it('clears the challenge on cancellation', async () => {
    initializeAnonymous();

    await workflow.requestChallenge();

    workflow.cancel();

    expect(workflow.hasPendingChallenge()).toBe(false);
    expect(state.status()).toBe('ANONYMOUS');
  });

  it('discards a response arriving after cancellation', async () => {
    initializeAnonymous();

    const response = new Subject<typeof CHALLENGE>();

    api.googleChallenge.mockReturnValue(response);

    const pending = workflow.requestChallenge();

    workflow.cancel();

    response.next(CHALLENGE);
    response.complete();

    expect(await pending).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(workflow.hasPendingChallenge()).toBe(false);
  });

  it('discards a response after the authentication generation changes', async () => {
    initializeAnonymous();

    const response = new Subject<typeof CHALLENGE>();

    api.googleChallenge.mockReturnValue(response);

    const pending = workflow.requestChallenge();

    state.clearSession();

    response.next(CHALLENGE);
    response.complete();

    expect(await pending).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(workflow.hasPendingChallenge()).toBe(false);
  });

  it('invalidates an issued challenge after a generation change', async () => {
    initializeAnonymous();

    await workflow.requestChallenge();

    state.clearSession();

    expect(workflow.hasPendingChallenge()).toBe(false);
  });

  it('rejects concurrent challenge requests', async () => {
    initializeAnonymous();

    const response = new Subject<typeof CHALLENGE>();

    api.googleChallenge.mockReturnValue(response);

    const first = workflow.requestChallenge();

    expect(await workflow.requestChallenge()).toEqual({
      kind: 'BUSY',
    });

    expect(api.googleChallenge).toHaveBeenCalledTimes(1);

    response.next(CHALLENGE);
    response.complete();

    expect((await first).kind).toBe('CHALLENGE_READY');
  });

  it('rejects requests during another exclusive session operation', async () => {
    initializeAnonymous();

    let release!: () => void;

    const blocker = session.runExclusiveSessionOperation(
      () => new Promise<void>((resolve) => {
        release = resolve;
      }),
    );

    expect(await workflow.requestChallenge()).toEqual({
      kind: 'BUSY',
    });

    expect(api.googleChallenge).not.toHaveBeenCalled();

    release();
    await blocker;
  });

  it.each([
    [400, 'INVALID_REQUEST'],
    [401, 'INVALID_CREDENTIALS'],
    [403, 'FORBIDDEN'],
    [409, 'CONFLICT'],
    [429, 'RATE_LIMITED'],
    [0, 'UNAVAILABLE'],
    [500, 'UNAVAILABLE'],
    [503, 'UNAVAILABLE'],
  ])('sanitizes HTTP status %s as %s', async (status, kind) => {
    initializeAnonymous();

    api.googleChallenge.mockReturnValue(
      throwError(() => new HttpErrorResponse({
        status: Number(status),
        error: { privateDetails: 'must-not-be-exposed' },
      })),
    );

    expect(await workflow.requestChallenge()).toEqual({
      kind,
    });

    expect(workflow.hasPendingChallenge()).toBe(false);
    expect(session.isExclusiveOperationPending()).toBe(false);
    expect(api.googleChallenge).toHaveBeenCalledTimes(1);
  });

  it.each([
    null,
    undefined,
    {},
    { ...CHALLENGE, nonce: '' },
    { ...CHALLENGE, expiresAt: 'invalid' },
    { ...CHALLENGE, unexpected: true },
  ])('rejects malformed response %j', async (response) => {
    initializeAnonymous();

    api.googleChallenge.mockReturnValue(of(response));

    expect(await workflow.requestChallenge()).toEqual({
      kind: 'INVALID_RESPONSE',
    });

    expect(workflow.hasPendingChallenge()).toBe(false);
  });

  it('sanitizes unexpected transport errors', async () => {
    initializeAnonymous();

    api.googleChallenge.mockImplementation(() => {
      throw new Error('private transport details');
    });

    expect(await workflow.requestChallenge()).toEqual({
      kind: 'UNAVAILABLE',
    });
  });

  it('clears an older challenge when a replacement fails', async () => {
    initializeAnonymous();

    await workflow.requestChallenge();

    api.googleChallenge.mockReturnValue(
      throwError(() => new HttpErrorResponse({
        status: 503,
      })),
    );

    expect(await workflow.requestChallenge()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(workflow.hasPendingChallenge()).toBe(false);
  });

  it('allows an explicitly requested retry after failure', async () => {
    initializeAnonymous();

    api.googleChallenge.mockReturnValueOnce(
      throwError(() => new HttpErrorResponse({
        status: 503,
      })),
    );

    expect((await workflow.requestChallenge()).kind)
      .toBe('UNAVAILABLE');

    expect((await workflow.requestChallenge()).kind)
      .toBe('CHALLENGE_READY');

    expect(api.googleChallenge).toHaveBeenCalledTimes(2);
  });

  describe('Scoped Google challenge ownership', () => {
    it('allows the matching owner to cancel its challenge', async () => {
      initializeAnonymous();
      const owner = Symbol('owner');

      expect((await workflow.requestChallenge(owner)).kind)
        .toBe('CHALLENGE_READY');

      expect(workflow.cancelOwnedAttempt(owner)).toBe(true);
      expect(workflow.hasPendingChallenge()).toBe(false);
      expect(workflow.cancelOwnedAttempt(owner)).toBe(false);
    });

    it('does not allow another owner to cancel a challenge', async () => {
      initializeAnonymous();
      const owner = Symbol('owner');
      const other = Symbol('owner');

      await workflow.requestChallenge(owner);

      expect(workflow.cancelOwnedAttempt(other)).toBe(false);
      expect(workflow.hasPendingChallenge()).toBe(true);
      expect(workflow.cancelOwnedAttempt(owner)).toBe(true);
    });

    it('does not allow an obsolete owner to cancel a newer challenge', async () => {
      initializeAnonymous();
      const first = Symbol('first');
      const second = Symbol('second');

      await workflow.requestChallenge(first);
      await workflow.requestChallenge(second);

      expect(workflow.cancelOwnedAttempt(first)).toBe(false);
      expect(workflow.hasPendingChallenge()).toBe(true);
      expect(workflow.cancelOwnedAttempt(second)).toBe(true);
    });

    it('protects an unowned challenge from scoped cancellation', async () => {
      initializeAnonymous();

      await workflow.requestChallenge();

      expect(workflow.cancelOwnedAttempt(Symbol('other')))
        .toBe(false);
      expect(workflow.hasPendingChallenge()).toBe(true);
    });

    it('clears ownership during explicit global cancellation', async () => {
      initializeAnonymous();
      const owner = Symbol('owner');

      await workflow.requestChallenge(owner);
      workflow.cancel();

      expect(workflow.cancelOwnedAttempt(owner)).toBe(false);
      expect(workflow.hasPendingChallenge()).toBe(false);
    });

    it('rejects invalid ownership without replacing an existing challenge', async () => {
      initializeAnonymous();
      const owner = Symbol('owner');

      await workflow.requestChallenge(owner);

      expect(await workflow.requestChallenge(
        'invalid' as unknown as symbol,
      )).toEqual({ kind: 'INVALID_REQUEST' });

      expect(api.googleChallenge).toHaveBeenCalledTimes(1);
      expect(workflow.hasPendingChallenge()).toBe(true);
      expect(workflow.cancelOwnedAttempt(owner)).toBe(true);
    });

    it('protects a pending challenge from cancellation by a busy caller', async () => {
      initializeAnonymous();
      const owner = Symbol('owner');
      const other = Symbol('other');
      const response = new Subject<typeof CHALLENGE>();

      api.googleChallenge.mockReturnValue(response);

      const pending = workflow.requestChallenge(owner);

      expect(await workflow.requestChallenge(other))
        .toEqual({ kind: 'BUSY' });

      expect(workflow.cancelOwnedAttempt(other)).toBe(false);

      response.next(CHALLENGE);
      response.complete();

      expect((await pending).kind).toBe('CHALLENGE_READY');
      expect(workflow.hasPendingChallenge()).toBe(true);
      expect(workflow.cancelOwnedAttempt(owner)).toBe(true);
    });

    it('invalidates an in-flight challenge when its owner cancels', async () => {
      initializeAnonymous();
      const owner = Symbol('owner');
      const response = new Subject<typeof CHALLENGE>();

      api.googleChallenge.mockReturnValue(response);

      const pending = workflow.requestChallenge(owner);

      expect(workflow.cancelOwnedAttempt(owner)).toBe(true);

      response.next(CHALLENGE);
      response.complete();

      expect(await pending).toEqual({ kind: 'SUPERSEDED' });
      expect(workflow.hasPendingChallenge()).toBe(false);
    });

    it('does not transfer ownership when an unrelated caller is busy', async () => {
      initializeAnonymous();
      const owner = Symbol('owner');
      const other = Symbol('other');

      await workflow.requestChallenge(owner);

      const result = await session.runExclusiveSessionOperation(
        async () => {
          expect(await workflow.requestChallenge(other))
            .toEqual({ kind: 'BUSY' });

          expect(workflow.cancelOwnedAttempt(other)).toBe(false);
          expect(workflow.hasPendingChallenge()).toBe(true);
          return true;
        },
      );

      expect(result.kind).toBe('COMPLETED');
      expect(workflow.cancelOwnedAttempt(owner)).toBe(true);
    });
  });

});
