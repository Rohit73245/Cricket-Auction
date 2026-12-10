import {
  Injectable,
  ServiceUnavailableException,
  BadRequestException,
} from '@nestjs/common';

import {
  createHash,
  randomBytes,
} from 'node:crypto';

export type OneTimeTokenPurpose =
  | 'EMAIL_VERIFICATION'
  | 'PASSWORD_RESET';

export const ONE_TIME_TOKEN_POLICY = Object.freeze({
  randomBytes: 32,
  tokenLength: 43,
  hashLength: 64,
  tokenEncoding: 'base64url',
  hashAlgorithm: 'sha256',
  hashEncoding: 'hex',
} as const);

export interface GeneratedOneTimeToken {
  readonly token: string;
  readonly tokenHash: string;
}

export function isOneTimeTokenPurpose(
  value: unknown,
): value is OneTimeTokenPurpose {
  return (
    value === 'EMAIL_VERIFICATION' ||
    value === 'PASSWORD_RESET'
  );
}

export function isCanonicalOneTimeToken(
  value: unknown,
): value is string {
  if (
    typeof value !== 'string' ||
    value.length !== ONE_TIME_TOKEN_POLICY.tokenLength ||
    /[^A-Za-z0-9_-]/.test(value)
  ) {
    return false;
  }

  const decoded = Buffer.from(value, 'base64url');

  try {
    return (
      decoded.length === ONE_TIME_TOKEN_POLICY.randomBytes &&
      decoded.toString('base64url') === value
    );
  } finally {
    decoded.fill(0);
  }
}

export function isCanonicalOneTimeTokenHash(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    value.length === ONE_TIME_TOKEN_POLICY.hashLength &&
    !/[^0-9a-f]/.test(value)
  );
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

@Injectable()
export class OneTimeTokenService {
  generate(
    purpose: OneTimeTokenPurpose,
  ): GeneratedOneTimeToken {
    if (!isOneTimeTokenPurpose(purpose)) {
      throw unavailable();
    }

    let bytes: Buffer | undefined;

    try {
      bytes = randomBytes(
        ONE_TIME_TOKEN_POLICY.randomBytes,
      );

      if (
        bytes.length !== ONE_TIME_TOKEN_POLICY.randomBytes
      ) {
        throw unavailable();
      }

      const token = bytes.toString('base64url');

      if (!isCanonicalOneTimeToken(token)) {
        throw unavailable();
      }

      return Object.freeze({
        token,
        tokenHash: this.hashCanonicalToken(
          purpose,
          token,
        ),
      });
    } catch {
      throw unavailable();
    } finally {
      bytes?.fill(0);
    }
  }

  hashPresentedToken(
    purpose: OneTimeTokenPurpose,
    value: unknown,
  ): string {
    if (!isOneTimeTokenPurpose(purpose)) {
      throw unavailable();
    }

    if (!isCanonicalOneTimeToken(value)) {
      throw new BadRequestException(
        'Invalid or expired authentication token.',
      );
    }

    return this.hashCanonicalToken(purpose, value);
  }

  private hashCanonicalToken(
    purpose: OneTimeTokenPurpose,
    token: string,
  ): string {
    try {
      const tokenHash = createHash('sha256')
        .update('cricket-auction:one-time:v1:', 'utf8')
        .update(purpose, 'utf8')
        .update(':', 'utf8')
        .update(token, 'utf8')
        .digest('hex');

      if (!isCanonicalOneTimeTokenHash(tokenHash)) {
        throw unavailable();
      }

      return tokenHash;
    } catch {
      throw unavailable();
    }
  }
}
