import { registerDecorator } from 'class-validator';

import {
  normalizeEmail,
  isValidPassword,
  passwordsMatch,
} from '../validation/account-validation.policy.js';

import {
  isCanonicalOneTimeToken,
} from '../token/one-time-token.service.js';

function PasswordRecoveryField(
  name: string,
  validate: (value: unknown, object: object) => boolean,
): PropertyDecorator {
  return (target, propertyKey) => {
    registerDecorator({
      name,
      target: target.constructor,
      propertyName: String(propertyKey),
      options: {
        message: 'Invalid authentication request.',
      },
      validator: {
        validate(value, args) {
          return args !== undefined &&
            validate(value, args.object);
        },
      },
    });
  };
}

export class ForgotPasswordDto {
  @PasswordRecoveryField(
    'passwordRecoveryEmail',
    value => normalizeEmail(value) !== null,
  )
  email!: string;
}

export class ResetPasswordDto {
  @PasswordRecoveryField(
    'passwordRecoveryToken',
    isCanonicalOneTimeToken,
  )
  token!: string;

  @PasswordRecoveryField(
    'passwordRecoveryPassword',
    isValidPassword,
  )
  password!: string;

  @PasswordRecoveryField(
    'passwordRecoveryConfirmation',
    (value, object) =>
      passwordsMatch(
        (object as ResetPasswordDto).password,
        value,
      ),
  )
  confirmPassword!: string;
}
