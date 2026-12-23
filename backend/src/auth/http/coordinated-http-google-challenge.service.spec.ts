import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  CoordinatedHttpGoogleChallengeService,
} from './coordinated-http-google-challenge.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import type { Request } from 'express';

describe('CoordinatedHttpGoogleChallengeService', () => {
  function fixture(enabled = true) {
    const credentials = new BrowserContextCredentialService();

    const context = credentials.generate();
    const operation = credentials.generate();
    const challenge = credentials.generate();

    const nonce = credentials.generate().credential;

    const proof = Object.freeze({
      context: {
        cookieSlot: context.cookieSlot,
        credential: context.credential,
        expectedRevision: 1n,
      },
      recoveryCookieSlot: operation.cookieSlot,
      recoveryCredential: operation.credential,
      expectedKind: 'GOOGLE_CHALLENGE',
    });

    const result = {
      operationId: '11111111-1111-4111-8111-111111111111',
      cookieSlot: challenge.cookieSlot,
      nonce,
      browserBinding: challenge.credential,
      expiresAt: new Date(Date.now() + 300000).toISOString(),
      timing: {
        remainingMs: 300000,
        observedAtMs: performance.now(),
      },
    };

    const issuance = {
      issueCoordinated: vi.fn().mockResolvedValue(result),
    };

    const acknowledgement = {
      acknowledge: vi.fn().mockResolvedValue({
        acknowledged: true,
      }),
    };

    const proofs = {
      operation: vi.fn().mockReturnValue(proof),
    };

    const cookies = {
      read: vi.fn().mockReturnValue(challenge.credential),
      setChallengeWithRemainingLifetime: vi.fn(),
    };

    type Args = ConstructorParameters<
      typeof CoordinatedHttpGoogleChallengeService
    >;

    const service = new CoordinatedHttpGoogleChallengeService(
      {
        google: enabled
          ? { clientId: 'synthetic.apps.googleusercontent.com' }
          : null,
      } as Args[0],
      issuance as unknown as Args[1],
      acknowledgement as unknown as Args[2],
      proofs as unknown as Args[3],
      cookies as unknown as Args[4],
    );

    const request = {
      headers: {},
      cookies: {},
    } as Pick<Request, 'headers' | 'cookies'>;

    let header: string | string[] | undefined;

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

    const issue = () => service.issue(
      request,
      response as unknown as Parameters<
        CoordinatedHttpGoogleChallengeService['issue']
      >[1],
      context.cookieSlot,
      '1',
      operation.cookieSlot,
    );

    const acknowledge = () => service.acknowledge(
      request,
      context.cookieSlot,
      '1',
      operation.cookieSlot,
      challenge.cookieSlot,
    );

    return {
      context, operation, challenge, proof,
      result, issuance, acknowledgement,
      proofs, cookies, request, response,
      issue, acknowledge,
    };
  }

  it('returns only explicitly permitted public fields', async () => {
    const f = fixture();

    const result = await f.issue();

    expect(result).toEqual({
      operationId: f.result.operationId,
      challengeSlot: f.result.cookieSlot,
      nonce: f.result.nonce,
      expiresAt: f.result.expiresAt,
    });

    expect(Object.isFrozen(result)).toBe(true);

    expect(JSON.stringify(result))
      .not.toContain(f.challenge.credential);

    expect(result).not.toHaveProperty('timing');
    expect(result).not.toHaveProperty('browserBinding');
  });

  it('binds issuance to the exact operation proof', async () => {
    const f = fixture();

    await f.issue();

    expect(f.proofs.operation)
      .toHaveBeenCalledExactlyOnceWith(
        f.request,
        f.context.cookieSlot,
        '1',
        f.operation.cookieSlot,
        'GOOGLE_CHALLENGE',
      );

    expect(f.issuance.issueCoordinated)
      .toHaveBeenCalledExactlyOnceWith(f.proof);
  });

  it('delivers the exact challenge cookie with bounded lifetime', async () => {
    const f = fixture();

    await f.issue();

    expect(f.cookies.setChallengeWithRemainingLifetime)
      .toHaveBeenCalledExactlyOnceWith(
        f.response,
        f.challenge.cookieSlot,
        f.challenge.credential,
        expect.any(Number),
      );

    const remaining =
      f.cookies.setChallengeWithRemainingLifetime.mock.calls[0][3];

    expect(remaining).toBeGreaterThan(0);
    expect(remaining).toBeLessThanOrEqual(300000);
    expect(remaining % 1000).toBe(0);
  });

  it('rejects expired challenge delivery', async () => {
    const f = fixture();

    f.result.timing.remainingMs = 1;

    await expect(f.issue())
      .rejects.toMatchObject({ status: 503 });

    expect(f.cookies.setChallengeWithRemainingLifetime)
      .not.toHaveBeenCalled();
  });

  it('rejects invalid monotonic observations', async () => {
    const f = fixture();

    f.result.timing.observedAtMs = Infinity;

    await expect(f.issue())
      .rejects.toMatchObject({ status: 503 });

    expect(f.cookies.setChallengeWithRemainingLifetime)
      .not.toHaveBeenCalled();
  });

  it('sanitizes cookie delivery failures', async () => {
    const f = fixture();

    f.cookies.setChallengeWithRemainingLifetime
      .mockImplementation(() => {
        throw new Error('Synthetic internal failure');
      });

    await expect(f.issue()).rejects.toMatchObject({
      status: 503,
      message: 'Google authentication is temporarily unavailable.',
    });
  });

  it('restores unrelated cookies after partial delivery', async () => {
    const f = fixture();

    f.response.setHeader('Set-Cookie', ['unrelated=value']);

    f.cookies.setChallengeWithRemainingLifetime
      .mockImplementationOnce(() => {
        f.response.setHeader('Set-Cookie', ['partial=secret']);
        throw new Error('Synthetic failure');
      });

    await expect(f.issue()).rejects.toMatchObject({ status: 503 });

    expect(f.response.getHeader()).toEqual(['unrelated=value']);
    expect(f.issuance.issueCoordinated).toHaveBeenCalledTimes(1);
  });

  it('removes partial delivery without an existing header', async () => {
    const f = fixture();

    f.cookies.setChallengeWithRemainingLifetime
      .mockImplementationOnce(() => {
        f.response.setHeader('Set-Cookie', ['partial=secret']);
        throw new Error('Synthetic failure');
      });

    await expect(f.issue()).rejects.toMatchObject({ status: 503 });

    expect(f.response.getHeader()).toBeUndefined();
  });

  it('rejects an unconfirmed acknowledgement result', async () => {
    const f = fixture();

    f.acknowledgement.acknowledge.mockResolvedValueOnce({
      acknowledged: false,
    });

    await expect(f.acknowledge()).rejects.toMatchObject({ status: 503 });
  });

  it('does not issue cookies after issuance rejection', async () => {
    const f = fixture();

    f.issuance.issueCoordinated
      .mockRejectedValue(new Error('Synthetic failure'));

    await expect(f.issue()).rejects.toThrow();

    expect(f.cookies.setChallengeWithRemainingLifetime)
      .not.toHaveBeenCalled();
  });

  it('acknowledges the exact challenge and operation', async () => {
    const f = fixture();

    await expect(f.acknowledge())
      .resolves.toEqual({ acknowledged: true });

    expect(f.cookies.read)
      .toHaveBeenCalledExactlyOnceWith(
        f.request,
        'challenge',
        f.challenge.cookieSlot,
      );

    expect(f.acknowledgement.acknowledge)
      .toHaveBeenCalledExactlyOnceWith(
        f.proof,
        f.challenge.cookieSlot,
        f.challenge.credential,
      );
  });

  it('rejects acknowledgement without a challenge cookie', async () => {
    const f = fixture();

    f.cookies.read.mockReturnValue(null);

    await expect(f.acknowledge())
      .rejects.toMatchObject({ status: 401 });

    expect(f.acknowledgement.acknowledge)
      .not.toHaveBeenCalled();
  });

  it.each(['issue', 'acknowledge'] as const)(
    'rejects %s when Google configuration is unavailable',
    async (action) => {
      const f = fixture(false);

      await expect(f[action]())
        .rejects.toMatchObject({ status: 503 });

      expect(f.proofs.operation).not.toHaveBeenCalled();
      expect(f.issuance.issueCoordinated).not.toHaveBeenCalled();
      expect(f.acknowledgement.acknowledge).not.toHaveBeenCalled();
    },
  );

  it.each(['issue', 'acknowledge'] as const)(
    'rejects %s when operation proof validation fails',
    async (action) => {
      const f = fixture();

      f.proofs.operation.mockImplementation(() => {
        throw new Error('Invalid operation proof');
      });

      await expect(f[action]()).rejects.toThrow();

      expect(f.issuance.issueCoordinated).not.toHaveBeenCalled();
      expect(f.acknowledgement.acknowledge).not.toHaveBeenCalled();
    },
  );
});
