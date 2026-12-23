import {
  describe, expect, it, vi,
} from 'vitest';

import {
  UnauthorizedException,
  ConflictException,
} from '@nestjs/common';

import {
  CoordinatedHttpRecoveryService,
} from './coordinated-http-recovery.service.js';

import type {
  OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

type Dependencies =
  ConstructorParameters<typeof CoordinatedHttpRecoveryService>;

const kinds = [
  'EMAIL_LOGIN',
  'GOOGLE_LOGIN',
  'GOOGLE_ENROLLMENT',
  'SESSION_REFRESH',
  'SESSION_RESTORE',
] as const;

function fixture() {
  const contextSlot = 'a'.repeat(64);
  const operationSlot = 'b'.repeat(64);
  const authoritativeSlot = 'c'.repeat(64);

  const request = {
    headers: {},
    cookies: {},
  };

  const proof = Object.freeze({
    context: Object.freeze({
      cookieSlot: contextSlot,
      credential: 'context-secret',
      expectedRevision: 2n,
    }),
    recoveryCookieSlot: operationSlot,
    recoveryCredential: 'operation-secret',
    expectedKind: 'EMAIL_LOGIN' as const,
  });

  const proofs = {
    operation: vi.fn(() => proof),
  };

  const cookies = {
    read: vi.fn(
      (
        _request: unknown,
        _kind: string,
        _slot: string,
      ): string | null => null,
    ),
  };

  const recovery = {
    recoverWithAuthoritativeCookie: vi.fn(
      async (
        _proof: OperationFenceProof,
        reader: (slot: string) => string | null,
      ) => {
        reader(authoritativeSlot);

        return {
          outcome: 'RECOVERED',
          contextRevision: 3n,
          internalSecret: 'must-not-be-returned',
        };
      },
    ),
  };

  const acknowledgement = {
    reconcileWithAuthoritativeCookie: vi.fn(
      async (
        _proof: OperationFenceProof,
        reader: (slot: string) => string | null,
      ) => {
        reader(authoritativeSlot);

        return {
          operationId: '12345678-1234-4234-8234-123456789abc',
          userId: '18000000-0000-4000-8000-000000000003',
          sessionId: '18000000-0000-4000-8000-000000000004',
          contextRevision: 2n,
          contextExpiresAt: new Date('2027-01-15T00:00:00.000Z'),
          sessionCreatedAt: new Date('2026-12-16T00:00:00.000Z'),
          sessionExpiresAt: new Date('2027-01-15T00:00:00.000Z'),
          refreshCookieSlot: authoritativeSlot,
          refreshGeneration: 1n,
          internalSecret: 'must-not-be-returned',
        };
      },
    ),
    acknowledgeWithAuthoritativeCookie: vi.fn(
      async (
        _proof: OperationFenceProof,
        reader: (slot: string) => string | null,
      ) => {
        reader(authoritativeSlot);

        return {
          acknowledged: true,
          outcome: 'SESSION',
          internalSecret: 'must-not-be-returned',
        };
      },
    ),
  };

  const service = new CoordinatedHttpRecoveryService(
    recovery as unknown as Dependencies[0],
    acknowledgement as unknown as Dependencies[1],
    proofs as unknown as Dependencies[2],
    cookies as unknown as Dependencies[3],
  );

  return {
    service,
    request,
    proof,
    proofs,
    cookies,
    recovery,
    acknowledgement,
    contextSlot,
    operationSlot,
    authoritativeSlot,
    execute: (
      method: 'recover' | 'acknowledge' | 'reconcile',
      kind: unknown = 'EMAIL_LOGIN',
    ) => service[method](
      request,
      contextSlot,
      '2',
      operationSlot,
      kind,
    ),
  };
}

describe('CoordinatedHttpRecoveryService', () => {
  for (const method of [
    'recover', 'acknowledge', 'reconcile',
  ] as const) {
    describe(method, () => {
      it.each(kinds)(
        'accepts supported operation %s',
        async kind => {
          const f = fixture();

          await f.execute(method, kind);

          expect(f.proofs.operation)
            .toHaveBeenCalledExactlyOnceWith(
              f.request,
              f.contextSlot,
              '2',
              f.operationSlot,
              kind,
            );

          expect(f.cookies.read)
            .toHaveBeenCalledExactlyOnceWith(
              f.request,
              'refresh',
              f.authoritativeSlot,
            );
        },
      );

      it.each([
        null,
        '',
        123,
        'email_login',
        'GOOGLE_CHALLENGE',
        'SESSION_LOGOUT',
        'PASSWORD_RESET',
        'SESSION_RECOVERY',
      ])('rejects unsupported kind %s', async kind => {
        const f = fixture();

        await expect(
          f.execute(method, kind),
        ).rejects.toMatchObject({ status: 400 });

        expect(f.proofs.operation)
          .not.toHaveBeenCalled();

        expect(f.recovery.recoverWithAuthoritativeCookie)
          .not.toHaveBeenCalled();

        expect(
          f.acknowledgement
            .acknowledgeWithAuthoritativeCookie,
        ).not.toHaveBeenCalled();
      });

      it('rejects missing operation credentials',
        async () => {
          const f = fixture();

          f.proofs.operation.mockImplementation(() => {
            throw new UnauthorizedException();
          });

          await expect(
            f.execute(method),
          ).rejects.toMatchObject({ status: 401 });

          expect(f.cookies.read).not.toHaveBeenCalled();

          expect(
            f.recovery.recoverWithAuthoritativeCookie,
          ).not.toHaveBeenCalled();

          expect(
            f.acknowledgement
              .acknowledgeWithAuthoritativeCookie,
          ).not.toHaveBeenCalled();
        },
      );

      it('does not convert malformed cookies to absence',
        async () => {
          const f = fixture();

          f.cookies.read.mockImplementation(() => {
            throw new UnauthorizedException();
          });

          await expect(
            f.execute(method),
          ).rejects.toMatchObject({ status: 401 });
        },
      );

      it('propagates stale operation conflicts',
        async () => {
          const f = fixture();

          f.recovery.recoverWithAuthoritativeCookie
            .mockRejectedValueOnce(
              new ConflictException(),
            );

          f.acknowledgement
            .acknowledgeWithAuthoritativeCookie
            .mockRejectedValueOnce(
              new ConflictException(),
            );

          f.acknowledgement
            .reconcileWithAuthoritativeCookie
            .mockRejectedValueOnce(
              new ConflictException(),
            );

          await expect(
            f.execute(method),
          ).rejects.toMatchObject({ status: 409 });

          expect(f.cookies.read).not.toHaveBeenCalled();
        },
      );
    });
  }

  it('returns only public recovery fields', async () => {
    const f = fixture();
    const result = await f.execute('recover');

    expect(result).toEqual({
      outcome: 'RECOVERED',
      contextRevision: '3',
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('returns only public acknowledgement fields',
    async () => {
      const f = fixture();
      const result = await f.execute('acknowledge');

      expect(result).toEqual({
        acknowledged: true,
        outcome: 'SESSION',
      });

      expect(Object.isFrozen(result)).toBe(true);
    },
  );

  it('passes present cookies unchanged to recovery',
    async () => {
      const f = fixture();

      f.cookies.read.mockReturnValue('present-cookie');

      f.recovery.recoverWithAuthoritativeCookie
        .mockImplementationOnce(async (proof, reader) => {
          expect(proof).toBe(f.proof);

          expect(reader(f.authoritativeSlot))
            .toBe('present-cookie');

          return {
            outcome: 'ACKNOWLEDGEMENT_REQUIRED',
            contextRevision: 2n,
            internalSecret: 'hidden',
          };
        });

      await expect(
        f.execute('recover'),
      ).resolves.toEqual({
        outcome: 'ACKNOWLEDGEMENT_REQUIRED',
        contextRevision: '2',
      });
    },
  );
});


describe('Authoritative HTTP reconciliation projection', () => {
  it('returns exactly the approved non-secret metadata', async () => {
    const f = fixture();

    const result = await f.execute('reconcile');

    expect(result).toEqual({
      operationId: '12345678-1234-4234-8234-123456789abc',
      userId: '18000000-0000-4000-8000-000000000003',
      sessionId: '18000000-0000-4000-8000-000000000004',
      contextRevision: '2',
      contextExpiresAt: '2027-01-15T00:00:00.000Z',
      sessionCreatedAt: '2026-12-16T00:00:00.000Z',
      sessionExpiresAt: '2027-01-15T00:00:00.000Z',
      refreshCookieSlot: f.authoritativeSlot,
      refreshGeneration: '1',
    });

    expect(Object.isFrozen(result)).toBe(true);

    expect(f.recovery.recoverWithAuthoritativeCookie)
      .not.toHaveBeenCalled();

    expect(f.acknowledgement.acknowledgeWithAuthoritativeCookie)
      .not.toHaveBeenCalled();
  });

  it('passes only the authoritative cookie to reconciliation', async () => {
    const f = fixture();

    f.cookies.read.mockReturnValue('current-cookie');

    const implementation =
      f.acknowledgement.reconcileWithAuthoritativeCookie
        .getMockImplementation();

    if (!implementation) {
      throw new Error('Missing reconciliation fixture.');
    }

    f.acknowledgement.reconcileWithAuthoritativeCookie
      .mockImplementationOnce(async (proof, reader) => {
        expect(proof).toBe(f.proof);
        expect(reader(f.authoritativeSlot)).toBe('current-cookie');

        return implementation(proof, reader);
      });

    await f.execute('reconcile');
  });

  it.each(['GOOGLE_CHALLENGE', 'SESSION_LOGOUT', null])(
    'never invokes reconciliation for unsupported kind %s',
    async kind => {
      const f = fixture();

      await expect(f.execute('reconcile', kind))
        .rejects.toMatchObject({ status: 400 });

      expect(f.acknowledgement.reconcileWithAuthoritativeCookie)
        .not.toHaveBeenCalled();
    },
  );

  it('never invokes reconciliation without valid proof', async () => {
    const f = fixture();

    f.proofs.operation.mockImplementation(() => {
      throw new UnauthorizedException();
    });

    await expect(f.execute('reconcile'))
      .rejects.toMatchObject({ status: 401 });

    expect(f.acknowledgement.reconcileWithAuthoritativeCookie)
      .not.toHaveBeenCalled();
  });
});
