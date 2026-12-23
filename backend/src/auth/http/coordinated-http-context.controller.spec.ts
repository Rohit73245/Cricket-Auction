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
} from '@nestjs/common';

import type { Request, Response } from 'express';

import {
  CoordinatedHttpContextController,
} from './coordinated-http-context.controller.js';

describe('CoordinatedHttpContextController', () => {
  const workflow = {
    prepareContext: vi.fn(),
    confirmContext: vi.fn(),
    prepareOperation: vi.fn(),
    prepareDurableOperation: vi.fn(),
    cancelPreparationRequest: vi.fn(),
    confirmOperation: vi.fn(),
    abandonmentStatus: vi.fn(),
    preparationStatus: vi.fn(),
    abandonOperation: vi.fn(),
  };

  const controller =
    new CoordinatedHttpContextController(
      workflow as unknown as ConstructorParameters<
        typeof CoordinatedHttpContextController
      >[0],
    );

  const request = {
    headers: {},
    query: {},
  } as unknown as Request;

  const response = {} as Response;

  const contextSlot = 'a'.repeat(64);
  const operationSlot = 'b'.repeat(64);

  const prepareBody = {
    contextSlot,
    contextRevision: '1',
    kind: 'EMAIL_LOGIN',
  };

  const confirmBody = {
    ...prepareBody,
    operationSlot,
  };

  beforeEach(() => {
    vi.resetAllMocks();
  });

  function expectNoCalls() {
    for (const mock of Object.values(workflow)) {
      expect(mock).not.toHaveBeenCalled();
    }
  }

  it('delegates context preparation', async () => {
    const result = Object.freeze({
      contextSlot,
      contextRevision: '0',
    });

    workflow.prepareContext.mockResolvedValue(result);

    expect(await controller.prepareContext(
      {},
      request,
      response,
    )).toBe(result);

    expect(workflow.prepareContext)
      .toHaveBeenCalledExactlyOnceWith(response);
  });

  it('delegates context confirmation', async () => {
    await controller.confirmContext(
      { contextSlot },
      request,
    );

    expect(workflow.confirmContext)
      .toHaveBeenCalledExactlyOnceWith(
        request,
        contextSlot,
      );
  });

  it('delegates operation preparation', async () => {
    await controller.prepareOperation(
      prepareBody,
      request,
      response,
    );

    expect(workflow.prepareOperation)
      .toHaveBeenCalledExactlyOnceWith(
        request,
        response,
        contextSlot,
        '1',
        'EMAIL_LOGIN',
      );
  });

  it('delegates operation confirmation', async () => {
    await controller.confirmOperation(
      confirmBody,
      request,
    );

    expect(workflow.confirmOperation)
      .toHaveBeenCalledExactlyOnceWith(
        request,
        contextSlot,
        '1',
        operationSlot,
        'EMAIL_LOGIN',
      );
  });

  it.each([
    null,
    undefined,
    [],
    '',
    123,
    true,
    new Date(),
    { unexpected: true },
    { credential: 'secret' },
  ])('rejects invalid preparation body %#', async body => {
    await expect(controller.prepareContext(
      body,
      request,
      response,
    )).rejects.toBeInstanceOf(BadRequestException);

    expectNoCalls();
  });

  it.each([
    {},
    { contextSlot: null },
    { contextSlot: 123 },
    { contextSlot, credential: 'secret' },
    { contextSlot, contextRevision: '1' },
  ])('rejects invalid confirmation body %#', async body => {
    await expect(controller.confirmContext(
      body,
      request,
    )).rejects.toBeInstanceOf(BadRequestException);

    expectNoCalls();
  });

  it.each([
    {},
    { contextSlot },
    { ...prepareBody, contextRevision: 1 },
    { ...prepareBody, kind: null },
    { ...prepareBody, recoveryCredential: 'secret' },
    { ...prepareBody, operationSlot },
  ])('rejects invalid operation preparation %#', async body => {
    await expect(controller.prepareOperation(
      body,
      request,
      response,
    )).rejects.toBeInstanceOf(BadRequestException);

    expectNoCalls();
  });

  it.each([
    prepareBody,
    { ...confirmBody, operationSlot: null },
    { ...confirmBody, recoveryCredential: 'secret' },
    { ...confirmBody, contextCredential: 'secret' },
  ])('rejects invalid operation confirmation %#', async body => {
    await expect(controller.confirmOperation(
      body,
      request,
    )).rejects.toBeInstanceOf(BadRequestException);

    expectNoCalls();
  });

  it('rejects accessor properties without invoking them', async () => {
    const getter = vi.fn(() => contextSlot);

    const body = Object.defineProperty(
      {},
      'contextSlot',
      {
        enumerable: true,
        get: getter,
      },
    );

    await expect(controller.confirmContext(
      body,
      request,
    )).rejects.toBeInstanceOf(BadRequestException);

    expect(getter).not.toHaveBeenCalled();
    expectNoCalls();
  });

  it('rejects symbol properties', async () => {
    await expect(controller.confirmContext(
      {
        contextSlot,
        [Symbol('extra')]: true,
      },
      request,
    )).rejects.toBeInstanceOf(BadRequestException);

    expectNoCalls();
  });

  it('rejects non-enumerable fields', async () => {
    const body = Object.defineProperty(
      {},
      'contextSlot',
      {
        value: contextSlot,
        enumerable: false,
      },
    );

    await expect(controller.confirmContext(
      body,
      request,
    )).rejects.toBeInstanceOf(BadRequestException);

    expectNoCalls();
  });

  it.each([
    { query: { extra: 'value' }, headers: {} },
    { query: {}, headers: { authorization: 'Bearer token' } },
    { query: {}, headers: { authorization: '' } },
  ])('rejects unexpected request metadata %#', async incoming => {
    const invalid = incoming as unknown as Request;

    await expect(controller.prepareContext(
      {},
      invalid,
      response,
    )).rejects.toBeInstanceOf(BadRequestException);

    await expect(controller.confirmContext(
      { contextSlot },
      invalid,
    )).rejects.toBeInstanceOf(BadRequestException);

    await expect(controller.prepareOperation(
      prepareBody,
      invalid,
      response,
    )).rejects.toBeInstanceOf(BadRequestException);

    await expect(controller.confirmOperation(
      confirmBody,
      invalid,
    )).rejects.toBeInstanceOf(BadRequestException);

    expectNoCalls();
  });

  it('preserves workflow conflicts', async () => {
    workflow.prepareOperation.mockRejectedValue(
      new ConflictException(),
    );

    await expect(controller.prepareOperation(
      prepareBody,
      request,
      response,
    )).rejects.toBeInstanceOf(ConflictException);
  });

  describe('Durable preparation creation boundary', () => {
    const requestId =
      '33333333-3333-4333-8333-333333333333';

    const body = { ...prepareBody, requestId };

    it('delegates the exact durable preparation request', async () => {
      const result = Object.freeze({
        requestId,
        operationId:
          '22222222-2222-4222-8222-222222222222',
      });

      workflow.prepareDurableOperation.mockResolvedValue(result);

      expect(await controller.prepareDurableOperation(
        body,
        request,
        response,
      )).toBe(result);

      expect(workflow.prepareDurableOperation)
        .toHaveBeenCalledExactlyOnceWith(
          request,
          response,
          contextSlot,
          '1',
          'EMAIL_LOGIN',
          requestId,
        );

      expect(workflow.prepareOperation)
        .not.toHaveBeenCalled();
    });

    it.each([
      null,
      {},
      prepareBody,
      { ...body, requestId: null },
      { ...body, requestId: 123 },
      { ...body, contextRevision: 1 },
      { ...body, kind: null },
      { ...body, operationSlot },
      { ...body, credential: 'secret' },
    ])('rejects invalid creation body %#', async invalid => {
      await expect(controller.prepareDurableOperation(
        invalid,
        request,
        response,
      )).rejects.toBeInstanceOf(BadRequestException);

      expectNoCalls();
    });

    it.each([
      { query: { extra: 'value' }, headers: {} },
      { query: {}, headers: { authorization: 'Bearer token' } },
      { query: {}, headers: { authorization: '' } },
    ])('rejects unexpected metadata %#', async incoming => {
      await expect(controller.prepareDurableOperation(
        body,
        incoming as unknown as Request,
        response,
      )).rejects.toBeInstanceOf(BadRequestException);

      expectNoCalls();
    });

    it('preserves authoritative conflicts', async () => {
      workflow.prepareDurableOperation.mockRejectedValue(
        new ConflictException(),
      );

      await expect(controller.prepareDurableOperation(
        body,
        request,
        response,
      )).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('Durable preparation status boundary', () => {
    const requestId =
      '33333333-3333-4333-8333-333333333333';

    const body = {
      ...prepareBody,
      requestId,
    };

    it('delegates exact read-only reconciliation', async () => {
      const result = Object.freeze({
        requestId,
        outcome: 'NOT_RECORDED',
      });

      workflow.preparationStatus.mockResolvedValue(result);

      expect(await controller.preparationStatus(
        body,
        request,
      )).toBe(result);

      expect(workflow.preparationStatus)
        .toHaveBeenCalledExactlyOnceWith(
          request,
          contextSlot,
          '1',
          'EMAIL_LOGIN',
          requestId,
        );

      expect(workflow.prepareOperation)
        .not.toHaveBeenCalled();
      expect(workflow.abandonOperation)
        .not.toHaveBeenCalled();
    });

    it.each([
      null,
      {},
      prepareBody,
      { ...body, requestId: null },
      { ...body, requestId: 123 },
      { ...body, kind: null },
      { ...body, contextRevision: 1 },
      { ...body, operationSlot },
      { ...body, credential: 'secret' },
    ])('rejects invalid request bodies %#', async invalid => {
      await expect(controller.preparationStatus(
        invalid,
        request,
      )).rejects.toBeInstanceOf(BadRequestException);

      expectNoCalls();
    });

    it.each([
      { query: { extra: 'value' }, headers: {} },
      { query: {}, headers: { authorization: 'Bearer token' } },
      { query: {}, headers: { authorization: '' } },
    ])('rejects unexpected request metadata %#', async incoming => {
      await expect(controller.preparationStatus(
        body,
        incoming as unknown as Request,
      )).rejects.toBeInstanceOf(BadRequestException);

      expectNoCalls();
    });

    it('preserves authoritative conflicts', async () => {
      workflow.preparationStatus.mockRejectedValue(
        new ConflictException(),
      );

      await expect(controller.preparationStatus(
        body,
        request,
      )).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('Abandonment request boundaries', () => {
    const operationId =
      '22222222-2222-4222-8222-222222222222';

    const statusBody = {
      contextSlot,
      contextRevision: '1',
    };

    const abandonBody = {
      ...statusBody,
      operationId,
    };

    it('delegates read-only abandonment discovery', async () => {
      const result = Object.freeze({ outcome: 'NONE' });

      workflow.abandonmentStatus.mockResolvedValue(result);

      expect(await controller.abandonmentStatus(
        statusBody,
        request,
      )).toBe(result);

      expect(workflow.abandonmentStatus)
        .toHaveBeenCalledExactlyOnceWith(
          request,
          contextSlot,
          '1',
        );

      expect(workflow.abandonOperation)
        .not.toHaveBeenCalled();
    });

    it('delegates explicit operation cancellation', async () => {
      const result = Object.freeze({
        operationId,
        cancelled: true,
      });

      workflow.abandonOperation.mockResolvedValue(result);

      expect(await controller.abandonOperation(
        abandonBody,
        request,
      )).toBe(result);

      expect(workflow.abandonOperation)
        .toHaveBeenCalledExactlyOnceWith(
          request,
          contextSlot,
          '1',
          operationId,
        );
    });

    it.each([
      null,
      {},
      { contextSlot },
      { ...statusBody, contextRevision: 1 },
      { ...statusBody, operationId },
      { ...statusBody, recoveryCredential: 'secret' },
      { ...statusBody, operationSlot },
    ])('rejects invalid discovery body %#', async body => {
      await expect(controller.abandonmentStatus(
        body,
        request,
      )).rejects.toBeInstanceOf(BadRequestException);

      expectNoCalls();
    });

    it.each([
      null,
      {},
      statusBody,
      { ...abandonBody, operationId: null },
      { ...abandonBody, operationId: 123 },
      { ...abandonBody, operationSlot },
      { ...abandonBody, credential: 'secret' },
      { ...abandonBody, kind: 'EMAIL_LOGIN' },
    ])('rejects invalid cancellation body %#', async body => {
      await expect(controller.abandonOperation(
        body,
        request,
      )).rejects.toBeInstanceOf(BadRequestException);

      expectNoCalls();
    });

    it.each([
      { query: { extra: 'value' }, headers: {} },
      { query: {}, headers: { authorization: 'Bearer token' } },
      { query: {}, headers: { authorization: '' } },
    ])('rejects unexpected request metadata %#',
      async incoming => {
        const invalid = incoming as unknown as Request;

        await expect(controller.abandonmentStatus(
          statusBody,
          invalid,
        )).rejects.toBeInstanceOf(BadRequestException);

        await expect(controller.abandonOperation(
          abandonBody,
          invalid,
        )).rejects.toBeInstanceOf(BadRequestException);

        expectNoCalls();
      },
    );

    it('rejects accessor identifiers without invoking them',
      async () => {
        const getter = vi.fn(() => operationId);

        const body = Object.defineProperty(
          { ...statusBody },
          'operationId',
          { enumerable: true, get: getter },
        );

        await expect(controller.abandonOperation(
          body,
          request,
        )).rejects.toBeInstanceOf(BadRequestException);

        expect(getter).not.toHaveBeenCalled();
        expectNoCalls();
      },
    );

    it('preserves cancellation conflicts', async () => {
      workflow.abandonOperation
        .mockRejectedValue(new ConflictException());

      await expect(controller.abandonOperation(
        abandonBody,
        request,
      )).rejects.toBeInstanceOf(ConflictException);
    });
  });

});
