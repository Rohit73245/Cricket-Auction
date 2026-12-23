import {
  describe, expect, it, vi,
} from 'vitest';

import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  CoordinatedHttpRecoveryController,
} from './coordinated-http-recovery.controller.js';

type Dependency =
  ConstructorParameters<
    typeof CoordinatedHttpRecoveryController
  >[0];

function fixture() {
  const body = {
    contextSlot: 'a'.repeat(64),
    contextRevision: '2',
    operationSlot: 'b'.repeat(64),
    kind: 'EMAIL_LOGIN',
  };

  const request = {
    headers: {},
    query: {},
    cookies: {},
  } as unknown as Request;

  const workflow = {
    reconcile: vi.fn().mockResolvedValue({
      operationId: '12345678-1234-4234-8234-123456789abc',
      userId: '18000000-0000-4000-8000-000000000003',
      sessionId: '18000000-0000-4000-8000-000000000004',
      contextRevision: '2',
      contextExpiresAt: '2027-01-15T00:00:00.000Z',
      sessionCreatedAt: '2026-12-16T00:00:00.000Z',
      sessionExpiresAt: '2027-01-15T00:00:00.000Z',
      refreshCookieSlot: 'c'.repeat(64),
      refreshGeneration: '1',
    }),
    recover: vi.fn().mockResolvedValue({
      outcome: 'RECOVERED',
      contextRevision: '3',
    }),
    acknowledge: vi.fn().mockResolvedValue({
      acknowledged: true,
      outcome: 'SESSION',
    }),
  };

  const controller =
    new CoordinatedHttpRecoveryController(
      workflow as unknown as Dependency,
    );

  return {
    body,
    request,
    workflow,
    controller,
  };
}

describe('CoordinatedHttpRecoveryController', () => {
  for (const method of [
    'recover', 'acknowledge', 'reconcile',
  ] as const) {
    describe(method, () => {
      it('delegates exact validated input', async () => {
        const f = fixture();

        const result = await f.controller[method](
          f.body, f.request,
        );

        expect(f.workflow[method])
          .toHaveBeenCalledExactlyOnceWith(
            f.request,
            f.body.contextSlot,
            f.body.contextRevision,
            f.body.operationSlot,
            f.body.kind,
          );

        expect(result).toEqual(
          method === 'reconcile'
            ? {
                operationId: '12345678-1234-4234-8234-123456789abc',
                userId: '18000000-0000-4000-8000-000000000003',
                sessionId: '18000000-0000-4000-8000-000000000004',
                contextRevision: '2',
                contextExpiresAt: '2027-01-15T00:00:00.000Z',
                sessionCreatedAt: '2026-12-16T00:00:00.000Z',
                sessionExpiresAt: '2027-01-15T00:00:00.000Z',
                refreshCookieSlot: 'c'.repeat(64),
                refreshGeneration: '1',
              }
            : method === 'recover'
            ? {
                outcome: 'RECOVERED',
                contextRevision: '3',
              }
            : {
                acknowledged: true,
                outcome: 'SESSION',
              },
        );
      });

      it.each([
        'refreshSlot',
        'refreshToken',
        'accessToken',
        'userId',
        'sessionId',
        'recoveryCredential',
        'contextCredential',
        'signedEvidence',
      ])('rejects unexpected field %s', async field => {
        const f = fixture();

        await expect(
          f.controller[method](
            { ...f.body, [field]: 'unexpected' },
            f.request,
          ),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(f.workflow[method]).not.toHaveBeenCalled();
      });

      it.each([
        'contextSlot',
        'contextRevision',
        'operationSlot',
        'kind',
      ])('rejects missing field %s', async field => {
        const f = fixture();

        const body: Record<string, unknown> = {
          ...f.body,
        };

        delete body[field];

        await expect(
          f.controller[method](body, f.request),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(f.workflow[method]).not.toHaveBeenCalled();
      });

      it.each([
        null, undefined, [], 123, 'invalid',
      ])('rejects invalid body %s', async body => {
        const f = fixture();

        await expect(
          f.controller[method](body, f.request),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(f.workflow[method]).not.toHaveBeenCalled();
      });

      it('rejects numeric revision', async () => {
        const f = fixture();

        await expect(
          f.controller[method](
            { ...f.body, contextRevision: 2 },
            f.request,
          ),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(f.workflow[method]).not.toHaveBeenCalled();
      });

      it('rejects accessor properties', async () => {
        const f = fixture();
        const getter = vi.fn(() => 'EMAIL_LOGIN');

        const body = { ...f.body };

        Object.defineProperty(body, 'kind', {
          enumerable: true,
          get: getter,
        });

        await expect(
          f.controller[method](body, f.request),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(getter).not.toHaveBeenCalled();
        expect(f.workflow[method]).not.toHaveBeenCalled();
      });

      it('rejects query parameters', async () => {
        const f = fixture();

        const request = {
          ...f.request,
          query: { refreshSlot: 'unexpected' },
        } as unknown as Request;

        await expect(
          f.controller[method](f.body, request),
        ).rejects.toMatchObject({ status: 400 });

        expect(f.workflow[method]).not.toHaveBeenCalled();
      });

      it('rejects authorization headers', async () => {
        const f = fixture();

        const request = {
          ...f.request,
          headers: {
            authorization: 'Bearer unexpected',
          },
        } as unknown as Request;

        await expect(
          f.controller[method](f.body, request),
        ).rejects.toThrow();

        expect(f.workflow[method]).not.toHaveBeenCalled();
      });

      it.each([
        new UnauthorizedException(),
        new ConflictException(),
      ])('preserves workflow rejection', async error => {
        const f = fixture();

        f.workflow[method].mockRejectedValueOnce(error);

        await expect(
          f.controller[method](f.body, f.request),
        ).rejects.toBe(error);
      });
    });
  }
});
