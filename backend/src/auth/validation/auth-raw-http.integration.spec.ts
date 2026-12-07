import {
  Controller,
  Module,
  Post,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';

import { NestFactory } from '@nestjs/core';

import type {
  Request,
  Response,
  NextFunction,
} from 'express';

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';

import {
  createConnection,
  type Socket,
  type AddressInfo,
} from 'node:net';

import {
  AuthBody,
} from './auth-body.decorator.js';

import {
  createAuthJsonMiddleware,
} from './auth-json.middleware.js';

import {
  AUTH_JSON_POLICY,
} from './auth-json.policy.js';

import {
  LoginDto,
} from '../dto/login.dto.js';

import {
  RegisterDto,
} from '../dto/register.dto.js';

const SECRET = 'SyntheticRawHttp123!';

const LOGIN = {
  identifier: 'Synthetic_45',
  password: SECRET,
};

const REGISTER = {
  fullName: 'Synthetic User',
  username: 'Synthetic_45',
  email: 'synthetic@example.com',
  password: SECRET,
  confirmPassword: SECRET,
};

let controllerCalls = 0;

@Controller('auth')
class RawHttpProbeController {
  @Post('login')
  login(@AuthBody('LOGIN') body: LoginDto) {
    controllerCalls++;

    return {
      accepted: true,
      passwordPreserved:
        body.password === SECRET,
    };
  }

  @Post('register')
  register(
    @AuthBody('REGISTER') body: RegisterDto,
  ) {
    controllerCalls++;

    return {
      accepted: true,
      passwordPreserved:
        body.password === SECRET,
    };
  }
}

@Module({
  controllers: [RawHttpProbeController],
})
class RawHttpProbeModule {}

describe('Raw authentication HTTP security', () => {
  let app: INestApplication;
  let port: number;

  const sockets = new Set<Socket>();

  beforeAll(async () => {
    app = await NestFactory.create(
      RawHttpProbeModule,
      { logger: false },
    );

    app.setGlobalPrefix('api/v1');

    const middleware =
      createAuthJsonMiddleware();

    app.use((
      req: Request,
      res: Response,
      next: NextFunction,
    ) => {
      const path = req.path
        .toLowerCase()
        .replace(/\/+$/, '');

      if (
        req.method === 'POST' &&
        (
          path === '/api/v1/auth/login' ||
          path === '/api/v1/auth/register'
        )
      ) {
        middleware(req, res, next);
        return;
      }

      next();
    });

    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );

    await app.listen(0, '127.0.0.1');

    const address = app.getHttpServer().address();

    if (!address || typeof address === 'string') {
      throw new Error('Expected a TCP server address.');
    }

    port = (address as AddressInfo).port;
  });

  afterAll(async () => {
    for (const socket of sockets) {
      socket.destroy();
    }

    if (app) {
      await app.close();
    }
  });

  function exchange(
    payload: Buffer,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];

      const socket = createConnection({
        host: '127.0.0.1',
        port,
      });

      sockets.add(socket);

      socket.setTimeout(3000);

      socket.once('connect', () => {
        socket.write(payload);
      });

      socket.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
      });

      socket.once('timeout', () => {
        socket.destroy(
          new Error('Raw HTTP probe timed out'),
        );
      });

      socket.once('error', reject);

      socket.once('close', hadError => {
        sockets.delete(socket);

        if (!hadError) {
          resolve(
            Buffer.concat(chunks)
              .toString('utf8'),
          );
        }
      });
    });
  }

  function rawRequest(
    route: string,
    body: Buffer,
    headers: string[] = [
      'Content-Type: application/json',
    ],
  ): Buffer {
    const head = [
      `POST /api/v1/auth/${route} HTTP/1.1`,
      `Host: 127.0.0.1:${port}`,
      'Connection: close',
      ...headers,
      `Content-Length: ${body.length}`,
      '',
      '',
    ].join('\r\n');

    return Buffer.concat([
      Buffer.from(head, 'ascii'),
      body,
    ]);
  }

  function chunkedRequest(
    route: string,
    chunks: Buffer[],
  ): Buffer {
    const head = [
      `POST /api/v1/auth/${route} HTTP/1.1`,
      `Host: 127.0.0.1:${port}`,
      'Connection: close',
      'Content-Type: application/json',
      'Transfer-Encoding: chunked',
      '',
      '',
    ].join('\r\n');

    const encoded: Buffer[] = [
      Buffer.from(head, 'ascii'),
    ];

    for (const chunk of chunks) {
      if (chunk.length === 0) {
        continue;
      }

      encoded.push(
        Buffer.from(
          `${chunk.length.toString(16)}\r\n`,
          'ascii',
        ),
        chunk,
        Buffer.from('\r\n', 'ascii'),
      );
    }

    encoded.push(
      Buffer.from('0\r\n\r\n', 'ascii'),
    );

    return Buffer.concat(encoded);
  }

  function expectStatus(
    response: string,
    status: number,
  ): void {
    expect(response).toMatch(
      new RegExp(`^HTTP/1\\.1 ${status} `),
    );

    expect(response).not.toContain(SECRET);

    expect(response).not.toContain(
      SECRET.slice(0, 12),
    );

    expect(response).not.toMatch(
      /\r\nset-cookie:/i,
    );
  }

  for (const route of ['login', 'register']) {
    const valid = Buffer.from(
      JSON.stringify(
        route === 'login' ? LOGIN : REGISTER,
      ),
      'utf8',
    );

    it(`${route}: accepts valid raw JSON`,
      async () => {
        const before = controllerCalls;

        const response = await exchange(
          rawRequest(route, valid),
        );

        expectStatus(response, 201);

        expect(response).toContain(
          '"passwordPreserved":true',
        );

        expect(controllerCalls)
          .toBe(before + 1);
      },
    );

    const malformedUtf8 = [
      [0xff],
      [0xc0, 0xaf],
      [0xed, 0xa0, 0x80],
      [0xf4, 0x90, 0x80, 0x80],
      [0xe2, 0x82],
      [0x80],
    ];

    it.each(
      malformedUtf8.map(
        (bytes, index) =>
          [index, bytes] as const,
      ),
    )(`${route}: rejects malformed UTF-8 %i`,
      async (_index, bytes) => {
        const before = controllerCalls;

        const body = Buffer.concat([
          valid.subarray(0, valid.length - 1),
          Buffer.from(',"probe":"'),
          Buffer.from(bytes),
          Buffer.from('"}'),
        ]);

        const response = await exchange(
          rawRequest(route, body),
        );

        expectStatus(response, 400);

        expect(response).toContain(
          'Invalid authentication request.',
        );

        expect(controllerCalls).toBe(before);
      },
    );

    const invalidHeaders = [
      [
        'Content-Type: application/json',
        'Content-Type: application/json',
      ],
      [
        'Content-Type: application/json',
        'content-type: text/plain',
      ],
      [
        'Content-Type: text/plain',
        'content-type: application/json',
      ],
      [
        'Content-Type: application/json',
        'Content-Encoding: identity',
        'Content-Encoding: identity',
      ],
      [
        'Content-Type: application/json',
        'Content-Encoding: identity',
        'content-encoding: gzip',
      ],
      [
        'Content-Type: application/json',
        'Content-Encoding: gzip',
      ],
      [
        'Content-Type: application/json',
        'Content-Encoding: identity, identity',
      ],
      [
        'Content-Type: application/json; charset=utf-16',
      ],
    ];

    it.each(
      invalidHeaders.map(
        (headers, index) =>
          [index, headers] as const,
      ),
    )(`${route}: rejects invalid raw headers %i`,
      async (_index, headers) => {
        const before = controllerCalls;

        const response = await exchange(
          rawRequest(route, valid, headers),
        );

        expectStatus(response, 415);

        expect(controllerCalls).toBe(before);
      },
    );

    it(`${route}: accepts valid chunked JSON`,
      async () => {
        const before = controllerCalls;

        const response = await exchange(
          chunkedRequest(route, [
            valid.subarray(0, 7),
            valid.subarray(7, 19),
            valid.subarray(19),
          ]),
        );

        expectStatus(response, 201);

        expect(controllerCalls)
          .toBe(before + 1);
      },
    );

    it(`${route}: accepts exact-limit chunked JSON`,
      async () => {
        const before = controllerCalls;

        const padding = Buffer.alloc(
          AUTH_JSON_POLICY.maxBytes -
          valid.length,
          0x20,
        );

        const response = await exchange(
          chunkedRequest(route, [
            valid,
            padding,
          ]),
        );

        expectStatus(response, 201);

        expect(controllerCalls)
          .toBe(before + 1);
      },
    );

    it(`${route}: rejects oversized chunked JSON`,
      async () => {
        const before = controllerCalls;

        const padding = Buffer.alloc(
          AUTH_JSON_POLICY.maxBytes -
          valid.length + 1,
          0x20,
        );

        const response = await exchange(
          chunkedRequest(route, [
            valid,
            padding,
          ]),
        );

        expectStatus(response, 413);

        expect(controllerCalls).toBe(before);
      },
    );

    it(`${route}: rejects chunked duplicate keys`,
      async () => {
        const before = controllerCalls;

        const response = await exchange(
          chunkedRequest(route, [
            valid.subarray(0, valid.length - 1),
            Buffer.from(',"pass'),
            Buffer.from(
              '\\u0077ord":"Different123!"}',
            ),
          ]),
        );

        expectStatus(response, 400);

        expect(controllerCalls).toBe(before);
      },
    );

    it(`${route}: remains healthy after interruption`,
      async () => {
        const before = controllerCalls;

        await new Promise<void>(
          (resolve, reject) => {
            const socket = createConnection({
              host: '127.0.0.1',
              port,
            });

            sockets.add(socket);

            socket.setTimeout(3000);

            socket.once('error', reject);

            socket.once('timeout', () => {
              socket.destroy(
                new Error(
                  'Interrupted request timed out',
                ),
              );
            });

            socket.once('connect', () => {
              const head = [
                `POST /api/v1/auth/${route} HTTP/1.1`,
                `Host: 127.0.0.1:${port}`,
                'Content-Type: application/json',
                'Content-Length: 1000',
                'Connection: close',
                '',
                '{"password":"partial',
              ].join('\r\n');

              // End transmission before the declared
              // request body has been received.
              socket.end(head);
            });

            socket.on('data', () => {
              // Drain any server rejection response.
            });

            socket.once('close', hadError => {
              sockets.delete(socket);

              if (!hadError) {
                resolve();
              }
            });
          },
        );

        expect(controllerCalls).toBe(before);

        const response = await exchange(
          rawRequest(route, valid),
        );

        expectStatus(response, 201);

        expect(controllerCalls)
          .toBe(before + 1);
      },
    );
  }
});
