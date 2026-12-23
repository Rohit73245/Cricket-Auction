import {
  BadRequestException,
  UnauthorizedException,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  CoordinatedHttpRestorationRecoveryController,
} from './coordinated-http-restoration-recovery.controller.js';

import type {
  CoordinatedRestorationRecoveryWorkflowService,
} from '../workflow/coordinated-restoration-recovery-workflow.service.js';

import type {
  CoordinatedHttpCredentialService,
} from './coordinated-http-credential.service.js';

import type {
  CoordinatedCredentialCookieService,
} from '../cookies/coordinated-credential-cookie.service.js';

const ORIGINAL = '10000000-0000-4000-8000-000000000001';
const SUCCESSOR = '10000000-0000-4000-8000-000000000002';
const USER = '10000000-0000-4000-8000-000000000003';
const SESSION = '10000000-0000-4000-8000-000000000004';

const CONTEXT = 'a'.repeat(64);
const OPERATION = 'b'.repeat(64);
const REFRESH = 'c'.repeat(64);

function fixture() {
  const body = {
    contextSlot: CONTEXT,
    contextRevision: '3',
    operationSlot: OPERATION,
    predecessorOperationId: ORIGINAL,
    originalRevision: '1',
    userId: USER,
    sessionId: SESSION,
  };

  const request = {
    query: Object.create(null),
    headers: {
      'content-type': 'application/json',
    },
    body,
    is: vi.fn(() => 'application/json'),
  } as unknown as Request;

  const proof = Object.freeze({
    expectedKind: 'SESSION_RESTORE',
    context: {
      expectedRevision: 3n,
    },
  });

  const now = Date.now();

  const result = {
    operationId: SUCCESSOR,
    userId: USER,
    sessionId: SESSION,
    accessToken: 'synthetic-access-token',
    tokenType: 'Bearer',
    expiresIn: 900,
    contextRevision: 3n,
    contextExpiresAt:
      new Date(now + 86400000).toISOString(),
    sessionCreatedAt:
      new Date(now - 60000).toISOString(),
    sessionExpiresAt:
      new Date(now - 60000 + 30 * 86400000).toISOString(),
    refreshCookieSlot: REFRESH,
    refreshGeneration: 1n,
  };

  const workflow = {
    recover: vi.fn().mockResolvedValue(result),
  };

  const proofs = {
    operation: vi.fn().mockReturnValue(proof),
  };

  const cookies = {
    read: vi.fn().mockReturnValue(
      'synthetic-refresh-credential',
    ),
  };

  const controller =
    new CoordinatedHttpRestorationRecoveryController(
      workflow as unknown as
        CoordinatedRestorationRecoveryWorkflowService,
      proofs as unknown as
        CoordinatedHttpCredentialService,
      cookies as unknown as
        CoordinatedCredentialCookieService,
    );

  return {
    body,
    request,
    proof,
    result,
    workflow,
    proofs,
    cookies,
    controller,
  };
}

describe('Coordinated restoration recovery HTTP controller', () => {
  it('binds recovery to the exact restoration operation', async () => {
    const f = fixture();

    const response = await f.controller.recover(
      f.body, f.request,
    );

    expect(f.proofs.operation).toHaveBeenCalledWith(
      f.request,
      CONTEXT,
      '3',
      OPERATION,
      'SESSION_RESTORE',
    );

    expect(f.workflow.recover).toHaveBeenCalledWith(
      f.proof,
      expect.any(Function),
      {
        operationId: ORIGINAL,
        userId: USER,
        sessionId: SESSION,
      },
      1n,
    );

    expect(response).toEqual({
      ...f.result,
      contextRevision: '3',
      refreshGeneration: '1',
    });

    expect(Object.isFrozen(response)).toBe(true);
  });

  it('reads only the requested authoritative refresh cookie', async () => {
    const f = fixture();

    await f.controller.recover(f.body, f.request);

    const reader = f.workflow.recover.mock.calls[0][1];

    expect(f.cookies.read).not.toHaveBeenCalled();

    expect(reader(REFRESH)).toBe(
      'synthetic-refresh-credential',
    );

    expect(f.cookies.read).toHaveBeenCalledExactlyOnceWith(
      f.request,
      'refresh',
      REFRESH,
    );
  });

  it('does not expose additional internal credentials', async () => {
    const f = fixture();

    f.workflow.recover.mockResolvedValueOnce({
      ...f.result,
      refreshToken: 'synthetic-secret',
      recoveryCredential: 'synthetic-secret',
      contextCredential: 'synthetic-secret',
    });

    const response = await f.controller.recover(
      f.body, f.request,
    );

    expect(response).not.toHaveProperty('refreshToken');
    expect(response).not.toHaveProperty('recoveryCredential');
    expect(response).not.toHaveProperty('contextCredential');
    expect(JSON.stringify(response)).not.toContain(
      'synthetic-secret',
    );
  });

  it.each([
    '',
    '0',
    '-1',
    '01',
    '1.5',
    '1e2',
    ' 1',
    '9223372036854775806',
    '9223372036854775808',
    '1'.repeat(20),
    1,
    null,
  ])('rejects invalid original revision %#', async value => {
    const f = fixture();

    await expect(f.controller.recover(
      {
        ...f.body,
        originalRevision: value,
      },
      f.request,
    )).rejects.toBeInstanceOf(BadRequestException);

    expect(f.proofs.operation).not.toHaveBeenCalled();
    expect(f.workflow.recover).not.toHaveBeenCalled();
  });

  it.each([
    'predecessorOperationId',
    'userId',
    'sessionId',
  ])('rejects invalid identity field %s', async field => {
    const f = fixture();

    await expect(f.controller.recover(
      {
        ...f.body,
        [field]: 'invalid-identity',
      },
      f.request,
    )).rejects.toBeDefined();

    expect(f.proofs.operation).not.toHaveBeenCalled();
    expect(f.workflow.recover).not.toHaveBeenCalled();
  });

  it.each([
    'contextSlot',
    'contextRevision',
    'operationSlot',
    'predecessorOperationId',
    'originalRevision',
    'userId',
    'sessionId',
  ])('rejects missing required field %s', async field => {
    const f = fixture();

    const body: Record<string, unknown> = {
      ...f.body,
    };

    delete body[field];

    await expect(f.controller.recover(
      body, f.request,
    )).rejects.toBeDefined();

    expect(f.workflow.recover).not.toHaveBeenCalled();
  });

  it.each([
    'refreshToken',
    'refreshSlot',
    'kind',
    'accessToken',
    'recoveryCredential',
  ])('rejects unexpected request field %s', async field => {
    const f = fixture();

    await expect(f.controller.recover(
      {
        ...f.body,
        [field]: 'unexpected',
      },
      f.request,
    )).rejects.toBeDefined();

    expect(f.workflow.recover).not.toHaveBeenCalled();
  });

  it('rejects unexpected query parameters before credential verification', async () => {
    const f = fixture();

    const request = {
      ...f.request,
      query: {
        unexpected: 'value',
      },
    } as unknown as Request;

    await expect(f.controller.recover(
      f.body, request,
    )).rejects.toBeInstanceOf(BadRequestException);

    expect(f.proofs.operation).not.toHaveBeenCalled();
    expect(f.workflow.recover).not.toHaveBeenCalled();
  });

  it('rejects Authorization headers before credential verification', async () => {
    const f = fixture();

    const request = {
      ...f.request,
      headers: {
        ...f.request.headers,
        authorization: 'Bearer synthetic-token',
      },
    } as unknown as Request;

    await expect(f.controller.recover(
      f.body, request,
    )).rejects.toBeInstanceOf(BadRequestException);

    expect(f.proofs.operation).not.toHaveBeenCalled();
    expect(f.workflow.recover).not.toHaveBeenCalled();
  });

  it('preserves unauthorized credential rejection', async () => {
    const f = fixture();

    f.proofs.operation.mockImplementationOnce(() => {
      throw new UnauthorizedException();
    });

    await expect(f.controller.recover(
      f.body, f.request,
    )).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.workflow.recover).not.toHaveBeenCalled();
  });

  it('preserves unauthorized workflow rejection', async () => {
    const f = fixture();

    f.workflow.recover.mockRejectedValueOnce(
      new UnauthorizedException(),
    );

    await expect(f.controller.recover(
      f.body, f.request,
    )).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
