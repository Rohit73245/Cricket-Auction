import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  BadRequestException,
  PayloadTooLargeException,
} from '@nestjs/common';

import {
  AUTH_JSON_POLICY,
  assertStrictAuthJson,
} from './auth-json.policy.js';

function inspect(text: string): void {
  assertStrictAuthJson(
    Buffer.from(text, 'utf8'),
  );
}

describe('Strict authentication JSON policy', () => {
  it.each([
    '{}',
    '{"identifier":"Synthetic_45","password":"Synthetic123"}',
    '{"fullName":"मराठी नाव"}',
    '{"value":"😀"}',
    '{"a":1,"b":2}',
    '{"a":true,"b":false,"c":null}',
    '{"a":-12.5e+2}',
    '{"a":0,"b":-0,"c":1E-2}',
    '{"a":[],"b":{}}',
    '{"a":[1,true,null,{}]}',
    '{"a":{"x":1},"b":{"x":2}}',
    '{"a":[{"x":1},{"x":2}]}',
    '{"a":1,"A":2}',
    '{"a":1,"nested":{"a":2}}',
    '{"a":"password","password":"Synthetic123"}',
    '{"a":"\\"password\\":123","password":"Synthetic123"}',
    '{"a":"escaped \\\\ slash"}',
    '{"a":"escaped \\/ slash"}',
    '{"a":"\\u0061"}',
    '{"\\u0061":1,"b":2}',
    '{"a":"\\b\\f\\n\\r\\t"}',
    '{"a":"{[]}"}',
    ' \r\n\t{"a":1}\t\n ',
    '{"__proto__":1}',
    '{"constructor":1,"prototype":2}',
  ])('accepts valid unambiguous JSON', text => {
    expect(() => inspect(text)).not.toThrow();
  });

  it.each([
    '{"password":"First123","password":"Second123"}',
    '{"password":"Synthetic123","password":"Synthetic123"}',
    '{"password":"short","password":"Synthetic123"}',
    '{"password":"Synthetic123","password":"short"}',
    '{"password":1,"pass\\u0077ord":2}',
    '{"\\u0070assword":1,"password":2}',
    '{"a":1,"\\u0061":2}',
    '{"\\u0061":1,"\\u0061":2}',
    '{"":1,"":2}',
    '{"a":1,"b":2,"a":3}',
    '{"a":{"x":1,"x":2}}',
    '{"a":[{"x":1,"x":2}]}',
    '{"a":{"b":{"c":1,"c":2}}}',
    '{"a":[[{"x":1,"x":2}]]}',
    '{"__proto__":1,"__proto__":2}',
    '{"constructor":1,"constructor":2}',
    '{"prototype":1,"prototype":2}',
    '{"😀":1,"\\ud83d\\ude00":2}',
    '{"a/b":1,"a\\/b":2}',
    '{"a\\\\b":1,"a\\u005cb":2}',
    '{"a\\"b":1,"a\\u0022b":2}',
  ])('rejects duplicate decoded property names', text => {
    expect(() => inspect(text))
      .toThrow(BadRequestException);
  });

  it.each([
    '',
    ' ',
    'null',
    'true',
    'false',
    '123',
    '"Synthetic123"',
    '[]',
    '[{}]',
    '{',
    '}',
    '{"a"}',
    '{"a":}',
    '{"a":1',
    '{"a":1,}',
    '{"a":1 "b":2}',
    '{"a":01}',
    '{"a":-01}',
    '{"a":+1}',
    '{"a":1.}',
    '{"a":.1}',
    '{"a":1e}',
    '{"a":1e+}',
    '{"a":NaN}',
    '{"a":Infinity}',
    '{"a":undefined}',
    '{"a":truefalse}',
    '{"a":nullx}',
    '{"a":[1,]}',
    '{"a":[,1]}',
    '{"a":[1 2]}',
    '{"a":[1}',
    '{"a":"unterminated}',
    '{"a":"invalid\\q"}',
    '{"a":"invalid\\u00ZZ"}',
    '{"a":"invalid\\u123"}',
    '{"a":"raw\nnewline"}',
    '{"a":"raw\t tab"}',
    '{"a":"raw\u0000null"}',
    '{a:1}',
    "{'a':1}",
    '{"a":1}{}',
    '{"a":1} trailing',
    '\uFEFF{"a":1}',
    '\u00A0{"a":1}',
    '{"a":1}\u2028',
  ])('rejects malformed or non-object JSON', text => {
    expect(() => inspect(text))
      .toThrow(BadRequestException);
  });

  it.each([
    undefined,
    null,
    true,
    123,
    '{}',
    [],
    {},
    new Uint8Array([123, 125]),
  ].map(value => [value]))(
    'rejects non-buffer input',
    value => {
      expect(() => assertStrictAuthJson(value))
        .toThrow(BadRequestException);
    },
  );

  it.each([
    [0xff],
    [0xc0, 0xaf],
    [0xed, 0xa0, 0x80],
    [0xe2, 0x82],
    [0xf4, 0x90, 0x80, 0x80],
  ].map(bytes => [bytes]))(
    'rejects malformed UTF-8',
    bytes => {
      const input = Buffer.concat([
        Buffer.from('{"a":"'),
        Buffer.from(bytes),
        Buffer.from('"}'),
      ]);

      expect(() => assertStrictAuthJson(input))
        .toThrow(BadRequestException);
    },
  );

  it('accepts exactly the maximum byte length', () => {
    const text = '{}' +
      ' '.repeat(AUTH_JSON_POLICY.maxBytes - 2);

    expect(Buffer.byteLength(text))
      .toBe(AUTH_JSON_POLICY.maxBytes);

    expect(() => inspect(text)).not.toThrow();
  });

  it('rejects one byte above the maximum', () => {
    const text = '{}' +
      ' '.repeat(AUTH_JSON_POLICY.maxBytes - 1);

    expect(() => inspect(text))
      .toThrow(PayloadTooLargeException);
  });

  it('measures UTF-8 bytes rather than string length', () => {
    const text = JSON.stringify({
      a: '😀'.repeat(4096),
    });

    expect(text.length)
      .toBeLessThan(AUTH_JSON_POLICY.maxBytes);

    expect(Buffer.byteLength(text))
      .toBeGreaterThan(AUTH_JSON_POLICY.maxBytes);

    expect(() => inspect(text))
      .toThrow(PayloadTooLargeException);
  });

  it('accepts the maximum permitted nesting depth', () => {
    const text =
      '{"a":'.repeat(AUTH_JSON_POLICY.maxDepth - 1) +
      '{}' +
      '}'.repeat(AUTH_JSON_POLICY.maxDepth - 1);

    expect(() => inspect(text)).not.toThrow();
  });

  it('rejects nesting above the permitted depth', () => {
    const text =
      '{"a":'.repeat(AUTH_JSON_POLICY.maxDepth) +
      '{}' +
      '}'.repeat(AUTH_JSON_POLICY.maxDepth);

    expect(() => inspect(text))
      .toThrow(BadRequestException);
  });

  it('bounds deeply nested arrays', () => {
    const text =
      '{"a":' +
      '['.repeat(1000) +
      '0' +
      ']'.repeat(1000) +
      '}';

    expect(() => inspect(text))
      .toThrow(BadRequestException);
  });

  it('does not reflect duplicate sensitive keys', () => {
    const secret = 'SyntheticSecretKey123!';

    let caught: unknown;

    try {
      inspect(
        `{"${secret}":1,"${secret}":2}`,
      );
    } catch (error) {
      caught = error;
    }

    expect(caught)
      .toBeInstanceOf(BadRequestException);

    const exception = caught as BadRequestException;

    expect(exception.getResponse()).toEqual({
      statusCode: 400,
      message: 'Invalid authentication request.',
      error: 'Bad Request',
    });

    expect(JSON.stringify(exception.getResponse()))
      .not.toContain(secret);
  });

  it('does not reflect malformed sensitive values', () => {
    const secret = 'SyntheticSecretValue123!';

    let caught: unknown;

    try {
      inspect(`{"password":${secret}}`);
    } catch (error) {
      caught = error;
    }

    expect(caught)
      .toBeInstanceOf(BadRequestException);

    const exception = caught as BadRequestException;

    expect(JSON.stringify(exception.getResponse()))
      .not.toContain(secret);
  });

  it('returns a sanitized HTTP 413 error', () => {
    let caught: unknown;

    try {
      inspect('a'.repeat(
        AUTH_JSON_POLICY.maxBytes + 1,
      ));
    } catch (error) {
      caught = error;
    }

    expect(caught)
      .toBeInstanceOf(PayloadTooLargeException);

    const exception =
      caught as PayloadTooLargeException;

    expect(exception.getStatus()).toBe(413);

    expect(exception.getResponse()).toEqual({
      statusCode: 413,
      message: 'Authentication request is too large.',
      error: 'Payload Too Large',
    });
  });

  it('does not mutate the input buffer', () => {
    const input = Buffer.from(
      '{"password":"Synthetic123"}',
    );

    const before = Buffer.from(input);

    assertStrictAuthJson(input);

    expect(input.equals(before)).toBe(true);
  });

  it('keeps policy constants immutable', () => {
    expect(Object.isFrozen(AUTH_JSON_POLICY))
      .toBe(true);
  });
});
