import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import {
  GOOGLE_CLIENT_ID,
  GOOGLE_IDENTITY_SCRIPT_URL,
  isValidGoogleClientId,
} from './google-sdk.config';

const VALID_ID =
  '123456789012-example_client-id.apps.googleusercontent.com';

describe('Google SDK configuration', () => {
  it('uses the exact official Google SDK URL', () => {
    expect(GOOGLE_IDENTITY_SCRIPT_URL).toBe(
      'https://accounts.google.com/gsi/client',
    );
  });

  it('defaults to an empty client ID', () => {
    TestBed.configureTestingModule({});

    expect(TestBed.inject(GOOGLE_CLIENT_ID)).toBe('');
  });

  it('does not enable Google with the default configuration', () => {
    TestBed.configureTestingModule({});

    expect(
      isValidGoogleClientId(
        TestBed.inject(GOOGLE_CLIENT_ID),
      ),
    ).toBe(false);
  });

  it('supports an explicitly configured client ID', () => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: GOOGLE_CLIENT_ID,
          useValue: VALID_ID,
        },
      ],
    });

    expect(TestBed.inject(GOOGLE_CLIENT_ID))
      .toBe(VALID_ID);

    expect(isValidGoogleClientId(
      TestBed.inject(GOOGLE_CLIENT_ID),
    )).toBe(true);
  });

  it.each([
    VALID_ID,
    '1-a.apps.googleusercontent.com',
    '123456-AbC123.apps.googleusercontent.com',
    '123456-abc_def-ghi.apps.googleusercontent.com',
  ])('accepts structurally valid client ID %#', value => {
    expect(isValidGoogleClientId(value)).toBe(true);
  });

  it.each([
    '',
    ' ',
    'undefined',
    'null',
    'client-id',
    '123456.apps.googleusercontent.com',
    'abc-client.apps.googleusercontent.com',
    '123456-.apps.googleusercontent.com',
    '123456-client',
    '123456-client.googleusercontent.com',
    '123456-client.apps.googleusercontent.net',
    '123456-client.apps.googleusercontent.com.evil.example',
    'https://' + VALID_ID,
    VALID_ID + '/',
    VALID_ID + '?query=value',
    VALID_ID + '#fragment',
    VALID_ID + ':443',
    VALID_ID + '\n',
    VALID_ID + '\r',
    VALID_ID + '\r\n',
    VALID_ID + '\t',
    VALID_ID + '\u0000',
    VALID_ID + '\u2028',
    VALID_ID + '\u2029',
    ' ' + VALID_ID,
    VALID_ID + ' ',
    '123456-cl ient.apps.googleusercontent.com',
    '123456-cl/ient.apps.googleusercontent.com',
    '123456-cl\\ient.apps.googleusercontent.com',
    '123456-cl%20ient.apps.googleusercontent.com',
    '123456-cl@ient.apps.googleusercontent.com',
    '123456-clïent.apps.googleusercontent.com',
    '123456-client.APPS.GOOGLEUSERCONTENT.COM',
    '123456-client.apps.googleusercontent.com.',
    '123456-client.apps.googleusercontent.com\nextra',
  ])('rejects malformed client ID %#', value => {
    expect(isValidGoogleClientId(value)).toBe(false);
  });

  it.each([
    undefined,
    null,
    true,
    false,
    123456,
    {},
    [],
    [VALID_ID],
    new String(VALID_ID),
    { clientId: VALID_ID },
  ])('rejects non-string configuration %#', value => {
    expect(isValidGoogleClientId(value)).toBe(false);
  });

  it('accepts the maximum permitted length', () => {
    const prefix = '123456-';
    const suffix = '.apps.googleusercontent.com';

    const value =
      prefix +
      'a'.repeat(512 - prefix.length - suffix.length) +
      suffix;

    expect(value.length).toBe(512);
    expect(isValidGoogleClientId(value)).toBe(true);
  });

  it('rejects values exceeding the maximum length', () => {
    const prefix = '123456-';
    const suffix = '.apps.googleusercontent.com';

    const value =
      prefix +
      'a'.repeat(513 - prefix.length - suffix.length) +
      suffix;

    expect(value.length).toBe(513);
    expect(isValidGoogleClientId(value)).toBe(false);
  });
});
