import {
  ConflictException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  CoordinatedHttpLoginService,
} from './coordinated-http-login.service.js';

import type {
  SessionDeliveryResponse,
} from './coordinated-session-delivery.policy.js';

import type {
  CoordinatedLoginWorkflowService,
} from '../workflow/coordinated-login-workflow.service.js';

import type {
  CoordinatedHttpCredentialService,
} from './coordinated-http-credential.service.js';

import type {
  CoordinatedCredentialCookieService,
} from '../cookies/coordinated-credential-cookie.service.js';

function fixture(
  initialHeader: string | string[] | undefined = undefined,
) {
  let header = initialHeader;

  const proof = {
    context: {
      cookieSlot: 'context-slot',
      credential: 'context-secret',
      expectedRevision: 4n,
    },
    recoveryCookieSlot: 'operation-slot',
    recoveryCredential: 'operation-secret',
    expectedKind: 'EMAIL_LOGIN',
  } as const;

  const result = Object.freeze({
    userId: 'test-user',
    sessionId: 'test-session',
    accessToken: 'test-access-token',
    tokenType: 'Bearer' as const,
    expiresIn: 900,
    refreshToken: 'refresh-secret',
    sessionCreatedAt: '2026-12-14T00:00:00.000Z',
    sessionExpiresAt: '2027-01-13T00:00:00.000Z',
    refreshCookieSlot: 'refresh-slot',
    refreshGeneration: 0n,
    contextRevision: 5n,
  });

  const workflow = {
    login: vi.fn().mockResolvedValue(result),
  };

  const proofs = {
    operation: vi.fn().mockReturnValue(proof),
  };

  const response = {
    cookie: vi.fn(),
    getHeader: vi.fn(() => header),
    setHeader: vi.fn(
      (_name: string, value: string | string[]) => {
        header = value;
      },
    ),
    removeHeader: vi.fn(() => {
      header = undefined;
    }),
  };

  const cookies = {
    set: vi.fn(
      (
        _response: unknown,
        kind: string,
        slot: string,
        credential: string,
      ) => {
        const existing = header === undefined
          ? []
          : Array.isArray(header)
            ? header
            : [header];

        existing.push(
          kind + '_' + slot + '=' + credential,
        );

        header = existing;
      },
    ),
  };

  const service = new CoordinatedHttpLoginService(
    workflow as unknown as CoordinatedLoginWorkflowService,
    proofs as unknown as CoordinatedHttpCredentialService,
    cookies as unknown as CoordinatedCredentialCookieService,
  );

  const request = {
    headers: {},
    cookies: {},
  };

  const input = {
    identifier: 'test-user',
    password: 'synthetic-test-password',
  };

  const execute = () => service.login(
    request,
    response as unknown as SessionDeliveryResponse,
    'context-slot',
    '4',
    'operation-slot',
    input,
  );

  return {
    proof,
    result,
    workflow,
    proofs,
    response,
    cookies,
    request,
    input,
    execute,
    header: () => header,
  };
}

describe('Coordinated HTTP login credential delivery', () => {
  it('uses the exact email-login operation proof', async () => {
    const f = fixture();

    await f.execute();

    expect(f.proofs.operation)
      .toHaveBeenCalledExactlyOnceWith(
        f.request,
        'context-slot',
        '4',
        'operation-slot',
        'EMAIL_LOGIN',
      );

    expect(f.workflow.login)
      .toHaveBeenCalledExactlyOnceWith(
        f.input,
        f.proof,
      );
  });

  it('returns only explicitly permitted response fields', async () => {
    const f = fixture();

    const response = await f.execute();

    expect(response).toEqual({
      userId: f.result.userId,
      sessionId: f.result.sessionId,
      accessToken: f.result.accessToken,
      tokenType: 'Bearer',
      expiresIn: 900,
      sessionCreatedAt: f.result.sessionCreatedAt,
      sessionExpiresAt: f.result.sessionExpiresAt,
      refreshCookieSlot: 'refresh-slot',
      refreshGeneration: '0',
      contextRevision: '5',
    });

    expect(Object.isFrozen(response)).toBe(true);
  });

  it('does not serialize any private credential', async () => {
    const f = fixture();

    const response = JSON.stringify(await f.execute());

    for (const secret of [
      'refresh-secret',
      'context-secret',
      'operation-secret',
      f.input.password,
    ]) {
      expect(response).not.toContain(secret);
    }
  });

  it('delivers both cookies using the fixed session expiry', async () => {
    const f = fixture();

    await f.execute();

    const expiry = new Date(f.result.sessionExpiresAt);

    expect(f.cookies.set.mock.calls).toHaveLength(2);

    expect(f.cookies.set).toHaveBeenNthCalledWith(
      1,
      f.response,
      'refresh',
      'refresh-slot',
      'refresh-secret',
      expiry,
    );

    expect(f.cookies.set).toHaveBeenNthCalledWith(
      2,
      f.response,
      'context',
      'context-slot',
      'context-secret',
      expiry,
    );
  });

  it('preserves unrelated cookies on successful delivery', async () => {
    const f = fixture(['unrelated=value']);

    await f.execute();

    expect(f.header()).toEqual([
      'unrelated=value',
      'refresh_refresh-slot=refresh-secret',
      'context_context-slot=context-secret',
    ]);
  });

  it('does not authenticate when proof validation fails', async () => {
    const f = fixture();

    f.proofs.operation.mockImplementationOnce(() => {
      throw new UnauthorizedException();
    });

    await expect(f.execute())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.workflow.login).not.toHaveBeenCalled();
    expect(f.cookies.set).not.toHaveBeenCalled();
  });

  it.each([
    new UnauthorizedException(),
    new ConflictException(),
    new ServiceUnavailableException(),
  ])('preserves workflow rejection without issuing cookies', async error => {
    const f = fixture();

    f.workflow.login.mockRejectedValueOnce(error);

    await expect(f.execute()).rejects.toBe(error);

    expect(f.cookies.set).not.toHaveBeenCalled();
    expect(f.response.getHeader).not.toHaveBeenCalled();
  });

  it('removes partial cookies when no previous header exists', async () => {
    const f = fixture();

    f.cookies.set.mockImplementationOnce(() => {
      f.response.setHeader('Set-Cookie', ['partial=secret']);
      throw new Error('private delivery failure');
    });

    await expect(f.execute())
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(f.header()).toBeUndefined();

    expect(f.response.removeHeader)
      .toHaveBeenCalledExactlyOnceWith('Set-Cookie');
  });

  it.each([
    'unrelated=value',
    ['unrelated=value', 'other=value'],
  ])('restores the original header after partial delivery', async initial => {
    const original = Array.isArray(initial)
      ? [...initial]
      : initial;

    const f = fixture(initial);

    const originalSet = f.cookies.set.getMockImplementation()!;

    f.cookies.set
      .mockImplementationOnce(originalSet)
      .mockImplementationOnce(() => {
        throw new Error('context delivery failed');
      });

    await expect(f.execute())
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(f.header()).toEqual(original);

    expect(f.response.setHeader)
      .toHaveBeenLastCalledWith('Set-Cookie', original);
  });

  it('sanitizes credential delivery errors', async () => {
    const f = fixture();

    f.cookies.set.mockImplementationOnce(() => {
      throw new Error('refresh-secret');
    });

    await expect(f.execute()).rejects.toThrow(
      'Authentication temporarily unavailable. Please try again.',
    );
  });

  it('fails safely when header inspection fails', async () => {
    const f = fixture();

    f.response.getHeader.mockImplementationOnce(() => {
      throw new Error('header inspection failed');
    });

    await expect(f.execute())
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(f.cookies.set).not.toHaveBeenCalled();
    expect(f.response.removeHeader).not.toHaveBeenCalled();
  });

  it('preserves the generic failure if header rollback fails', async () => {
    const f = fixture();

    f.cookies.set.mockImplementationOnce(() => {
      throw new Error('private delivery failure');
    });

    f.response.removeHeader.mockImplementationOnce(() => {
      throw new Error('private rollback failure');
    });

    await expect(f.execute()).rejects.toThrow(
      'Authentication temporarily unavailable. Please try again.',
    );
  });

  it('does not repeat a committed authentication after delivery failure', async () => {
    const f = fixture();

    f.cookies.set.mockImplementationOnce(() => {
      throw new Error('delivery failure');
    });

    await expect(f.execute())
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(f.workflow.login).toHaveBeenCalledTimes(1);
  });
});
