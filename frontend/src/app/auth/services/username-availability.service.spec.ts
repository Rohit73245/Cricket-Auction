import {
  HttpErrorResponse,
} from '@angular/common/http';

import {
  TestBed,
} from '@angular/core/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  EMPTY,
  Observable,
  of,
  Subject,
  throwError,
} from 'rxjs';

import {
  AuthApiService,
} from './auth-api.service';

import {
  UsernameAvailabilityService,
  USERNAME_AVAILABILITY_DEBOUNCE_MS,
} from './username-availability.service';

import type {
  UsernameAvailabilityRequest,
  UsernameAvailabilityResponse,
} from '../models/auth.models';

describe('UsernameAvailabilityService', () => {
  let service: UsernameAvailabilityService;

  let check: ReturnType<
    typeof vi.fn<
      (
        request: UsernameAvailabilityRequest,
      ) => Observable<UsernameAvailabilityResponse>
    >
  >;

  let response: Subject<UsernameAvailabilityResponse>;

  beforeEach(() => {
    vi.useFakeTimers();

    response =
      new Subject<UsernameAvailabilityResponse>();

    check = vi.fn<
      (
        request: UsernameAvailabilityRequest,
      ) => Observable<UsernameAvailabilityResponse>
    >();

    check.mockReturnValue(response.asObservable());

    TestBed.configureTestingModule({
      providers: [
        UsernameAvailabilityService,
        {
          provide: AuthApiService,
          useValue: {
            checkUsernameAvailability: check,
          },
        },
      ],
    });

    service = TestBed.inject(
      UsernameAvailabilityService,
    );
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  function advance(ms = 500): void {
    vi.advanceTimersByTime(ms);
  }

  function complete(
    available: boolean,
  ): void {
    response.next({ available });
    response.complete();
  }

  it('starts with an empty immutable state', () => {
    expect(service.state()).toEqual({
      username: '',
      status: 'EMPTY',
    });

    expect(
      Object.isFrozen(service.state()),
    ).toBe(true);

    expect(check).not.toHaveBeenCalled();
  });

  it('uses exactly 500 milliseconds', () => {
    expect(
      USERNAME_AVAILABILITY_DEBOUNCE_MS,
    ).toBe(500);
  });

  it('does not request an empty username', () => {
    service.setUsername('');

    advance(2000);

    expect(service.state().status).toBe('EMPTY');
    expect(check).not.toHaveBeenCalled();
  });

  it.each([
    'a',
    'ab',
    'a'.repeat(21),
    ' abc',
    'abc ',
    'ab c',
    'abc\n',
    'abc\r',
    'abc\t',
    'abc\u0000',
    'abc\u200b',
    'abc\u2028',
    'abc\u2029',
    'abc@def',
    'abc/def',
    'abc\\def',
    'abc+def',
    'abc%20',
    'abc😀',
    'éabc',
  ])(
    'rejects invalid username %j without HTTP',
    (username) => {
      service.setUsername(username);

      advance(2000);

      expect(service.state()).toEqual({
        username,
        status: 'INVALID',
      });

      expect(check).not.toHaveBeenCalled();
    },
  );

  it.each([
    null,
    undefined,
    123,
    true,
    {},
    [],
  ])(
    'rejects non-string input %j',
    (value) => {
      service.setUsername(
        value as unknown as string,
      );

      advance(2000);

      expect(service.state().status).toBe('INVALID');

      expect(check).not.toHaveBeenCalled();
    },
  );

  it.each([
    'abc',
    'sss',
    'Rohit123',
    'sports_fan',
    'Synthetic.User',
    'user-name',
    'a'.repeat(20),
  ])(
    'checks valid username %s',
    (username) => {
      service.setUsername(username);

      expect(service.state().status).toBe('WAITING');

      advance(499);

      expect(check).not.toHaveBeenCalled();

      advance(1);

      expect(check).toHaveBeenCalledExactlyOnceWith({
        username: username.toLowerCase(),
      });

      expect(service.state()).toEqual({
        username,
        status: 'CHECKING',
      });

      complete(true);

      expect(service.state().status).toBe('AVAILABLE');
    },
  );

  it('restarts the debounce during rapid typing', () => {
    service.setUsername('User');

    advance(300);

    service.setUsername('User123');

    advance(499);

    expect(check).not.toHaveBeenCalled();

    advance(1);

    expect(check).toHaveBeenCalledExactlyOnceWith({
      username: 'user123',
    });
  });

  it('cancels debounce when input becomes empty', () => {
    service.setUsername('SyntheticUser');

    advance(300);

    service.setUsername('');

    advance(2000);

    expect(check).not.toHaveBeenCalled();
    expect(service.state().status).toBe('EMPTY');
  });

  it('cancels debounce when input becomes invalid', () => {
    service.setUsername('SyntheticUser');

    advance(300);

    service.setUsername('ab');

    advance(2000);

    expect(check).not.toHaveBeenCalled();
    expect(service.state().status).toBe('INVALID');
  });

  it('does not restart debounce for identical input', () => {
    service.setUsername('SyntheticUser');

    advance(300);

    service.setUsername('SyntheticUser');

    advance(200);

    expect(check).toHaveBeenCalledTimes(1);
  });

  it('does not restart debounce for case-only changes', () => {
    service.setUsername('SyntheticUser');

    advance(300);

    service.setUsername('SYNTHETICUSER');

    advance(200);

    expect(check).toHaveBeenCalledExactlyOnceWith({
      username: 'syntheticuser',
    });

    expect(service.state()).toEqual({
      username: 'SYNTHETICUSER',
      status: 'CHECKING',
    });
  });

  it('avoids duplicate requests while checking', () => {
    service.setUsername('SyntheticUser');

    advance();

    service.setUsername('SyntheticUser');

    advance(2000);

    expect(check).toHaveBeenCalledTimes(1);
    expect(service.state().status).toBe('CHECKING');
  });

  it('preserves current display casing during checking', () => {
    service.setUsername('SyntheticUser');

    advance();

    service.setUsername('SYNTHETICUSER');

    complete(true);

    expect(service.state()).toEqual({
      username: 'SYNTHETICUSER',
      status: 'AVAILABLE',
    });

    expect(check).toHaveBeenCalledTimes(1);
  });

  it.each([
    [true, 'AVAILABLE'],
    [false, 'UNAVAILABLE'],
  ] as const)(
    'maps availability %s to %s',
    (available, status) => {
      service.setUsername('SyntheticUser');

      advance();

      complete(available);

      expect(service.state()).toEqual({
        username: 'SyntheticUser',
        status,
      });
    },
  );

  it.each([true, false])(
    'reuses completed result %s for case-only changes',
    (available) => {
      service.setUsername('SyntheticUser');

      advance();

      complete(available);

      service.setUsername('SYNTHETICUSER');

      advance(2000);

      expect(check).toHaveBeenCalledTimes(1);

      expect(service.state()).toEqual({
        username: 'SYNTHETICUSER',
        status: available
          ? 'AVAILABLE'
          : 'UNAVAILABLE',
      });
    },
  );

  it('cancels an active request for a different username', () => {
    const cancelled = vi.fn();

    check.mockReturnValueOnce(
      new Observable(() => cancelled),
    );

    service.setUsername('FirstUser');

    advance();

    service.setUsername('SecondUser');

    expect(cancelled).toHaveBeenCalledTimes(1);

    expect(service.state()).toEqual({
      username: 'SecondUser',
      status: 'WAITING',
    });

    advance();

    expect(check).toHaveBeenCalledTimes(2);

    expect(check).toHaveBeenLastCalledWith({
      username: 'seconduser',
    });
  });

  it('ignores previous responses during a newer debounce', () => {
    const first =
      new Subject<UsernameAvailabilityResponse>();

    check.mockReturnValueOnce(first.asObservable());

    service.setUsername('FirstUser');

    advance();

    service.setUsername('SecondUser');

    first.next({ available: true });

    expect(service.state()).toEqual({
      username: 'SecondUser',
      status: 'WAITING',
    });
  });

  it('ignores previous responses during a newer request', () => {
    const first =
      new Subject<UsernameAvailabilityResponse>();

    check.mockReturnValueOnce(first.asObservable());

    service.setUsername('FirstUser');

    advance();

    service.setUsername('SecondUser');

    advance();

    first.next({ available: true });

    expect(service.state()).toEqual({
      username: 'SecondUser',
      status: 'CHECKING',
    });

    complete(false);

    expect(service.state()).toEqual({
      username: 'SecondUser',
      status: 'UNAVAILABLE',
    });
  });

  it('ignores stale errors after input changes', () => {
    const first =
      new Subject<UsernameAvailabilityResponse>();

    check.mockReturnValueOnce(first.asObservable());

    service.setUsername('FirstUser');

    advance();

    service.setUsername('SecondUser');

    first.error(
      new HttpErrorResponse({ status: 429 }),
    );

    expect(service.state()).toEqual({
      username: 'SecondUser',
      status: 'WAITING',
    });

    advance();

    complete(true);

    expect(service.state().status).toBe('AVAILABLE');
  });

  it('cancels an active request when input becomes empty', () => {
    const cancelled = vi.fn();

    check.mockReturnValueOnce(
      new Observable(() => cancelled),
    );

    service.setUsername('SyntheticUser');

    advance();

    service.setUsername('');

    expect(cancelled).toHaveBeenCalledTimes(1);

    expect(service.state()).toEqual({
      username: '',
      status: 'EMPTY',
    });
  });

  it('cancels an active request when input becomes invalid', () => {
    const cancelled = vi.fn();

    check.mockReturnValueOnce(
      new Observable(() => cancelled),
    );

    service.setUsername('SyntheticUser');

    advance();

    service.setUsername('ab');

    expect(cancelled).toHaveBeenCalledTimes(1);

    expect(service.state()).toEqual({
      username: 'ab',
      status: 'INVALID',
    });
  });

  it('checks again after leaving and returning to a username', () => {
    check.mockReturnValue(
      of({ available: true }),
    );

    service.setUsername('FirstUser');

    advance();

    service.setUsername('SecondUser');

    advance();

    service.setUsername('FirstUser');

    advance();

    expect(check.mock.calls).toEqual([
      [{ username: 'firstuser' }],
      [{ username: 'seconduser' }],
      [{ username: 'firstuser' }],
    ]);
  });

  it('handles synchronous successful responses', () => {
    check.mockReturnValue(
      of({ available: true }),
    );

    service.setUsername('SyntheticUser');

    advance();

    expect(service.state().status).toBe('AVAILABLE');

    expect(check).toHaveBeenCalledTimes(1);
  });

  it('handles a response completing without a value', () => {
    check.mockReturnValue(EMPTY);

    service.setUsername('SyntheticUser');

    advance();

    expect(service.state().status).toBe('ERROR');
  });

  it('accepts only the first emitted result', () => {
    service.setUsername('SyntheticUser');

    advance();

    response.next({ available: true });
    response.next({ available: false });
    response.complete();

    expect(service.state().status).toBe('AVAILABLE');
  });

  it('does not replace a received result with a later error', () => {
    service.setUsername('SyntheticUser');

    advance();

    response.next({ available: true });

    response.error(
      new HttpErrorResponse({ status: 503 }),
    );

    expect(service.state().status).toBe('AVAILABLE');
  });

  it('handles rate limiting without automatic retry', () => {
    check.mockReturnValue(
      throwError(
        () => new HttpErrorResponse({ status: 429 }),
      ),
    );

    service.setUsername('SyntheticUser');

    advance();

    expect(service.state().status).toBe('RATE_LIMITED');

    advance(60_000);

    expect(check).toHaveBeenCalledTimes(1);
  });

  it.each([0, 400, 403, 500, 503])(
    'handles HTTP error %s without automatic retry',
    (status) => {
      check.mockReturnValue(
        throwError(
          () => new HttpErrorResponse({ status }),
        ),
      );

      service.setUsername('SyntheticUser');

      advance();

      expect(service.state().status).toBe('ERROR');

      advance(60_000);

      expect(check).toHaveBeenCalledTimes(1);
    },
  );

  it('handles a synchronous transport exception', () => {
    check.mockImplementation(() => {
      throw new Error('Synthetic failure');
    });

    service.setUsername('SyntheticUser');

    advance();

    expect(service.state().status).toBe('ERROR');
  });

  it('does not retry failed requests on case-only changes', () => {
    check.mockReturnValue(
      throwError(
        () => new HttpErrorResponse({ status: 503 }),
      ),
    );

    service.setUsername('SyntheticUser');

    advance();

    service.setUsername('SYNTHETICUSER');

    advance(2000);

    expect(check).toHaveBeenCalledTimes(1);

    expect(service.state()).toEqual({
      username: 'SYNTHETICUSER',
      status: 'ERROR',
    });
  });

  it('allows a new username after rate limiting', () => {
    check.mockReturnValueOnce(
      throwError(
        () => new HttpErrorResponse({ status: 429 }),
      ),
    );

    service.setUsername('FirstUser');

    advance();

    expect(service.state().status).toBe('RATE_LIMITED');

    service.setUsername('SecondUser');

    advance();

    complete(true);

    expect(service.state().status).toBe('AVAILABLE');
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('reset cancels pending debounce', () => {
    service.setUsername('SyntheticUser');

    advance(300);

    service.reset();

    advance(2000);

    expect(check).not.toHaveBeenCalled();

    expect(service.state()).toEqual({
      username: '',
      status: 'EMPTY',
    });
  });

  it('reset cancels an active request', () => {
    const cancelled = vi.fn();

    check.mockReturnValueOnce(
      new Observable(() => cancelled),
    );

    service.setUsername('SyntheticUser');

    advance();

    service.reset();

    expect(cancelled).toHaveBeenCalledTimes(1);

    expect(service.state().status).toBe('EMPTY');
  });

  it('reset allows a fresh check for the same username', () => {
    check.mockReturnValue(
      of({ available: true }),
    );

    service.setUsername('SyntheticUser');

    advance();

    service.reset();

    service.setUsername('SyntheticUser');

    advance();

    expect(check).toHaveBeenCalledTimes(2);
    expect(service.state().status).toBe('AVAILABLE');
  });

  it('destruction cancels pending debounce', () => {
    service.setUsername('SyntheticUser');

    advance(300);

    TestBed.resetTestingModule();

    advance(2000);

    expect(check).not.toHaveBeenCalled();
    expect(service.state().status).toBe('EMPTY');
  });

  it('destruction cancels active HTTP subscription', () => {
    const cancelled = vi.fn();

    check.mockReturnValueOnce(
      new Observable(() => cancelled),
    );

    service.setUsername('SyntheticUser');

    advance();

    TestBed.resetTestingModule();

    expect(cancelled).toHaveBeenCalledTimes(1);

    expect(service.state()).toEqual({
      username: '',
      status: 'EMPTY',
    });
  });

  it('ignores input and reset after destruction', () => {
    TestBed.resetTestingModule();

    service.setUsername('SyntheticUser');

    service.reset();

    advance(2000);

    expect(check).not.toHaveBeenCalled();
    expect(service.state().status).toBe('EMPTY');
  });

  it('does not accept responses after destruction', () => {
    service.setUsername('SyntheticUser');

    advance();

    TestBed.resetTestingModule();

    complete(true);

    expect(service.state().status).toBe('EMPTY');
  });

  it('publishes immutable state throughout the lifecycle', () => {
    service.setUsername('SyntheticUser');

    expect(
      Object.isFrozen(service.state()),
    ).toBe(true);

    advance();

    expect(
      Object.isFrozen(service.state()),
    ).toBe(true);

    complete(true);

    expect(
      Object.isFrozen(service.state()),
    ).toBe(true);
  });
});
