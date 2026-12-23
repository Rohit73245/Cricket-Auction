import 'reflect-metadata';

import {
  type INestApplication,
  ConflictException,
} from '@nestjs/common';

import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import request from 'supertest';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AuthRateLimitModule } from '../rate-limit/auth-rate-limit.module.js';
import { AUTH_CONFIG } from '../../config/auth-config.module.js';
import { AuthOriginGuard } from './auth-origin.guard.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  BrowserContextPersistenceService,
} from '../browser-context/browser-context-persistence.service.js';

import {
  AuthOperationPersistenceService,
} from '../operation/auth-operation-persistence.service.js';

import {
  CoordinatedCredentialCookieService,
} from '../cookies/coordinated-credential-cookie.service.js';

import {
  CoordinatedHttpCredentialService,
} from './coordinated-http-credential.service.js';

import {
  CoordinatedHttpContextController,
} from './coordinated-http-context.controller.js';

import {
  CoordinatedHttpContextService,
} from './coordinated-http-context.service.js';

const base = '/api/v1/auth/coordinated/operation';

describe('Coordinated abandonment HTTP runtime', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function fixture() {
    const generator = new BrowserContextCredentialService();

    const context = generator.generate();
    const operation = generator.generate();

    const operationId = randomUUID();
    const requestId = randomUUID();
    const expiresAt = new Date(Date.now() + 60000);

    const contexts = {
      prepare: vi.fn(),
      confirm: vi.fn(),
    };

    const operations = {
      prepare: vi.fn(),
      confirmCredential: vi.fn(),
      durablePreparationStatus: vi.fn()
        .mockResolvedValue({
          requestId,
          outcome: 'ABANDONABLE',
          operationId,
          expiresAt,
          recoveryCredential: operation.credential,
        }),
      cancelDurablePreparation: vi.fn()
        .mockResolvedValue({
          requestId,
          cancelled: true,
          recoveryCredential: operation.credential,
        }),
      findAbandonablePreparation: vi.fn()
        .mockResolvedValue({
          operationId,
          kind: 'EMAIL_LOGIN',
          expiresAt,
          recoveryCredential: operation.credential,
          recoveryCookieSlot: operation.cookieSlot,
        }),
      abandonPreparation: vi.fn()
        .mockResolvedValue({
          operationId,
          cancelled: true,
        }),
    };

    const module = await Test.createTestingModule({
      imports: [AuthRateLimitModule],
      controllers: [CoordinatedHttpContextController],
      providers: [
        CoordinatedHttpContextService,
        CoordinatedHttpCredentialService,
        CoordinatedCredentialCookieService,
        {
          provide: AUTH_CONFIG,
          useValue: { cookie: { secure: true } },
        },
        {
          provide: BrowserContextPersistenceService,
          useValue: contexts,
        },
        {
          provide: AuthOperationPersistenceService,
          useValue: operations,
        },
      ],
    })
      .overrideGuard(AuthOriginGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();

    const body = {
      contextSlot: context.cookieSlot,
      contextRevision: '1',
    };

    const cancellation = {
      ...body,
      operationId,
    };

    const cookieName =
      'cricket_auction_context_' + context.cookieSlot;

    const cookie =
      cookieName + '=' + context.credential;

    const proof = {
      cookieSlot: context.cookieSlot,
      credential: context.credential,
      expectedRevision: 1n,
    };

    function send(
      path: string,
      payload: object,
      cookies: string | null = cookie,
    ) {
      const incoming = request(app!.getHttpServer())
        .post(base + path);

      if (cookies !== null) {
        incoming.set('Cookie', cookies);
      }

      return incoming.send(payload);
    }

    return {
      context, operation, operationId, expiresAt,
      contexts, operations, body, cancellation,
      cookieName, cookie, proof, send,
      requestId,
    };
  }

  describe('Durable preparation HTTP reconciliation', () => {
    type Fixture = Awaited<ReturnType<typeof fixture>>;

    function payload(f: Fixture) {
      return {
        ...f.body,
        kind: 'EMAIL_LOGIN',
        requestId: f.requestId,
      };
    }

    const paths = [
      '/preparation-status',
      '/preparation-cancel',
    ] as const;

    it('projects safe abandonment metadata', async () => {
      const f = await fixture();

      const response = await f.send(
        '/preparation-status', payload(f),
      ).expect(200);

      expect(response.body).toEqual({
        requestId: f.requestId,
        outcome: 'ABANDONABLE',
        operationId: f.operationId,
        expiresAt: f.expiresAt.toISOString(),
      });

      expect(response.headers['cache-control'])
        .toBe('no-store');

      expect(response.headers['set-cookie'])
        .toBeUndefined();

      expect(response.text)
        .not.toContain(f.operation.credential);

      expect(f.operations.durablePreparationStatus)
        .toHaveBeenCalledExactlyOnceWith(
          f.proof, 'EMAIL_LOGIN', f.requestId,
        );

      expect(f.operations.cancelDurablePreparation)
        .not.toHaveBeenCalled();
    });

    it.each(['NOT_RECORDED', 'CANCELLED'])(
      'projects the exact %s outcome',
      async outcome => {
        const f = await fixture();

        f.operations.durablePreparationStatus
          .mockResolvedValueOnce({
            requestId: f.requestId,
            outcome,
            recoveryCredential: f.operation.credential,
          });

        const response = await f.send(
          '/preparation-status', payload(f),
        ).expect(200);

        expect(response.body).toEqual({
          requestId: f.requestId,
          outcome,
        });

        expect(response.headers['set-cookie'])
          .toBeUndefined();

        expect(f.operations.cancelDurablePreparation)
          .not.toHaveBeenCalled();
      },
    );

    it.each([
      'EMAIL_LOGIN',
      'GOOGLE_CHALLENGE',
      'GOOGLE_LOGIN',
      'SESSION_REFRESH',
      'SESSION_RESTORE',
    ])('cancels only the exact request for %s', async kind => {
      const f = await fixture();

      const response = await f.send(
        '/preparation-cancel',
        { ...payload(f), kind },
      ).expect(200);

      expect(response.body).toEqual({
        requestId: f.requestId,
        cancelled: true,
      });

      expect(response.headers['cache-control'])
        .toBe('no-store');

      expect(response.headers['set-cookie'])
        .toBeUndefined();

      expect(f.operations.cancelDurablePreparation)
        .toHaveBeenCalledExactlyOnceWith(
          f.proof, kind, f.requestId,
        );

      expect(f.operations.prepare)
        .not.toHaveBeenCalled();

      expect(f.operations.confirmCredential)
        .not.toHaveBeenCalled();

      expect(f.operations.abandonPreparation)
        .not.toHaveBeenCalled();
    });

    describe.each(paths)('%s', path => {
      it('requires the original context cookie', async () => {
        const f = await fixture();

        await f.send(path, payload(f), null)
          .expect(401);

        expect(f.operations.durablePreparationStatus)
          .not.toHaveBeenCalled();

        expect(f.operations.cancelDurablePreparation)
          .not.toHaveBeenCalled();
      });

      it('rejects duplicate context cookies', async () => {
        const f = await fixture();

        const response = await f.send(
          path,
          payload(f),
          f.cookie + '; ' + f.cookie,
        );

        expect([400, 401]).toContain(response.status);

        expect(f.operations.durablePreparationStatus)
          .not.toHaveBeenCalled();

        expect(f.operations.cancelDurablePreparation)
          .not.toHaveBeenCalled();
      });

      it.each([
        { requestId: 'invalid' },
        { requestId: null },
        { requestId: 123 },
        { kind: 'GOOGLE_ENROLLMENT' },
        { kind: 'PASSWORD_RESET' },
        { kind: 'SESSION_LOGOUT' },
        { contextRevision: '01' },
        { contextRevision: 1 },
        { operationSlot: 'unexpected' },
        { recoveryCredential: 'unexpected' },
      ])('rejects malformed request %#', async fields => {
        const f = await fixture();

        await f.send(
          path,
          { ...payload(f), ...fields },
        ).expect(400);

        expect(f.operations.durablePreparationStatus)
          .not.toHaveBeenCalled();

        expect(f.operations.cancelDurablePreparation)
          .not.toHaveBeenCalled();
      });

      it('rejects Authorization headers', async () => {
        const f = await fixture();

        await f.send(path, payload(f))
          .set('Authorization', 'Bearer synthetic')
          .expect(400);

        expect(f.operations.durablePreparationStatus)
          .not.toHaveBeenCalled();

        expect(f.operations.cancelDurablePreparation)
          .not.toHaveBeenCalled();
      });

      it('rejects unexpected query parameters', async () => {
        const f = await fixture();

        await f.send(
          path + '?unexpected=true',
          payload(f),
        ).expect(400);

        expect(f.operations.durablePreparationStatus)
          .not.toHaveBeenCalled();

        expect(f.operations.cancelDurablePreparation)
          .not.toHaveBeenCalled();
      });

      it('preserves persistence conflicts', async () => {
        const f = await fixture();

        f.operations.durablePreparationStatus
          .mockRejectedValueOnce(new ConflictException());

        f.operations.cancelDurablePreparation
          .mockRejectedValueOnce(new ConflictException());

        const response = await f.send(
          path, payload(f),
        ).expect(409);

        expect(response.headers['set-cookie'])
          .toBeUndefined();

        expect(f.operations.prepare)
          .not.toHaveBeenCalled();
      });
    });

    it('shares one allowance with existing abandonment routes',
      async () => {
        const f = await fixture();

        const routes = [
          ['/preparation-status', payload(f)],
          ['/preparation-cancel', payload(f)],
          ['/abandonment-status', f.body],
          ['/abandon', f.cancellation],
        ] as const;

        for (let i = 0; i < 120; i++) {
          const [path, body] = routes[i % routes.length]!;
          await f.send(path, body).expect(200);
        }

        for (const [path, body] of routes) {
          await f.send(path, body).expect(429);
        }

        expect(f.operations.durablePreparationStatus)
          .toHaveBeenCalledTimes(30);

        expect(f.operations.cancelDurablePreparation)
          .toHaveBeenCalledTimes(30);

        expect(f.operations.findAbandonablePreparation)
          .toHaveBeenCalledTimes(30);

        expect(f.operations.abandonPreparation)
          .toHaveBeenCalledTimes(30);
      },
      20000,
    );
  });

  it('delivers only safe discovery metadata', async () => {
    const f = await fixture();

    const response = await f.send(
      '/abandonment-status', f.body,
    ).expect(200);

    expect(response.body).toEqual({
      outcome: 'ABANDONABLE',
      operationId: f.operationId,
      kind: 'EMAIL_LOGIN',
      expiresAt: f.expiresAt.toISOString(),
    });

    expect(response.headers['cache-control'])
      .toBe('no-store');

    expect(response.headers['set-cookie'])
      .toBeUndefined();

    expect(response.text)
      .not.toContain(f.context.credential);

    expect(response.text)
      .not.toContain(f.operation.credential);

    expect(response.text)
      .not.toContain(f.operation.cookieSlot);

    expect(f.operations.findAbandonablePreparation)
      .toHaveBeenCalledExactlyOnceWith(f.proof);

    expect(f.operations.abandonPreparation)
      .not.toHaveBeenCalled();
  });

  it('returns NONE without performing cancellation', async () => {
    const f = await fixture();

    f.operations.findAbandonablePreparation
      .mockResolvedValueOnce(null);

    const response = await f.send(
      '/abandonment-status', f.body,
    ).expect(200);

    expect(response.body).toEqual({ outcome: 'NONE' });
    expect(response.headers['set-cookie']).toBeUndefined();

    expect(f.operations.abandonPreparation)
      .not.toHaveBeenCalled();
  });

  it('cancels only the explicitly selected operation', async () => {
    const f = await fixture();

    const response = await f.send(
      '/abandon', f.cancellation,
    ).expect(200);

    expect(response.body).toEqual({
      operationId: f.operationId,
      cancelled: true,
    });

    expect(response.headers['cache-control'])
      .toBe('no-store');

    expect(response.headers['set-cookie'])
      .toBeUndefined();

    expect(f.operations.abandonPreparation)
      .toHaveBeenCalledExactlyOnceWith(
        f.proof,
        f.operationId,
      );

    expect(f.operations.prepare).not.toHaveBeenCalled();
    expect(f.operations.confirmCredential)
      .not.toHaveBeenCalled();
  });

  it.each([
    '/abandonment-status',
    '/abandon',
  ])('requires the context cookie for %s', async path => {
    const f = await fixture();

    const body = path === '/abandon'
      ? f.cancellation
      : f.body;

    await f.send(path, body, null).expect(401);

    expect(f.operations.findAbandonablePreparation)
      .not.toHaveBeenCalled();

    expect(f.operations.abandonPreparation)
      .not.toHaveBeenCalled();
  });

  it.each([
    '/abandonment-status',
    '/abandon',
  ])('rejects duplicate context cookies for %s', async path => {
    const f = await fixture();

    const body = path === '/abandon'
      ? f.cancellation
      : f.body;

    const response = await f.send(
      path,
      body,
      f.cookie + '; ' + f.cookie,
    );

    expect([400, 401]).toContain(response.status);

    expect(f.operations.findAbandonablePreparation)
      .not.toHaveBeenCalled();

    expect(f.operations.abandonPreparation)
      .not.toHaveBeenCalled();
  });

  it('rejects unexpected credential fields', async () => {
    const f = await fixture();

    await f.send('/abandon', {
      ...f.cancellation,
      recoveryCredential: f.operation.credential,
    }).expect(400);

    expect(f.operations.abandonPreparation)
      .not.toHaveBeenCalled();
  });

  it('rejects invalid operation identifiers', async () => {
    const f = await fixture();

    await f.send('/abandon', {
      ...f.cancellation,
      operationId: 'invalid',
    }).expect(400);

    expect(f.operations.abandonPreparation)
      .not.toHaveBeenCalled();
  });

  it('rejects Authorization headers', async () => {
    const f = await fixture();

    await f.send('/abandon', f.cancellation)
      .set('Authorization', 'Bearer synthetic')
      .expect(400);

    expect(f.operations.abandonPreparation)
      .not.toHaveBeenCalled();
  });

  it('preserves persistence reconciliation conflicts', async () => {
    const f = await fixture();

    f.operations.abandonPreparation
      .mockRejectedValueOnce(new ConflictException());

    const response = await f.send(
      '/abandon', f.cancellation,
    ).expect(409);

    expect(response.headers['set-cookie'])
      .toBeUndefined();

    expect(f.operations.prepare).not.toHaveBeenCalled();
  });

  it('shares one IP allowance across abandonment routes',
    async () => {
      const f = await fixture();

      for (let i = 0; i < 120; i++) {
        if (i % 2 === 0) {
          await f.send(
            '/abandonment-status', f.body,
          ).expect(200);
        } else {
          await f.send(
            '/abandon', f.cancellation,
          ).expect(200);
        }
      }

      await f.send(
        '/abandonment-status', f.body,
      ).expect(429);

      await f.send(
        '/abandon', f.cancellation,
      ).expect(429);

      expect(f.operations.findAbandonablePreparation)
        .toHaveBeenCalledTimes(60);

      expect(f.operations.abandonPreparation)
        .toHaveBeenCalledTimes(60);
    },
    20000,
  );
});
