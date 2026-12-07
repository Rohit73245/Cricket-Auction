import {
  describe,
  expect,
  it,
} from 'vitest';

import express from 'express';

import request from 'supertest';

import { gzipSync } from 'node:zlib';

import {
  createAuthJsonMiddleware,
  hasSupportedAuthContentEncoding,
} from './auth-json.middleware.js';

import {
  AUTH_JSON_POLICY,
} from './auth-json.policy.js';

const SECRET = 'SyntheticParserSecret123!';

const VALID = JSON.stringify({
  identifier: 'Synthetic_45',
  password: SECRET,
});

function createProbe() {
  const app = express();

  let calls = 0;

  app.post(
    '/auth/login',
    createAuthJsonMiddleware(),
    (req, res) => {
      calls++;

      res.status(201).json({
        accepted: true,
        passwordPreserved:
          req.body.password === SECRET,
      });
    },
  );

  // Existing ordinary parser remains separate.
  app.use(express.json());
  app.use(express.urlencoded({
    extended: true,
  }));

  app.post('/ordinary', (_req, res) => {
    res.status(201).json({
      accepted: true,
    });
  });

  return {
    app,
    calls: () => calls,
  };
}

describe('Authentication content encoding', () => {
  it.each([
    [],
    ['Host', 'localhost'],
    ['Content-Encoding', 'identity'],
    ['content-encoding', 'IDENTITY'],
    ['CONTENT-ENCODING', ' identity '],
  ].map(headers => [headers]))(
    'accepts absent or identity encoding',
    headers => {
      expect(
        hasSupportedAuthContentEncoding(headers),
      ).toBe(true);
    },
  );

  it.each([
    undefined,
    null,
    {},
    true,
    ['Content-Encoding'],
    ['Content-Encoding', 123],
    ['Content-Encoding', ''],
    ['Content-Encoding', 'gzip'],
    ['Content-Encoding', 'deflate'],
    ['Content-Encoding', 'br'],
    ['Content-Encoding', 'identity, identity'],
    ['Content-Encoding', 'identity\n'],
    [
      'Content-Encoding', 'identity',
      'content-encoding', 'identity',
    ],
    [
      'Content-Encoding', 'identity',
      'content-encoding', 'gzip',
    ],
  ].map(headers => [headers]))(
    'rejects invalid or duplicate encoding',
    headers => {
      expect(
        hasSupportedAuthContentEncoding(headers),
      ).toBe(false);
    },
  );
});

describe('Defensive content encoding validation', () => {
  it.each([
    'identity\r',
    'identity\n',
    'identity\r\n',
    'identity\u0000',
    'identity\u000B',
    'identity\u000C',
    'identity\u001F',
    'identity\u007F',
    'identity\u0085',
    'identity\u00A0',
    'identity\u2028',
    'identity\u2029',
    'identity\uFEFF',
    'identity\uD800',
    'identity😀',
    'iden\t tity',
    '\u0000identity',
    '\u2028identity',
    '\uFEFFidentity',
    'identıty',
  ])('rejects prohibited encoding characters', value => {
    expect(
      hasSupportedAuthContentEncoding([
        'Content-Encoding',
        value,
      ]),
    ).toBe(false);
  });

  it.each([
    'identity',
    'IDENTITY',
    'Identity',
    '\tidentity\t',
    ' \tIDENTITY\t ',
  ])('preserves valid identity encoding', value => {
    expect(
      hasSupportedAuthContentEncoding([
        'Content-Encoding',
        value,
      ]),
    ).toBe(true);
  });
});

describe('Authentication JSON HTTP middleware', () => {
  it.each([
    'application/json',
    'application/json; charset=utf-8',
    'APPLICATION/JSON',
    'application/json; charset="UTF-8"',
  ])('accepts supported media type %s',
    async contentType => {
      const probe = createProbe();

      const response = await request(probe.app)
        .post('/auth/login')
        .set('Content-Type', contentType)
        .send(VALID)
        .expect(201);

      expect(response.body).toEqual({
        accepted: true,
        passwordPreserved: true,
      });

      expect(probe.calls()).toBe(1);

      expect(response.text)
        .not.toContain(SECRET);
    },
  );

  it.each([
    'text/plain',
    'application/octet-stream',
    'application/x-www-form-urlencoded',
    'multipart/form-data; boundary=synthetic',
    'application/problem+json',
    'application/json; charset=utf-16',
    'application/json; charset=invalid',
  ])('rejects unsupported media type %s',
    async contentType => {
      const probe = createProbe();

      const response = await request(probe.app)
        .post('/auth/login')
        .set('Content-Type', contentType)
        .send(VALID)
        .expect(415);

      expect(response.body).toEqual({
        statusCode: 415,
        message:
          'Authentication requests require UTF-8 JSON.',
        error: 'Unsupported Media Type',
      });

      expect(probe.calls()).toBe(0);
    },
  );

  it('rejects a missing content type', async () => {
    const probe = createProbe();

    await request(probe.app)
      .post('/auth/login')
      .expect(415);

    expect(probe.calls()).toBe(0);
  });

  it.each([
    '',
    ' ',
    'null',
    'true',
    '123',
    '"Synthetic123"',
    '[]',
    '[{}]',
    '{"password":',
    '{"password":' + SECRET + '}',
    VALID.slice(0, -1) + ',}',
    '{"password":"short",' + VALID.slice(1),
    VALID.slice(0, -1) + ',"password":"short"}',
    VALID.slice(0, -1) +
      `,"password":"${SECRET}"}`,
    VALID.slice(0, -1) +
      `,"pass\\u0077ord":"${SECRET}"}`,
    '{"nested":{"a":1,"a":2}}',
    '\uFEFF' + VALID,
  ])('rejects invalid or ambiguous JSON',
    async body => {
      const probe = createProbe();

      const response = await request(probe.app)
        .post('/auth/login')
        .set('Content-Type', 'application/json')
        .send(body)
        .expect(400);

      expect(response.body).toEqual({
        statusCode: 400,
        message: 'Invalid authentication request.',
        error: 'Bad Request',
      });

      expect(response.text)
        .not.toContain(SECRET);

      expect(response.headers['set-cookie'])
        .toBeUndefined();

      expect(probe.calls()).toBe(0);
    },
  );

  it('accepts an exact-limit JSON request',
    async () => {
      const probe = createProbe();

      const body = VALID + ' '.repeat(
        AUTH_JSON_POLICY.maxBytes -
        Buffer.byteLength(VALID),
      );

      await request(probe.app)
        .post('/auth/login')
        .set('Content-Type', 'application/json')
        .send(body)
        .expect(201);

      expect(probe.calls()).toBe(1);
    },
  );

  it('rejects a request one byte above the limit',
    async () => {
      const probe = createProbe();

      const body = VALID + ' '.repeat(
        AUTH_JSON_POLICY.maxBytes -
        Buffer.byteLength(VALID) + 1,
      );

      const response = await request(probe.app)
        .post('/auth/login')
        .set('Content-Type', 'application/json')
        .send(body)
        .expect(413);

      expect(response.body).toEqual({
        statusCode: 413,
        message: 'Authentication request is too large.',
        error: 'Payload Too Large',
      });

      expect(probe.calls()).toBe(0);
    },
  );

  it('accepts explicit identity encoding',
    async () => {
      const probe = createProbe();

      await request(probe.app)
        .post('/auth/login')
        .set('Content-Type', 'application/json')
        .set('Content-Encoding', 'identity')
        .send(VALID)
        .expect(201);

      expect(probe.calls()).toBe(1);
    },
  );

  it('rejects compressed authentication bodies',
    async () => {
      const probe = createProbe();

      await request(probe.app)
        .post('/auth/login')
        .set('Content-Type', 'application/json')
        .set('Content-Encoding', 'gzip')
        .send(gzipSync(Buffer.from(VALID)))
        .expect(415);

      expect(probe.calls()).toBe(0);
    },
  );

  it('preserves ordinary JSON requests',
    async () => {
      const probe = createProbe();

      await request(probe.app)
        .post('/ordinary')
        .send({ name: 'Ordinary request' })
        .expect(201);
    },
  );

  it('preserves ordinary URL-encoded requests',
    async () => {
      const probe = createProbe();

      await request(probe.app)
        .post('/ordinary')
        .type('form')
        .send({ name: 'Ordinary request' })
        .expect(201);
    },
  );

  it('does not impose auth size limits on ordinary routes',
    async () => {
      const probe = createProbe();

      await request(probe.app)
        .post('/ordinary')
        .send({
          name: 'a'.repeat(20 * 1024),
        })
        .expect(201);
    },
  );
});
