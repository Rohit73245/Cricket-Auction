import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BadRequestException, ConflictException } from '@nestjs/common';

import type { Request, Response } from 'express';

import { CoordinatedHttpLogoutController } from './coordinated-http-logout.controller.js';

describe('CoordinatedHttpLogoutController', () => {
  const service = {
    prepare: vi.fn(),
    confirm: vi.fn(),
    execute: vi.fn(),
    status: vi.fn(),
    acknowledge: vi.fn(),
    preparationStatus: vi.fn(),
    cancelPreparation: vi.fn(),
  };

  const controller = new CoordinatedHttpLogoutController(
    service as unknown as ConstructorParameters<
      typeof CoordinatedHttpLogoutController
    >[0],
  );

  const response = {} as Response;

  const result = Object.freeze({
    operationId: 'test-operation',
  });

  const values: Record<string, string> = {
    contextSlot: 'a'.repeat(64),
    contextRevision: '7',
    operationSlot: 'b'.repeat(64),
    refreshSlot: 'c'.repeat(64),
    requestId: '11111111-1111-4111-8111-111111111111',
  };

  beforeEach(() => {
    vi.resetAllMocks();

    for (const mock of Object.values(service)) {
      mock.mockResolvedValue(result);
    }
  });

  function request(body: unknown, query: object = {}) {
    return { body, query } as Request;
  }

  describe('prepare', () => {
    const body = Object.fromEntries(
      ['contextSlot', 'contextRevision', 'requestId'].map((key) => [
        key,
        values[key],
      ]),
    );

    it('delegates only the exact permitted fields', async () => {
      const req = request(body);

      expect(await controller.prepare(req, response)).toBe(result);

      expect(service.prepare).toHaveBeenCalledExactlyOnceWith(
        req,
        response,
        values.contextSlot,
        values.contextRevision,
        values.requestId,
      );
    });

    it.each([
      null,
      undefined,
      [],
      'invalid',
      {},
      { ...body, userId: 'substituted' },
      { ...body, contextRevision: 7 },
      { ...body, contextRevision: '' },
    ])('rejects invalid body %#', async (invalid) => {
      await expect(
        controller.prepare(request(invalid), response),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(service.prepare).not.toHaveBeenCalled();
    });

    it('rejects query parameters', async () => {
      await expect(
        controller.prepare(request(body, { extra: 'value' }), response),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(service.prepare).not.toHaveBeenCalled();
    });

    it('preserves service conflicts', async () => {
      service.prepare.mockRejectedValue(new ConflictException());

      await expect(
        controller.prepare(request(body), response),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('confirm', () => {
    const body = Object.fromEntries(
      ['contextSlot', 'contextRevision', 'operationSlot'].map((key) => [
        key,
        values[key],
      ]),
    );

    it('delegates only the exact permitted fields', async () => {
      const req = request(body);

      expect(await controller.confirm(req)).toBe(result);

      expect(service.confirm).toHaveBeenCalledExactlyOnceWith(
        req,
        values.contextSlot,
        values.contextRevision,
        values.operationSlot,
      );
    });

    it.each([
      null,
      undefined,
      [],
      'invalid',
      {},
      { ...body, userId: 'substituted' },
      { ...body, contextRevision: 7 },
      { ...body, contextRevision: '' },
    ])('rejects invalid body %#', async (invalid) => {
      await expect(controller.confirm(request(invalid))).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(service.confirm).not.toHaveBeenCalled();
    });

    it('rejects query parameters', async () => {
      await expect(
        controller.confirm(request(body, { extra: 'value' })),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(service.confirm).not.toHaveBeenCalled();
    });

    it('preserves service conflicts', async () => {
      service.confirm.mockRejectedValue(new ConflictException());

      await expect(controller.confirm(request(body))).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('execute', () => {
    const body = Object.fromEntries(
      ['contextSlot', 'contextRevision', 'operationSlot', 'refreshSlot'].map(
        (key) => [key, values[key]],
      ),
    );

    it('delegates only the exact permitted fields', async () => {
      const req = request(body);

      expect(await controller.execute(req, response)).toBe(result);

      expect(service.execute).toHaveBeenCalledExactlyOnceWith(
        req,
        response,
        values.contextSlot,
        values.contextRevision,
        values.operationSlot,
        values.refreshSlot,
      );
    });

    it.each([
      null,
      undefined,
      [],
      'invalid',
      {},
      { ...body, userId: 'substituted' },
      { ...body, contextRevision: 7 },
      { ...body, contextRevision: '' },
    ])('rejects invalid body %#', async (invalid) => {
      await expect(
        controller.execute(request(invalid), response),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(service.execute).not.toHaveBeenCalled();
    });

    it('rejects query parameters', async () => {
      await expect(
        controller.execute(request(body, { extra: 'value' }), response),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(service.execute).not.toHaveBeenCalled();
    });

    it('preserves service conflicts', async () => {
      service.execute.mockRejectedValue(new ConflictException());

      await expect(
        controller.execute(request(body), response),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('status', () => {
    const body = Object.fromEntries(
      ['contextSlot', 'contextRevision', 'operationSlot'].map((key) => [
        key,
        values[key],
      ]),
    );

    it('delegates only the exact permitted fields', async () => {
      const req = request(body);

      expect(await controller.status(req)).toBe(result);

      expect(service.status).toHaveBeenCalledExactlyOnceWith(
        req,
        values.contextSlot,
        values.contextRevision,
        values.operationSlot,
      );
    });

    it.each([
      null,
      undefined,
      [],
      'invalid',
      {},
      { ...body, userId: 'substituted' },
      { ...body, contextRevision: 7 },
      { ...body, contextRevision: '' },
    ])('rejects invalid body %#', async (invalid) => {
      await expect(controller.status(request(invalid))).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(service.status).not.toHaveBeenCalled();
    });

    it('rejects query parameters', async () => {
      await expect(
        controller.status(request(body, { extra: 'value' })),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(service.status).not.toHaveBeenCalled();
    });

    it('preserves service conflicts', async () => {
      service.status.mockRejectedValue(new ConflictException());

      await expect(controller.status(request(body))).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('acknowledge', () => {
    const body = Object.fromEntries(
      ['contextSlot', 'contextRevision', 'operationSlot'].map((key) => [
        key,
        values[key],
      ]),
    );

    it('delegates only the exact permitted fields', async () => {
      const req = request(body);

      expect(await controller.acknowledge(req)).toBe(result);

      expect(service.acknowledge).toHaveBeenCalledExactlyOnceWith(
        req,
        values.contextSlot,
        values.contextRevision,
        values.operationSlot,
      );
    });

    it.each([
      null,
      undefined,
      [],
      'invalid',
      {},
      { ...body, userId: 'substituted' },
      { ...body, contextRevision: 7 },
      { ...body, contextRevision: '' },
    ])('rejects invalid body %#', async (invalid) => {
      await expect(
        controller.acknowledge(request(invalid)),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(service.acknowledge).not.toHaveBeenCalled();
    });

    it('rejects query parameters', async () => {
      await expect(
        controller.acknowledge(request(body, { extra: 'value' })),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(service.acknowledge).not.toHaveBeenCalled();
    });

    it('preserves service conflicts', async () => {
      service.acknowledge.mockRejectedValue(new ConflictException());

      await expect(
        controller.acknowledge(request(body)),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('preparation-status', () => {
    const body = Object.fromEntries(
      ['contextSlot', 'contextRevision', 'requestId'].map((key) => [
        key,
        values[key],
      ]),
    );

    it('delegates only the exact permitted fields', async () => {
      const req = request(body);

      expect(await controller.preparationStatus(req)).toBe(result);

      expect(service.preparationStatus).toHaveBeenCalledExactlyOnceWith(
        req,
        values.contextSlot,
        values.contextRevision,
        values.requestId,
      );
    });

    it.each([
      null,
      undefined,
      [],
      'invalid',
      {},
      { ...body, userId: 'substituted' },
      { ...body, contextRevision: 7 },
      { ...body, contextRevision: '' },
    ])('rejects invalid body %#', async (invalid) => {
      await expect(
        controller.preparationStatus(request(invalid)),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(service.preparationStatus).not.toHaveBeenCalled();
    });

    it('rejects query parameters', async () => {
      await expect(
        controller.preparationStatus(request(body, { extra: 'value' })),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(service.preparationStatus).not.toHaveBeenCalled();
    });

    it('preserves service conflicts', async () => {
      service.preparationStatus.mockRejectedValue(new ConflictException());

      await expect(
        controller.preparationStatus(request(body)),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('cancel-preparation', () => {
    const body = Object.fromEntries(
      ['contextSlot', 'contextRevision', 'requestId'].map((key) => [
        key,
        values[key],
      ]),
    );

    it('delegates only the exact permitted fields', async () => {
      const req = request(body);

      expect(await controller.cancelPreparation(req)).toBe(result);

      expect(service.cancelPreparation).toHaveBeenCalledExactlyOnceWith(
        req,
        values.contextSlot,
        values.contextRevision,
        values.requestId,
      );
    });

    it.each([
      null,
      undefined,
      [],
      'invalid',
      {},
      { ...body, userId: 'substituted' },
      { ...body, contextRevision: 7 },
      { ...body, contextRevision: '' },
    ])('rejects invalid body %#', async (invalid) => {
      await expect(
        controller.cancelPreparation(request(invalid)),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(service.cancelPreparation).not.toHaveBeenCalled();
    });

    it('rejects query parameters', async () => {
      await expect(
        controller.cancelPreparation(request(body, { extra: 'value' })),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(service.cancelPreparation).not.toHaveBeenCalled();
    });

    it('preserves service conflicts', async () => {
      service.cancelPreparation.mockRejectedValue(new ConflictException());

      await expect(
        controller.cancelPreparation(request(body)),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
