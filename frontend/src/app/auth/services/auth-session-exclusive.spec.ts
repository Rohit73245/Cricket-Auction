import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';
import { AuthStateService } from '../state/auth-state.service';

import type {
  AccessCredentialsResponse,
  OwnAccountResponse,
} from '../models/auth.models';

const NOW = Date.parse('2026-12-11T12:00:00.000Z');

const USER_ID = '11111111-1111-4111-8111-111111111111';

const ACCOUNT: OwnAccountResponse = {
  id: USER_ID,
  fullName: 'Fixture User',
  username: 'fixture_user',
  email: 'fixture@example.invalid',
  emailVerified: true,
  createdAt: '2026-12-11T12:00:00.000Z',
  updatedAt: '2026-12-11T12:00:00.000Z',
};

const CREDENTIALS: AccessCredentialsResponse = {
  userId: USER_ID,
  accessToken: 'fixture.header.signature',
  tokenType: 'Bearer',
  expiresIn: 900,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

describe('Exclusive session operation security', () => {
  let session: AuthSessionService;
  let state: AuthStateService;

  const api = {
    refresh: vi.fn(),
    me: vi.fn(),
  };

  function authenticate(): void {
    const generation = state.beginAuthentication();

    expect(
      state.establishSession(
        generation,
        CREDENTIALS,
        ACCOUNT,
        NOW,
      ),
    ).toBe(true);
  }

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);

    api.refresh.mockReset();
    api.me.mockReset();

    api.refresh.mockReturnValue(of(CREDENTIALS));
    api.me.mockReturnValue(of(ACCOUNT));

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthApiService,
          useValue: {
            ...api,
            refreshBound: api.refresh,
          },
        },
      ],
    });

    session = TestBed.inject(AuthSessionService);
    state = TestBed.inject(AuthStateService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  describe('Exclusive acquisition and release', () => {
    it('starts without an exclusive operation', () => {
      expect(
        session.isExclusiveOperationPending(),
      ).toBe(false);
    });

    it('acquires the gate synchronously', async () => {
      const work = deferred<string>();

      const pending =
        session.runExclusiveSessionOperation(
          () => work.promise,
        );

      expect(
        session.isExclusiveOperationPending(),
      ).toBe(true);

      work.resolve('completed');

      expect(await pending).toEqual({
        kind: 'COMPLETED',
        value: 'completed',
      });
    });

    it('holds the gate inside the callback', async () => {
      await session.runExclusiveSessionOperation(
        async () => {
          expect(
            session.isExclusiveOperationPending(),
          ).toBe(true);
        },
      );
    });

    it('releases the gate after success', async () => {
      await session.runExclusiveSessionOperation(
        async () => 'completed',
      );

      expect(
        session.isExclusiveOperationPending(),
      ).toBe(false);
    });

    it('preserves the callback result', async () => {
      const value = { accepted: true };

      const result =
        await session.runExclusiveSessionOperation(
          async () => value,
        );

      expect(result).toEqual({
        kind: 'COMPLETED',
        value,
      });

      expect(Object.isFrozen(result)).toBe(true);
    });

    it('supports a void callback result', async () => {
      expect(
        await session.runExclusiveSessionOperation(
          async () => {},
        ),
      ).toEqual({
        kind: 'COMPLETED',
        value: undefined,
      });
    });

    it('does not change authentication state by itself', async () => {
      authenticate();

      const generation = state.getGeneration();
      const lifecycle = state.getSessionLifecycleId();

      await session.runExclusiveSessionOperation(
        async () => 'completed',
      );

      expect(state.getGeneration()).toBe(generation);

      expect(
        state.getSessionLifecycleId(),
      ).toBe(lifecycle);

      expect(
        state.getAccessToken(),
      ).toBe(CREDENTIALS.accessToken);
    });
  });

  describe('Overlapping exclusive requests', () => {
    it.each([1, 2, 10, 50, 100])(
      'rejects %i overlapping callbacks without execution',
      async (count) => {
        const work = deferred<void>();

        const pending =
          session.runExclusiveSessionOperation(
            () => work.promise,
          );

        const rejected = vi.fn(async () => 'unexpected');

        const results = await Promise.all(
          Array.from(
            { length: count },
            () => session.runExclusiveSessionOperation(
              rejected,
            ),
          ),
        );

        for (const result of results) {
          expect(result).toEqual({ kind: 'BUSY' });
          expect(Object.isFrozen(result)).toBe(true);
        }

        expect(rejected).not.toHaveBeenCalled();

        work.resolve(undefined);
        await pending;

        expect(rejected).not.toHaveBeenCalled();
      },
    );

    it('does not queue rejected operations', async () => {
      const work = deferred<void>();

      const pending =
        session.runExclusiveSessionOperation(
          () => work.promise,
        );

      const callback = vi.fn(async () => 'unexpected');

      expect(
        await session.runExclusiveSessionOperation(
          callback,
        ),
      ).toEqual({ kind: 'BUSY' });

      work.resolve(undefined);
      await pending;
      await Promise.resolve();

      expect(callback).not.toHaveBeenCalled();
    });

    it('rejects nested exclusive operations', async () => {
      const nested = vi.fn(async () => 'unexpected');

      const result =
        await session.runExclusiveSessionOperation(
          () => session.runExclusiveSessionOperation(
            nested,
          ),
        );

      expect(result).toEqual({
        kind: 'COMPLETED',
        value: { kind: 'BUSY' },
      });

      expect(nested).not.toHaveBeenCalled();
    });

    it('accepts a new explicit operation after release', async () => {
      const callback = vi.fn(async () => 'completed');

      await session.runExclusiveSessionOperation(
        callback,
      );

      await session.runExclusiveSessionOperation(
        callback,
      );

      expect(callback).toHaveBeenCalledTimes(2);
    });
  });

  describe('Session request exclusion', () => {
    it.each([
      'restoreSession',
      'refreshSession',
    ] as const)(
      'blocks %s during an exclusive operation',
      async (method) => {
        const work = deferred<void>();

        const pending =
          session.runExclusiveSessionOperation(
            () => work.promise,
          );

        expect(
          await session[method](),
        ).toEqual({ kind: 'UNAVAILABLE' });

        expect(api.refresh).not.toHaveBeenCalled();
        expect(api.me).not.toHaveBeenCalled();

        work.resolve(undefined);
        await pending;
      },
    );

    it('blocks restoration without changing initial state', async () => {
      const generation = state.getGeneration();

      await session.runExclusiveSessionOperation(
        async () => {
          await session.restoreSession();

          expect(state.status()).toBe('UNINITIALIZED');
          expect(state.getGeneration()).toBe(generation);
        },
      );

      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('does not return an existing valid access token while held', async () => {
      authenticate();

      await session.runExclusiveSessionOperation(
        async () => {
          expect(
            await session.getValidAccessToken(),
          ).toBeNull();
        },
      );

      expect(api.refresh).not.toHaveBeenCalled();

      expect(
        await session.getValidAccessToken(),
      ).toBe(CREDENTIALS.accessToken);
    });

    it('does not refresh an expired token while held', async () => {
      authenticate();

      vi.mocked(Date.now).mockReturnValue(
        NOW + 900_000,
      );

      await session.runExclusiveSessionOperation(
        async () => {
          expect(
            await session.getValidAccessToken(),
          ).toBeNull();
        },
      );

      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('does not restore an uninitialized session while held', async () => {
      await session.runExclusiveSessionOperation(
        async () => {
          expect(
            await session.getValidAccessToken(),
          ).toBeNull();
        },
      );

      expect(state.status()).toBe('UNINITIALIZED');
      expect(api.refresh).not.toHaveBeenCalled();
    });

    it('blocks many concurrent session requests', async () => {
      authenticate();

      await session.runExclusiveSessionOperation(
        async () => {
          const results = await Promise.all(
            Array.from(
              { length: 30 },
              () => session.getValidAccessToken(),
            ),
          );

          expect(results).toEqual(
            Array(30).fill(null),
          );

          const operations = await Promise.all(
            Array.from(
              { length: 30 },
              () => session.refreshSession(),
            ),
          );

          for (const result of operations) {
            expect(result).toEqual({
              kind: 'UNAVAILABLE',
            });
          }
        },
      );

      expect(api.refresh).not.toHaveBeenCalled();
      expect(api.me).not.toHaveBeenCalled();
    });

    it('permits restoration after exclusive release', async () => {
      await session.runExclusiveSessionOperation(
        async () => {},
      );

      expect(
        await session.restoreSession(),
      ).toEqual({ kind: 'AUTHENTICATED' });

      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(api.me).toHaveBeenCalledTimes(1);
    });

    it('permits refresh after exclusive release', async () => {
      authenticate();

      await session.runExclusiveSessionOperation(
        async () => {},
      );

      expect(
        await session.refreshSession(),
      ).toEqual({ kind: 'AUTHENTICATED' });

      expect(api.refresh).toHaveBeenCalledTimes(1);
    });
  });

  describe('Existing session operation protection', () => {
    it.each([
      'restoreSession',
      'refreshSession',
    ] as const)(
      'rejects exclusive acquisition during %s',
      async (method) => {
        if (method === 'refreshSession') {
          authenticate();
        }

        const response =
          new Subject<AccessCredentialsResponse>();

        api.refresh.mockReturnValue(response);

        const pending = session[method]();

        const callback = vi.fn(async () => 'unexpected');

        expect(
          await session.runExclusiveSessionOperation(
            callback,
          ),
        ).toEqual({ kind: 'BUSY' });

        expect(callback).not.toHaveBeenCalled();

        expect(
          session.isExclusiveOperationPending(),
        ).toBe(false);

        await Promise.resolve();

        response.next(CREDENTIALS);
        response.complete();

        expect(await pending).toEqual({
          kind: 'AUTHENTICATED',
        });

        expect(callback).not.toHaveBeenCalled();
      },
    );

    it('rejects exclusive acquisition during account retrieval', async () => {
      const response = new Subject<OwnAccountResponse>();

      const entered = deferred<void>();

      api.me.mockImplementation(() => {
        entered.resolve(undefined);
        return response;
      });

      const pending = session.restoreSession();

      await entered.promise;

      const callback = vi.fn(async () => 'unexpected');

      expect(
        await session.runExclusiveSessionOperation(
          callback,
        ),
      ).toEqual({ kind: 'BUSY' });

      expect(callback).not.toHaveBeenCalled();

      response.next(ACCOUNT);
      response.complete();

      expect(await pending).toEqual({
        kind: 'AUTHENTICATED',
      });
    });

    it('accepts exclusive acquisition after restoration finishes', async () => {
      await session.restoreSession();

      expect(
        await session.runExclusiveSessionOperation(
          async () => 'completed',
        ),
      ).toEqual({
        kind: 'COMPLETED',
        value: 'completed',
      });
    });
  });

  describe('Failure recovery', () => {
    it('releases the gate after synchronous failure', async () => {
      const failure = new Error('Synthetic failure');

      await expect(
        session.runExclusiveSessionOperation(
          () => {
            throw failure;
          },
        ),
      ).rejects.toBe(failure);

      expect(
        session.isExclusiveOperationPending(),
      ).toBe(false);
    });

    it('releases the gate after asynchronous rejection', async () => {
      const work = deferred<void>();
      const failure = new Error('Synthetic rejection');

      const pending =
        session.runExclusiveSessionOperation(
          () => work.promise,
        );

      const assertion = expect(pending).rejects.toBe(
        failure,
      );

      work.reject(failure);

      await assertion;

      expect(
        session.isExclusiveOperationPending(),
      ).toBe(false);
    });

    it('never automatically retries a failed callback', async () => {
      const callback = vi.fn(async () => {
        throw new Error('Synthetic failure');
      });

      await expect(
        session.runExclusiveSessionOperation(
          callback,
        ),
      ).rejects.toThrow('Synthetic failure');

      await Promise.resolve();

      expect(callback).toHaveBeenCalledTimes(1);
    });

    it('accepts a new explicit operation after failure', async () => {
      await expect(
        session.runExclusiveSessionOperation(
          async () => {
            throw new Error('Synthetic failure');
          },
        ),
      ).rejects.toThrow();

      expect(
        await session.runExclusiveSessionOperation(
          async () => 'recovered',
        ),
      ).toEqual({
        kind: 'COMPLETED',
        value: 'recovered',
      });
    });

    it('permits restoration after exclusive failure', async () => {
      await expect(
        session.runExclusiveSessionOperation(
          async () => {
            throw new Error('Synthetic failure');
          },
        ),
      ).rejects.toThrow();

      expect(
        await session.restoreSession(),
      ).toEqual({ kind: 'AUTHENTICATED' });
    });
  });
});
