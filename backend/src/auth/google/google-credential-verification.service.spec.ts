import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  GoogleCredentialVerificationService,
  getVerifiedGoogleSubject,
  type GoogleIdTokenVerifier,
} from './google-credential-verification.service.js';

const NOW = 1_800_000_000;

const CLIENT_ID =
  'synthetic-test.apps.googleusercontent.com';

const CREDENTIAL = 'YQ.Yg.Yw';

const NONCE = Buffer.alloc(32, 17).toString('base64url');

const OTHER_NONCE =
  Buffer.alloc(32, 18).toString('base64url');

const INVALID_MESSAGE =
  'Invalid Google authentication credential.';

const UNAVAILABLE_MESSAGE =
  'Google authentication is temporarily unavailable.';

function claims(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    sub: '123456789012345678901',
    email: 'Player@Example.com',
    email_verified: true,
    iat: NOW - 60,
    exp: NOW + 3540,
    nonce: NONCE,
    ...overrides,
  };
}

function fixture(
  clientId: unknown = CLIENT_ID,
  payload: unknown = claims(),
) {
  const getPayload = vi.fn(() => payload);

  const verifyIdToken = vi.fn(async () => ({
    getPayload,
  }));

  const verifier = {
    verifyIdToken,
  } as unknown as GoogleIdTokenVerifier;

  const service = new GoogleCredentialVerificationService(
    verifier,
    clientId as string | null,
  );

  return {
    service,
    verifyIdToken,
    getPayload,
  };
}

async function expectUnauthorized(
  operation: Promise<unknown>,
): Promise<void> {
  await expect(operation).rejects.toBeInstanceOf(
    UnauthorizedException,
  );

  await expect(operation).rejects.toMatchObject({
    message: INVALID_MESSAGE,
    status: 401,
  });
}

async function expectUnavailable(
  operation: Promise<unknown>,
): Promise<void> {
  await expect(operation).rejects.toBeInstanceOf(
    ServiceUnavailableException,
  );

  await expect(operation).rejects.toMatchObject({
    message: UNAVAILABLE_MESSAGE,
    status: 503,
  });
}

describe('GoogleCredentialVerificationService', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('successful verification', () => {
    it('passes the exact credential and audience to Google', async () => {
      const f = fixture();

      const result = await f.service.verify(
        CREDENTIAL,
        NONCE,
      );

      expect(f.verifyIdToken).toHaveBeenCalledTimes(1);

      expect(f.verifyIdToken).toHaveBeenCalledWith({
        idToken: CREDENTIAL,
        audience: CLIENT_ID,
      });

      expect(f.getPayload).toHaveBeenCalledTimes(1);

      expect(result).toEqual({
        subject: '123456789012345678901',
        email: 'player@example.com',
        emailOwnership: 'LOCAL_VERIFICATION_REQUIRED',
        fullName: null,
      });

      expect(Object.isFrozen(result)).toBe(true);
    });


    it('classifies verified Gmail', async () => {
      const f = fixture(CLIENT_ID, claims({ email: 'Player@GMAIL.COM' }));

      await expect(
        f.service.verify(CREDENTIAL, NONCE),
      ).resolves.toMatchObject({
        emailOwnership: 'GOOGLE_AUTHORITATIVE',
      });
    });


    it('classifies matching Workspace', async () => {
      const f = fixture(CLIENT_ID, claims({ hd: 'example.com' }));

      await expect(
        f.service.verify(CREDENTIAL, NONCE),
      ).resolves.toMatchObject({
        emailOwnership: 'GOOGLE_AUTHORITATIVE',
      });
    });


    it('classifies mismatched Workspace', async () => {
      const f = fixture(CLIENT_ID, claims({ hd: 'other.com' }));

      await expect(
        f.service.verify(CREDENTIAL, NONCE),
      ).resolves.toMatchObject({
        emailOwnership: 'LOCAL_VERIFICATION_REQUIRED',
      });
    });


    it('classifies injected ownership', async () => {
      const f = fixture(CLIENT_ID, claims({ emailOwnership: 'GOOGLE_AUTHORITATIVE' }));

      await expect(
        f.service.verify(CREDENTIAL, NONCE),
      ).resolves.toMatchObject({
        emailOwnership: 'LOCAL_VERIFICATION_REQUIRED',
      });
    });

    it('accepts the alternate Google issuer', async () => {
      const f = fixture(CLIENT_ID, claims({
        iss: 'accounts.google.com',
      }));

      await expect(
        f.service.verify(CREDENTIAL, NONCE),
      ).resolves.toMatchObject({
        email: 'player@example.com',
      });
    });

    it('accepts a matching authorized presenter', async () => {
      const f = fixture(CLIENT_ID, claims({
        azp: CLIENT_ID,
      }));

      await expect(
        f.service.verify(CREDENTIAL, NONCE),
      ).resolves.toMatchObject({
        subject: '123456789012345678901',
      });
    });

    it('does not expose unrelated Google claims', async () => {
      const f = fixture(CLIENT_ID, claims({
        name: 'Synthetic Player',
        picture: 'synthetic-picture',
        access_token: 'synthetic-secret',
        extra: 'ignored',
      }));

      const result = await f.service.verify(
        CREDENTIAL,
        NONCE,
      );

      expect(Object.keys(result).sort()).toEqual([
        'email',
        'emailOwnership',
        'fullName',
        'subject',
      ]);
    });

    it('preserves the case-sensitive subject', async () => {
      const f = fixture(CLIENT_ID, claims({
        sub: 'AbC-123',
      }));

      const result = await f.service.verify(
        CREDENTIAL,
        NONCE,
      );

      expect(result.subject).toBe('AbC-123');
    });
  });

  describe('invalid configuration', () => {
    it.each([
      null,
      '',
      ' ',
      ' client',
      'client ',
      'client\n',
      'client\t',
      'client\0',
      'client id',
      'cliënt',
      false,
      123,
      {},
      [],
    ])('rejects invalid configuration %#', async (value) => {
      const f = fixture(value);

      await expectUnavailable(
        f.service.verify(CREDENTIAL, NONCE),
      );

      expect(f.verifyIdToken).not.toHaveBeenCalled();
      expect(f.getPayload).not.toHaveBeenCalled();
    });

    it('rejects explicitly undefined configuration', async () => {
      const f = fixture();

      const service = new GoogleCredentialVerificationService(
        {
          verifyIdToken: f.verifyIdToken,
        } as unknown as GoogleIdTokenVerifier,
        undefined as unknown as string,
      );

      await expectUnavailable(
        service.verify(CREDENTIAL, NONCE),
      );

      expect(f.verifyIdToken).not.toHaveBeenCalled();
    });

    it('fails closed when disabled even for malformed input', async () => {
      const f = fixture(null);

      await expectUnavailable(
        f.service.verify(null, null),
      );

      expect(f.verifyIdToken).not.toHaveBeenCalled();
    });
  });

  describe('malformed credential and nonce', () => {
    it.each([
      undefined,
      null,
      false,
      123,
      {},
      [],
      '',
      'invalid',
      'YQ.Yg',
      'YQ.Yg.Yw.ZA',
      'YQ=.Yg.Yw',
      'YR.Yg.Yw',
      'YQ.Yg.Yw\n',
      'A'.repeat(8193),
    ])('rejects malformed credential %#', async (value) => {
      const f = fixture();

      await expectUnauthorized(
        f.service.verify(value, NONCE),
      );

      expect(f.verifyIdToken).not.toHaveBeenCalled();
    });

    it.each([
      undefined,
      null,
      false,
      123,
      {},
      [],
      '',
      'invalid',
      'A'.repeat(42),
      'A'.repeat(44),
      'A'.repeat(42) + 'B',
      NONCE + ' ',
    ])('rejects malformed nonce %#', async (value) => {
      const f = fixture();

      await expectUnauthorized(
        f.service.verify(CREDENTIAL, value),
      );

      expect(f.verifyIdToken).not.toHaveBeenCalled();
    });
  });

  describe('Google verification failures', () => {
    it.each([
      new Error('synthetic invalid signature'),
      new Error('synthetic certificate fetch failure'),
      new Error('synthetic network timeout'),
      new Error('synthetic expired token'),
      new Error('synthetic audience mismatch'),
      'synthetic rejection',
      null,
      undefined,
      { credential: CREDENTIAL },
    ])('sanitizes Google rejection %#', async (error) => {
      const f = fixture();

      f.verifyIdToken.mockRejectedValueOnce(error);

      await expectUnauthorized(
        f.service.verify(CREDENTIAL, NONCE),
      );

      expect(f.verifyIdToken).toHaveBeenCalledTimes(1);
      expect(f.getPayload).not.toHaveBeenCalled();
    });

    it('sanitizes synchronous verifier exceptions', async () => {
      const f = fixture();

      f.verifyIdToken.mockImplementationOnce(() => {
        throw new Error('synthetic sensitive credential');
      });

      await expectUnauthorized(
        f.service.verify(CREDENTIAL, NONCE),
      );

      expect(f.getPayload).not.toHaveBeenCalled();
    });

    it('sanitizes ticket payload extraction failures', async () => {
      const f = fixture();

      f.getPayload.mockImplementationOnce(() => {
        throw new Error('synthetic sensitive payload');
      });

      await expectUnauthorized(
        f.service.verify(CREDENTIAL, NONCE),
      );
    });

    it('does not disclose credential details or original errors', async () => {
      const f = fixture();

      const secret = 'SYNTHETIC_PRIVATE_ERROR_MARKER';

      f.verifyIdToken.mockRejectedValueOnce(
        new Error(`${secret}: ${CREDENTIAL}`),
      );

      try {
        await f.service.verify(CREDENTIAL, NONCE);
        throw new Error('Expected verification rejection');
      } catch (error) {
        expect(error).toBeInstanceOf(UnauthorizedException);

        const exception = error as UnauthorizedException;

        const response = JSON.stringify(
          exception.getResponse(),
        );

        expect(response).not.toContain(secret);
        expect(response).not.toContain(CREDENTIAL);
        expect(response).not.toContain(NONCE);
        expect(response).not.toContain(CLIENT_ID);
        expect(exception.message).toBe(INVALID_MESSAGE);
        expect(exception.cause).toBeUndefined();
      }
    });

    it('rejects an invalid returned ticket', async () => {
      const f = fixture();

      f.verifyIdToken.mockResolvedValueOnce(
        null as unknown as { getPayload: typeof f.getPayload },
      );

      await expectUnauthorized(
        f.service.verify(CREDENTIAL, NONCE),
      );
    });
  });

  describe('verified claim enforcement', () => {
    const invalidClaims: Array<
      [string, Record<string, unknown>]
    > = [
      ['invalid issuer', { iss: 'https://example.com' }],
      ['missing issuer', { iss: undefined }],
      ['wrong audience', { aud: 'another-client' }],
      ['array audience', { aud: [CLIENT_ID] }],
      ['wrong presenter', { azp: 'another-client' }],
      ['missing subject', { sub: undefined }],
      ['invalid subject', { sub: 'a b' }],
      ['unverified email', { email_verified: false }],
      ['missing verification', { email_verified: undefined }],
      ['string verification', { email_verified: 'true' }],
      ['missing email', { email: undefined }],
      ['invalid email', { email: 'invalid' }],
      ['missing nonce', { nonce: undefined }],
      ['wrong nonce', { nonce: OTHER_NONCE }],
      ['expired credential', { exp: NOW - 1 }],
      ['expiry boundary', { exp: NOW }],
      ['invalid issuance', { iat: NaN }],
      ['future issuance', {
        iat: NOW + 61,
        exp: NOW + 120,
      }],
      ['excessive lifetime', {
        iat: NOW - 60,
        exp: NOW + 3541,
      }],
    ];

    it.each(invalidClaims)(
      'rejects %s after library verification',
      async (_label, overrides) => {
        const f = fixture(
          CLIENT_ID,
          claims(overrides),
        );

        await expectUnauthorized(
          f.service.verify(CREDENTIAL, NONCE),
        );

        expect(f.verifyIdToken).toHaveBeenCalledTimes(1);
        expect(f.getPayload).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      null,
      false,
      123,
      '',
      [],
      {},
    ])('rejects invalid payload %#', async (payload) => {
      const f = fixture(CLIENT_ID, payload);

      await expectUnauthorized(
        f.service.verify(CREDENTIAL, NONCE),
      );
    });

    it('rejects an undefined payload', async () => {
      const f = fixture();

      f.getPayload.mockReturnValueOnce(undefined);

      await expectUnauthorized(
        f.service.verify(CREDENTIAL, NONCE),
      );
    });

    it('rejects a different valid expected nonce', async () => {
      const f = fixture();

      await expectUnauthorized(
        f.service.verify(CREDENTIAL, OTHER_NONCE),
      );

      expect(f.verifyIdToken).toHaveBeenCalledTimes(1);
    });

    it('sanitizes unexpected claim-validation errors', async () => {
      const payload = Object.defineProperty(
        claims(),
        'iss',
        {
          get() {
            throw new Error('synthetic sensitive claim error');
          },
        },
      );

      const f = fixture(CLIENT_ID, payload);

      await expectUnavailable(
        f.service.verify(CREDENTIAL, NONCE),
      );
    });
  });

  it('does not claim to consume a nonce or prevent replay', async () => {
    const f = fixture();

    const first = await f.service.verify(
      CREDENTIAL,
      NONCE,
    );

    const second = await f.service.verify(
      CREDENTIAL,
      NONCE,
    );

    expect(first).toEqual(second);
    expect(f.verifyIdToken).toHaveBeenCalledTimes(2);
  });
});


describe('Google credential verification - full name', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const validNames: Array<[string, string]> = [
    ['Synthetic Player', 'Synthetic Player'],
    ['  Synthetic Player  ', 'Synthetic Player'],
    ['रोहित भोसले', 'रोहित भोसले'],
    ['𐐀'.repeat(100), '𐐀'.repeat(100)],
  ];

  it.each(validNames)(
    'returns the normalized verified name %#',
    async (name, expected) => {
      const f = fixture(CLIENT_ID, claims({ name }));

      const result = await f.service.verify(
        CREDENTIAL,
        NONCE,
      );

      expect(result.fullName).toBe(expected);
      expect(Object.isFrozen(result)).toBe(true);

      expect(f.verifyIdToken).toHaveBeenCalledTimes(1);

      expect(f.verifyIdToken).toHaveBeenCalledWith({
        idToken: CREDENTIAL,
        audience: CLIENT_ID,
      });

      expect(f.getPayload).toHaveBeenCalledTimes(1);
    },
  );

  const invalidNames: unknown[] = [
    undefined,
    null,
    '',
    ' ',
    'A',
    123,
    {},
    [],
    'A'.repeat(101),
    'Synthetic\nPlayer',
    'Synthetic\uD800Player',
  ];

  it.each(invalidNames.map((name) => ({ name })))(
    'preserves verified identity with nullable name %#',
    async ({ name }) => {
      const f = fixture(CLIENT_ID, claims({ name }));

      const result = await f.service.verify(
        CREDENTIAL,
        NONCE,
      );

      expect(result).toEqual({
        subject: '123456789012345678901',
        email: 'player@example.com',
        emailOwnership: 'LOCAL_VERIFICATION_REQUIRED',
        fullName: null,
      });

      expect(Object.isFrozen(result)).toBe(true);
    },
  );

  const invalidClaims: Array<Record<string, unknown>> = [
    { aud: 'wrong-audience' },
    { nonce: OTHER_NONCE },
    { email_verified: false },
    { exp: NOW },
  ];

  it.each(invalidClaims.map((overrides) => ({ overrides })))(
    'rejects invalid verified claims despite valid name %#',
    async ({ overrides }) => {
      const f = fixture(CLIENT_ID, claims({
        name: 'Synthetic Player',
        ...overrides,
      }));

      await expectUnauthorized(
        f.service.verify(CREDENTIAL, NONCE),
      );
    },
  );

  it('does not expose a name when Google verification fails', async () => {
    const f = fixture(CLIENT_ID, claims({
      name: 'Synthetic Player',
    }));

    f.verifyIdToken.mockRejectedValueOnce(
      new Error('Synthetic verification failure'),
    );

    await expect(
      f.service.verify(CREDENTIAL, NONCE),
    ).rejects.toBeDefined();

    expect(f.getPayload).not.toHaveBeenCalled();
  });

  it('does not expose unrelated claims with the name', async () => {
    const f = fixture(CLIENT_ID, claims({
      name: 'Synthetic Player',
      fullName: 'Injected Name',
      picture: 'ignored-picture',
      given_name: 'Synthetic',
      family_name: 'Player',
      access_token: 'synthetic-secret',
    }));

    const result = await f.service.verify(
      CREDENTIAL,
      NONCE,
    );

    expect(result).toEqual({
      subject: '123456789012345678901',
      email: 'player@example.com',
      emailOwnership: 'LOCAL_VERIFICATION_REQUIRED',
      fullName: 'Synthetic Player',
    });
  });
});


describe('Trusted Google verification evidence', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('recognizes the exact verified identity', async () => {
    const identity = await fixture().service.verify(
      CREDENTIAL, NONCE,
    );

    expect(getVerifiedGoogleSubject(identity, NONCE))
      .toBe(identity.subject);
  });

  it('rejects a structurally identical copied identity', async () => {
    const identity = await fixture().service.verify(
      CREDENTIAL, NONCE,
    );

    expect(getVerifiedGoogleSubject(
      { ...identity }, NONCE,
    )).toBeNull();
  });

  it('rejects a fabricated identity', () => {
    expect(getVerifiedGoogleSubject(
      Object.freeze({
        subject: 'fabricated-subject',
        email: 'fixture@example.com',
        emailOwnership: 'GOOGLE_AUTHORITATIVE',
        fullName: null,
      }),
      NONCE,
    )).toBeNull();
  });

  it('rejects evidence for a different nonce', async () => {
    const identity = await fixture().service.verify(
      CREDENTIAL, NONCE,
    );

    expect(getVerifiedGoogleSubject(
      identity, OTHER_NONCE,
    )).toBeNull();
  });

  it('preserves the exact case-sensitive subject', async () => {
    const identity = await fixture(
      CLIENT_ID, claims({ sub: 'AbC-123' }),
    ).service.verify(CREDENTIAL, NONCE);

    expect(getVerifiedGoogleSubject(identity, NONCE))
      .toBe('AbC-123');
  });

  it('accepts evidence immediately before expiry', async () => {
    const identity = await fixture().service.verify(
      CREDENTIAL, NONCE,
    );

    vi.mocked(Date.now).mockReturnValue(
      (NOW + 3540) * 1000 - 1,
    );

    expect(getVerifiedGoogleSubject(identity, NONCE))
      .toBe(identity.subject);
  });

  it.each([0, 1, 60])(
    'rejects evidence at or after expiry: %s',
    async (offset) => {
      const identity = await fixture().service.verify(
        CREDENTIAL, NONCE,
      );

      vi.mocked(Date.now).mockReturnValue(
        (NOW + 3540 + offset) * 1000,
      );

      expect(getVerifiedGoogleSubject(identity, NONCE))
        .toBeNull();
    },
  );

  it.each([
    undefined, null, false, 123, '', {}, [],
  ])('rejects untrusted identity %#', (identity) => {
    expect(getVerifiedGoogleSubject(identity, NONCE))
      .toBeNull();
  });

  it.each([
    undefined, null, false, 123, '', 'invalid',
  ])('rejects invalid nonce %#', async (nonce) => {
    const identity = await fixture().service.verify(
      CREDENTIAL, NONCE,
    );

    expect(getVerifiedGoogleSubject(identity, nonce))
      .toBeNull();
  });

  it('does not expose private evidence on the identity', async () => {
    const identity = await fixture().service.verify(
      CREDENTIAL, NONCE,
    );

    expect(Object.keys(identity).sort()).toEqual([
      'email',
      'emailOwnership',
      'fullName',
      'subject',
    ]);

    expect(JSON.stringify(identity)).not.toContain(NONCE);
    expect(JSON.stringify(identity)).not.toContain(CREDENTIAL);
    expect(Object.isFrozen(identity)).toBe(true);
  });
});
