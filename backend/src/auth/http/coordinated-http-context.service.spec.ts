import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  CoordinatedHttpContextService,
} from './coordinated-http-context.service.js';

import {
  CoordinatedHttpCredentialService,
} from './coordinated-http-credential.service.js';

import {
  CoordinatedCredentialCookieService,
} from '../cookies/coordinated-credential-cookie.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

describe('CoordinatedHttpContextService', () => {
  const credentials =
    new BrowserContextCredentialService();

  const context = credentials.generate();
  const operation = credentials.generate();

  const contextId =
    '11111111-1111-4111-8111-111111111111';

  const operationId =
    '22222222-2222-4222-8222-222222222222';

  const contextName =
    `cricket_auction_context_${context.cookieSlot}`;

  const operationName =
    `cricket_auction_operation_${operation.cookieSlot}`;

  const kinds = [
    'EMAIL_LOGIN',
    'GOOGLE_CHALLENGE',
    'GOOGLE_LOGIN',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ] as const;

  const contexts = {
    prepare: vi.fn(),
    confirm: vi.fn(),
  };

  const operations = {
    prepare: vi.fn(),
    prepareDurable: vi.fn(),
    cancelDurablePreparation: vi.fn(),
    confirmCredential: vi.fn(),
    findAbandonablePreparation: vi.fn(),
    durablePreparationStatus: vi.fn(),
    abandonPreparation: vi.fn(),
  };

  const cookies = new CoordinatedCredentialCookieService({
    cookie: { secure: true },
  } as ConstructorParameters<
    typeof CoordinatedCredentialCookieService
  >[0]);

  const proofs =
    new CoordinatedHttpCredentialService(cookies);

  const service = new CoordinatedHttpContextService(
    contexts as unknown as ConstructorParameters<
      typeof CoordinatedHttpContextService
    >[0],
    operations as unknown as ConstructorParameters<
      typeof CoordinatedHttpContextService
    >[1],
    cookies,
    proofs,
  );

  const response = { cookie: vi.fn() };

  let expiresAt: Date;

  function request(
    values: Record<string, string> = {
      [contextName]: context.credential,
      [operationName]: operation.credential,
    },
  ): Pick<Request, 'headers' | 'cookies'> {
    return {
      headers: {
        cookie: Object.entries(values)
          .map(([name, value]) => `${name}=${value}`)
          .join('; '),
      },
      cookies: values,
    };
  }

  beforeEach(() => {
    vi.resetAllMocks();

    expiresAt = new Date(Date.now() + 60000);

    contexts.prepare.mockResolvedValue({
      id: contextId,
      cookieSlot: context.cookieSlot,
      credential: context.credential,
      expiresAt,
    });

    contexts.confirm.mockResolvedValue({
      id: contextId,
      cookieSlot: context.cookieSlot,
      revision: 1n,
      expiresAt,
    });

    operations.prepare.mockImplementation(
      async (_proof, kind) => ({
        id: operationId,
        kind,
        recoveryCookieSlot: operation.cookieSlot,
        recoveryCredential: operation.credential,
        expiresAt,
      }),
    );

    operations.confirmCredential.mockResolvedValue({
      id: operationId,
      confirmed: true,
    });
  });

  it('prepares a context without exposing its credential', async () => {
    const result = await service.prepareContext(response);

    expect(result).toEqual({
      contextSlot: context.cookieSlot,
      contextRevision: '0',
      expiresAt: expiresAt.toISOString(),
    });

    expect(JSON.stringify(result))
      .not.toContain(context.credential);

    expect(response.cookie).toHaveBeenCalledExactlyOnceWith(
      contextName,
      context.credential,
      expect.objectContaining({
        httpOnly: true,
        secure: true,
      }),
    );

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('confirms a context using its cookie credential', async () => {
    const result = await service.confirmContext(
      request(),
      context.cookieSlot,
    );

    expect(contexts.confirm)
      .toHaveBeenCalledExactlyOnceWith(
        context.cookieSlot,
        context.credential,
      );

    expect(result).toEqual({
      contextSlot: context.cookieSlot,
      contextRevision: '1',
      expiresAt: expiresAt.toISOString(),
    });
  });

  it('rejects missing context credentials before persistence', async () => {
    await expect(service.confirmContext(
      request({}),
      context.cookieSlot,
    )).rejects.toBeInstanceOf(UnauthorizedException);

    expect(contexts.confirm).not.toHaveBeenCalled();
  });

  it('rejects invalid context slots', async () => {
    await expect(service.confirmContext(
      request(),
      'invalid',
    )).rejects.toBeInstanceOf(BadRequestException);

    expect(contexts.confirm).not.toHaveBeenCalled();
  });

  it.each(kinds)(
    'prepares %s without exposing its recovery credential',
    async kind => {
      const result = await service.prepareOperation(
        request(),
        response,
        context.cookieSlot,
        '1',
        kind,
      );

      expect(operations.prepare)
        .toHaveBeenCalledExactlyOnceWith({
          cookieSlot: context.cookieSlot,
          credential: context.credential,
          expectedRevision: 1n,
        }, kind);

      expect(result).toEqual({
        operationId,
        kind,
        operationSlot: operation.cookieSlot,
        expiresAt: expiresAt.toISOString(),
      });

      expect(JSON.stringify(result))
        .not.toContain(operation.credential);

      expect(response.cookie)
        .toHaveBeenCalledExactlyOnceWith(
          operationName,
          operation.credential,
          expect.objectContaining({
            httpOnly: true,
            secure: true,
          }),
        );
    },
  );

  it.each([
    ...kinds,
    'GOOGLE_ENROLLMENT',
  ] as const)('confirms %s using both credentials', async kind => {
    const result = await service.confirmOperation(
      request(),
      context.cookieSlot,
      '1',
      operation.cookieSlot,
      kind,
    );

    expect(operations.confirmCredential)
      .toHaveBeenCalledExactlyOnceWith(
        {
          cookieSlot: context.cookieSlot,
          credential: context.credential,
          expectedRevision: 1n,
        },
        operation.cookieSlot,
        operation.credential,
        kind,
      );

    expect(result).toEqual({
      operationId,
      confirmed: true,
    });
  });

  it.each([
    'GOOGLE_ENROLLMENT',
    'SESSION_LOGOUT',
    'PASSWORD_RESET',
    'SESSION_RECOVERY',
    'INVALID',
    null,
  ])('rejects unsupported preparation kind %s', async kind => {
    await expect(service.prepareOperation(
      request(),
      response,
      context.cookieSlot,
      '1',
      kind as Parameters<
        typeof service.prepareOperation
      >[4],
    )).rejects.toBeInstanceOf(BadRequestException);

    expect(operations.prepare).not.toHaveBeenCalled();
    expect(response.cookie).not.toHaveBeenCalled();
  });

  it.each([
    'SESSION_LOGOUT',
    'PASSWORD_RESET',
    'SESSION_RECOVERY',
    'INVALID',
  ])('rejects unsupported confirmation kind %s', async kind => {
    await expect(service.confirmOperation(
      request(),
      context.cookieSlot,
      '1',
      operation.cookieSlot,
      kind as Parameters<
        typeof service.confirmOperation
      >[4],
    )).rejects.toBeInstanceOf(BadRequestException);

    expect(operations.confirmCredential)
      .not.toHaveBeenCalled();
  });

  it('rejects missing operation credentials', async () => {
    await expect(service.confirmOperation(
      request({
        [contextName]: context.credential,
      }),
      context.cookieSlot,
      '1',
      operation.cookieSlot,
      'EMAIL_LOGIN',
    )).rejects.toBeInstanceOf(UnauthorizedException);

    expect(operations.confirmCredential)
      .not.toHaveBeenCalled();
  });

  it('rejects invalid revisions before preparing operations', async () => {
    await expect(service.prepareOperation(
      request(),
      response,
      context.cookieSlot,
      '01',
      'EMAIL_LOGIN',
    )).rejects.toBeInstanceOf(BadRequestException);

    expect(operations.prepare).not.toHaveBeenCalled();
    expect(response.cookie).not.toHaveBeenCalled();
  });

  it('does not issue a cookie when context preparation fails', async () => {
    contexts.prepare.mockRejectedValue(
      new ConflictException(),
    );

    await expect(service.prepareContext(response))
      .rejects.toBeInstanceOf(ConflictException);

    expect(response.cookie).not.toHaveBeenCalled();
  });

  it('does not issue a cookie when operation preparation fails', async () => {
    operations.prepare.mockRejectedValue(
      new ConflictException(),
    );

    await expect(service.prepareOperation(
      request(),
      response,
      context.cookieSlot,
      '1',
      'EMAIL_LOGIN',
    )).rejects.toBeInstanceOf(ConflictException);

    expect(response.cookie).not.toHaveBeenCalled();
  });

  it('preserves operation confirmation rejection', async () => {
    operations.confirmCredential.mockRejectedValue(
      new ConflictException(),
    );

    await expect(service.confirmOperation(
      request(),
      context.cookieSlot,
      '1',
      operation.cookieSlot,
      'EMAIL_LOGIN',
    )).rejects.toBeInstanceOf(ConflictException);

    expect(response.cookie).not.toHaveBeenCalled();
  });

  describe('Durable preparation creation', () => {
    const requestId =
      '33333333-3333-4333-8333-333333333333';

    function prepare(
      kind: unknown = 'EMAIL_LOGIN',
      id: unknown = requestId,
      incoming = request(),
      revision: unknown = '1',
    ) {
      return service.prepareDurableOperation(
        incoming,
        response,
        context.cookieSlot,
        revision,
        kind,
        id,
      );
    }

    beforeEach(() => {
      operations.prepareDurable.mockImplementation(
        async (_proof, kind) => ({
          id: operationId,
          kind,
          recoveryCookieSlot: operation.cookieSlot,
          recoveryCredential: operation.credential,
          expiresAt,
        }),
      );
    });

    it.each(kinds)(
      'binds durable request for %s',
      async kind => {
        const result = await prepare(kind);

        expect(operations.prepareDurable)
          .toHaveBeenCalledExactlyOnceWith({
            cookieSlot: context.cookieSlot,
            credential: context.credential,
            expectedRevision: 1n,
          }, kind, requestId);

        expect(result).toEqual({
          requestId,
          operationId,
          kind,
          operationSlot: operation.cookieSlot,
          expiresAt: expiresAt.toISOString(),
        });

        expect(Object.isFrozen(result)).toBe(true);

        expect(JSON.stringify(result))
          .not.toContain(operation.credential);

        expect(response.cookie)
          .toHaveBeenCalledExactlyOnceWith(
            operationName,
            operation.credential,
            expect.objectContaining({
              httpOnly: true,
              secure: true,
            }),
          );

        expect(operations.prepare)
          .not.toHaveBeenCalled();

        expect(operations.confirmCredential)
          .not.toHaveBeenCalled();
      },
    );

    it.each([
      null,
      '',
      123,
      'invalid',
      '33333333-3333-1333-8333-333333333333',
      'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA',
      requestId + '\\n',
    ])('rejects invalid request identifier %#', async id => {
      await expect(prepare('EMAIL_LOGIN', id))
        .rejects.toBeInstanceOf(BadRequestException);

      expect(operations.prepareDurable)
        .not.toHaveBeenCalled();

      expect(response.cookie).not.toHaveBeenCalled();
    });

    it.each([
      null,
      'GOOGLE_ENROLLMENT',
      'SESSION_LOGOUT',
      'PASSWORD_RESET',
      'SESSION_RECOVERY',
    ])('rejects unsupported kind %#', async kind => {
      await expect(prepare(kind))
        .rejects.toBeInstanceOf(BadRequestException);

      expect(operations.prepareDurable)
        .not.toHaveBeenCalled();

      expect(response.cookie).not.toHaveBeenCalled();
    });

    it('requires the original context credential', async () => {
      await expect(prepare(
        'EMAIL_LOGIN',
        requestId,
        request({}),
      )).rejects.toBeInstanceOf(UnauthorizedException);

      expect(operations.prepareDurable)
        .not.toHaveBeenCalled();
    });

    it('rejects malformed revisions', async () => {
      await expect(prepare(
        'EMAIL_LOGIN',
        requestId,
        request(),
        '01',
      )).rejects.toBeInstanceOf(BadRequestException);

      expect(operations.prepareDurable)
        .not.toHaveBeenCalled();
    });

    it('never issues a cookie after a preparation conflict', async () => {
      operations.prepareDurable.mockRejectedValue(
        new ConflictException(),
      );

      await expect(prepare())
        .rejects.toBeInstanceOf(ConflictException);

      expect(response.cookie).not.toHaveBeenCalled();
      expect(operations.prepare).not.toHaveBeenCalled();
    });
  });

  describe('Durable preparation status', () => {
    const requestId =
      '33333333-3333-4333-8333-333333333333';

    function status(
      kind: unknown = 'EMAIL_LOGIN',
      id: unknown = requestId,
      revision: unknown = '1',
      incoming = request(),
    ) {
      return service.preparationStatus(
        incoming,
        context.cookieSlot,
        revision,
        kind,
        id,
      );
    }

    it.each(['NOT_RECORDED', 'CANCELLED'])(
      'projects only safe metadata for %s',
      async outcome => {
        operations.durablePreparationStatus
          .mockResolvedValue({
            requestId,
            outcome,
            recoveryCredential: operation.credential,
          });

        const result = await status();

        expect(result).toEqual({
          requestId,
          outcome,
        });

        expect(Object.isFrozen(result)).toBe(true);
        expect(response.cookie).not.toHaveBeenCalled();
      },
    );

    it.each(kinds)(
      'reconciles exact preparation kind %s',
      async kind => {
        operations.durablePreparationStatus
          .mockResolvedValue({
            requestId,
            outcome: 'ABANDONABLE',
            operationId,
            expiresAt,
            recoveryCredential: operation.credential,
          });

        expect(await status(kind)).toEqual({
          requestId,
          outcome: 'ABANDONABLE',
          operationId,
          expiresAt: expiresAt.toISOString(),
        });

        expect(operations.durablePreparationStatus)
          .toHaveBeenCalledExactlyOnceWith({
            cookieSlot: context.cookieSlot,
            credential: context.credential,
            expectedRevision: 1n,
          }, kind, requestId);

        expect(operations.prepare).not.toHaveBeenCalled();
        expect(operations.abandonPreparation)
          .not.toHaveBeenCalled();
        expect(response.cookie).not.toHaveBeenCalled();
      },
    );

    it.each([
      null,
      '',
      'invalid',
      123,
      '33333333-3333-1333-8333-333333333333',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'.toUpperCase(),
    ])('rejects invalid request identifiers %#', async id => {
      await expect(status('EMAIL_LOGIN', id))
        .rejects.toBeInstanceOf(BadRequestException);

      expect(operations.durablePreparationStatus)
        .not.toHaveBeenCalled();
    });

    it.each([
      'GOOGLE_ENROLLMENT',
      'PASSWORD_RESET',
      'SESSION_LOGOUT',
      'SESSION_RECOVERY',
      null,
    ])('rejects unsupported kinds %#', async kind => {
      await expect(status(kind))
        .rejects.toBeInstanceOf(BadRequestException);

      expect(operations.durablePreparationStatus)
        .not.toHaveBeenCalled();
    });

    it('requires the original context credential', async () => {
      await expect(status(
        'EMAIL_LOGIN',
        requestId,
        '1',
        request({}),
      )).rejects.toBeInstanceOf(UnauthorizedException);

      expect(operations.durablePreparationStatus)
        .not.toHaveBeenCalled();
    });

    it('rejects malformed revisions', async () => {
      await expect(status(
        'EMAIL_LOGIN',
        requestId,
        '01',
      )).rejects.toBeInstanceOf(BadRequestException);

      expect(operations.durablePreparationStatus)
        .not.toHaveBeenCalled();
    });

    it('preserves authoritative reconciliation conflicts', async () => {
      operations.durablePreparationStatus
        .mockRejectedValue(new ConflictException());

      await expect(status())
        .rejects.toBeInstanceOf(ConflictException);

      expect(response.cookie).not.toHaveBeenCalled();
    });
  });

  describe('Unconfirmed operation abandonment', () => {
    const proof = {
      cookieSlot: context.cookieSlot,
      credential: context.credential,
      expectedRevision: 1n,
    };

    function contextOnlyRequest() {
      return request({
        [contextName]: context.credential,
      });
    }

    it('reports no unresolved preparation', async () => {
      operations.findAbandonablePreparation
        .mockResolvedValue(null);

      const result = await service.abandonmentStatus(
        contextOnlyRequest(),
        context.cookieSlot,
        '1',
      );

      expect(result).toEqual({ outcome: 'NONE' });
      expect(Object.isFrozen(result)).toBe(true);

      expect(operations.findAbandonablePreparation)
        .toHaveBeenCalledExactlyOnceWith(proof);

      expect(operations.abandonPreparation)
        .not.toHaveBeenCalled();
    });

    it.each(kinds)(
      'projects only safe abandonment metadata for %s',
      async kind => {
        operations.findAbandonablePreparation
          .mockResolvedValue({
            operationId,
            kind,
            expiresAt,
            recoveryCredential: operation.credential,
            recoveryCookieSlot: operation.cookieSlot,
          });

        const result = await service.abandonmentStatus(
          contextOnlyRequest(),
          context.cookieSlot,
          '1',
        );

        expect(result).toEqual({
          outcome: 'ABANDONABLE',
          operationId,
          kind,
          expiresAt: expiresAt.toISOString(),
        });

        expect(Object.isFrozen(result)).toBe(true);
        expect(JSON.stringify(result))
          .not.toContain(operation.credential);

        expect(operations.abandonPreparation)
          .not.toHaveBeenCalled();
      },
    );

    it('abandons only the explicitly identified operation',
      async () => {
        operations.abandonPreparation.mockResolvedValue({
          operationId,
          cancelled: true,
          recoveryCredential: operation.credential,
        });

        const result = await service.abandonOperation(
          contextOnlyRequest(),
          context.cookieSlot,
          '1',
          operationId,
        );

        expect(operations.abandonPreparation)
          .toHaveBeenCalledExactlyOnceWith(
            proof,
            operationId,
          );

        expect(result).toEqual({
          operationId,
          cancelled: true,
        });

        expect(Object.isFrozen(result)).toBe(true);
        expect(operations.prepare).not.toHaveBeenCalled();
        expect(operations.confirmCredential)
          .not.toHaveBeenCalled();
      },
    );

    it('requires the original context cookie for both routes',
      async () => {
        const incoming = request({
          [operationName]: operation.credential,
        });

        await expect(service.abandonmentStatus(
          incoming,
          context.cookieSlot,
          '1',
        )).rejects.toBeInstanceOf(UnauthorizedException);

        await expect(service.abandonOperation(
          incoming,
          context.cookieSlot,
          '1',
          operationId,
        )).rejects.toBeInstanceOf(UnauthorizedException);

        expect(operations.findAbandonablePreparation)
          .not.toHaveBeenCalled();

        expect(operations.abandonPreparation)
          .not.toHaveBeenCalled();
      },
    );

    it.each([
      '',
      '01',
      '-1',
      '9223372036854775808',
      1,
      null,
    ])('rejects invalid context revision %#', async revision => {
      await expect(service.abandonmentStatus(
        contextOnlyRequest(),
        context.cookieSlot,
        revision,
      )).rejects.toBeInstanceOf(BadRequestException);

      await expect(service.abandonOperation(
        contextOnlyRequest(),
        context.cookieSlot,
        revision,
        operationId,
      )).rejects.toBeInstanceOf(BadRequestException);

      expect(operations.findAbandonablePreparation)
        .not.toHaveBeenCalled();

      expect(operations.abandonPreparation)
        .not.toHaveBeenCalled();
    });

    it.each([
      '',
      'invalid',
      null,
      123,
      '22222222-2222-1222-8222-222222222222',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'.toUpperCase(),
    ])('rejects invalid operation identifier %#', async id => {
      await expect(service.abandonOperation(
        contextOnlyRequest(),
        context.cookieSlot,
        '1',
        id,
      )).rejects.toBeInstanceOf(BadRequestException);

      expect(operations.abandonPreparation)
        .not.toHaveBeenCalled();
    });

    it('preserves reconciliation conflicts without mutation',
      async () => {
        operations.findAbandonablePreparation
          .mockRejectedValue(new ConflictException());

        await expect(service.abandonmentStatus(
          contextOnlyRequest(),
          context.cookieSlot,
          '1',
        )).rejects.toBeInstanceOf(ConflictException);

        expect(operations.abandonPreparation)
          .not.toHaveBeenCalled();
      },
    );

    it('preserves abandonment conflicts', async () => {
      operations.abandonPreparation
        .mockRejectedValue(new ConflictException());

      await expect(service.abandonOperation(
        contextOnlyRequest(),
        context.cookieSlot,
        '1',
        operationId,
      )).rejects.toBeInstanceOf(ConflictException);

      expect(operations.prepare).not.toHaveBeenCalled();
      expect(operations.confirmCredential)
        .not.toHaveBeenCalled();
    });
  });

});
