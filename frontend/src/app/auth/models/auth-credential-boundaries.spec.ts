import { TestBed } from '@angular/core/testing';

import {
  provideHttpClient,
} from '@angular/common/http';

import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import {
  AuthResponseValidationError,
  parseAccessCredentialsResponse,
  parseGoogleChallengeResponse,
  parseGoogleAuthenticationResponse,
} from './auth-response.validation';

import {
  AuthApiService,
} from '../services/auth-api.service';

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const EXPIRES_AT =
  '2026-12-11T12:05:00.000Z';

const CANONICAL_SECRET =
  'A'.repeat(43);

const CANONICAL_FINAL_CHARACTERS =
  'AEIMQUYcgkosw048';

const BASE64URL_CHARACTERS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZ' +
  'abcdefghijklmnopqrstuvwxyz' +
  '0123456789-_';

function accessToken(length: number): string {
  return 'A'.repeat(length - 4) + '.B.C';
}

function credentials(token: string) {
  return {
    userId: USER_ID,
    accessToken: token,
    tokenType: 'Bearer',
    expiresIn: 900,
  };
}

function challenge(nonce: unknown) {
  return {
    nonce,
    expiresAt: EXPIRES_AT,
  };
}

function enrollment(token: unknown) {
  return {
    status: 'REGISTRATION_REQUIRED',
    token,
    expiresAt: EXPIRES_AT,
    fullName: null,
  };
}

describe('Authentication credential boundaries', () => {
  describe('Access-token length', () => {
    it.each([4094, 4095, 4096])(
      'accepts an access token of %i characters',
      (length) => {
        const token = accessToken(length);

        expect(token.length).toBe(length);

        expect(
          parseAccessCredentialsResponse(
            credentials(token),
          ).accessToken,
        ).toBe(token);
      },
    );

    it.each([4097, 4098, 8192, 16384])(
      'rejects an access token of %i characters',
      (length) => {
        expect(
          () => parseAccessCredentialsResponse(
            credentials(accessToken(length)),
          ),
        ).toThrow(AuthResponseValidationError);
      },
    );
  });

  describe('Canonical Google secret encoding', () => {
    const finalCharacters =
      BASE64URL_CHARACTERS.split('');

    it.each(finalCharacters)(
      'validates nonce final character %s',
      (character) => {
        const nonce =
          'A'.repeat(42) + character;

        if (
          CANONICAL_FINAL_CHARACTERS.includes(
            character,
          )
        ) {
          expect(
            parseGoogleChallengeResponse(
              challenge(nonce),
            ).nonce,
          ).toBe(nonce);
        } else {
          expect(
            () => parseGoogleChallengeResponse(
              challenge(nonce),
            ),
          ).toThrow(AuthResponseValidationError);
        }
      },
    );

    it.each(finalCharacters)(
      'validates enrollment final character %s',
      (character) => {
        const token =
          'A'.repeat(42) + character;

        if (
          CANONICAL_FINAL_CHARACTERS.includes(
            character,
          )
        ) {
          expect(
            parseGoogleAuthenticationResponse(
              enrollment(token),
            ),
          ).toEqual(enrollment(token));
        } else {
          expect(
            () => parseGoogleAuthenticationResponse(
              enrollment(token),
            ),
          ).toThrow(AuthResponseValidationError);
        }
      },
    );

    const invalidSecrets: unknown[] = [
      '',
      'A'.repeat(42),
      'A'.repeat(44),
      'A'.repeat(64),
      CANONICAL_SECRET + '=',
      CANONICAL_SECRET + '\n',
      CANONICAL_SECRET + '\r',
      ' ' + CANONICAL_SECRET,
      CANONICAL_SECRET + ' ',
      '+' + 'A'.repeat(42),
      '/' + 'A'.repeat(42),
      '=' + 'A'.repeat(42),
      '\n' + 'A'.repeat(42),
      '\u0000' + 'A'.repeat(42),
      '\u00e9' + 'A'.repeat(42),
      null,
      undefined,
      123,
      true,
      {},
      [],
    ];

    it.each(
      invalidSecrets.map((value) => [value]),
    )(
      'rejects invalid nonce fixture %#',
      (value) => {
        expect(
          () => parseGoogleChallengeResponse(
            challenge(value),
          ),
        ).toThrow(AuthResponseValidationError);
      },
    );

    it.each(
      invalidSecrets.map((value) => [value]),
    )(
      'rejects invalid enrollment fixture %#',
      (value) => {
        expect(
          () => parseGoogleAuthenticationResponse(
            enrollment(value),
          ),
        ).toThrow(AuthResponseValidationError);
      },
    );

    it('accepts URL-safe characters within the secret', () => {
      const nonce =
        '-_'.repeat(21) + 'A';

      expect(
        parseGoogleChallengeResponse(
          challenge(nonce),
        ).nonce,
      ).toBe(nonce);
    });

    it('accepts mixed-case canonical enrollment secrets', () => {
      const token =
        'aB9'.repeat(14) + '8';

      expect(
        parseGoogleAuthenticationResponse(
          enrollment(token),
        ),
      ).toEqual(enrollment(token));
    });
  });

  describe('HTTP authorization boundaries', () => {
    let api: AuthApiService;
    let http: HttpTestingController;

    beforeEach(() => {
      TestBed.configureTestingModule({
        providers: [
          provideHttpClient(),
          provideHttpClientTesting(),
        ],
      });

      api = TestBed.inject(AuthApiService);

      http = TestBed.inject(
        HttpTestingController,
      );
    });

    afterEach(() => {
      http.verify();
      TestBed.resetTestingModule();
    });

    it.each([4097, 8192, 16384])(
      'rejects oversized me authorization of %i characters',
      (length) => {
        expect(
          () => api.me(accessToken(length)),
        ).toThrow();

        http.expectNone(
          () => true,
        );
      },
    );

    it.each([4097, 8192, 16384])(
      'rejects oversized logout authorization of %i characters',
      (length) => {
        expect(
          () => api.logout(accessToken(length)),
        ).toThrow();

        http.expectNone(
          () => true,
        );
      },
    );

    it('permits maximum-length me authorization', () => {
      const token = accessToken(4096);

      const subscription =
        api.me(token).subscribe();

      const request = http.expectOne(
        'http://localhost:3000/api/v1/auth/me',
      );

      expect(request.request.method).toBe('GET');

      expect(
        request.request.headers.get(
          'Authorization',
        ),
      ).toBe('Bearer ' + token);

      subscription.unsubscribe();
    });

    it('permits maximum-length logout authorization', () => {
      const token = accessToken(4096);

      api.logout(token).subscribe();

      const request = http.expectOne(
        'http://localhost:3000/api/v1/auth/logout',
      );

      expect(request.request.method).toBe('POST');

      expect(
        request.request.headers.get(
          'Authorization',
        ),
      ).toBe('Bearer ' + token);

      request.flush(null, {
        status: 204,
        statusText: 'No Content',
      });
    });
  });
});
