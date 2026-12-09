import {
  AccountLoginReservationService,
} from '../rate-limit/account-login-reservation.service.js';

import {
  AccountLoginFailureService,
} from '../rate-limit/account-login-failure.service.js';

import {
  AccountLoginReleaseService,
} from '../rate-limit/account-login-release.service.js';

import {
  BadRequestException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { LoginDto } from '../dto/login.dto.js';
import type { AccountLookupService } from '../account/account-lookup.service.js';
import type { AuthenticationAccountRecord } from '../account/account-selection.policy.js';
import type { PasswordHashService } from '../password/password-hash.service.js';
import type { DummyPasswordVerificationService } from './dummy-password-verification.service.js';
import type { SessionCreationService } from '../session/session-creation.service.js';
import type { SessionRevocationService } from '../session/session-revocation.service.js';
import type { AccessTokenService } from '../jwt/access-token.service.js';

import { isSupportedPasswordHash } from '../password/password-hash.policy.js';
import { LoginWorkflowService } from './login-workflow.service.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';

const OTHER_USER_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_SESSION_ID = '44444444-4444-4444-8444-444444444444';

const HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$' +
  Buffer.alloc(16, 1).toString('base64').replace(/=+$/, '') +
  '$' +
  Buffer.alloc(32, 2).toString('base64').replace(/=+$/, '');

const OTHER_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$' +
  Buffer.alloc(16, 3).toString('base64').replace(/=+$/, '') +
  '$' +
  Buffer.alloc(32, 4).toString('base64').replace(/=+$/, '');

const INPUT = Object.freeze({
  identifier: ' SyntheticUser ',
  password: ' SyntheticPassword45 ',
});

const ACCOUNT: AuthenticationAccountRecord = {
  id: USER_ID,
  passwordHash: HASH,
  emailVerifiedAt: null,
};

const SESSION = Object.freeze({
  userId: USER_ID,
  sessionId: SESSION_ID,
  refreshToken: 'synthetic-refresh-token',
  createdAt: '2026-12-08T00:00:00.000Z',
  expiresAt: '2027-01-07T00:00:00.000Z',
});

const ISSUED = Object.freeze({
  accessToken: 'synthetic-access-token',
  tokenType: 'Bearer' as const,
  expiresIn: 900,
});

const EXPECTED = Object.freeze({
  userId: USER_ID,
  sessionId: SESSION_ID,
  accessToken: ISSUED.accessToken,
  tokenType: ISSUED.tokenType,
  expiresIn: ISSUED.expiresIn,
  refreshToken: SESSION.refreshToken,
  sessionCreatedAt: SESSION.createdAt,
  sessionExpiresAt: SESSION.expiresAt,
});

const INVALID_REQUEST = 'Invalid authentication request.';
const INVALID_CREDENTIALS = 'Invalid authentication credentials.';
const UNAVAILABLE =
  'Authentication temporarily unavailable. Please try again.';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;

  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });

  return { promise, resolve, reject };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('Expected authentication rejection');
    },
    (reason: unknown) => reason,
  );
}

describe('LoginWorkflowService', () => {
  const lookup =
    vi.fn<AccountLookupService['findForAuthentication']>();

  const verify =
    vi.fn<PasswordHashService['verifyPassword']>();

  const hashPassword =
    vi.fn<PasswordHashService['hashPassword']>();

  const needsRehash =
    vi.fn<PasswordHashService['needsRehash']>();

  const dummy =
    vi.fn<DummyPasswordVerificationService['verify']>();

  const create =
    vi.fn<SessionCreationService['createForVerifiedPasswordWithReservation']>();

  const revoke =
    vi.fn<SessionRevocationService['revokeSession']>();

  const revokeAll =
    vi.fn<SessionRevocationService['revokeAllSessions']>();

  const issue =
    vi.fn<AccessTokenService['issue']>();

  let service: LoginWorkflowService;

  function expectNoSession() {
    expect(create).not.toHaveBeenCalled();
    expect(issue).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
    expect(revokeAll).not.toHaveBeenCalled();
  }

  function expectNoOperations() {
    expect(lookup).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    expect(dummy).not.toHaveBeenCalled();
    expectNoSession();
  }

  const RESERVATION_ID =
    '12345678-1234-4123-8123-123456789abc';

  const OTHER_RESERVATION_ID =
    '87654321-4321-4321-8321-cba987654321';

  const reserve = vi.fn<
    AccountLoginReservationService['reserve']
  >();

  const recordFailure = vi.fn<
    AccountLoginFailureService['recordFailure']
  >();

  const releaseReservation = vi.fn<
    AccountLoginReleaseService['releaseReservation']
  >();

  beforeEach(() => {
    vi.resetAllMocks();

    lookup.mockResolvedValue({ ...ACCOUNT });
    verify.mockResolvedValue(true);
    dummy.mockResolvedValue(undefined);
    create.mockResolvedValue(SESSION);
    revoke.mockResolvedValue({ kind: 'REVOKED' });
    issue.mockResolvedValue(ISSUED);

    let reservationCount = 0;

    reserve.mockImplementation(async userId => {
      reservationCount += 1;

      if (typeof userId !== 'string') {
        throw new Error('Invalid synthetic account identity');
      }

      const reservationId =
        reservationCount === 1
          ? RESERVATION_ID
          : reservationCount === 2
            ? OTHER_RESERVATION_ID
            : `12345678-1234-4123-8123-${reservationCount
                .toString(16).padStart(12, '0')}`;

      return {
        status: 'RESERVED',
        reservationId,
        userId: userId.toLowerCase(),
        createdAt: '2026-01-01T00:00:00.000Z',
        expiresAt: '2026-01-01T00:01:00.000Z',
      };
    });

    recordFailure.mockResolvedValue({
      status: 'RECORDED',
    });

    releaseReservation.mockResolvedValue({
      status: 'RELEASED',
    });

    service = new LoginWorkflowService(
      {
        findForAuthentication: lookup,
      } as unknown as AccountLookupService,
      {
        verifyPassword: verify,
        hashPassword,
        needsRehash,
      } as unknown as PasswordHashService,
      {
        verify: dummy,
      } as unknown as DummyPasswordVerificationService,
      {
        createForVerifiedPasswordWithReservation: create,
      } as unknown as SessionCreationService,
      {
        revokeSession: revoke,
        revokeAllSessions: revokeAll,
      } as unknown as SessionRevocationService,
      {
        issue,
      } as unknown as AccessTokenService,
      {
        reserve,
      } as unknown as AccountLoginReservationService,
      {
        recordFailure,
      } as unknown as AccountLoginFailureService,
      {
        releaseReservation,
      } as unknown as AccountLoginReleaseService,
    );
  });

  describe('Successful authentication', () => {
    it('uses policy-compatible synthetic hashes', () => {
      expect(isSupportedPasswordHash(HASH)).toBe(true);
      expect(isSupportedPasswordHash(OTHER_HASH)).toBe(true);
      expect(HASH).not.toBe(OTHER_HASH);
    });

    it('authenticates using a username', async () => {
      await expect(service.login(INPUT)).resolves.toEqual(EXPECTED);
      expect(lookup).toHaveBeenCalledExactlyOnceWith(INPUT.identifier);
    });

    it('authenticates using an email identifier', async () => {
      const input = {
        ...INPUT,
        identifier: ' Synthetic@Example.com ',
      };

      await expect(service.login(input)).resolves.toEqual(EXPECTED);
      expect(lookup).toHaveBeenCalledExactlyOnceWith(input.identifier);
    });

    it('preserves the exact password including whitespace', async () => {
      await service.login(INPUT);
      expect(verify).toHaveBeenCalledExactlyOnceWith(
        INPUT.password,
        HASH,
      );
    });

    it('preserves Unicode password content', async () => {
      const password = ' सुरक्षित🔐Password45 ';

      await service.login({ ...INPUT, password });

      expect(verify).toHaveBeenCalledExactlyOnceWith(password, HASH);
    });

    it('passes the exact verified hash into session creation', async () => {
      await service.login(INPUT);

      expect(create).toHaveBeenCalledExactlyOnceWith(USER_ID, HASH, RESERVATION_ID);
    });

    it('issues the access token for the committed session identity', async () => {
      await service.login(INPUT);

      expect(issue).toHaveBeenCalledExactlyOnceWith({
        userId: USER_ID,
        sessionId: SESSION_ID,
      });
    });

    it('returns an explicitly mapped frozen internal result', async () => {
      const result = await service.login(INPUT);

      expect(result).toEqual(EXPECTED);
      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.keys(result).sort()).toEqual(
        Object.keys(EXPECTED).sort(),
      );
    });

    it('does not expose the password or stored password hash', async () => {
      const result = await service.login(INPUT);
      const serialized = JSON.stringify(result);

      expect(serialized).not.toContain(INPUT.password);
      expect(serialized).not.toContain(HASH);
      expect(result).not.toHaveProperty('passwordHash');
      expect(result).not.toHaveProperty('password');
    });

    it('does not grant roles or assert email verification', async () => {
      const result = await service.login(INPUT);

      expect(result).not.toHaveProperty('role');
      expect(result).not.toHaveProperty('permissions');
      expect(result).not.toHaveProperty('emailVerified');
      expect(result).not.toHaveProperty('emailVerifiedAt');
    });

    it('does not perform dummy verification on success', async () => {
      await service.login(INPUT);
      expect(dummy).not.toHaveBeenCalled();
    });

    it('does not automatically rehash passwords', async () => {
      await service.login(INPUT);
      expect(hashPassword).not.toHaveBeenCalled();
      expect(needsRehash).not.toHaveBeenCalled();
    });

    it('does not revoke sessions on success', async () => {
      await service.login(INPUT);
      expect(revoke).not.toHaveBeenCalled();
      expect(revokeAll).not.toHaveBeenCalled();
    });

    it('ignores unrelated fields in dependency results', async () => {
      create.mockResolvedValueOnce({
        ...SESSION,
        passwordHash: HASH,
        privateDiagnostic: 'private-session-data',
      } as typeof SESSION);

      issue.mockResolvedValueOnce({
        ...ISSUED,
        privateDiagnostic: 'private-token-data',
      } as typeof ISSUED);

      const result = await service.login(INPUT);

      expect(result).toEqual(EXPECTED);
      expect(result).not.toHaveProperty('privateDiagnostic');
      expect(result).not.toHaveProperty('passwordHash');
    });
  });

  describe('Invalid internal input', () => {
    const cases: Array<[string, unknown]> = [
      ['null', null],
      ['undefined', undefined],
      ['primitive', 'invalid'],
      ['array', []],
      ['missing fields', {}],
      ['missing identifier', { password: INPUT.password }],
      ['missing password', { identifier: INPUT.identifier }],
      ['empty identifier', { ...INPUT, identifier: '' }],
      ['invalid email', { ...INPUT, identifier: 'invalid@' }],
      ['short username', { ...INPUT, identifier: 'ab' }],
      ['numeric identifier', { ...INPUT, identifier: 123 }],
      ['numeric password', { ...INPUT, password: 12345678 }],
      ['short password', { ...INPUT, password: 'short' }],
      ['blank password', { ...INPUT, password: '        ' }],
      ['oversized password', { ...INPUT, password: 'x'.repeat(129) }],
      ['control character', { ...INPUT, password: 'Password45\n' }],
      ['unpaired surrogate', { ...INPUT, password: 'Password45\uD800' }],
    ];

    it.each(cases)('rejects %s before dependency operations',
      async (_name, input) => {
        const error = await rejection(
          service.login(input as LoginDto),
        );

        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as BadRequestException).getStatus()).toBe(400);
        expect((error as Error).message).toBe(INVALID_REQUEST);

        expectNoOperations();
      },
    );
  });

  describe('Credential rejection and dummy verification', () => {
    const cases: Array<[string, AuthenticationAccountRecord | null]> = [
      ['unknown account', null],
      ['passwordless account', { ...ACCOUNT, passwordHash: null }],
      ['empty hash', { ...ACCOUNT, passwordHash: '' }],
      ['unsupported hash', { ...ACCOUNT, passwordHash: 'legacy-hash' }],
      ['malformed Argon2 hash', {
        ...ACCOUNT,
        passwordHash: '$argon2id$v=19$m=65536,t=3,p=1$invalid',
      }],
    ];

    it.each(cases)('rejects %s after dummy verification',
      async (_name, account) => {
        lookup.mockResolvedValueOnce(account);

        const error = await rejection(service.login(INPUT));

        expect(error).toBeInstanceOf(UnauthorizedException);
        expect((error as UnauthorizedException).getStatus()).toBe(401);
        expect((error as Error).message).toBe(INVALID_CREDENTIALS);

        expect(dummy).toHaveBeenCalledExactlyOnceWith(INPUT.password);
        expect(verify).not.toHaveBeenCalled();
        expectNoSession();
      },
    );

    it('cannot authenticate even if dummy verification returns true', async () => {
      lookup.mockResolvedValueOnce(null);
      dummy.mockResolvedValueOnce(true as unknown as void);

      await expect(service.login(INPUT)).rejects.toThrow(
        INVALID_CREDENTIALS,
      );

      expect(dummy).toHaveBeenCalledTimes(1);
      expectNoSession();
    });

    it('rejects an incorrect real password', async () => {
      verify.mockResolvedValueOnce(false);

      await expect(service.login(INPUT)).rejects.toThrow(
        INVALID_CREDENTIALS,
      );

      expect(verify).toHaveBeenCalledExactlyOnceWith(INPUT.password, HASH);
      expect(dummy).not.toHaveBeenCalled();
      expectNoSession();
    });

    it('requires literal true from real verification', async () => {
      verify.mockResolvedValueOnce(1 as unknown as boolean);

      await expect(service.login(INPUT)).rejects.toThrow(
        INVALID_CREDENTIALS,
      );

      expectNoSession();
    });

    it('uses the same error response for unknown and incorrect credentials', async () => {
      lookup.mockResolvedValueOnce(null);

      const unknown = await rejection(service.login(INPUT));

      verify.mockResolvedValueOnce(false);

      const incorrect = await rejection(service.login(INPUT));

      expect(unknown).toBeInstanceOf(UnauthorizedException);
      expect(incorrect).toBeInstanceOf(UnauthorizedException);

      expect((unknown as UnauthorizedException).getResponse()).toEqual(
        (incorrect as UnauthorizedException).getResponse(),
      );

      expectNoSession();
    });

    it('rejects a corrupted account identity as unavailable', async () => {
      lookup.mockResolvedValueOnce({ ...ACCOUNT, id: 'invalid-id' });

      await expect(service.login(INPUT)).rejects.toThrow(UNAVAILABLE);

      expect(verify).not.toHaveBeenCalled();
      expect(dummy).not.toHaveBeenCalled();
      expectNoSession();
    });
  });

  describe('Infrastructure failure handling', () => {
    it('sanitizes account lookup failures', async () => {
      lookup.mockRejectedValueOnce(new Error('private database details'));

      const error = await rejection(service.login(INPUT));

      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect((error as Error).message).toBe(UNAVAILABLE);
      expect(verify).not.toHaveBeenCalled();
      expect(dummy).not.toHaveBeenCalled();
      expectNoSession();
    });

    it('sanitizes dummy verification failures', async () => {
      lookup.mockResolvedValueOnce(null);
      dummy.mockRejectedValueOnce(new Error('private dummy failure'));

      await expect(service.login(INPUT)).rejects.toThrow(UNAVAILABLE);

      expect(verify).not.toHaveBeenCalled();
      expectNoSession();
    });

    it('sanitizes real password verification failures', async () => {
      verify.mockRejectedValueOnce(new Error('private Argon2 failure'));

      await expect(service.login(INPUT)).rejects.toThrow(UNAVAILABLE);

      expect(dummy).not.toHaveBeenCalled();
      expectNoSession();
    });

    it('sanitizes an existing service-unavailable exception', async () => {
      const internal = new ServiceUnavailableException(
        'private queue diagnostic',
      );

      verify.mockRejectedValueOnce(internal);

      const error = await rejection(service.login(INPUT));

      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect(error).not.toBe(internal);
      expect((error as Error).message).toBe(UNAVAILABLE);
      expectNoSession();
    });

    it('sanitizes non-Error rejection values', async () => {
      lookup.mockRejectedValueOnce('private rejection');

      await expect(service.login(INPUT)).rejects.toThrow(UNAVAILABLE);
      expectNoSession();
    });

    it('sanitizes synchronous dependency failures', async () => {
      verify.mockImplementationOnce(() => {
        throw new Error('private synchronous failure');
      });

      await expect(service.login(INPUT)).rejects.toThrow(UNAVAILABLE);
      expectNoSession();
    });

    it('preserves generic 401 for stale verified credentials', async () => {
      create.mockRejectedValueOnce(
        new UnauthorizedException('private stale credential details'),
      );

      const error = await rejection(service.login(INPUT));

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as Error).message).toBe(INVALID_CREDENTIALS);

      expect(create).toHaveBeenCalledExactlyOnceWith(USER_ID, HASH, RESERVATION_ID);
      expect(issue).not.toHaveBeenCalled();
      expect(revoke).not.toHaveBeenCalled();
    });

    it('sanitizes session creation infrastructure failures', async () => {
      create.mockRejectedValueOnce(new Error('private transaction error'));

      const error = await rejection(service.login(INPUT));

      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect((error as Error).message).toBe(UNAVAILABLE);

      expect(create).toHaveBeenCalledTimes(1);
      expect(issue).not.toHaveBeenCalled();
      expect(revoke).not.toHaveBeenCalled();
      expect(revokeAll).not.toHaveBeenCalled();
    });

    it('does not retry failed password verification', async () => {
      verify.mockRejectedValueOnce(new Error('temporary failure'));

      await expect(service.login(INPUT)).rejects.toThrow(UNAVAILABLE);

      expect(verify).toHaveBeenCalledTimes(1);
      expect(hashPassword).not.toHaveBeenCalled();
      expect(needsRehash).not.toHaveBeenCalled();
      expectNoSession();
    });

    it('allows a later successful request after failure', async () => {
      lookup.mockRejectedValueOnce(new Error('temporary failure'));

      await expect(service.login(INPUT)).rejects.toThrow(UNAVAILABLE);
      await expect(service.login(INPUT)).resolves.toEqual(EXPECTED);

      expect(lookup).toHaveBeenCalledTimes(2);
      expect(create).toHaveBeenCalledTimes(1);
    });
  });

  describe('Post-commit compensation', () => {
    it('revokes only the newly created session if token issuance fails', async () => {
      issue.mockRejectedValueOnce(new Error('private signing failure'));

      await expect(service.login(INPUT)).rejects.toThrow(UNAVAILABLE);

      expect(create).toHaveBeenCalledTimes(1);
      expect(issue).toHaveBeenCalledTimes(1);
      expect(revoke).toHaveBeenCalledExactlyOnceWith(USER_ID, SESSION_ID);
      expect(revokeAll).not.toHaveBeenCalled();
    });

    it('handles an already revoked session during compensation', async () => {
      issue.mockRejectedValueOnce(new Error('signing failure'));
      revoke.mockResolvedValueOnce({ kind: 'ALREADY_REVOKED' });

      await expect(service.login(INPUT)).rejects.toThrow(UNAVAILABLE);

      expect(revoke).toHaveBeenCalledExactlyOnceWith(USER_ID, SESSION_ID);
      expect(revokeAll).not.toHaveBeenCalled();
    });

    it('sanitizes a compensation failure', async () => {
      issue.mockRejectedValueOnce(new Error('private signing error'));
      revoke.mockRejectedValueOnce(new Error('private revocation error'));

      const error = await rejection(service.login(INPUT));

      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect((error as ServiceUnavailableException).getStatus()).toBe(503);
      expect((error as Error).message).toBe(UNAVAILABLE);

      expect(revoke).toHaveBeenCalledTimes(1);
      expect(revokeAll).not.toHaveBeenCalled();
    });

    it('never exposes credentials in post-commit failure responses', async () => {
      issue.mockRejectedValueOnce(
        new Error(`${HASH} ${SESSION.refreshToken} ${ISSUED.accessToken}`),
      );

      revoke.mockRejectedValueOnce(new Error(INPUT.password));

      const error = await rejection(service.login(INPUT));

      const response = JSON.stringify(
        (error as ServiceUnavailableException).getResponse(),
      );

      for (const secret of [
        HASH,
        INPUT.password,
        SESSION.refreshToken,
        ISSUED.accessToken,
        SESSION_ID,
      ]) {
        expect(response).not.toContain(secret);
      }
    });

    it('sanitizes unauthorized errors from token issuance as 503', async () => {
      issue.mockRejectedValueOnce(
        new UnauthorizedException('private signing rejection'),
      );

      const error = await rejection(service.login(INPUT));

      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect((error as Error).message).toBe(UNAVAILABLE);
      expect(revoke).toHaveBeenCalledExactlyOnceWith(USER_ID, SESSION_ID);
    });

    it('compensates synchronous token issuance failures', async () => {
      issue.mockImplementationOnce(() => {
        throw new Error('synchronous signing failure');
      });

      await expect(service.login(INPUT)).rejects.toThrow(UNAVAILABLE);

      expect(revoke).toHaveBeenCalledExactlyOnceWith(USER_ID, SESSION_ID);
    });
  });

  describe('Asynchronous ordering and isolation', () => {
    it('waits for account lookup before verifying credentials', async () => {
      const gate = deferred<AuthenticationAccountRecord | null>();

      lookup.mockReturnValueOnce(gate.promise);

      const pending = service.login(INPUT);

      expect(verify).not.toHaveBeenCalled();
      expect(dummy).not.toHaveBeenCalled();
      expectNoSession();

      gate.resolve({ ...ACCOUNT });

      await expect(pending).resolves.toEqual(EXPECTED);
    });

    it('waits for real password verification before creating a session', async () => {
      const gate = deferred<boolean>();

      verify.mockReturnValueOnce(gate.promise);

      const pending = service.login(INPUT);

      await vi.waitFor(() => {
        expect(verify).toHaveBeenCalledTimes(1);
      }, { timeout: 1000, interval: 5 });
      expectNoSession();

      gate.resolve(true);

      await expect(pending).resolves.toEqual(EXPECTED);
    });

    it('waits for dummy verification before rejecting credentials', async () => {
      const gate = deferred<void>();

      lookup.mockResolvedValueOnce(null);
      dummy.mockReturnValueOnce(gate.promise);

      let settled = false;

      const pending = service.login(INPUT).then(
        () => {
          settled = true;
          return null;
        },
        (error: unknown) => {
          settled = true;
          return error;
        },
      );

      await Promise.resolve();

      expect(dummy).toHaveBeenCalledTimes(1);
      expect(settled).toBe(false);
      expectNoSession();

      gate.resolve(undefined);

      expect(await pending).toBeInstanceOf(UnauthorizedException);
      expect(settled).toBe(true);
    });

    it('waits for session creation before issuing an access token', async () => {
      const gate = deferred<typeof SESSION>();

      create.mockReturnValueOnce(gate.promise);

      const pending = service.login(INPUT);

      await vi.waitFor(() => {
        expect(create).toHaveBeenCalledTimes(1);
      }, { timeout: 1000, interval: 5 });
      expect(issue).not.toHaveBeenCalled();

      gate.resolve(SESSION);

      await expect(pending).resolves.toEqual(EXPECTED);
    });

    it('waits for token issuance before returning credentials', async () => {
      const gate = deferred<typeof ISSUED>();

      issue.mockReturnValueOnce(gate.promise);

      let settled = false;

      const pending = service.login(INPUT).then(result => {
        settled = true;
        return result;
      });

      await vi.waitFor(() => {
        expect(issue).toHaveBeenCalledTimes(1);
      }, { timeout: 1000, interval: 5 });
      expect(settled).toBe(false);

      gate.resolve(ISSUED);

      await expect(pending).resolves.toEqual(EXPECTED);
      expect(settled).toBe(true);
    });

    it('waits for compensating revocation before reporting failure', async () => {
      const gate = deferred<{ kind: 'REVOKED' }>();

      issue.mockRejectedValueOnce(new Error('signing failure'));
      revoke.mockReturnValueOnce(gate.promise);

      let settled = false;

      const pending = service.login(INPUT).then(
        () => {
          settled = true;
          return null;
        },
        (error: unknown) => {
          settled = true;
          return error;
        },
      );

      for (let i = 0; i < 5; i++) {
        await Promise.resolve();
      }

      expect(revoke).toHaveBeenCalledTimes(1);
      expect(settled).toBe(false);

      gate.resolve({ kind: 'REVOKED' });

      expect(await pending).toBeInstanceOf(ServiceUnavailableException);
      expect(settled).toBe(true);
    });

    it('snapshots input before asynchronous account lookup', async () => {
      const gate = deferred<AuthenticationAccountRecord | null>();
      const input: LoginDto = { ...INPUT };

      lookup.mockReturnValueOnce(gate.promise);

      const pending = service.login(input);

      input.identifier = 'ChangedUser';
      input.password = 'ChangedPassword45';

      gate.resolve({ ...ACCOUNT });

      await expect(pending).resolves.toEqual(EXPECTED);

      expect(lookup).toHaveBeenCalledExactlyOnceWith(INPUT.identifier);
      expect(verify).toHaveBeenCalledExactlyOnceWith(INPUT.password, HASH);
    });

    it('snapshots the verified account identity and hash before awaiting verification', async () => {
      const account = { ...ACCOUNT };
      const gate = deferred<boolean>();

      lookup.mockResolvedValueOnce(account);
      verify.mockReturnValueOnce(gate.promise);

      const pending = service.login(INPUT);

      await vi.waitFor(() => {
        expect(verify).toHaveBeenCalledExactlyOnceWith(INPUT.password, HASH);
      }, { timeout: 1000, interval: 5 });

      account.id = OTHER_USER_ID;
      account.passwordHash = OTHER_HASH;

      gate.resolve(true);

      await expect(pending).resolves.toEqual(EXPECTED);

      expect(create).toHaveBeenCalledExactlyOnceWith(USER_ID, HASH, RESERVATION_ID);
    });

    it('keeps concurrent successful and rejected requests independent', async () => {
      verify
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);

      const results = await Promise.allSettled([
        service.login(INPUT),
        service.login({
          ...INPUT,
          password: 'IncorrectPassword45',
        }),
      ]);

      expect(results[0]).toEqual({
        status: 'fulfilled',
        value: EXPECTED,
      });

      expect(results[1].status).toBe('rejected');
      expect(create).toHaveBeenCalledTimes(1);
      expect(issue).toHaveBeenCalledTimes(1);
      expect(revoke).not.toHaveBeenCalled();
    });

    it('keeps concurrent session identities and compensation independent', async () => {
      const otherSession = {
        ...SESSION,
        userId: OTHER_USER_ID,
        sessionId: OTHER_SESSION_ID,
        refreshToken: 'other-synthetic-refresh-token',
      };

      lookup
        .mockResolvedValueOnce({ ...ACCOUNT })
        .mockResolvedValueOnce({
          ...ACCOUNT,
          id: OTHER_USER_ID,
          passwordHash: OTHER_HASH,
        });

      create
        .mockResolvedValueOnce(SESSION)
        .mockResolvedValueOnce(otherSession);

      issue
        .mockRejectedValueOnce(new Error('first signing failure'))
        .mockResolvedValueOnce({
          ...ISSUED,
          accessToken: 'other-synthetic-access-token',
        });

      const results = await Promise.allSettled([
        service.login(INPUT),
        service.login({
          identifier: 'OtherUser',
          password: 'OtherPassword45',
        }),
      ]);

      expect(results[0].status).toBe('rejected');

      expect(results[1]).toEqual({
        status: 'fulfilled',
        value: {
          ...EXPECTED,
          userId: OTHER_USER_ID,
          sessionId: OTHER_SESSION_ID,
          refreshToken: otherSession.refreshToken,
          accessToken: 'other-synthetic-access-token',
        },
      });

      expect(create).toHaveBeenCalledWith(USER_ID, HASH, RESERVATION_ID);
      expect(create).toHaveBeenCalledWith(OTHER_USER_ID, OTHER_HASH, OTHER_RESERVATION_ID);

      expect(revoke).toHaveBeenCalledExactlyOnceWith(USER_ID, SESSION_ID);
      expect(revokeAll).not.toHaveBeenCalled();
    });
  });

  describe('Reservation response boundary security', () => {
    const validReservation = Object.freeze({
      status: 'RESERVED' as const,
      reservationId: RESERVATION_ID,
      userId: USER_ID,
      createdAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-01-01T00:01:00.000Z',
    });

    type ReservationResult = Awaited<
      ReturnType<AccountLoginReservationService['reserve']>
    >;

    function mockReservation(value: unknown) {
      reserve.mockResolvedValueOnce(
        value as ReservationResult,
      );
    }

    function expectNoReservationSideEffects() {
      expect(verify).not.toHaveBeenCalled();
      expect(dummy).not.toHaveBeenCalled();
      expect(recordFailure).not.toHaveBeenCalled();
      expect(releaseReservation).not.toHaveBeenCalled();
      expectNoSession();
    }

    async function expectUnavailableResponse() {
      const error = await rejection(service.login(INPUT));

      expect(error).toBeInstanceOf(
        ServiceUnavailableException,
      );

      expect(
        (error as ServiceUnavailableException).getStatus(),
      ).toBe(503);

      expect((error as Error).message).toBe(UNAVAILABLE);

      expect(reserve).toHaveBeenCalledExactlyOnceWith(
        USER_ID,
      );

      expectNoReservationSideEffects();
    }

    const malformedCases: Array<[string, unknown]> = [
      ['null', null],
      ['undefined', undefined],
      ['string', 'RESERVED'],
      ['number', 123],
      ['boolean', true],
      ['bigint', 1n],
      ['symbol', Symbol('RESERVED')],
      ['function', () => validReservation],
      ['empty array', []],
      ['decorated array', Object.assign([], validReservation)],
      ['empty object', {}],
      ['missing status', {
        reservationId: RESERVATION_ID,
      }],
      ['unknown status', {
        ...validReservation,
        status: 'UNKNOWN',
      }],
      ['incorrect status type', {
        ...validReservation,
        status: 1,
      }],
      ['inherited response', Object.create(validReservation)],
      ['unexpected prototype', Object.assign(
        Object.create({ custom: true }),
        validReservation,
      )],
      ['missing reservation ID', {
        ...validReservation,
        reservationId: undefined,
      }],
      ['invalid reservation ID', {
        ...validReservation,
        reservationId: 'invalid-id',
      }],
      ['uppercase reservation ID', {
        ...validReservation,
        reservationId: RESERVATION_ID.toUpperCase(),
      }],
      ['missing account ID', {
        ...validReservation,
        userId: undefined,
      }],
      ['different account ID', {
        ...validReservation,
        userId: OTHER_USER_ID,
      }],
      ['invalid account ID', {
        ...validReservation,
        userId: 'invalid-id',
      }],
      ['missing creation timestamp', {
        ...validReservation,
        createdAt: undefined,
      }],
      ['missing expiry timestamp', {
        ...validReservation,
        expiresAt: undefined,
      }],
      ['invalid creation timestamp', {
        ...validReservation,
        createdAt: 'invalid-date',
      }],
      ['invalid expiry timestamp', {
        ...validReservation,
        expiresAt: 'invalid-date',
      }],
      ['Date object instead of timestamp string', {
        ...validReservation,
        createdAt: new Date(validReservation.createdAt),
      }],
      ['numeric timestamp', {
        ...validReservation,
        expiresAt: 1767225660000,
      }],
      ['noncanonical creation timestamp', {
        ...validReservation,
        createdAt: '2026-01-01T00:00:00Z',
      }],
      ['noncanonical expiry timestamp', {
        ...validReservation,
        expiresAt: '2026-01-01T00:01:00Z',
      }],
      ['invalid calendar date', {
        ...validReservation,
        createdAt: '2026-02-30T00:00:00.000Z',
      }],
      ['zero reservation duration', {
        ...validReservation,
        expiresAt: validReservation.createdAt,
      }],
      ['negative reservation duration', {
        ...validReservation,
        expiresAt: '2025-12-31T23:59:00.000Z',
      }],
      ['short reservation duration', {
        ...validReservation,
        expiresAt: '2026-01-01T00:00:59.999Z',
      }],
      ['long reservation duration', {
        ...validReservation,
        expiresAt: '2026-01-01T00:01:00.001Z',
      }],
    ];

    it.each(malformedCases)(
      'rejects malformed reservation response: %s',
      async (_name, value) => {
        mockReservation(value);
        await expectUnavailableResponse();
      },
    );

    const accessorFields = [
      'status',
      'reservationId',
      'userId',
      'createdAt',
      'expiresAt',
    ] as const;

    it.each(accessorFields)(
      'rejects accessor property without invoking it: %s',
      async field => {
        const getter = vi.fn(() => {
          throw new Error('Private accessor diagnostic');
        });

        const value = { ...validReservation };

        Object.defineProperty(value, field, {
          configurable: true,
          enumerable: true,
          get: getter,
        });

        mockReservation(value);

        await expectUnavailableResponse();

        expect(getter).not.toHaveBeenCalled();
      },
    );

    it('sanitizes prototype inspection failures', async () => {
      mockReservation(new Proxy(validReservation, {
        getPrototypeOf() {
          throw new Error('Private prototype diagnostic');
        },
      }));

      await expectUnavailableResponse();
    });

    it('sanitizes property descriptor inspection failures', async () => {
      mockReservation(new Proxy(validReservation, {
        getOwnPropertyDescriptor() {
          throw new Error('Private descriptor diagnostic');
        },
      }));

      await expectUnavailableResponse();
    });

    it('sanitizes reservation dependency rejection', async () => {
      reserve.mockRejectedValueOnce(
        new Error('Private reservation diagnostic'),
      );

      await expectUnavailableResponse();
    });

    it('sanitizes synchronous reservation dependency failure', async () => {
      reserve.mockImplementationOnce(() => {
        throw new Error('Private synchronous diagnostic');
      });

      await expectUnavailableResponse();
    });

    it('rejects a blocked account without password verification', async () => {
      mockReservation({ status: 'BLOCKED' });

      const error = await rejection(service.login(INPUT));

      expect(error).toBeInstanceOf(UnauthorizedException);

      expect(
        (error as UnauthorizedException).getStatus(),
      ).toBe(401);

      expect((error as Error).message).toBe(
        INVALID_CREDENTIALS,
      );

      expectNoReservationSideEffects();
    });

    it('uses dummy verification when the reserved account no longer exists', async () => {
      mockReservation({ status: 'ACCOUNT_NOT_FOUND' });

      const error = await rejection(service.login(INPUT));

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as Error).message).toBe(
        INVALID_CREDENTIALS,
      );

      expect(dummy).toHaveBeenCalledExactlyOnceWith(
        INPUT.password,
      );

      expect(verify).not.toHaveBeenCalled();
      expect(recordFailure).not.toHaveBeenCalled();
      expect(releaseReservation).not.toHaveBeenCalled();
      expectNoSession();
    });

    it('sanitizes dummy verification failure after account disappearance', async () => {
      mockReservation({ status: 'ACCOUNT_NOT_FOUND' });

      dummy.mockRejectedValueOnce(
        new Error('Private dummy diagnostic'),
      );

      const error = await rejection(service.login(INPUT));

      expect(error).toBeInstanceOf(
        ServiceUnavailableException,
      );

      expect((error as Error).message).toBe(UNAVAILABLE);
      expect(dummy).toHaveBeenCalledTimes(1);
      expect(verify).not.toHaveBeenCalled();
      expect(recordFailure).not.toHaveBeenCalled();
      expect(releaseReservation).not.toHaveBeenCalled();
      expectNoSession();
    });

    it('accepts a valid canonical reservation response', async () => {
      mockReservation(validReservation);

      await expect(service.login(INPUT)).resolves.toEqual(
        EXPECTED,
      );

      expect(create).toHaveBeenCalledExactlyOnceWith(
        USER_ID,
        HASH,
        RESERVATION_ID,
      );

      expect(recordFailure).not.toHaveBeenCalled();
      expect(releaseReservation).not.toHaveBeenCalled();
    });

    it('accepts a valid null-prototype reservation response', async () => {
      mockReservation(Object.assign(
        Object.create(null),
        validReservation,
      ));

      await expect(service.login(INPUT)).resolves.toEqual(
        EXPECTED,
      );
    });

    it('ignores unrelated reservation properties', async () => {
      const getter = vi.fn(() => {
        throw new Error('Unrelated private diagnostic');
      });

      const value = { ...validReservation };

      Object.defineProperty(value, 'privateDiagnostic', {
        get: getter,
      });

      mockReservation(value);

      await expect(service.login(INPUT)).resolves.toEqual(
        EXPECTED,
      );

      expect(getter).not.toHaveBeenCalled();
    });

    it('snapshots reservation identity before asynchronous verification', async () => {
      const value: {
        status: 'RESERVED';
        reservationId: string;
        userId: string;
        createdAt: string;
        expiresAt: string;
      } = { ...validReservation };
      const gate = deferred<boolean>();

      mockReservation(value);
      verify.mockReturnValueOnce(gate.promise);

      const pending = service.login(INPUT);

      await vi.waitFor(() => {
        expect(verify).toHaveBeenCalledTimes(1);
      }, { timeout: 1000, interval: 5 });

      value.reservationId = OTHER_RESERVATION_ID;
      value.userId = OTHER_USER_ID;

      gate.resolve(true);

      await expect(pending).resolves.toEqual(EXPECTED);

      expect(create).toHaveBeenCalledExactlyOnceWith(
        USER_ID,
        HASH,
        RESERVATION_ID,
      );
    });
  });

});
