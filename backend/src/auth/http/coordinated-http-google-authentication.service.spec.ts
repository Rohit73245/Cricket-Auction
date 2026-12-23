import { describe, expect, it, vi } from 'vitest';

import {
  CoordinatedHttpGoogleAuthenticationService,
} from './coordinated-http-google-authentication.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import type {
  SessionDeliveryResponse,
} from './coordinated-session-delivery.policy.js';

function fixture(initial?: string | string[]) {
  const credentials = new BrowserContextCredentialService();

  const context = credentials.generate();
  const operation = credentials.generate();
  const challenge = credentials.generate();
  const recovery = credentials.generate();
  const enrollmentBinding = credentials.generate();
  const token = credentials.generate().credential;

  const proof = {
    context: {
      cookieSlot: context.cookieSlot,
      credential: context.credential,
      expectedRevision: 1n,
    },
    recoveryCookieSlot: operation.cookieSlot,
    recoveryCredential: operation.credential,
    expectedKind: 'GOOGLE_LOGIN',
  };

  const handoff = {
    operationId: '11111111-1111-4111-8111-111111111111',
    recoveryCookieSlot: recovery.cookieSlot,
    recoveryCredential: recovery.credential,
    operationExpiresAt: new Date(Date.now() + 86400000).toISOString(),
    enrollmentCookieSlot: enrollmentBinding.cookieSlot,
    enrollmentExpiresAt: new Date(Date.now() + 300000).toISOString(),
    browserBinding: enrollmentBinding.credential,
    token,
    fullName: 'Synthetic User',
  };

  const session = {
    userId: '11111111-1111-4111-8111-111111111111',
    sessionId: '22222222-2222-4222-8222-222222222222',
    accessToken: 'synthetic-access-token',
    tokenType: 'Bearer' as const,
    expiresIn: 900,
    refreshToken: credentials.generate().credential,
    refreshCookieSlot: credentials.generate().cookieSlot,
    sessionCreatedAt: new Date().toISOString(),
    sessionExpiresAt: new Date(Date.now() + 2592000000).toISOString(),
    refreshGeneration: 0n,
    contextRevision: 2n,
  };

  const authentication = {
    authenticate: vi.fn().mockResolvedValue({
      status: 'REGISTRATION_REQUIRED',
      enrollment: handoff,
    }),
  };

  const enrollment = {
    complete: vi.fn().mockResolvedValue(session),
    continueSession: vi.fn().mockResolvedValue(session),
  };

  const proofs = {
    operation: vi.fn().mockReturnValue(proof),
  };

  let header = initial;

  const response = {
    cookie: vi.fn(),
    getHeader: vi.fn(() => header),
    setHeader: vi.fn((_name: string, value: string | string[]) => {
      header = value;
    }),
    removeHeader: vi.fn(() => {
      header = undefined;
    }),
  };

  const cookies = {
    read: vi.fn().mockReturnValue(challenge.credential),
    set: vi.fn(
      (_response: unknown, kind: string, slot: string, value: string) => {
        const existing = header === undefined
          ? []
          : Array.isArray(header)
            ? header
            : [header];

        existing.push(kind + '_' + slot + '=' + value);
        header = existing;
      },
    ),
  };

  type Args = ConstructorParameters<
    typeof CoordinatedHttpGoogleAuthenticationService
  >;

  const service = new CoordinatedHttpGoogleAuthenticationService(
    authentication as unknown as Args[0],
    enrollment as unknown as Args[1],
    proofs as unknown as Args[2],
    cookies as unknown as Args[3],
  );

  const request = { headers: {}, cookies: {} };
  const res = response as unknown as SessionDeliveryResponse;
  const nonce = credentials.generate().credential;

  const execute = () => service.authenticate(
    request, res, context.cookieSlot, '1',
    operation.cookieSlot, challenge.cookieSlot,
    nonce, 'synthetic-google-credential',
  );

  const complete = () => service.completeEnrollment(
    request, res, context.cookieSlot, '1',
    operation.cookieSlot, enrollmentBinding.cookieSlot,
    token, 'Synthetic User', 'synthetic_user',
  );

  const resume = () => service.continueEnrollment(
    request, res, context.cookieSlot, '1',
    operation.cookieSlot,
  );

  return {
    context, operation, challenge, proof, handoff, session,
    authentication, enrollment, proofs, cookies, response,
    request, nonce, execute, complete, resume,
    header: () => header,
  };
}

describe('Coordinated Google HTTP delivery', () => {
  it('returns only approved enrollment response fields', async () => {
    const f = fixture();

    expect(await f.execute()).toEqual({
      status: 'REGISTRATION_REQUIRED',
      enrollment: {
        operationId: f.handoff.operationId,
        operationSlot: f.handoff.recoveryCookieSlot,
        operationExpiresAt: f.handoff.operationExpiresAt,
        enrollmentSlot: f.handoff.enrollmentCookieSlot,
        enrollmentExpiresAt: f.handoff.enrollmentExpiresAt,
        token: f.handoff.token,
        fullName: f.handoff.fullName,
      },
    });
  });

  it('keeps browser and recovery credentials out of JSON', async () => {
    const f = fixture();
    const json = JSON.stringify(await f.execute());

    expect(json).not.toContain(f.handoff.recoveryCredential);
    expect(json).not.toContain(f.handoff.browserBinding);
    expect(json).not.toContain(f.challenge.credential);
    expect(json).not.toContain(f.context.credential);
  });

  it('uses the exact challenge and operation proof', async () => {
    const f = fixture();

    await f.execute();

    expect(f.proofs.operation).toHaveBeenCalledExactlyOnceWith(
      f.request, f.context.cookieSlot, '1',
      f.operation.cookieSlot, 'GOOGLE_LOGIN',
    );

    expect(f.authentication.authenticate)
      .toHaveBeenCalledExactlyOnceWith(
        'synthetic-google-credential',
        f.nonce,
        f.challenge.credential,
        f.challenge.cookieSlot,
        f.proof,
      );
  });

  it('delivers independent operation and enrollment cookies', async () => {
    const f = fixture();

    await f.execute();

    expect(f.cookies.set).toHaveBeenNthCalledWith(
      1, f.response, 'operation',
      f.handoff.recoveryCookieSlot,
      f.handoff.recoveryCredential,
      new Date(f.handoff.operationExpiresAt),
    );

    expect(f.cookies.set).toHaveBeenNthCalledWith(
      2, f.response, 'enrollment',
      f.handoff.enrollmentCookieSlot,
      f.handoff.browserBinding,
      new Date(f.handoff.enrollmentExpiresAt),
    );
  });

  it('rejects a missing challenge cookie', async () => {
    const f = fixture();

    f.cookies.read.mockReturnValue(null);

    await expect(f.execute()).rejects.toMatchObject({ status: 401 });

    expect(f.authentication.authenticate).not.toHaveBeenCalled();
    expect(f.cookies.set).not.toHaveBeenCalled();
  });

  it('rejects a missing enrollment cookie', async () => {
    const f = fixture();

    f.cookies.read.mockReturnValue(null);

    await expect(f.complete()).rejects.toMatchObject({ status: 401 });

    expect(f.enrollment.complete).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    'unrelated=value',
    ['unrelated=value', 'other=value'],
  ])('restores headers after partial handoff delivery', async initial => {
    const original = Array.isArray(initial) ? [...initial] : initial;
    const f = fixture(initial);

    const write = f.cookies.set.getMockImplementation()!;

    f.cookies.set
      .mockImplementationOnce(write)
      .mockImplementationOnce(() => {
        throw new Error('Synthetic private failure');
      });

    await expect(f.execute()).rejects.toMatchObject({ status: 503 });

    expect(f.header()).toEqual(original);
    expect(f.authentication.authenticate).toHaveBeenCalledTimes(1);
  });

  it('rejects duplicate enrollment and recovery slots', async () => {
    const f = fixture();

    f.handoff.enrollmentCookieSlot = f.handoff.recoveryCookieSlot;

    await expect(f.execute()).rejects.toMatchObject({ status: 503 });

    expect(f.cookies.set).not.toHaveBeenCalled();
  });

  it('rejects an invalid expiry', async () => {
    const f = fixture();

    f.handoff.enrollmentExpiresAt = 'invalid';

    await expect(f.execute()).rejects.toMatchObject({ status: 503 });

    expect(f.cookies.set).not.toHaveBeenCalled();
  });

  it('rejects enrollment expiry beyond operation expiry', async () => {
    const f = fixture();

    f.handoff.enrollmentExpiresAt =
      new Date(Date.now() + 172800000).toISOString();

    await expect(f.execute()).rejects.toMatchObject({ status: 503 });

    expect(f.cookies.set).not.toHaveBeenCalled();
  });

  it('delivers authenticated sessions without exposing refresh secrets', async () => {
    const f = fixture();

    f.authentication.authenticate.mockResolvedValueOnce({
      status: 'AUTHENTICATED',
      session: f.session,
    });

    const result = await f.execute();

    expect(result.status).toBe('AUTHENTICATED');
    expect(JSON.stringify(result)).not.toContain(f.session.refreshToken);
    expect(f.cookies.set).toHaveBeenCalledTimes(2);
  });

  it('uses the dedicated enrollment completion workflow', async () => {
    const f = fixture();

    const result = await f.complete();

    expect(f.proofs.operation).toHaveBeenCalledExactlyOnceWith(
      f.request, f.context.cookieSlot, '1',
      f.operation.cookieSlot, 'GOOGLE_ENROLLMENT',
    );

    expect(f.enrollment.complete).toHaveBeenCalledTimes(1);
    expect(f.enrollment.continueSession).not.toHaveBeenCalled();
    expect(result.sessionId).toBe(f.session.sessionId);
  });

  it('continues committed enrollment without requiring its original token', async () => {
    const f = fixture();

    const result = await f.resume();

    expect(f.enrollment.continueSession)
      .toHaveBeenCalledExactlyOnceWith(f.proof);

    expect(f.cookies.read).not.toHaveBeenCalled();
    expect(f.enrollment.complete).not.toHaveBeenCalled();
    expect(result.sessionId).toBe(f.session.sessionId);
  });

  it.each(['execute', 'complete', 'resume'] as const)(
    'rejects %s before workflow execution if proof validation fails',
    async action => {
      const f = fixture();

      f.proofs.operation.mockImplementationOnce(() => {
        throw new Error('Invalid proof');
      });

      await expect(f[action]()).rejects.toThrow();

      expect(f.authentication.authenticate).not.toHaveBeenCalled();
      expect(f.enrollment.complete).not.toHaveBeenCalled();
      expect(f.enrollment.continueSession).not.toHaveBeenCalled();
      expect(f.cookies.set).not.toHaveBeenCalled();
    },
  );
});
