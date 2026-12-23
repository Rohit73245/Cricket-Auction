import {
  GoogleCredentialVerificationService,
  type GoogleIdTokenVerifier,
} from './google-credential-verification.service.js';

// Integration-test helper. Only the external Google verifier
// is substituted; internal claim validation remains active.
export async function verifySyntheticGoogleIdentity(
  nonce: string,
  subject: string,
  attributes: {
    email?: string;
    emailVerified?: boolean;
    fullName?: string;
  } = {},
) {
  const clientId =
    'synthetic-test.apps.googleusercontent.com';

  const now = Math.floor(Date.now() / 1000);

  const verifier = {
    async verifyIdToken() {
      return {
        getPayload() {
          return {
            iss: 'https://accounts.google.com',
            aud: clientId,
            sub: subject,
            email: attributes.email ?? 'fixture@example.com',
            email_verified: attributes.emailVerified ?? true,
            name: attributes.fullName,
            iat: now - 60,
            exp: now + 3540,
            nonce,
          };
        },
      };
    },
  } as unknown as GoogleIdTokenVerifier;

  return new GoogleCredentialVerificationService(
    verifier,
    clientId,
  ).verify('YQ.Yg.Yw', nonce);
}
