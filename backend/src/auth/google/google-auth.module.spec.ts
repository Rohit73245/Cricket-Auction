import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import {
  MODULE_METADATA,
} from '@nestjs/common/constants';

import { Test } from '@nestjs/testing';

import { OAuth2Client } from 'google-auth-library';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  AUTH_CONFIG,
  AuthConfigModule,
} from '../../config/auth-config.module.js';

import {
  parseAuthConfig,
} from '../../config/auth.config.js';

import {
  GOOGLE_ID_TOKEN_VERIFIER,
  GoogleAuthModule,
} from './google-auth.module.js';

import {
  GoogleCredentialVerificationService,
} from './google-credential-verification.service.js';

const CLIENT_ID =
  'synthetic-test.apps.googleusercontent.com';

const CREDENTIAL = 'YQ.Yg.Yw';

const NONCE = Buffer.alloc(32, 17).toString('base64url');

function config(clientId: string | null = CLIENT_ID) {
  return parseAuthConfig({
    NODE_ENV: 'test',
    FRONTEND_URL: 'http://localhost:4200',
    AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
    ...(clientId === null
      ? {}
      : { GOOGLE_CLIENT_ID: clientId }),
  });
}

function fixture() {
  const now = Math.floor(Date.now() / 1000);

  const payload = {
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    sub: '123456789012345678901',
    email: 'Player@Example.com',
    email_verified: true,
    iat: now - 60,
    exp: now + 300,
    nonce: NONCE,
  };

  const getPayload = vi.fn(() => payload);

  const verifyIdToken = vi.fn(async () => ({
    getPayload,
  }));

  return {
    payload,
    getPayload,
    verifyIdToken,
  };
}

async function createModule(
  clientId: string | null = CLIENT_ID,
  verifier?: ReturnType<typeof fixture>,
) {
  const builder = Test.createTestingModule({
    imports: [GoogleAuthModule],
  })
    .overrideProvider(AUTH_CONFIG)
    .useValue(config(clientId));

  if (verifier) {
    builder
      .overrideProvider(GOOGLE_ID_TOKEN_VERIFIER)
      .useValue(verifier);
  }

  const module = await builder.compile();

  await module.init();

  return module;
}

describe('GoogleAuthModule', () => {
  it('imports only the authentication configuration module', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        GoogleAuthModule,
      ),
    ).toEqual([AuthConfigModule]);
  });

  it('does not expose HTTP controllers', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.CONTROLLERS,
        GoogleAuthModule,
      ) ?? [],
    ).toEqual([]);
  });

  it('exports only the verification service', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.EXPORTS,
        GoogleAuthModule,
      ),
    ).toEqual([GoogleCredentialVerificationService]);
  });

  it('creates the official Google verifier', async () => {
    const module = await createModule();

    try {
      const verifier = module
        .select(GoogleAuthModule)
        .get<OAuth2Client>(
          GOOGLE_ID_TOKEN_VERIFIER,
          { strict: true },
        );

      expect(verifier).toBeInstanceOf(OAuth2Client);
    } finally {
      await module.close();
    }
  });

  it('resolves the verification service', async () => {
    const module = await createModule();

    try {
      expect(
        module.get(GoogleCredentialVerificationService),
      ).toBeInstanceOf(
        GoogleCredentialVerificationService,
      );
    } finally {
      await module.close();
    }
  });

  it('reuses the same verification service instance', async () => {
    const module = await createModule();

    try {
      expect(
        module.get(GoogleCredentialVerificationService),
      ).toBe(
        module.get(GoogleCredentialVerificationService),
      );
    } finally {
      await module.close();
    }
  });

  it('injects the configured audience and verifier', async () => {
    const f = fixture();
    const module = await createModule(CLIENT_ID, f);

    try {
      const service = module.get(
        GoogleCredentialVerificationService,
      );

      await expect(
        service.verify(CREDENTIAL, NONCE),
      ).resolves.toEqual({
        subject: '123456789012345678901',
        email: 'player@example.com',
        emailOwnership: 'LOCAL_VERIFICATION_REQUIRED',
        fullName: null,
      });

      expect(f.verifyIdToken).toHaveBeenCalledTimes(1);

      expect(f.verifyIdToken).toHaveBeenCalledWith({
        idToken: CREDENTIAL,
        audience: CLIENT_ID,
      });
    } finally {
      await module.close();
    }
  });

  it('uses a different configured audience correctly', async () => {
    const f = fixture();

    const alternate =
      'alternate-test.apps.googleusercontent.com';

    f.payload.aud = alternate;

    const module = await createModule(alternate, f);

    try {
      const service = module.get(
        GoogleCredentialVerificationService,
      );

      await expect(
        service.verify(CREDENTIAL, NONCE),
      ).resolves.toMatchObject({
        email: 'player@example.com',
      });

      expect(f.verifyIdToken).toHaveBeenCalledWith({
        idToken: CREDENTIAL,
        audience: alternate,
      });
    } finally {
      await module.close();
    }
  });

  it('fails closed when Google authentication is disabled', async () => {
    const f = fixture();
    const module = await createModule(null, f);

    try {
      const service = module.get(
        GoogleCredentialVerificationService,
      );

      await expect(
        service.verify(CREDENTIAL, NONCE),
      ).rejects.toMatchObject({
        status: 503,
        message:
          'Google authentication is temporarily unavailable.',
      });

      expect(f.verifyIdToken).not.toHaveBeenCalled();
    } finally {
      await module.close();
    }
  });

  it('rejects malformed credentials without contacting Google', async () => {
    const f = fixture();
    const module = await createModule(CLIENT_ID, f);

    try {
      const service = module.get(
        GoogleCredentialVerificationService,
      );

      await expect(
        service.verify('invalid', NONCE),
      ).rejects.toMatchObject({
        status: 401,
      });

      expect(f.verifyIdToken).not.toHaveBeenCalled();
    } finally {
      await module.close();
    }
  });

  it('rejects a mismatched verified audience', async () => {
    const f = fixture();

    f.payload.aud = 'different-client';

    const module = await createModule(CLIENT_ID, f);

    try {
      const service = module.get(
        GoogleCredentialVerificationService,
      );

      await expect(
        service.verify(CREDENTIAL, NONCE),
      ).rejects.toMatchObject({
        status: 401,
      });

      expect(f.verifyIdToken).toHaveBeenCalledTimes(1);
    } finally {
      await module.close();
    }
  });

  it('sanitizes injected verifier failures', async () => {
    const f = fixture();

    f.verifyIdToken.mockRejectedValueOnce(
      new Error('SYNTHETIC_PRIVATE_ERROR'),
    );

    const module = await createModule(CLIENT_ID, f);

    try {
      const service = module.get(
        GoogleCredentialVerificationService,
      );

      await expect(
        service.verify(CREDENTIAL, NONCE),
      ).rejects.toMatchObject({
        status: 401,
        message:
          'Invalid Google authentication credential.',
      });
    } finally {
      await module.close();
    }
  });

  it('does not register the verifier as a controller', async () => {
    const module = await createModule();

    try {
      const metadata = Reflect.getMetadata(
        MODULE_METADATA.CONTROLLERS,
        GoogleAuthModule,
      ) ?? [];

      expect(metadata).not.toContain(
        GoogleCredentialVerificationService,
      );
    } finally {
      await module.close();
    }
  });
});
