import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  UnsupportedMediaTypeException,
} from '@nestjs/common';

import {
  isAuthJsonContentType,
  hasAuthJsonContentType,
  assertAuthJsonContentType,
} from './auth-content-type.policy.js';

describe('Authentication JSON content-type policy', () => {
  describe('Media type validation', () => {
    it.each([
      'application/json',
      'APPLICATION/JSON',
      'Application/Json',
      ' application/json ',
      '\tapplication/json\t',
      'application/json;charset=utf-8',
      'application/json; charset=utf-8',
      'application/json; charset=UTF-8',
      'application/json; CHARSET=UTF-8',
      'application/json; charset="utf-8"',
      'application/json; charset="UTF-8"',
      'application/json ; charset = utf-8',
      'application/json;\tcharset=utf-8',
      'application/json; charset=utf-8 ',
    ])('accepts supported JSON media type %j', value => {
      expect(isAuthJsonContentType(value)).toBe(true);
    });

    it.each([
      undefined,
      null,
      true,
      123,
      [],
      {},
      ['application/json'],
      '',
      ' ',
      'application/x-www-form-urlencoded',
      'multipart/form-data; boundary=synthetic',
      'text/plain',
      'text/json',
      'application/octet-stream',
      'application/xml',
      'application/problem+json',
      'application/vnd.api+json',
      'application/jsonp',
      'application/json/extra',
      'application/json; charset=utf-16',
      'application/json; charset=utf-16le',
      'application/json; charset=iso-8859-1',
      'application/json; charset=invalid',
      'application/json; charset=utf8',
      'application/json; charset=',
      'application/json; charset="utf-8',
      'application/json; charset=utf-8"',
      'application/json; charset=utf-8; charset=utf-8',
      'application/json; charset=utf-8; charset=utf-16',
      'application/json; profile=synthetic',
      'application/json;',
      'application/json, application/json',
      'application/json, text/plain',
      'application/json\r',
      'application/json\n',
      'application/json\r\n',
      'application/json\u0000',
      'application/json\u2028',
      'application/json\u2029',
      'application/json' + ' '.repeat(129),
    ].map(value => [value]))(
      'rejects unsupported media type',
      value => {
        expect(isAuthJsonContentType(value))
          .toBe(false);
      },
    );
  });

  describe('Raw HTTP header validation', () => {
    it.each([
      ['Content-Type', 'application/json'],
      ['content-type', 'application/json'],
      ['CONTENT-TYPE', 'application/json'],
      [
        'Content-Type',
        'application/json; charset=utf-8',
      ],
      [
        'Host',
        'localhost',
        'Content-Type',
        'application/json',
      ],
      [
        'Content-Type',
        'application/json',
        'Accept',
        'application/json',
      ],
    ].map(headers => [headers]))(
      'accepts exactly one valid content-type header',
      headers => {
        expect(hasAuthJsonContentType(headers))
          .toBe(true);

        expect(() => {
          assertAuthJsonContentType(headers);
        }).not.toThrow();
      },
    );

    it.each([
      undefined,
      null,
      true,
      123,
      {},
      'application/json',
      [],
      ['Content-Type'],
      ['Content-Type', 123],
      [123, 'application/json'],
      ['Host', 'localhost'],
      ['Content-Type', ''],
      ['Content-Type', 'text/plain'],
      [
        'Content-Type',
        'application/x-www-form-urlencoded',
      ],
      [
        'Content-Type',
        'application/json',
        'Content-Type',
        'application/json',
      ],
      [
        'Content-Type',
        'application/json',
        'content-type',
        'application/json',
      ],
      [
        'Content-Type',
        'application/json',
        'CONTENT-TYPE',
        'text/plain',
      ],
      [
        'Content-Type',
        'text/plain',
        'content-type',
        'application/json',
      ],
      [
        'Content-Type',
        '',
        'content-type',
        'application/json',
      ],
      [
        'Content-Type',
        'application/json',
        'Accept',
      ],
      [
        'Content-Type',
        'application/json',
        'Host',
        null,
      ],
      [
        'Content-Type',
        'application/json, application/json',
      ],
    ].map(headers => [headers]))(
      'rejects missing, invalid or duplicate headers',
      headers => {
        expect(hasAuthJsonContentType(headers))
          .toBe(false);

        expect(() => {
          assertAuthJsonContentType(headers);
        }).toThrow(UnsupportedMediaTypeException);
      },
    );

    it('returns a sanitized HTTP 415 response', () => {
      const secret = 'SyntheticContentTypeSecret123!';

      let caught: unknown;

      try {
        assertAuthJsonContentType([
          'Content-Type',
          secret,
        ]);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(
        UnsupportedMediaTypeException,
      );

      const exception =
        caught as UnsupportedMediaTypeException;

      expect(exception.getStatus()).toBe(415);

      expect(exception.getResponse()).toEqual({
        statusCode: 415,
        message:
          'Authentication requests require UTF-8 JSON.',
        error: 'Unsupported Media Type',
      });

      expect(
        JSON.stringify(exception.getResponse()),
      ).not.toContain(secret);
    });

    it('does not mutate raw request headers', () => {
      const headers = Object.freeze([
        'Content-Type',
        'application/json',
        'Accept',
        'application/json',
      ]);

      const before = JSON.stringify(headers);

      expect(hasAuthJsonContentType(headers))
        .toBe(true);

      expect(JSON.stringify(headers)).toBe(before);
    });
  });
});
