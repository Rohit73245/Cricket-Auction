import {
  BadRequestException,
  ConflictException,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { describe, expect, it, vi } from 'vitest';

import type {
  EmailVerificationDeliveryService,
} from '../email/email-verification-delivery.service.js';

import type { AuthConfig } from '../../config/auth.config.js';

import type {
  GoogleEnrollmentCompletionService,
} from '../google/google-enrollment-completion.service.js';

import type {
  SessionCreationService,
} from '../session/session-creation.service.js';

import type {
  SessionRevocationService,
} from '../session/session-revocation.service.js';

import type {
  AccessTokenService,
} from '../jwt/access-token.service.js';

import {
  GoogleEnrollmentWorkflowService,
} from './google-enrollment-workflow.service.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_USER = '33333333-3333-4333-8333-333333333333';

const TOKEN = Buffer.alloc(32, 1).toString('base64url');
const BINDING = Buffer.alloc(32, 2).toString('base64url');
const REFRESH = Buffer.alloc(32, 3).toString('base64url');

const SUBJECT = 'verified-google-subject';
const FULL_NAME = 'Google Test User';
const USERNAME = 'google_test';

const UNAVAILABLE =
  'Google authentication is temporarily unavailable.';

const ACCOUNT = Object.freeze({
  id: USER_ID,
  fullName: FULL_NAME,
  username: USERNAME,
  email: 'google@example.com',
  emailVerified: true,
  createdAt: '2026-12-11T00:00:00.000Z',
  updatedAt: '2026-12-11T00:00:00.000Z',
});

const SESSION = Object.freeze({
  userId: USER_ID,
  sessionId: SESSION_ID,
  refreshToken: REFRESH,
  createdAt: '2026-12-11T00:00:00.000Z',
  expiresAt: '2027-01-10T00:00:00.000Z',
});

const ACCESS = Object.freeze({
  accessToken: 'synthetic.access.token',
  tokenType: 'Bearer' as const,
  expiresIn: 900,
});

function fixture(enabled = true) {
  const complete = vi.fn().mockResolvedValue(
    Object.freeze({
      account: ACCOUNT,
      verifiedGoogleSubject: SUBJECT,
    }),
  );

  const createSession = vi.fn().mockResolvedValue(SESSION);
  const revoke = vi.fn().mockResolvedValue({ kind: 'REVOKED' });
  const issue = vi.fn().mockResolvedValue(ACCESS);
  const deliver = vi.fn().mockResolvedValue({ kind: 'SENT' });

  const config = {
    google: enabled ? { clientId: 'test-client-id' } : null,
  } as unknown as AuthConfig;

  const service = new GoogleEnrollmentWorkflowService(
    config,
    {
      completeForAuthentication: complete,
    } as unknown as GoogleEnrollmentCompletionService,
    {
      createForVerifiedGoogle: createSession,
    } as unknown as SessionCreationService,
    {
      revokeSession: revoke,
    } as unknown as SessionRevocationService,
    {
      issue,
    } as unknown as AccessTokenService,
    { deliver } as unknown as EmailVerificationDeliveryService,
  );

  return {
    service,
    complete,
    createSession,
    revoke,
    issue,
    deliver,
    run: () => service.complete(
      TOKEN, BINDING, FULL_NAME, USERNAME,
    ),
  };
}

describe('GoogleEnrollmentWorkflowService', () => {
  it('completes enrollment before creating a session and issuing access', async () => {
    const f = fixture();
    const result = await f.run();

    expect(f.complete).toHaveBeenCalledExactlyOnceWith(
      TOKEN, BINDING, FULL_NAME, USERNAME,
    );

    expect(f.createSession).toHaveBeenCalledExactlyOnceWith(
      USER_ID, SUBJECT,
    );

    expect(f.issue).toHaveBeenCalledExactlyOnceWith({
      userId: USER_ID,
      sessionId: SESSION_ID,
    });

    expect(f.complete.mock.invocationCallOrder[0])
      .toBeLessThan(f.createSession.mock.invocationCallOrder[0]);

    expect(f.createSession.mock.invocationCallOrder[0])
      .toBeLessThan(f.issue.mock.invocationCallOrder[0]);

    expect(result).toEqual({
      account: ACCOUNT,
      session: {
        userId: USER_ID,
        sessionId: SESSION_ID,
        accessToken: ACCESS.accessToken,
        tokenType: 'Bearer',
        expiresIn: 900,
        refreshToken: REFRESH,
        sessionCreatedAt: SESSION.createdAt,
        sessionExpiresAt: SESSION.expiresAt,
      },
    });

    expect(f.deliver).not.toHaveBeenCalled();
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.session)).toBe(true);
    expect(f.revoke).not.toHaveBeenCalled();
  });

  it('preserves unverified local email status', async () => {
    const f = fixture();

    f.complete.mockResolvedValueOnce({
      account: Object.freeze({
        ...ACCOUNT,
        emailVerified: false,
      }),
      verifiedGoogleSubject: SUBJECT,
    });

    const result = await f.run();

    expect(result.account.emailVerified).toBe(false);

    expect(f.deliver).toHaveBeenCalledExactlyOnceWith(USER_ID);

    expect(f.complete.mock.invocationCallOrder[0])
      .toBeLessThan(f.deliver.mock.invocationCallOrder[0]);

    expect(f.deliver.mock.invocationCallOrder[0])
      .toBeLessThan(f.createSession.mock.invocationCallOrder[0]);
    expect(f.createSession).toHaveBeenCalledTimes(1);
  });

  it('uses only the committed server-side subject', async () => {
    const f = fixture();

    f.complete.mockResolvedValueOnce({
      account: ACCOUNT,
      verifiedGoogleSubject: 'different-trusted-subject',
    });

    const result = await f.run();

    expect(f.createSession).toHaveBeenCalledExactlyOnceWith(
      USER_ID, 'different-trusted-subject',
    );

    expect(JSON.stringify(result))
      .not.toContain('different-trusted-subject');
  });

  it('does not expose enrollment credentials in its result', async () => {
    const f = fixture();
    const serialized = JSON.stringify(await f.run());

    for (const secret of [TOKEN, BINDING, SUBJECT]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('rejects disabled Google authentication before any work', async () => {
    const f = fixture(false);

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.complete).not.toHaveBeenCalled();
    expect(f.deliver).not.toHaveBeenCalled();
    expect(f.createSession).not.toHaveBeenCalled();
    expect(f.issue).not.toHaveBeenCalled();
    expect(f.revoke).not.toHaveBeenCalled();
  });

  it.each([
    { token: null, binding: BINDING },
    { token: undefined, binding: BINDING },
    { token: '', binding: BINDING },
    { token: 123, binding: BINDING },
    { token: 'invalid', binding: BINDING },
    { token: TOKEN, binding: null },
    { token: TOKEN, binding: '' },
    { token: TOKEN, binding: 'invalid' },
    { token: TOKEN, binding: TOKEN },
  ])('rejects malformed enrollment credentials %#', async (input) => {
    const f = fixture();

    await expect(f.service.complete(
      input.token,
      input.binding,
      FULL_NAME,
      USERNAME,
    )).rejects.toMatchObject({
      status: 401,
      message: 'Invalid or expired Google enrollment.',
    });

    expect(f.complete).not.toHaveBeenCalled();
    expect(f.deliver).not.toHaveBeenCalled();
    expect(f.createSession).not.toHaveBeenCalled();
    expect(f.issue).not.toHaveBeenCalled();
  });

  it.each([
    {
      error: new BadRequestException('private validation detail'),
      status: 400,
      message: 'Invalid authentication request.',
    },
    {
      error: new UnauthorizedException('private proof detail'),
      status: 401,
      message: 'Invalid or expired Google enrollment.',
    },
    {
      error: new ConflictException('private uniqueness detail'),
      status: 409,
      message: 'Unable to create account with the supplied details.',
    },
    {
      error: new ServiceUnavailableException('private service detail'),
      status: 503,
      message: UNAVAILABLE,
    },
    {
      error: new Error('private database detail'),
      status: 503,
      message: UNAVAILABLE,
    },
  ])('sanitizes completion failure %#', async (input) => {
    const f = fixture();
    f.complete.mockRejectedValueOnce(input.error);

    await expect(f.run()).rejects.toMatchObject({
      status: input.status,
      message: input.message,
    });

    expect(f.deliver).not.toHaveBeenCalled();
    expect(f.createSession).not.toHaveBeenCalled();
    expect(f.issue).not.toHaveBeenCalled();
    expect(f.revoke).not.toHaveBeenCalled();
  });

  it.each([
    { value: null },
    { value: {} },
    { value: { account: null, verifiedGoogleSubject: SUBJECT } },
    {
      value: {
        account: { ...ACCOUNT, id: 'invalid-id' },
        verifiedGoogleSubject: SUBJECT,
      },
    },
    {
      value: {
        account: { ...ACCOUNT, emailVerified: null },
        verifiedGoogleSubject: SUBJECT,
      },
    },
    {
      value: {
        account: ACCOUNT,
        verifiedGoogleSubject: 'invalid subject',
      },
    },
    {
      value: {
        account: ACCOUNT,
        verifiedGoogleSubject: undefined,
      },
    },
  ])('rejects malformed committed completion %#', async ({ value }) => {
    const f = fixture();
    f.complete.mockResolvedValueOnce(value);

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.deliver).not.toHaveBeenCalled();
    expect(f.createSession).not.toHaveBeenCalled();
    expect(f.issue).not.toHaveBeenCalled();
    expect(f.revoke).not.toHaveBeenCalled();
  });

  it('waits for committed enrollment before creating credentials', async () => {
    const f = fixture();

    let release!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    f.complete.mockImplementationOnce(async () => {
      await gate;
      return {
        account: ACCOUNT,
        verifiedGoogleSubject: SUBJECT,
      };
    });

    const pending = f.run();

    try {
      expect(f.complete).toHaveBeenCalledTimes(1);
      expect(f.deliver).not.toHaveBeenCalled();
    expect(f.createSession).not.toHaveBeenCalled();
      expect(f.issue).not.toHaveBeenCalled();
    } finally {
      release();
      await pending;
    }

    expect(f.createSession).toHaveBeenCalledTimes(1);
    expect(f.issue).toHaveBeenCalledTimes(1);
  });

  it.each([
    { error: new Error('private session failure') },
    { error: new UnauthorizedException('identity removed') },
  ])('does not retry committed enrollment after session failure %#',
    async ({ error }) => {
      const f = fixture();
      f.createSession.mockRejectedValueOnce(error);

      await expect(f.run()).rejects.toMatchObject({
        status: 503,
        message: UNAVAILABLE,
      });

      expect(f.complete).toHaveBeenCalledTimes(1);
      expect(f.createSession).toHaveBeenCalledTimes(1);
      expect(f.issue).not.toHaveBeenCalled();
      expect(f.revoke).not.toHaveBeenCalled();
    },
  );

  it.each([
    { value: null },
    { value: { ...SESSION, userId: OTHER_USER } },
    { value: { ...SESSION, sessionId: 'invalid-id' } },
  ])('rejects inconsistent session without revoking unrelated sessions %#',
    async ({ value }) => {
      const f = fixture();
      f.createSession.mockResolvedValueOnce(value);

      await expect(f.run()).rejects.toMatchObject({
        status: 503,
        message: UNAVAILABLE,
      });

      expect(f.issue).not.toHaveBeenCalled();
      expect(f.revoke).not.toHaveBeenCalled();
    },
  );

  it('revokes only the newly created session after access issuance fails', async () => {
    const f = fixture();
    f.issue.mockRejectedValueOnce(new Error('private signing failure'));

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.revoke).toHaveBeenCalledExactlyOnceWith(
      USER_ID, SESSION_ID,
    );

    expect(f.complete).toHaveBeenCalledTimes(1);
    expect(f.createSession).toHaveBeenCalledTimes(1);
  });

  it('sanitizes failed session compensation', async () => {
    const f = fixture();

    f.issue.mockRejectedValueOnce(new Error('private signing failure'));
    f.revoke.mockRejectedValueOnce(new Error('private revocation failure'));

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.revoke).toHaveBeenCalledExactlyOnceWith(
      USER_ID, SESSION_ID,
    );
  });

  it('permits only one simulated concurrent enrollment winner', async () => {
    const f = fixture();
    let consumed = false;

    f.complete.mockImplementation(async () => {
      if (consumed) {
        throw new UnauthorizedException('Consumed proof');
      }

      consumed = true;

      return {
        account: ACCOUNT,
        verifiedGoogleSubject: SUBJECT,
      };
    });

    const results = await Promise.allSettled([
      f.run(),
      f.run(),
    ]);

    expect(results.filter(r => r.status === 'fulfilled'))
      .toHaveLength(1);

    expect(results.filter(r => r.status === 'rejected'))
      .toHaveLength(1);

    expect(f.createSession).toHaveBeenCalledTimes(1);
    expect(f.issue).toHaveBeenCalledTimes(1);
  });

  describe('local email verification delivery', () => {
    function localFixture() {
      const f = fixture();

      f.complete.mockResolvedValue({
        account: Object.freeze({
          ...ACCOUNT,
          emailVerified: false,
        }),
        verifiedGoogleSubject: SUBJECT,
      });

      return f;
    }

    it('skips delivery for a Google-authoritative account', async () => {
      const f = fixture();

      const result = await f.run();

      expect(result.account.emailVerified).toBe(true);
      expect(f.deliver).not.toHaveBeenCalled();
      expect(f.createSession).toHaveBeenCalledTimes(1);
    });

    it('delivers only to the trusted committed account identity', async () => {
      const f = localFixture();

      const result = await f.run();

      expect(f.deliver).toHaveBeenCalledExactlyOnceWith(USER_ID);
      expect(result.account.emailVerified).toBe(false);
      expect(f.revoke).not.toHaveBeenCalled();
    });

    it.each([
      'NOT_ELIGIBLE',
      'COOLDOWN',
      'DELIVERY_FAILED',
    ])('preserves enrollment after delivery outcome %s', async (kind) => {
      const f = localFixture();

      const warning = vi.spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      try {
        f.deliver.mockResolvedValueOnce({ kind });

        const result = await f.run();

        expect(result.account.emailVerified).toBe(false);
        expect(result.session.userId).toBe(USER_ID);

        expect(f.complete).toHaveBeenCalledTimes(1);
        expect(f.deliver).toHaveBeenCalledExactlyOnceWith(USER_ID);
        expect(f.createSession).toHaveBeenCalledTimes(1);
        expect(f.issue).toHaveBeenCalledTimes(1);
        expect(f.revoke).not.toHaveBeenCalled();

        expect(warning).toHaveBeenCalledExactlyOnceWith(
          'Google enrollment verification email was not confirmed.',
        );
      } finally {
        warning.mockRestore();
      }
    });

    it('sanitizes delivery exceptions without preventing login', async () => {
      const f = localFixture();

      const warning = vi.spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      try {
        const privateDetail = 'private SMTP token and recipient';

        f.deliver.mockRejectedValueOnce(new Error(privateDetail));

        const result = await f.run();

        expect(result.account.emailVerified).toBe(false);
        expect(result.session.userId).toBe(USER_ID);
        expect(f.createSession).toHaveBeenCalledTimes(1);
        expect(f.revoke).not.toHaveBeenCalled();

        expect(warning).toHaveBeenCalledExactlyOnceWith(
          'Google enrollment verification email was not confirmed.',
        );

        expect(JSON.stringify(warning.mock.calls))
          .not.toContain(privateDetail);

        expect(JSON.stringify(result))
          .not.toContain(privateDetail);
      } finally {
        warning.mockRestore();
      }
    });

    it('does not fail enrollment when warning logging throws', async () => {
      const f = localFixture();

      const warning = vi.spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {
          throw new Error('synthetic logging failure');
        });

      try {
        f.deliver.mockResolvedValueOnce({
          kind: 'DELIVERY_FAILED',
        });

        const result = await f.run();

        expect(result.account.emailVerified).toBe(false);
        expect(f.createSession).toHaveBeenCalledTimes(1);
        expect(f.issue).toHaveBeenCalledTimes(1);
        expect(f.revoke).not.toHaveBeenCalled();
      } finally {
        warning.mockRestore();
      }
    });

    it('waits for enrollment commit before starting delivery', async () => {
      const f = localFixture();

      let release!: () => void;

      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });

      f.complete.mockImplementationOnce(async () => {
        await gate;

        return {
          account: Object.freeze({
            ...ACCOUNT,
            emailVerified: false,
          }),
          verifiedGoogleSubject: SUBJECT,
        };
      });

      const pending = f.run();

      try {
        expect(f.complete).toHaveBeenCalledTimes(1);
        expect(f.deliver).not.toHaveBeenCalled();
        expect(f.createSession).not.toHaveBeenCalled();
      } finally {
        release();
        await pending;
      }

      expect(f.deliver).toHaveBeenCalledExactlyOnceWith(USER_ID);
      expect(f.createSession).toHaveBeenCalledTimes(1);
    });

    it('does not retry delivery or enrollment after session failure', async () => {
      const f = localFixture();

      f.createSession.mockRejectedValueOnce(
        new Error('synthetic session failure'),
      );

      await expect(f.run()).rejects.toMatchObject({
        status: 503,
        message: UNAVAILABLE,
      });

      expect(f.complete).toHaveBeenCalledTimes(1);
      expect(f.deliver).toHaveBeenCalledExactlyOnceWith(USER_ID);
      expect(f.createSession).toHaveBeenCalledTimes(1);
      expect(f.issue).not.toHaveBeenCalled();
      expect(f.revoke).not.toHaveBeenCalled();
    });

    it('does not deliver twice for a consumed enrollment proof', async () => {
      const f = localFixture();

      await f.run();

      f.complete.mockRejectedValueOnce(
        new UnauthorizedException('Consumed proof'),
      );

      await expect(f.run()).rejects.toMatchObject({
        status: 401,
      });

      expect(f.deliver).toHaveBeenCalledExactlyOnceWith(USER_ID);
      expect(f.createSession).toHaveBeenCalledTimes(1);
      expect(f.issue).toHaveBeenCalledTimes(1);
    });
  });
});
