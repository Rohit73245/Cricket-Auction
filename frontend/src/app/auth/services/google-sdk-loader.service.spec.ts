import { DOCUMENT } from '@angular/common';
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
  GOOGLE_IDENTITY_SCRIPT_URL,
} from '../config/google-sdk.config';

import {
  GoogleSdkLoaderService,
  type GoogleIdentityApi,
} from './google-sdk-loader.service';

const VALID_ID =
  '123456789012-test.apps.googleusercontent.com';

describe('Google SDK loader security and lifecycle', () => {
  let doc: Document;
  let browser: Window;
  let api: GoogleIdentityApi;

  let append: ReturnType<typeof vi.fn>;
  let scripts: HTMLScriptElement[];

  let globalState: {
    google?: {
      accounts?: {
        id?: unknown;
      };
    };
  };

  beforeEach(() => {
    vi.useFakeTimers();

    doc = document.implementation.createHTMLDocument(
      'Google SDK loader test',
    );

    globalState = {};

    browser = {
      setTimeout: (
        handler: TimerHandler,
        timeout?: number,
      ) => window.setTimeout(handler, timeout),

      clearTimeout: (
        timer?: number,
      ) => window.clearTimeout(timer),
    } as unknown as Window;

    Object.defineProperty(browser, 'google', {
      configurable: true,
      get: () => globalState.google,
    });

    Object.defineProperty(doc, 'defaultView', {
      configurable: true,
      value: browser,
    });

    api = {
      initialize: vi.fn(),
      renderButton: vi.fn(),
      cancel: vi.fn(),
    };

    scripts = [];

    append = vi.fn((script: HTMLScriptElement) => {
      scripts.push(script);

      return script;
    });

    vi.spyOn(doc.head, 'appendChild')
      .mockImplementation(
        append as typeof doc.head.appendChild,
      );
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  function service(
    clientId: unknown = VALID_ID,
  ): GoogleSdkLoaderService {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: DOCUMENT,
          useValue: doc,
        },
        {
          provide: GOOGLE_CLIENT_ID,
          useValue: clientId,
        },
      ],
    });

    return TestBed.inject(GoogleSdkLoaderService);
  }

  function installApi(
    candidate: unknown = api,
  ): void {
    globalState.google = {
      accounts: {
        id: candidate,
      },
    };
  }

  async function insertedScript():
    Promise<HTMLScriptElement> {
    await Promise.resolve();

    expect(scripts.length).toBeGreaterThan(0);

    return scripts[scripts.length - 1];
  }

  it('does not load the SDK when instantiated', () => {
    service();

    expect(append).not.toHaveBeenCalled();
  });

  it.each([
    '',
    'invalid-client',
    'https://example.com',
    VALID_ID + '\n',
    null,
    123,
    {},
  ])('rejects invalid configuration %#', async value => {
    const loader = service(value);

    expect(loader.isConfigured()).toBe(false);

    expect(await loader.load()).toEqual({
      kind: 'NOT_CONFIGURED',
    });

    expect(append).not.toHaveBeenCalled();
  });

  it('recognizes structurally valid configuration', () => {
    expect(service().isConfigured()).toBe(true);

    expect(append).not.toHaveBeenCalled();
  });

  it('rejects an unavailable browser', async () => {
    Object.defineProperty(doc, 'defaultView', {
      configurable: true,
      value: null,
    });

    expect(await service().load()).toEqual({
      kind: 'BROWSER_UNAVAILABLE',
    });

    expect(append).not.toHaveBeenCalled();
  });

  it('rejects a document without a head', async () => {
    Object.defineProperty(doc, 'head', {
      configurable: true,
      value: null,
    });

    expect(await service().load()).toEqual({
      kind: 'BROWSER_UNAVAILABLE',
    });

    expect(append).not.toHaveBeenCalled();
  });

  it('loads only the official asynchronous SDK script',
    async () => {
      const pending = service().load();
      const script = await insertedScript();

      expect(script.src).toBe(
        GOOGLE_IDENTITY_SCRIPT_URL,
      );

      expect(script.async).toBe(true);
      expect(append).toHaveBeenCalledTimes(1);

      installApi();

      script.dispatchEvent(new Event('load'));

      expect(await pending).toEqual({
        kind: 'READY',
        api,
      });
    },
  );

  it('shares concurrent loading requests', async () => {
    const loader = service();

    const first = loader.load();
    const second = loader.load();
    const third = loader.load();

    expect(first).toBe(second);
    expect(second).toBe(third);

    const script = await insertedScript();

    expect(append).toHaveBeenCalledTimes(1);

    installApi();

    script.dispatchEvent(new Event('load'));

    const results = await Promise.all([
      first,
      second,
      third,
    ]);

    expect(results[0]).toBe(results[1]);
    expect(results[1]).toBe(results[2]);
    expect(results[0].kind).toBe('READY');
  });

  it('reuses a successfully loaded SDK', async () => {
    const loader = service();

    const pending = loader.load();
    const script = await insertedScript();

    installApi();

    script.dispatchEvent(new Event('load'));

    const first = await pending;
    const second = await loader.load();

    expect(first).toBe(second);
    expect(append).toHaveBeenCalledTimes(1);
  });

  it('never initiates authentication during loading',
    async () => {
      const pending = service().load();
      const script = await insertedScript();

      installApi();

      script.dispatchEvent(new Event('load'));

      expect((await pending).kind).toBe('READY');

      expect(api.initialize).not.toHaveBeenCalled();
      expect(api.renderButton).not.toHaveBeenCalled();
      expect(api.cancel).not.toHaveBeenCalled();
    },
  );

  it('returns a frozen success result', async () => {
    const pending = service().load();
    const script = await insertedScript();

    installApi();

    script.dispatchEvent(new Event('load'));

    expect(Object.isFrozen(await pending)).toBe(true);
  });

  it('handles network failure and removes the failed script',
    async () => {
      const pending = service().load();
      const script = await insertedScript();

      const remove = vi.spyOn(script, 'remove');

      script.dispatchEvent(new Event('error'));

      expect(await pending).toEqual({
        kind: 'LOAD_FAILED',
      });

      expect(remove).toHaveBeenCalledTimes(1);
    },
  );

  it('allows explicit retry after a network failure',
    async () => {
      const loader = service();

      const first = loader.load();
      const failed = await insertedScript();

      failed.dispatchEvent(new Event('error'));

      expect((await first).kind).toBe('LOAD_FAILED');

      const second = loader.load();
      const retried = await insertedScript();

      expect(retried).not.toBe(failed);
      expect(append).toHaveBeenCalledTimes(2);

      installApi();

      retried.dispatchEvent(new Event('load'));

      expect((await second).kind).toBe('READY');
    },
  );

  it('times out after fifteen seconds', async () => {
    const pending = service().load();
    const script = await insertedScript();

    const remove = vi.spyOn(script, 'remove');

    let completed = false;

    void pending.then(() => {
      completed = true;
    });

    await vi.advanceTimersByTimeAsync(14_999);

    expect(completed).toBe(false);

    await vi.advanceTimersByTimeAsync(1);

    expect(await pending).toEqual({
      kind: 'TIMEOUT',
    });

    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('clears the timeout after successful loading',
    async () => {
      const pending = service().load();
      const script = await insertedScript();

      const remove = vi.spyOn(script, 'remove');

      installApi();

      script.dispatchEvent(new Event('load'));

      expect((await pending).kind).toBe('READY');

      await vi.advanceTimersByTimeAsync(30_000);

      expect(remove).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('ignores a late load event after timeout', async () => {
    const pending = service().load();
    const script = await insertedScript();

    await vi.advanceTimersByTimeAsync(15_000);

    expect((await pending).kind).toBe('TIMEOUT');

    installApi();

    script.dispatchEvent(new Event('load'));

    expect((await pending).kind).toBe('TIMEOUT');
    expect(api.initialize).not.toHaveBeenCalled();
  });

  it('blocks retry after timeout even before a late SDK appears',
    async () => {
      const loader = service();

      const first = loader.load();
      const script = await insertedScript();

      await vi.advanceTimersByTimeAsync(15_000);

      expect((await first).kind).toBe('TIMEOUT');

      expect(await loader.load()).toEqual({
        kind: 'SCRIPT_CONFLICT',
      });

      expect(append).toHaveBeenCalledTimes(1);

      installApi();

      script.dispatchEvent(new Event('load'));

      expect(await loader.load()).toEqual({
        kind: 'SCRIPT_CONFLICT',
      });

      expect(append).toHaveBeenCalledTimes(1);
      expect(api.initialize).not.toHaveBeenCalled();
      expect(api.renderButton).not.toHaveBeenCalled();
    },
  );

  it('blocks all concurrent retry attempts after timeout',
    async () => {
      const loader = service();

      const pending = loader.load();

      await insertedScript();

      await vi.advanceTimersByTimeAsync(15_000);

      expect((await pending).kind).toBe('TIMEOUT');

      const results = await Promise.all([
        loader.load(),
        loader.load(),
        loader.load(),
      ]);

      expect(results).toEqual([
        { kind: 'SCRIPT_CONFLICT' },
        { kind: 'SCRIPT_CONFLICT' },
        { kind: 'SCRIPT_CONFLICT' },
      ]);

      expect(append).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('rejects a late global SDK before a retry', async () => {
    const loader = service();

    const pending = loader.load();

    await insertedScript();

    await vi.advanceTimersByTimeAsync(15_000);

    expect((await pending).kind).toBe('TIMEOUT');

    installApi();

    expect(await loader.load()).toEqual({
      kind: 'SCRIPT_CONFLICT',
    });

    expect(append).toHaveBeenCalledTimes(1);
  });

  it('rejects a successful script load without an SDK',
    async () => {
      const pending = service().load();
      const script = await insertedScript();

      script.dispatchEvent(new Event('load'));

      expect(await pending).toEqual({
        kind: 'INVALID_SDK',
      });
    },
  );

  it.each([
    null,
    '',
    123,
    {},
    { initialize: vi.fn() },
    {
      initialize: vi.fn(),
      renderButton: vi.fn(),
    },
    {
      initialize: true,
      renderButton: vi.fn(),
      cancel: vi.fn(),
    },
  ])('rejects an invalid SDK interface %#',
    async candidate => {
      const pending = service().load();
      const script = await insertedScript();

      installApi(candidate);

      script.dispatchEvent(new Event('load'));

      expect(await pending).toEqual({
        kind: 'INVALID_SDK',
      });
    },
  );

  it('rejects a pre-existing global SDK', async () => {
    installApi();

    expect(await service().load()).toEqual({
      kind: 'SCRIPT_CONFLICT',
    });

    expect(append).not.toHaveBeenCalled();
  });

  it('rejects a pre-existing official SDK script',
    async () => {
      const existing = doc.createElement('script');

      existing.src = GOOGLE_IDENTITY_SCRIPT_URL;

      doc.body.appendChild(existing);

      expect(await service().load()).toEqual({
        kind: 'SCRIPT_CONFLICT',
      });

      expect(append).not.toHaveBeenCalled();
    },
  );

  it('handles a script insertion exception', async () => {
    append.mockImplementation(() => {
      throw new Error('Script insertion blocked');
    });

    expect(await service().load()).toEqual({
      kind: 'LOAD_FAILED',
    });

    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores duplicate completion events', async () => {
    const pending = service().load();
    const script = await insertedScript();

    installApi();

    script.dispatchEvent(new Event('load'));
    script.dispatchEvent(new Event('error'));
    script.dispatchEvent(new Event('load'));

    expect((await pending).kind).toBe('READY');

    expect(append).toHaveBeenCalledTimes(1);
  });

  it('removes event listeners after completion', async () => {
    const pending = service().load();
    const script = await insertedScript();

    const removeListener = vi.spyOn(
      script,
      'removeEventListener',
    );

    installApi();

    script.dispatchEvent(new Event('load'));

    expect((await pending).kind).toBe('READY');

    expect(removeListener.mock.calls.some(
      call => call[0] === 'load',
    )).toBe(true);

    expect(removeListener.mock.calls.some(
      call => call[0] === 'error',
    )).toBe(true);
  });
});
