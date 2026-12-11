import { TestBed } from '@angular/core/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  AccessCredentialsResponse,
  OwnAccountResponse,
} from '../models/auth.models';

import {
  AuthResponseValidationError,
} from '../models/auth-response.validation';

import {
  AuthStateService,
  AuthStateTransitionError,
} from './auth-state.service';

const NOW = Date.parse(
  '2026-12-11T12:00:00.000Z',
);

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const OTHER_USER_ID =
  '22222222-2222-4222-8222-222222222222';

const ACCESS_TOKEN =
  'fixture.header.signature';

const REFRESHED_TOKEN =
  'refreshed.header.signature';

const ACCOUNT: OwnAccountResponse = {
  id: USER_ID,
  fullName: 'Fixture User',
  username: 'fixture_user',
  email: 'fixture@example.invalid',
  emailVerified: false,
  createdAt: '2026-12-11T12:00:00.000Z',
  updatedAt: '2026-12-11T12:00:00.000Z',
};

const CREDENTIALS: AccessCredentialsResponse = {
  userId: USER_ID,
  accessToken: ACCESS_TOKEN,
  tokenType: 'Bearer',
  expiresIn: 900,
};

const REFRESHED: AccessCredentialsResponse = {
  ...CREDENTIALS,
  accessToken: REFRESHED_TOKEN,
};

describe('AuthStateService', () => {
  let service: AuthStateService;

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);

    TestBed.configureTestingModule({});

    service = TestBed.inject(
      AuthStateService,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function authenticate(): number {
    const generation =
      service.beginAuthentication();

    expect(
      service.establishSession(
        generation,
        CREDENTIALS,
        ACCOUNT,
        NOW,
      ),
    ).toBe(true);

    return service.getGeneration();
  }

  function expectAnonymous(): void {
    expect(service.status()).toBe('ANONYMOUS');
    expect(service.account()).toBeNull();
    expect(service.isAuthenticated()).toBe(false);
    expect(service.isEmailVerified()).toBe(false);
    expect(service.isInitialized()).toBe(true);
    expect(service.getAccessToken()).toBeNull();
    expect(service.getAccessTokenExpiresAt()).toBeNull();
  }

  describe('initial state', () => {
    it('starts uninitialized', () => {
      expect(service.status()).toBe(
        'UNINITIALIZED',
      );
    });

    it('starts with generation zero', () => {
      expect(service.getGeneration()).toBe(0);
    });

    it('has no initial account', () => {
      expect(service.account()).toBeNull();
    });

    it('has no initial access token', () => {
      expect(service.getAccessToken()).toBeNull();
    });

    it('has no initial expiry', () => {
      expect(
        service.getAccessTokenExpiresAt(),
      ).toBeNull();
    });

    it('is not authenticated', () => {
      expect(
        service.isAuthenticated(),
      ).toBe(false);
    });

    it('is not email verified', () => {
      expect(
        service.isEmailVerified(),
      ).toBe(false);
    });

    it('is not initialized', () => {
      expect(
        service.isInitialized(),
      ).toBe(false);
    });

    it('exposes only the approved public fields', () => {
      expect(service.state()).toEqual({
        status: 'UNINITIALIZED',
        account: null,
      });
    });

    it('freezes public state', () => {
      expect(
        Object.isFrozen(service.state()),
      ).toBe(true);
    });
  });

  describe('generation validation', () => {
    it('recognizes the current generation', () => {
      expect(
        service.isCurrentGeneration(0),
      ).toBe(true);
    });

    it.each([
      -1,
      1,
      0.5,
      NaN,
      Infinity,
      -Infinity,
      Number.MAX_SAFE_INTEGER,
      '0',
      null,
      undefined,
      true,
    ])('rejects invalid generation %s', (value) => {
      expect(
        service.isCurrentGeneration(
          value as number,
        ),
      ).toBe(false);
    });

    it('invalidates earlier generations', () => {
      const previous =
        service.getGeneration();

      service.beginAuthentication();

      expect(
        service.isCurrentGeneration(previous),
      ).toBe(false);
    });
  });

  describe('initial restoration', () => {
    it('enters restoring state', () => {
      expect(
        service.beginRestoration(),
      ).toBe(1);

      expect(service.status()).toBe(
        'RESTORING',
      );

      expect(
        service.isInitialized(),
      ).toBe(false);

      expect(
        service.isAuthenticated(),
      ).toBe(false);

      expect(service.account()).toBeNull();
    });

    it('establishes a restored session', () => {
      const generation =
        service.beginRestoration();

      expect(
        service.establishSession(
          generation,
          CREDENTIALS,
          ACCOUNT,
          NOW,
        ),
      ).toBe(true);

      expect(service.status()).toBe(
        'AUTHENTICATED',
      );

      expect(service.getGeneration()).toBe(2);
    });

    it('finishes unsuccessful restoration anonymously', () => {
      const generation =
        service.beginRestoration();

      expect(
        service.finishAsAnonymous(generation),
      ).toBe(true);

      expectAnonymous();
    });

    it('rejects repeated restoration', () => {
      service.beginRestoration();

      expect(
        () => service.beginRestoration(),
      ).toThrow(AuthStateTransitionError);
    });

    it('rejects restoration after initialization', () => {
      service.clearSession();

      expect(
        () => service.beginRestoration(),
      ).toThrow(AuthStateTransitionError);
    });

    it('rejects restoration during authentication', () => {
      authenticate();

      expect(
        () => service.beginRestoration(),
      ).toThrow(AuthStateTransitionError);
    });

    it('does not restore after local logout', () => {
      const generation =
        service.beginRestoration();

      service.clearSession();

      expect(
        service.establishSession(
          generation,
          CREDENTIALS,
          ACCOUNT,
          NOW,
        ),
      ).toBe(false);

      expectAnonymous();
    });
  });

  describe('session establishment', () => {
    it('establishes an authenticated account', () => {
      authenticate();

      expect(
        service.isAuthenticated(),
      ).toBe(true);

      expect(
        service.isInitialized(),
      ).toBe(true);

      expect(service.account()).toEqual(
        ACCOUNT,
      );

      expect(service.getAccessToken()).toBe(
        ACCESS_TOKEN,
      );

      expect(
        service.getAccessTokenExpiresAt(),
      ).toBe(NOW + 900000);
    });

    it('recognizes a verified account', () => {
      const generation =
        service.beginAuthentication();

      service.establishSession(
        generation,
        CREDENTIALS,
        {
          ...ACCOUNT,
          emailVerified: true,
        },
        NOW,
      );

      expect(
        service.isEmailVerified(),
      ).toBe(true);
    });

    it('recognizes an unverified account', () => {
      authenticate();

      expect(
        service.isEmailVerified(),
      ).toBe(false);
    });

    it('rejects establishment from uninitialized state', () => {
      expect(
        () => service.establishSession(
          0,
          CREDENTIALS,
          ACCOUNT,
          NOW,
        ),
      ).toThrow(AuthStateTransitionError);
    });

    it('rejects establishment over an authenticated session', () => {
      const generation = authenticate();

      expect(
        () => service.establishSession(
          generation,
          CREDENTIALS,
          ACCOUNT,
          NOW,
        ),
      ).toThrow(AuthStateTransitionError);
    });

    it('rejects mismatched account identity', () => {
      const generation =
        service.beginAuthentication();

      expect(
        () => service.establishSession(
          generation,
          CREDENTIALS,
          {
            ...ACCOUNT,
            id: OTHER_USER_ID,
          },
          NOW,
        ),
      ).toThrow(AuthStateTransitionError);

      expectAnonymous();

      expect(
        service.getGeneration(),
      ).toBe(generation);
    });

    it('rejects malformed credentials', () => {
      const generation =
        service.beginAuthentication();

      expect(
        () => service.establishSession(
          generation,
          {
            ...CREDENTIALS,
            accessToken: 'invalid',
          },
          ACCOUNT,
          NOW,
        ),
      ).toThrow(AuthResponseValidationError);

      expectAnonymous();
    });

    it('rejects malformed account information', () => {
      const generation =
        service.beginAuthentication();

      expect(
        () => service.establishSession(
          generation,
          CREDENTIALS,
          {
            ...ACCOUNT,
            emailVerified: 'true',
          } as unknown as OwnAccountResponse,
          NOW,
        ),
      ).toThrow(AuthResponseValidationError);

      expectAnonymous();
    });

    it('rejects obsolete authentication attempts', () => {
      const first =
        service.beginAuthentication();

      const second =
        service.beginAuthentication();

      expect(
        service.establishSession(
          first,
          CREDENTIALS,
          ACCOUNT,
          NOW,
        ),
      ).toBe(false);

      expect(
        service.establishSession(
          second,
          CREDENTIALS,
          ACCOUNT,
          NOW,
        ),
      ).toBe(true);
    });

    it('rejects repeated completion of an operation', () => {
      const generation =
        service.beginAuthentication();

      expect(
        service.establishSession(
          generation,
          CREDENTIALS,
          ACCOUNT,
          NOW,
        ),
      ).toBe(true);

      expect(
        service.establishSession(
          generation,
          CREDENTIALS,
          ACCOUNT,
          NOW,
        ),
      ).toBe(false);
    });
  });

  describe('access token expiry', () => {
    it.each([
      60,
      61,
      300,
      899,
      900,
    ])('calculates expiry for %s seconds', (seconds) => {
      const generation =
        service.beginAuthentication();

      service.establishSession(
        generation,
        {
          ...CREDENTIALS,
          expiresIn: seconds,
        },
        ACCOUNT,
        NOW,
      );

      expect(
        service.getAccessTokenExpiresAt(),
      ).toBe(NOW + seconds * 1000);
    });

    it('uses credential receipt time', () => {
      const generation =
        service.beginAuthentication();

      service.establishSession(
        generation,
        CREDENTIALS,
        ACCOUNT,
        NOW - 10000,
      );

      expect(
        service.getAccessTokenExpiresAt(),
      ).toBe(NOW + 890000);
    });

    it.each([
      -1,
      0,
      NOW + 1,
      NOW - 900000,
      NOW - 900001,
      NOW - 0.5,
      NaN,
      Infinity,
      -Infinity,
      Number.MAX_SAFE_INTEGER,
      'invalid',
      null,
      undefined,
    ])('rejects invalid receipt time %s', (value) => {
      const generation =
        service.beginAuthentication();

      expect(
        () => service.establishSession(
          generation,
          CREDENTIALS,
          ACCOUNT,
          value as number,
        ),
      ).toThrow(AuthStateTransitionError);

      expectAnonymous();
    });

    it('returns the token before expiry', () => {
      authenticate();

      vi.mocked(Date.now).mockReturnValue(
        NOW + 899999,
      );

      expect(service.getAccessToken()).toBe(
        ACCESS_TOKEN,
      );
    });

    it('rejects the token at exact expiry', () => {
      authenticate();

      vi.mocked(Date.now).mockReturnValue(
        NOW + 900000,
      );

      expect(service.getAccessToken()).toBeNull();
    });

    it('rejects the token after expiry', () => {
      authenticate();

      vi.mocked(Date.now).mockReturnValue(
        NOW + 900001,
      );

      expect(service.getAccessToken()).toBeNull();
    });

    it('does not extend expiry on token retrieval', () => {
      authenticate();

      vi.mocked(Date.now).mockReturnValue(
        NOW + 10000,
      );

      service.getAccessToken();

      expect(
        service.getAccessTokenExpiresAt(),
      ).toBe(NOW + 900000);
    });

    it('retains expiry metadata for orchestration', () => {
      authenticate();

      vi.mocked(Date.now).mockReturnValue(
        NOW + 900001,
      );

      expect(
        service.getAccessTokenExpiresAt(),
      ).toBe(NOW + 900000);
    });

    it('accepts the maximum token length', () => {
      const generation =
        service.beginAuthentication();

      const token =
        `${'a'.repeat(4092)}.b.c`;

      expect(token.length).toBe(4096);

      expect(
        service.establishSession(
          generation,
          {
            ...CREDENTIALS,
            accessToken: token,
          },
          ACCOUNT,
          NOW,
        ),
      ).toBe(true);
    });

    it('rejects tokens exceeding the maximum length', () => {
      const generation =
        service.beginAuthentication();

      const token =
        `${'a'.repeat(4093)}.b.c`;

      expect(token.length).toBe(4097);

      expect(
        () => service.establishSession(
          generation,
          {
            ...CREDENTIALS,
            accessToken: token,
          },
          ACCOUNT,
          NOW,
        ),
      ).toThrow(AuthResponseValidationError);

      expectAnonymous();
    });
  });

  describe('credential replacement', () => {
    it('replaces credentials for the same account', () => {
      const generation = authenticate();

      vi.mocked(Date.now).mockReturnValue(
        NOW + 10000,
      );

      expect(
        service.replaceCredentials(
          generation,
          REFRESHED,
          NOW + 10000,
        ),
      ).toBe(true);

      expect(service.getAccessToken()).toBe(
        REFRESHED_TOKEN,
      );

      expect(
        service.getAccessTokenExpiresAt(),
      ).toBe(NOW + 910000);

      expect(service.account()).toEqual(
        ACCOUNT,
      );

      expect(
        service.getGeneration(),
      ).toBe(generation + 1);
    });

    it('rejects refreshed credentials for another account', () => {
      const generation = authenticate();

      expect(
        () => service.replaceCredentials(
          generation,
          {
            ...REFRESHED,
            userId: OTHER_USER_ID,
          },
          NOW,
        ),
      ).toThrow(AuthStateTransitionError);

      expect(service.getAccessToken()).toBe(
        ACCESS_TOKEN,
      );

      expect(
        service.getGeneration(),
      ).toBe(generation);
    });

    it('rejects malformed refreshed credentials', () => {
      const generation = authenticate();

      expect(
        () => service.replaceCredentials(
          generation,
          {
            ...REFRESHED,
            accessToken: 'invalid',
          },
          NOW,
        ),
      ).toThrow(AuthResponseValidationError);

      expect(service.getAccessToken()).toBe(
        ACCESS_TOKEN,
      );
    });

    it('rejects expired refreshed credentials', () => {
      const generation = authenticate();

      expect(
        () => service.replaceCredentials(
          generation,
          REFRESHED,
          NOW - 900000,
        ),
      ).toThrow(AuthStateTransitionError);

      expect(service.getAccessToken()).toBe(
        ACCESS_TOKEN,
      );
    });

    it('rejects obsolete refresh completion', () => {
      const generation = authenticate();

      service.clearSession();

      expect(
        service.replaceCredentials(
          generation,
          REFRESHED,
          NOW,
        ),
      ).toBe(false);

      expectAnonymous();
    });

    it('rejects repeated refresh completion', () => {
      const generation = authenticate();

      expect(
        service.replaceCredentials(
          generation,
          REFRESHED,
          NOW,
        ),
      ).toBe(true);

      expect(
        service.replaceCredentials(
          generation,
          CREDENTIALS,
          NOW,
        ),
      ).toBe(false);

      expect(service.getAccessToken()).toBe(
        REFRESHED_TOKEN,
      );
    });

    it.each([
      'UNINITIALIZED',
      'RESTORING',
      'ANONYMOUS',
    ])('rejects replacement in %s state', (status) => {
      if (status === 'RESTORING') {
        service.beginRestoration();
      }

      if (status === 'ANONYMOUS') {
        service.clearSession();
      }

      expect(
        () => service.replaceCredentials(
          service.getGeneration(),
          REFRESHED,
          NOW,
        ),
      ).toThrow(AuthStateTransitionError);
    });
  });

  describe('account updates', () => {
    it('updates email verification status', () => {
      const generation = authenticate();

      expect(
        service.updateAccount(
          generation,
          {
            ...ACCOUNT,
            emailVerified: true,
          },
        ),
      ).toBe(true);

      expect(
        service.isEmailVerified(),
      ).toBe(true);

      expect(service.getAccessToken()).toBe(
        ACCESS_TOKEN,
      );
    });

    it('updates profile information', () => {
      const generation = authenticate();

      service.updateAccount(
        generation,
        {
          ...ACCOUNT,
          fullName: 'Updated Fixture',
        },
      );

      expect(
        service.account()?.fullName,
      ).toBe('Updated Fixture');
    });

    it('preserves token expiry', () => {
      const generation = authenticate();

      vi.mocked(Date.now).mockReturnValue(
        NOW + 10000,
      );

      service.updateAccount(
        generation,
        {
          ...ACCOUNT,
          emailVerified: true,
        },
      );

      expect(
        service.getAccessTokenExpiresAt(),
      ).toBe(NOW + 900000);
    });

    it('rejects a different account identity', () => {
      const generation = authenticate();

      expect(
        () => service.updateAccount(
          generation,
          {
            ...ACCOUNT,
            id: OTHER_USER_ID,
          },
        ),
      ).toThrow(AuthStateTransitionError);

      expect(service.account()).toEqual(
        ACCOUNT,
      );
    });

    it('rejects malformed account updates', () => {
      const generation = authenticate();

      expect(
        () => service.updateAccount(
          generation,
          {
            ...ACCOUNT,
            updatedAt: 'invalid',
          },
        ),
      ).toThrow(AuthResponseValidationError);

      expect(service.account()).toEqual(
        ACCOUNT,
      );
    });

    it('rejects stale account updates', () => {
      const generation = authenticate();

      service.clearSession();

      expect(
        service.updateAccount(
          generation,
          ACCOUNT,
        ),
      ).toBe(false);

      expectAnonymous();
    });

    it('invalidates earlier account operations', () => {
      const generation = authenticate();

      service.updateAccount(
        generation,
        {
          ...ACCOUNT,
          emailVerified: true,
        },
      );

      expect(
        service.updateAccount(
          generation,
          ACCOUNT,
        ),
      ).toBe(false);

      expect(
        service.isEmailVerified(),
      ).toBe(true);
    });

    it.each([
      'UNINITIALIZED',
      'RESTORING',
      'ANONYMOUS',
    ])('rejects account update in %s state', (status) => {
      if (status === 'RESTORING') {
        service.beginRestoration();
      }

      if (status === 'ANONYMOUS') {
        service.clearSession();
      }

      expect(
        () => service.updateAccount(
          service.getGeneration(),
          ACCOUNT,
        ),
      ).toThrow(AuthStateTransitionError);
    });
  });

  describe('session clearing', () => {
    it('clears an authenticated session', () => {
      const generation = authenticate();

      service.clearSession();

      expectAnonymous();

      expect(
        service.getGeneration(),
      ).toBe(generation + 1);
    });

    it('clears an uninitialized state', () => {
      service.clearSession();

      expectAnonymous();
    });

    it('clears a restoring state', () => {
      service.beginRestoration();

      service.clearSession();

      expectAnonymous();
    });

    it('invalidates generations on repeated clearing', () => {
      service.clearSession();

      const previous =
        service.getGeneration();

      service.clearSession();

      expect(
        service.getGeneration(),
      ).toBe(previous + 1);

      expectAnonymous();
    });

    it('finishes a current failed operation anonymously', () => {
      const generation =
        service.beginAuthentication();

      expect(
        service.finishAsAnonymous(generation),
      ).toBe(true);

      expectAnonymous();
    });

    it('does not clear a newer authenticated session', () => {
      const previous =
        service.beginAuthentication();

      authenticate();

      expect(
        service.finishAsAnonymous(previous),
      ).toBe(false);

      expect(
        service.isAuthenticated(),
      ).toBe(true);
    });

    it('clears local state before a new authentication attempt', () => {
      const previous = authenticate();

      const next =
        service.beginAuthentication();

      expect(next).toBe(previous + 1);

      expectAnonymous();
    });
  });

  describe('public state and credential isolation', () => {
    it('does not expose access credentials in public state', () => {
      authenticate();

      expect(
        Object.keys(service.state()).sort(),
      ).toEqual(['account', 'status']);

      expect(
        JSON.stringify(service.state()),
      ).not.toContain(ACCESS_TOKEN);
    });

    it('does not expose the token in enumerable service fields', () => {
      authenticate();

      expect(
        JSON.stringify(service),
      ).not.toContain(ACCESS_TOKEN);
    });

    it('freezes the public account', () => {
      authenticate();

      expect(
        Object.isFrozen(service.account()),
      ).toBe(true);
    });

    it('freezes updated account information', () => {
      const generation = authenticate();

      service.updateAccount(
        generation,
        {
          ...ACCOUNT,
          emailVerified: true,
        },
      );

      expect(
        Object.isFrozen(service.account()),
      ).toBe(true);
    });

    it('copies account input before storing it', () => {
      const account = {
        ...ACCOUNT,
      };

      const generation =
        service.beginAuthentication();

      service.establishSession(
        generation,
        CREDENTIALS,
        account,
        NOW,
      );

      account.fullName = 'Modified externally';

      expect(
        service.account()?.fullName,
      ).toBe(ACCOUNT.fullName);
    });

    it('copies credential input before storing it', () => {
      const credentials = {
        ...CREDENTIALS,
      };

      const generation =
        service.beginAuthentication();

      service.establishSession(
        generation,
        credentials,
        ACCOUNT,
        NOW,
      );

      credentials.accessToken =
        REFRESHED_TOKEN;

      expect(service.getAccessToken()).toBe(
        ACCESS_TOKEN,
      );
    });

    it('does not write credentials to browser storage', () => {
      const write = vi.spyOn(
        Storage.prototype,
        'setItem',
      );

      authenticate();

      service.replaceCredentials(
        service.getGeneration(),
        REFRESHED,
        NOW,
      );

      service.clearSession();

      expect(write).not.toHaveBeenCalled();
    });

    it('does not read credentials from browser storage', () => {
      const read = vi.spyOn(
        Storage.prototype,
        'getItem',
      );

      const generation =
        service.beginRestoration();

      service.finishAsAnonymous(generation);

      authenticate();

      service.getAccessToken();

      expect(read).not.toHaveBeenCalled();
    });

    it('does not share credentials between separate instances', () => {
      authenticate();

      const another =
        new AuthStateService();

      expect(another.status()).toBe(
        'UNINITIALIZED',
      );

      expect(
        another.getAccessToken(),
      ).toBeNull();
    });
  });

  describe('stale operation protection', () => {
    it('ignores obsolete establishment before parsing its payload', () => {
      const previous =
        service.beginAuthentication();

      service.clearSession();

      expect(
        service.establishSession(
          previous,
          null as unknown as AccessCredentialsResponse,
          null as unknown as OwnAccountResponse,
          NaN,
        ),
      ).toBe(false);

      expectAnonymous();
    });

    it('ignores obsolete refresh before parsing its payload', () => {
      const previous = authenticate();

      service.clearSession();

      expect(
        service.replaceCredentials(
          previous,
          null as unknown as AccessCredentialsResponse,
          NaN,
        ),
      ).toBe(false);

      expectAnonymous();
    });

    it('ignores obsolete account update before parsing its payload', () => {
      const previous = authenticate();

      service.clearSession();

      expect(
        service.updateAccount(
          previous,
          null as unknown as OwnAccountResponse,
        ),
      ).toBe(false);

      expectAnonymous();
    });

    it('prevents an older account from replacing a newer account', () => {
      const previous =
        service.beginAuthentication();

      const current =
        service.beginAuthentication();

      service.establishSession(
        current,
        {
          ...CREDENTIALS,
          userId: OTHER_USER_ID,
        },
        {
          ...ACCOUNT,
          id: OTHER_USER_ID,
        },
        NOW,
      );

      expect(
        service.establishSession(
          previous,
          CREDENTIALS,
          ACCOUNT,
          NOW,
        ),
      ).toBe(false);

      expect(service.account()?.id).toBe(
        OTHER_USER_ID,
      );
    });
  });
});
