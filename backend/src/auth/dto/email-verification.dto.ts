import { registerDecorator } from 'class-validator';

import {
  normalizeEmail,
} from '../validation/account-validation.policy.js';

import {
  isCanonicalOneTimeToken,
} from '../token/one-time-token.service.js';

function EmailVerificationField(
  name: string,
  validate: (value: unknown) => boolean,
): PropertyDecorator {
  return (target, propertyKey) => {
    registerDecorator({
      name,
      target: target.constructor,
      propertyName: String(propertyKey),
      options: {
        message: 'Invalid authentication request.',
      },
      validator: { validate },
    });
  };
}

export class VerifyEmailDto {
  @EmailVerificationField(
    'emailVerificationToken',
    isCanonicalOneTimeToken,
  )
  token!: string;
}

export class ResendVerificationDto {
  @EmailVerificationField(
    'verificationEmail',
    value => normalizeEmail(value) !== null,
  )
  email!: string;
}
