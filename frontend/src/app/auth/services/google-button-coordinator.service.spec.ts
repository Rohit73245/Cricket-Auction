import { AuthRecoveryService } from './auth-recovery.service';
import { BrowserRevocationRestriction } from '../coordination/browser-revocation-restriction.service';
import { TestBed } from '@angular/core/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  GOOGLE_CLIENT_ID,
} from '../config/google-sdk.config';

import {
  AuthStateService,
} from '../state/auth-state.service';

import {
  AuthStartupService,
} from './auth-startup.service';

import {
  GoogleSdkLoaderService,
  type GoogleIdentityApi,
  type GoogleIdentityConfiguration,
} from './google-sdk-loader.service';

import {
  GoogleButtonRendererService,
} from './google-button-renderer.service';

import {
  GoogleAuthWorkflowService,
  type GoogleChallengeResult,
  type GoogleAuthenticationResult,
} from './google-auth-workflow.service';

import {
  GoogleButtonCoordinatorService,
} from './google-button-coordinator.service';

const CLIENT_ID =
  '123456789-fixture.apps.googleusercontent.com';

const NONCE = 'A'.repeat(43);

const NOW = Date.parse('2026-12-12T10:00:00.000Z');

function deferred<T>() {
  let resolve!: (value: T) => void;

  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });

  return { promise, resolve };
}

describe('GoogleButtonCoordinatorService', () => {
  let parent: HTMLElement;

  let coordinator: GoogleButtonCoordinatorService;

  let configuration: GoogleIdentityConfiguration | null;

  let generation: number;

  let status: string;

  const api: GoogleIdentityApi = {
    initialize: vi.fn<GoogleIdentityApi['initialize']>(),
    renderButton: vi.fn<GoogleIdentityApi['renderButton']>(),
    cancel: vi.fn<GoogleIdentityApi['cancel']>(),
  };

  const startup = {
    initialize: vi.fn(),
  };

  const state = {
    status: vi.fn(),
    getGeneration: vi.fn(),
    isCurrentGeneration: vi.fn(),
  };

  const loader = {
    load: vi.fn(),
  };

  const renderer = {
    render: vi.fn(),
    clear: vi.fn(),
  };

  const workflow = {
    requestChallenge: vi.fn(),
    authenticate: vi.fn(),
    hasPendingChallenge: vi.fn(),
    getPendingEnrollment: vi.fn(),
    cancel: vi.fn(),

    cancelOwnedAttempt: vi.fn().mockReturnValue(true),
  };

  const onResult =
    vi.fn<(result: GoogleAuthenticationResult) => void>();

  function challenge(): GoogleChallengeResult {
    return {
      kind: 'CHALLENGE_READY',
      nonce: NONCE,
      expiresAt: new Date(NOW + 300_000).toISOString(),
    };
  }

  function setup(clientId = CLIENT_ID) {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: GOOGLE_CLIENT_ID,
          useValue: clientId,
        },
        {
          provide: AuthStartupService,
          useValue: startup,
        },
        {
          provide: AuthStateService,
          useValue: state,
        },
        {
          provide: GoogleSdkLoaderService,
          useValue: loader,
        },
        {
          provide: GoogleButtonRendererService,
          useValue: renderer,
        },
        {
          provide: GoogleAuthWorkflowService,
          useValue: workflow,
        },
      ],
    });

    coordinator = TestBed.inject(
      GoogleButtonCoordinatorService,
    );

    return coordinator;
  }

  function mount() {
    return coordinator.mount({
      parent,
      theme: 'light',
      width: 320,
      onResult,
    });
  }

  function callback(credential = 'fixture.header.signature') {
    if (configuration === null) {
      throw new Error('SDK not initialized');
    }

    configuration.callback({ credential });
  }

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);

    configuration = null;
    generation = 1;
    status = 'ANONYMOUS';

    parent = document.createElement('div');
    document.body.appendChild(parent);

    startup.initialize.mockResolvedValue({
      kind: 'ANONYMOUS',
    });

    state.status.mockImplementation(() => status);

    state.getGeneration.mockImplementation(
      () => generation,
    );

    state.isCurrentGeneration.mockImplementation(
      (value: number) => value === generation,
    );

    loader.load.mockResolvedValue({
      kind: 'READY',
      api,
    });

    vi.mocked(api.initialize).mockImplementation(
      (value) => {
        configuration = value;
      },
    );

    renderer.render.mockReturnValue(true);

    workflow.requestChallenge.mockResolvedValue(
      challenge(),
    );

    workflow.hasPendingChallenge.mockReturnValue(true);

    workflow.getPendingEnrollment.mockReturnValue(null);

    workflow.authenticate.mockResolvedValue({
      kind: 'INVALID_CREDENTIALS',
    });
  });

  afterEach(() => {
    coordinator?.unmount(parent);
    parent.remove();

    vi.clearAllTimers();
    vi.useRealTimers();

    TestBed.resetTestingModule();
  });

  it('starts in IDLE without authentication activity', () => {
    setup();

    expect(coordinator.status()).toBe('IDLE');
    expect(loader.load).not.toHaveBeenCalled();
    expect(workflow.requestChallenge).not.toHaveBeenCalled();
  });

  it('does not load Google without a configured client ID', async () => {
    setup('');

    expect(await mount()).toBe(false);

    expect(coordinator.status()).toBe('NOT_CONFIGURED');

    expect(startup.initialize).not.toHaveBeenCalled();
    expect(loader.load).not.toHaveBeenCalled();
    expect(workflow.requestChallenge).not.toHaveBeenCalled();
  });

  it('rejects a disconnected mount container', async () => {
    setup();
    parent.remove();

    expect(await mount()).toBe(false);
    expect(loader.load).not.toHaveBeenCalled();
  });

  it('waits for startup before loading the SDK', async () => {
    setup();

    const pending = deferred<{ kind: 'ANONYMOUS' }>();

    startup.initialize.mockReturnValue(pending.promise);

    const operation = mount();

    expect(coordinator.status()).toBe('PREPARING');
    expect(loader.load).not.toHaveBeenCalled();

    pending.resolve({ kind: 'ANONYMOUS' });

    expect(await operation).toBe(true);
  });

  it('does not prepare Google for an authenticated user', async () => {
    setup();
    status = 'AUTHENTICATED';

    expect(await mount()).toBe(false);

    expect(loader.load).not.toHaveBeenCalled();
    expect(workflow.requestChallenge).not.toHaveBeenCalled();
  });

  it('does not request a challenge when SDK loading fails', async () => {
    setup();

    loader.load.mockResolvedValue({
      kind: 'LOAD_FAILED',
    });

    expect(await mount()).toBe(false);

    expect(coordinator.status()).toBe('UNAVAILABLE');
    expect(workflow.requestChallenge).not.toHaveBeenCalled();
  });

  it('preserves an existing pending enrollment', async () => {
    setup();

    workflow.getPendingEnrollment.mockReturnValue({
      fullName: 'Fixture User',
      expiresAt: new Date(NOW + 300_000).toISOString(),
    });

    expect(await mount()).toBe(false);

    expect(workflow.requestChallenge).not.toHaveBeenCalled();
    expect(workflow.cancelOwnedAttempt).not.toHaveBeenCalled();
  });

  it('initializes Google with the approved configuration', async () => {
    setup();

    expect(await mount()).toBe(true);

    expect(api.initialize).toHaveBeenCalledExactlyOnceWith({
      client_id: CLIENT_ID,
      nonce: NONCE,
      auto_select: false,
      ux_mode: 'popup',
      callback: expect.any(Function),
    });

    expect(renderer.render).toHaveBeenCalledWith(
      api,
      parent,
      'light',
      320,
    );

    expect(coordinator.status()).toBe('READY');
  });

  it('rejects duplicate simultaneous mounts', async () => {
    setup();

    expect(await mount()).toBe(true);
    expect(await mount()).toBe(false);

    expect(workflow.requestChallenge).toHaveBeenCalledTimes(1);
    expect(api.initialize).toHaveBeenCalledTimes(1);
  });

  it('rejects an expired challenge before rendering', async () => {
    setup();

    workflow.requestChallenge.mockResolvedValue({
      ...challenge(),
      expiresAt: new Date(NOW).toISOString(),
    });

    expect(await mount()).toBe(false);

    expect(coordinator.status()).toBe('EXPIRED');
    expect(api.initialize).not.toHaveBeenCalled();
    expect(renderer.render).not.toHaveBeenCalled();
  });

  it('expires the button without requesting another challenge', async () => {
    setup();

    expect(await mount()).toBe(true);

    await vi.advanceTimersByTimeAsync(299_999);

    expect(coordinator.status()).toBe('READY');

    await vi.advanceTimersByTimeAsync(1);

    expect(coordinator.status()).toBe('EXPIRED');

    expect(workflow.requestChallenge).toHaveBeenCalledTimes(1);
    expect(renderer.clear).toHaveBeenCalled();
  });

  it('rerenders the theme without replacing the challenge', async () => {
    setup();

    expect(await mount()).toBe(true);

    expect(
      coordinator.rerender(parent, 'dark', 300),
    ).toBe(true);

    expect(renderer.render).toHaveBeenLastCalledWith(
      api,
      parent,
      'dark',
      300,
    );

    expect(api.initialize).toHaveBeenCalledTimes(1);
    expect(workflow.requestChallenge).toHaveBeenCalledTimes(1);
  });

  it('cleans up when SDK initialization throws', async () => {
    setup();

    vi.mocked(api.initialize).mockImplementation(() => {
      throw new Error('SDK initialization failure');
    });

    expect(await mount()).toBe(false);

    expect(coordinator.status()).toBe('UNAVAILABLE');
    expect(workflow.cancelOwnedAttempt).toHaveBeenCalledTimes(1);
    expect(renderer.clear).toHaveBeenCalled();
  });

  it('cleans up when button rendering fails', async () => {
    setup();

    renderer.render.mockReturnValue(false);

    expect(await mount()).toBe(false);

    expect(coordinator.status()).toBe('UNAVAILABLE');
    expect(workflow.cancelOwnedAttempt).toHaveBeenCalledTimes(1);
  });

  it('accepts only one credential callback', async () => {
    setup();

    const pending = deferred<GoogleAuthenticationResult>();

    workflow.authenticate.mockReturnValue(pending.promise);

    expect(await mount()).toBe(true);

    callback();
    callback();

    expect(coordinator.status()).toBe('AUTHENTICATING');

    expect(workflow.authenticate).toHaveBeenCalledExactlyOnceWith(
      'fixture.header.signature',
      NONCE,
    );

    pending.resolve({ kind: 'INVALID_CREDENTIALS' });

    await Promise.resolve();

    expect(onResult).toHaveBeenCalledTimes(1);
  });

  it('rejects callbacks from an obsolete generation', async () => {
    setup();

    expect(await mount()).toBe(true);

    generation += 1;

    callback();

    expect(workflow.authenticate).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();
  });

  it('ignores a callback after unmounting', async () => {
    setup();

    expect(await mount()).toBe(true);

    coordinator.unmount(parent);

    callback();

    expect(coordinator.status()).toBe('IDLE');
    expect(workflow.authenticate).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();
  });

  it('does not deliver an obsolete authentication result', async () => {
    setup();

    const pending = deferred<GoogleAuthenticationResult>();

    workflow.authenticate.mockReturnValue(pending.promise);

    expect(await mount()).toBe(true);

    callback();

    coordinator.unmount(parent);

    pending.resolve({ kind: 'SUPERSEDED' });

    await Promise.resolve();

    expect(onResult).not.toHaveBeenCalled();
    expect(coordinator.status()).toBe('IDLE');
  });

  it('does not load the SDK after unmounting during startup', async () => {
    setup();

    const pending = deferred<{ kind: 'ANONYMOUS' }>();

    startup.initialize.mockReturnValue(pending.promise);

    const operation = mount();

    coordinator.unmount(parent);

    pending.resolve({ kind: 'ANONYMOUS' });

    expect(await operation).toBe(false);
    expect(loader.load).not.toHaveBeenCalled();
  });

  it('does not leave an expiry timer after unmounting', async () => {
    setup();

    expect(await mount()).toBe(true);

    coordinator.unmount(parent);

    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(300_000);

    expect(coordinator.status()).toBe('IDLE');
  });

  it('invalidates a challenge request abandoned during navigation', async () => {
    setup();

    const pending = deferred<GoogleChallengeResult>();

    workflow.requestChallenge.mockReturnValue(pending.promise);

    const operation = mount();

    await vi.waitFor(() => {
      expect(workflow.requestChallenge).toHaveBeenCalledTimes(1);
    });

    coordinator.unmount(parent);

    expect(workflow.cancelOwnedAttempt).toHaveBeenCalledTimes(1);
    expect(coordinator.status()).toBe('IDLE');

    pending.resolve({ kind: 'SUPERSEDED' });

    expect(await operation).toBe(false);
    expect(api.initialize).not.toHaveBeenCalled();
    expect(renderer.render).not.toHaveBeenCalled();
  });

  it('blocks remounting until an abandoned challenge settles', async () => {
    setup();

    const pending = deferred<GoogleChallengeResult>();

    workflow.requestChallenge.mockReturnValueOnce(
      pending.promise,
    );

    const operation = mount();

    await vi.waitFor(() => {
      expect(workflow.requestChallenge).toHaveBeenCalledTimes(1);
    });

    coordinator.unmount(parent);

    expect(await mount()).toBe(false);
    expect(workflow.requestChallenge).toHaveBeenCalledTimes(1);

    pending.resolve({ kind: 'SUPERSEDED' });

    expect(await operation).toBe(false);

    expect(await mount()).toBe(true);
    expect(workflow.requestChallenge).toHaveBeenCalledTimes(2);
    expect(api.initialize).toHaveBeenCalledTimes(1);
  });

  it('releases the challenge barrier after a rejected request', async () => {
    setup();

    let reject!: (reason: Error) => void;

    const pending = new Promise<GoogleChallengeResult>(
      (_, fail) => {
        reject = fail;
      },
    );

    workflow.requestChallenge.mockReturnValueOnce(pending);

    const operation = mount();

    await vi.waitFor(() => {
      expect(workflow.requestChallenge).toHaveBeenCalledTimes(1);
    });

    coordinator.unmount(parent);

    expect(await mount()).toBe(false);

    reject(new Error('Request failed'));

    expect(await operation).toBe(false);

    expect(await mount()).toBe(true);
  });

  it('blocks remounting while abandoned authentication settles', async () => {
    setup();

    const pending = deferred<GoogleAuthenticationResult>();

    workflow.authenticate.mockReturnValueOnce(pending.promise);

    expect(await mount()).toBe(true);

    callback();

    coordinator.unmount(parent);

    expect(await mount()).toBe(false);
    expect(workflow.requestChallenge).toHaveBeenCalledTimes(1);

    pending.resolve({ kind: 'SUPERSEDED' });

    await pending.promise;
    await Promise.resolve();

    expect(await mount()).toBe(true);
    expect(workflow.requestChallenge).toHaveBeenCalledTimes(2);
    expect(onResult).not.toHaveBeenCalled();
  });

  it('ignores callbacks belonging to a previous mount', async () => {
    setup();

    expect(await mount()).toBe(true);

    if (configuration === null) {
      throw new Error('Missing SDK configuration');
    }

    const oldCallback = configuration.callback;

    coordinator.unmount(parent);

    expect(await mount()).toBe(true);

    oldCallback({
      credential: 'obsolete.header.signature',
    });

    expect(workflow.authenticate).not.toHaveBeenCalled();

    expect(coordinator.status()).toBe('READY');
  });

  it('preserves successful enrollment during navigation', async () => {
    setup();

    const result = {
      kind: 'REGISTRATION_REQUIRED',
      enrollmentIdentity: Symbol('fixture-enrollment'),
      fullName: 'Fixture User',
      expiresAt: new Date(NOW + 300_000).toISOString(),
    };

    workflow.authenticate.mockResolvedValue(result);

    onResult.mockImplementation(() => {
      coordinator.unmount(parent);
    });

    expect(await mount()).toBe(true);

    callback();

    await Promise.resolve();

    expect(onResult).toHaveBeenCalledExactlyOnceWith(result);
    expect(workflow.cancelOwnedAttempt).not.toHaveBeenCalled();
    expect(coordinator.status()).toBe('IDLE');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves enrollment when the Google name is missing', async () => {
    setup();

    const result = {
      kind: 'REGISTRATION_REQUIRED',
      enrollmentIdentity: Symbol('fixture-enrollment'),
      fullName: null,
      expiresAt: new Date(NOW + 300_000).toISOString(),
    };

    workflow.authenticate.mockResolvedValue(result);

    expect(await mount()).toBe(true);

    callback();

    await Promise.resolve();

    expect(coordinator.status()).toBe('COMPLETED');
    expect(onResult).toHaveBeenCalledExactlyOnceWith(result);

    coordinator.unmount(parent);

    expect(workflow.cancelOwnedAttempt).not.toHaveBeenCalled();
  });

  it('does not cancel a completed authenticated session', async () => {
    setup();

    const result = {
      kind: 'AUTHENTICATED',
      sessionLifecycleId: 1,
      account: {
        id: '11111111-1111-4111-8111-111111111111',
        username: 'fixture.user',
        fullName: 'Fixture User',
      },
    };

    workflow.authenticate.mockImplementation(async () => {
      generation += 1;
      status = 'AUTHENTICATED';
      return result;
    });

    expect(await mount()).toBe(true);

    callback();

    await Promise.resolve();

    expect(coordinator.status()).toBe('COMPLETED');
    expect(onResult).toHaveBeenCalledExactlyOnceWith(result);

    coordinator.unmount(parent);

    expect(workflow.cancelOwnedAttempt).not.toHaveBeenCalled();
    expect(coordinator.status()).toBe('IDLE');
  });

  it('ignores duplicate callbacks after enrollment succeeds', async () => {
    setup();

    workflow.authenticate.mockResolvedValue({
      kind: 'REGISTRATION_REQUIRED',
      enrollmentIdentity: Symbol('fixture-enrollment'),
      fullName: 'Fixture User',
      expiresAt: new Date(NOW + 300_000).toISOString(),
    });

    expect(await mount()).toBe(true);

    callback();

    await Promise.resolve();

    callback();

    expect(workflow.authenticate).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(workflow.cancelOwnedAttempt).not.toHaveBeenCalled();
  });

  it('preserves completed enrollment if presentation throws', async () => {
    setup();

    workflow.authenticate.mockResolvedValue({
      kind: 'REGISTRATION_REQUIRED',
      enrollmentIdentity: Symbol('fixture-enrollment'),
      fullName: 'Fixture User',
      expiresAt: new Date(NOW + 300_000).toISOString(),
    });

    onResult.mockImplementation(() => {
      throw new Error('Presentation failure');
    });

    expect(await mount()).toBe(true);

    callback();

    await Promise.resolve();

    expect(coordinator.status()).toBe('COMPLETED');

    coordinator.unmount(parent);

    expect(workflow.cancelOwnedAttempt).not.toHaveBeenCalled();
  });

  it('does not expire an already completed enrollment handoff', async () => {
    setup();

    workflow.authenticate.mockResolvedValue({
      kind: 'REGISTRATION_REQUIRED',
      enrollmentIdentity: Symbol('fixture-enrollment'),
      fullName: 'Fixture User',
      expiresAt: new Date(NOW + 300_000).toISOString(),
    });

    expect(await mount()).toBe(true);

    callback();

    await Promise.resolve();

    await vi.advanceTimersByTimeAsync(300_000);

    expect(coordinator.status()).toBe('COMPLETED');
    expect(workflow.cancelOwnedAttempt).not.toHaveBeenCalled();
    expect(workflow.requestChallenge).toHaveBeenCalledTimes(1);
  });

  it('does not replace pending enrollment after successful handoff', async () => {
    setup();

    const result = {
      kind: 'REGISTRATION_REQUIRED',
      enrollmentIdentity: Symbol('fixture-enrollment'),
      fullName: 'Fixture User',
      expiresAt: new Date(NOW + 300_000).toISOString(),
    };

    workflow.authenticate.mockResolvedValue(result);

    expect(await mount()).toBe(true);

    callback();

    await Promise.resolve();

    coordinator.unmount(parent);

    workflow.getPendingEnrollment.mockReturnValue({
      fullName: result.fullName,
      expiresAt: result.expiresAt,
    });

    expect(await mount()).toBe(false);

    expect(workflow.requestChallenge).toHaveBeenCalledTimes(1);
    expect(workflow.cancelOwnedAttempt).not.toHaveBeenCalled();
  });

  it('preserves the cleanup-unconfirmed failure result', async () => {
    setup();

    const result = {
      kind: 'SESSION_CLEANUP_UNCONFIRMED',
    };

    workflow.authenticate.mockResolvedValue(result);

    expect(await mount()).toBe(true);

    callback();

    await Promise.resolve();

    expect(onResult).toHaveBeenCalledExactlyOnceWith(result);
    expect(coordinator.status()).toBe('UNAVAILABLE');
  });

  it('handles a rejected authentication operation', async () => {
    setup();

    workflow.authenticate.mockRejectedValue(
      new Error('Authentication failed'),
    );

    expect(await mount()).toBe(true);

    callback();

    await Promise.resolve();

    expect(onResult).toHaveBeenCalledExactlyOnceWith({
      kind: 'UNAVAILABLE',
    });

    expect(coordinator.status()).toBe('UNAVAILABLE');
    expect(workflow.cancelOwnedAttempt).toHaveBeenCalledTimes(1);
  });

  it('does not initialize another SDK attempt during authentication', async () => {
    setup();

    const pending = deferred<GoogleAuthenticationResult>();

    workflow.authenticate.mockReturnValue(pending.promise);

    expect(await mount()).toBe(true);

    callback();

    expect(await mount()).toBe(false);
    expect(api.initialize).toHaveBeenCalledTimes(1);
    expect(workflow.requestChallenge).toHaveBeenCalledTimes(1);

    pending.resolve({ kind: 'INVALID_CREDENTIALS' });

    await Promise.resolve();
  });

  describe('Scoped coordinator ownership', () => {
    it('assigns a symbol to each challenge request', async () => {
      setup();

      expect(await mount()).toBe(true);

      expect(workflow.requestChallenge)
        .toHaveBeenCalledExactlyOnceWith(expect.any(Symbol));

      expect(workflow.cancel).not.toHaveBeenCalled();
    });

    it('cancels only the owner associated with its mount', async () => {
      setup();

      expect(await mount()).toBe(true);

      const owner = workflow.requestChallenge.mock.calls[0][0];

      coordinator.unmount(parent);

      expect(workflow.cancelOwnedAttempt)
        .toHaveBeenCalledExactlyOnceWith(owner);

      expect(workflow.cancel).not.toHaveBeenCalled();
    });

    it('assigns distinct ownership to successive mounts', async () => {
      setup();

      expect(await mount()).toBe(true);

      const first = workflow.requestChallenge.mock.calls[0][0];

      coordinator.unmount(parent);

      expect(await mount()).toBe(true);

      const second = workflow.requestChallenge.mock.calls[1][0];

      expect(typeof first).toBe('symbol');
      expect(typeof second).toBe('symbol');
      expect(first).not.toBe(second);

      coordinator.unmount(parent);

      expect(workflow.cancelOwnedAttempt.mock.calls)
        .toEqual([[first], [second]]);

      expect(workflow.cancel).not.toHaveBeenCalled();
    });

    it('uses the same ownership identifier on challenge expiry', async () => {
      setup();

      expect(await mount()).toBe(true);

      const owner = workflow.requestChallenge.mock.calls[0][0];

      await vi.advanceTimersByTimeAsync(300_000);

      expect(coordinator.status()).toBe('EXPIRED');

      expect(workflow.cancelOwnedAttempt)
        .toHaveBeenCalledExactlyOnceWith(owner);

      expect(workflow.cancel).not.toHaveBeenCalled();
    });

    it('does not globally cancel after a busy challenge response', async () => {
      setup();

      workflow.requestChallenge.mockResolvedValueOnce({
        kind: 'BUSY',
      });

      expect(await mount()).toBe(false);

      expect(workflow.cancel).not.toHaveBeenCalled();
      expect(workflow.cancelOwnedAttempt).not.toHaveBeenCalled();
    });

    it('uses scoped cancellation when unmounted during preparation', async () => {
      setup();

      const response = deferred<GoogleChallengeResult>();

      workflow.requestChallenge.mockReturnValueOnce(response.promise);

      const pending = mount();

      for (let i = 0; i < 20; i++) {
        if (workflow.requestChallenge.mock.calls.length > 0) {
          break;
        }
        await Promise.resolve();
      }

      expect(workflow.requestChallenge).toHaveBeenCalledTimes(1);

      const owner = workflow.requestChallenge.mock.calls[0][0];

      coordinator.unmount(parent);

      expect(workflow.cancelOwnedAttempt)
        .toHaveBeenCalledExactlyOnceWith(owner);

      response.resolve(challenge());

      expect(await pending).toBe(false);
      expect(workflow.cancel).not.toHaveBeenCalled();
    });

    it('preserves ownership handoff after successful enrollment preparation', async () => {
      setup();

      workflow.authenticate.mockResolvedValueOnce({
        kind: 'REGISTRATION_REQUIRED',
        enrollmentIdentity: Symbol('fixture-enrollment'),
        fullName: 'Google User',
        expiresAt: new Date(NOW + 300_000).toISOString(),
      });

      expect(await mount()).toBe(true);

      callback();

      await vi.advanceTimersByTimeAsync(0);

      expect(coordinator.status()).toBe('COMPLETED');

      coordinator.unmount(parent);

      expect(workflow.cancelOwnedAttempt).not.toHaveBeenCalled();
      expect(workflow.cancel).not.toHaveBeenCalled();

      expect(onResult).toHaveBeenCalledTimes(1);
    });
  });


  describe('shared authentication recovery restriction', () => {
    it('retains only an existing pending challenge during a current startup inspection', async () => {
      setup();

      const pending = deferred<GoogleChallengeResult>();
      workflow.requestChallenge.mockReturnValue(pending.promise);

      expect(coordinator.canRetainPendingChallengeMount()).toBe(false);

      const operation = mount();

      for (let index = 0; index < 5; index += 1) {
        await Promise.resolve();
      }

      expect(workflow.requestChallenge).toHaveBeenCalledTimes(1);

      const restriction = TestBed.inject(BrowserRevocationRestriction);
      const recovery = TestBed.inject(AuthRecoveryService);

      const inspection = restriction.beginStartupInspection(() => 1n);

      expect(recovery.required()).toBe(true);
      expect(coordinator.canRetainPendingChallengeMount()).toBe(true);

      expect(api.initialize).not.toHaveBeenCalled();
      expect(renderer.render).not.toHaveBeenCalled();
      expect(workflow.authenticate).not.toHaveBeenCalled();

      expect(await mount()).toBe(false);

      expect(restriction.confirmStartupInspection(inspection)).toBe(true);
      expect(recovery.required()).toBe(false);
      expect(coordinator.canRetainPendingChallengeMount()).toBe(false);

      pending.resolve(challenge());

      expect(await operation).toBe(true);
      expect(api.initialize).toHaveBeenCalledTimes(1);
      expect(workflow.requestChallenge).toHaveBeenCalledTimes(1);
    });

    it('does not retain a pending mount when independent recovery is required', async () => {
      setup();

      const pending = deferred<GoogleChallengeResult>();
      workflow.requestChallenge.mockReturnValue(pending.promise);

      const operation = mount();

      for (let index = 0; index < 5; index += 1) {
        await Promise.resolve();
      }

      const restriction = TestBed.inject(BrowserRevocationRestriction);
      const recovery = TestBed.inject(AuthRecoveryService);

      const inspection = restriction.beginStartupInspection(() => 1n);

      expect(coordinator.canRetainPendingChallengeMount()).toBe(true);

      recovery.requireRecovery();

      expect(coordinator.canRetainPendingChallengeMount()).toBe(false);

      expect(restriction.confirmStartupInspection(inspection)).toBe(true);
      expect(recovery.required()).toBe(true);

      pending.resolve(challenge());

      expect(await operation).toBe(false);
      expect(api.initialize).not.toHaveBeenCalled();
      expect(workflow.authenticate).not.toHaveBeenCalled();
    });

    it('does not retain a mount after startup inspection invalidation', async () => {
      setup();

      const pending = deferred<GoogleChallengeResult>();
      workflow.requestChallenge.mockReturnValue(pending.promise);

      const operation = mount();

      for (let index = 0; index < 5; index += 1) {
        await Promise.resolve();
      }

      let revision = 1n;

      const restriction = TestBed.inject(BrowserRevocationRestriction);

      restriction.beginStartupInspection(() => revision);

      expect(coordinator.canRetainPendingChallengeMount()).toBe(true);

      revision = 2n;

      expect(coordinator.canRetainPendingChallengeMount()).toBe(false);

      pending.resolve(challenge());

      expect(await operation).toBe(false);
      expect(api.initialize).not.toHaveBeenCalled();
    });

    it('does not retain an obsolete authentication generation', async () => {
      setup();

      const pending = deferred<GoogleChallengeResult>();
      workflow.requestChallenge.mockReturnValue(pending.promise);

      const operation = mount();

      for (let index = 0; index < 5; index += 1) {
        await Promise.resolve();
      }

      const restriction = TestBed.inject(BrowserRevocationRestriction);

      restriction.beginStartupInspection(() => 1n);

      expect(coordinator.canRetainPendingChallengeMount()).toBe(true);

      generation += 1;

      expect(coordinator.canRetainPendingChallengeMount()).toBe(false);

      pending.resolve(challenge());

      expect(await operation).toBe(false);
      expect(api.initialize).not.toHaveBeenCalled();
    });

    it('preserves scoped cancellation during transient inspection', async () => {
      setup();

      const pending = deferred<GoogleChallengeResult>();
      workflow.requestChallenge.mockReturnValue(pending.promise);

      const operation = mount();

      for (let index = 0; index < 5; index += 1) {
        await Promise.resolve();
      }

      const restriction = TestBed.inject(BrowserRevocationRestriction);

      const inspection = restriction.beginStartupInspection(() => 1n);

      expect(coordinator.canRetainPendingChallengeMount()).toBe(true);

      const owner = workflow.requestChallenge.mock.calls[0][0];

      coordinator.unmount(parent);

      expect(workflow.cancelOwnedAttempt).toHaveBeenCalledWith(owner);
      expect(coordinator.canRetainPendingChallengeMount()).toBe(false);

      expect(restriction.confirmStartupInspection(inspection)).toBe(true);

      pending.resolve(challenge());

      expect(await operation).toBe(false);
      expect(api.initialize).not.toHaveBeenCalled();
    });

    it('blocks mounting before any startup or SDK work', async () => {
      setup();

      TestBed.inject(AuthRecoveryService).requireRecovery();

      expect(await mount()).toBe(false);
      expect(startup.initialize).not.toHaveBeenCalled();
      expect(loader.load).not.toHaveBeenCalled();
      expect(workflow.requestChallenge).not.toHaveBeenCalled();
      expect(workflow.authenticate).not.toHaveBeenCalled();
      expect(onResult).not.toHaveBeenCalled();
    });

    it('blocks SDK loading when recovery begins during startup', async () => {
      setup();

      const pending = deferred<{ kind: 'ANONYMOUS' }>();

      startup.initialize.mockReturnValue(pending.promise);

      const operation = mount();

      expect(coordinator.status()).toBe('PREPARING');

      TestBed.inject(AuthRecoveryService).requireRecovery();

      pending.resolve({ kind: 'ANONYMOUS' });

      expect(await operation).toBe(false);
      expect(loader.load).not.toHaveBeenCalled();
      expect(workflow.requestChallenge).not.toHaveBeenCalled();
      expect(workflow.authenticate).not.toHaveBeenCalled();
      expect(onResult).not.toHaveBeenCalled();
    });

    it('blocks challenge preparation when recovery begins during SDK loading', async () => {
      setup();

      const pending = deferred<{
        kind: 'READY';
        api: GoogleIdentityApi;
      }>();

      loader.load.mockReturnValue(pending.promise);

      const operation = mount();

      await Promise.resolve();

      expect(loader.load).toHaveBeenCalledTimes(1);

      TestBed.inject(AuthRecoveryService).requireRecovery();

      pending.resolve({ kind: 'READY', api });

      expect(await operation).toBe(false);
      expect(workflow.requestChallenge).not.toHaveBeenCalled();
      expect(workflow.authenticate).not.toHaveBeenCalled();
      expect(onResult).not.toHaveBeenCalled();
    });

    it('rejects a challenge completed after recovery becomes required', async () => {
      setup();

      const pending = deferred<GoogleChallengeResult>();

      workflow.requestChallenge.mockReturnValue(pending.promise);

      const operation = mount();

      for (let index = 0; index < 5; index += 1) {
        await Promise.resolve();
      }

      expect(workflow.requestChallenge).toHaveBeenCalledTimes(1);

      TestBed.inject(AuthRecoveryService).requireRecovery();

      pending.resolve({
        kind: 'CHALLENGE_READY',
        nonce: NONCE,
        expiresAt: new Date(NOW + 300_000).toISOString(),
      });

      expect(await operation).toBe(false);
      expect(api.initialize).not.toHaveBeenCalled();
      expect(workflow.authenticate).not.toHaveBeenCalled();
      expect(onResult).not.toHaveBeenCalled();
      expect(coordinator.status()).toBe('UNAVAILABLE');
    });

    it('rejects rerendering after recovery becomes required', async () => {
      setup();

      expect(await mount()).toBe(true);

      TestBed.inject(AuthRecoveryService).requireRecovery();

      expect(
        coordinator.rerender(parent, 'dark', 320),
      ).toBe(false);

      expect(coordinator.status()).toBe('UNAVAILABLE');
      expect(workflow.authenticate).not.toHaveBeenCalled();
      expect(onResult).not.toHaveBeenCalled();
    });

    it('rejects an already-rendered Google credential callback during recovery', async () => {
      setup();

      expect(await mount()).toBe(true);

      TestBed.inject(AuthRecoveryService).requireRecovery();

      callback();

      await Promise.resolve();

      expect(workflow.authenticate).not.toHaveBeenCalled();
      expect(onResult).not.toHaveBeenCalled();
      expect(coordinator.status()).toBe('UNAVAILABLE');

      expect(await mount()).toBe(false);
      expect(TestBed.inject(AuthRecoveryService).required()).toBe(true);
    });
  });

});
