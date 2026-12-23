import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import {
  AUTH_API_BASE_URL,
  AUTH_API_ENDPOINTS,
  AuthApiConfigurationError,
  DEFAULT_AUTH_API_BASE_URL,
  buildAuthApiUrl,
  normalizeAuthApiBaseUrl,
} from './auth-api.config';

import type {
  AuthApiEndpoint,
} from './auth-api.config';

const LOCAL =
  'http://localhost:3000/api/v1/auth';

const HTTPS =
  'https://api.example.invalid/api/v1/auth';

function expectInvalid(
  operation: () => unknown,
): void {
  let caught: unknown;

  try {
    operation();
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(
    AuthApiConfigurationError,
  );

  expect(caught).toMatchObject({
    name: 'AuthApiConfigurationError',
    message: 'Invalid authentication API configuration.',
  });

  expect(
    Object.prototype.hasOwnProperty.call(
      caught,
      'cause',
    ),
  ).toBe(false);
}

describe('authentication API configuration', () => {
  describe('dependency injection', () => {
    it('provides the exact local development default', () => {
      expect(DEFAULT_AUTH_API_BASE_URL).toBe(LOCAL);

      expect(
        normalizeAuthApiBaseUrl(
          DEFAULT_AUTH_API_BASE_URL,
        ),
      ).toBe(LOCAL);
    });

    it('injects the default API base URL', () => {
      TestBed.configureTestingModule({});

      expect(
        TestBed.inject(AUTH_API_BASE_URL),
      ).toBe(LOCAL);
    });

    it('supports an explicit HTTPS configuration', () => {
      TestBed.configureTestingModule({
        providers: [
          {
            provide: AUTH_API_BASE_URL,
            useValue: HTTPS,
          },
        ],
      });

      expect(
        normalizeAuthApiBaseUrl(
          TestBed.inject(AUTH_API_BASE_URL),
        ),
      ).toBe(HTTPS);
    });
  });

  describe('accepted API destinations', () => {
    it.each([
      LOCAL,
      HTTPS,
      'http://127.0.0.1:3000/api/v1/auth',
      'http://[::1]:3000/api/v1/auth',
      'http://localhost/api/v1/auth',
      'https://localhost:3000/api/v1/auth',
      'https://api.example.invalid:8443/api/v1/auth',
    ])('accepts canonical URL %s', (url) => {
      expect(
        normalizeAuthApiBaseUrl(url),
      ).toBe(url);
    });

    it.each([
      LOCAL,
      HTTPS,
      'http://127.0.0.1:3000/api/v1/auth',
      'http://[::1]:3000/api/v1/auth',
    ])('normalizes one trailing slash for %s', (url) => {
      expect(
        normalizeAuthApiBaseUrl(`${url}/`),
      ).toBe(url);
    });
  });

  describe('invalid configuration values', () => {
    it.each([
      null,
      undefined,
      false,
      true,
      0,
      3000,
      {},
      [],
      '',
      ' ',
    ])('rejects invalid value %s', (value) => {
      expectInvalid(
        () => normalizeAuthApiBaseUrl(value),
      );
    });
  });

  describe('transport restrictions', () => {
    it.each([
      'http://api.example.invalid/api/v1/auth',
      'http://192.168.1.10/api/v1/auth',
      'http://0.0.0.0:3000/api/v1/auth',
      'http://localhost.example.invalid/api/v1/auth',
      'http://127.0.0.2/api/v1/auth',
      'http://localhost./api/v1/auth',
      'http://127.1/api/v1/auth',
      'http://2130706433/api/v1/auth',
      'http://0x7f000001/api/v1/auth',
      'http://[::ffff:127.0.0.1]/api/v1/auth',
      'ftp://localhost/api/v1/auth',
      'ws://localhost/api/v1/auth',
      'wss://api.example.invalid/api/v1/auth',
      'file:///api/v1/auth',
      'javascript:alert(1)',
      'data:text/plain,fixture',
      '//localhost:3000/api/v1/auth',
      '/api/v1/auth',
      'localhost:3000/api/v1/auth',
    ])('rejects unsupported destination %s', (url) => {
      expectInvalid(
        () => normalizeAuthApiBaseUrl(url),
      );
    });
  });

  describe('URL canonicalization and boundaries', () => {
    it.each([
      ` ${LOCAL}`,
      `${LOCAL} `,
      `${LOCAL}\n`,
      `${LOCAL}\t`,
      `${LOCAL}\u0000`,
      `${LOCAL}\u007f`,
      `${LOCAL}?`,
      `${LOCAL}?fixture=1`,
      `${LOCAL}#`,
      `${LOCAL}#fixture`,
      `${LOCAL}//`,
      `${LOCAL}/login`,
      `${LOCAL}/../auth`,
      `${LOCAL}/./`,
      `${LOCAL}/%2e`,
      'http://localhost:3000/api/v1/%61uth',
      'http://localhost:3000/api/v1//auth',
      'http://localhost:3000/api/v1/./auth',
      'http://localhost:3000/api/v1/other/../auth',
      'http://localhost:3000/api/v2/auth',
      'http://localhost:3000/api/v1/Auth',
      'http://localhost:3000/auth',
      'http://localhost:3000/',
      'http://localhost:3000',
      'http://LOCALHOST:3000/api/v1/auth',
      'HTTP://localhost:3000/api/v1/auth',
      'http://localhost:80/api/v1/auth',
      'https://api.example.invalid:443/api/v1/auth',
      'http://localhost:99999/api/v1/auth',
      'http:///localhost:3000/api/v1/auth',
      'http:\\\\localhost:3000\\api\\v1\\auth',
    ])('rejects noncanonical URL %s', (url) => {
      expectInvalid(
        () => normalizeAuthApiBaseUrl(url),
      );
    });
  });

  describe('embedded credentials', () => {
    it.each([
      'https://fixture-user@api.example.invalid/api/v1/auth',
      [
        'https://',
        'fixture-user',
        ':',
        'fixture-only-password',
        '@',
        'api.example.invalid/api/v1/auth',
      ].join(''),
      'https://@api.example.invalid/api/v1/auth',
      'https://localhost@api.example.invalid/api/v1/auth',
    ])('rejects credential-bearing URLs', (url) => {
      expectInvalid(
        () => normalizeAuthApiBaseUrl(url),
      );
    });

    it('does not disclose rejected configuration', () => {
      const marker = 'synthetic-private-marker';

      const url = [
        'https://',
        'fixture-user',
        ':',
        marker,
        '@',
        'api.example.invalid/api/v1/auth',
      ].join('');

      let caught: unknown;

      try {
        normalizeAuthApiBaseUrl(url);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(
        AuthApiConfigurationError,
      );

      expect(String(caught)).not.toContain(marker);

      expect(JSON.stringify(caught)).not.toContain(marker);
    });
  });

  describe('authentication endpoint inventory', () => {
    const expectedEndpoints = [
      ['coordinatedContextPrepare', 'coordinated/context/prepare'],
      ['coordinatedContextConfirm', 'coordinated/context/confirm'],
      [
        'coordinatedPreparationPrepare',
        'coordinated/operation/preparation-prepare',
      ],
      [
        'coordinatedPreparationStatus',
        'coordinated/operation/preparation-status',
      ],
      [
        'coordinatedPreparationCancel',
        'coordinated/operation/preparation-cancel',
      ],
      ['coordinatedOperationPrepare', 'coordinated/operation/prepare'],
      ['coordinatedOperationConfirm', 'coordinated/operation/confirm'],
      ['coordinatedOperationStatus', 'coordinated/operation/status'],
      ['coordinatedOperationFinalizeFailure', 'coordinated/operation/finalize-failure'],
      ['coordinatedGoogleSuccessorVerification', 'coordinated/google/enrollment/verify-successor'],
      ['coordinatedAbandonmentStatus', 'coordinated/operation/abandonment-status'],
      ['coordinatedOperationAbandon', 'coordinated/operation/abandon'],
      ['coordinatedLogin', 'coordinated/login'],
      ['coordinatedGoogleChallengeIssue', 'coordinated/google/challenge/issue'],
      ['coordinatedGoogleChallengeAcknowledge', 'coordinated/google/challenge/acknowledge'],
      ['coordinatedGoogleLogin', 'coordinated/google/login'],
      ['coordinatedGoogleEnrollment', 'coordinated/google/enrollment'],
      ['coordinatedGoogleEnrollmentContinue', 'coordinated/google/enrollment/continue'],
      ['coordinatedSessionRefresh', 'coordinated/session/refresh'],
      ['coordinatedSessionRestore', 'coordinated/session/restore'],
      ['coordinatedAcknowledgedLoginRestore', 'coordinated/session/restore-acknowledged-login'],
      ['coordinatedRestorationRecovery', 'coordinated/session/recover-restoration'],
      ['coordinatedSessionRecover', 'coordinated/session/recover'],
      ['coordinatedSessionAcknowledge', 'coordinated/session/acknowledge'],
      ['coordinatedSessionReconcile', 'coordinated/session/reconcile'],
      ['coordinatedSessionInspect', 'coordinated/session/inspect'],
      ['coordinatedSessionInspectExpired', 'coordinated/session/inspect-expired'],
      ['coordinatedLogoutPrepare', 'coordinated/logout/prepare'],
      ['coordinatedLogoutConfirm', 'coordinated/logout/confirm'],
      ['coordinatedLogoutPreparationStatus', 'coordinated/logout/preparation-status'],
      ['coordinatedLogoutCancelPreparation', 'coordinated/logout/cancel-preparation'],
      ['coordinatedLogoutExecute', 'coordinated/logout/execute'],
      ['coordinatedLogoutRecoverReloaded', 'coordinated/logout/recover-reloaded'],
      ['coordinatedLogoutResolveExpired', 'coordinated/logout/resolve-expired'],
      ['coordinatedLogoutStatus', 'coordinated/logout/status'],
      ['coordinatedLogoutAcknowledge', 'coordinated/logout/acknowledge'],
      ['coordinatedRevocationReconcile', 'coordinated/revocation/reconcile'],
      ['coordinatedRevocationReconcileExpired', 'coordinated/revocation/reconcile-expired'],
      ['register', 'register'],
      ['usernameAvailability', 'username-availability'],
      ['login', 'login'],
      ['refresh', 'refresh'],
      ['logout', 'logout'],
      ['sessionRecovery', 'session-recovery'],
      ['me', 'me'],
      ['verifyEmail', 'verify-email'],
      ['resendVerification', 'resend-verification'],
      ['forgotPassword', 'forgot-password'],
      ['resetPassword', 'reset-password'],
      ['googleChallenge', 'google/challenge'],
      ['googleLogin', 'google/login'],
      ['googleEnrollment', 'google/enrollment'],
    ] as const;

    it('contains exactly the fifty-two approved endpoints', () => {
      expect(AUTH_API_ENDPOINTS).toEqual(
        Object.fromEntries(expectedEndpoints),
      );

      expect(
        Object.keys(AUTH_API_ENDPOINTS),
      ).toHaveLength(52);
    });

    it('freezes the endpoint inventory', () => {
      expect(
        Object.isFrozen(AUTH_API_ENDPOINTS),
      ).toBe(true);
    });

    it.each(expectedEndpoints)(
      'builds local endpoint %s',
      (endpoint, path) => {
        expect(
          buildAuthApiUrl(LOCAL, endpoint),
        ).toBe(`${LOCAL}/${path}`);
      },
    );

    it.each(expectedEndpoints)(
      'builds HTTPS endpoint %s',
      (endpoint, path) => {
        expect(
          buildAuthApiUrl(HTTPS, endpoint),
        ).toBe(`${HTTPS}/${path}`);
      },
    );

    it.each(expectedEndpoints)(
      'normalizes trailing slash for endpoint %s',
      (endpoint, path) => {
        expect(
          buildAuthApiUrl(`${HTTPS}/`, endpoint),
        ).toBe(`${HTTPS}/${path}`);
      },
    );

    it.each([
      '',
      'unknown',
      'constructor',
      '__proto__',
      'toString',
      '../players',
      '/login',
      'google/login',
      'login?fixture=1',
      'login#fixture',
      'https://example.invalid',
      null,
      undefined,
      123,
    ])('rejects unauthorized endpoint %s', (endpoint) => {
      expectInvalid(
        () => buildAuthApiUrl(
          HTTPS,
          endpoint as AuthApiEndpoint,
        ),
      );
    });

    it('rejects invalid base URLs during endpoint construction', () => {
      expectInvalid(
        () => buildAuthApiUrl(
          'http://api.example.invalid/api/v1/auth',
          'login',
        ),
      );
    });
  });
});
