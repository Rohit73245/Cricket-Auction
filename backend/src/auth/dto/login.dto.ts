import { registerDecorator } from 'class-validator';

import {
  isValidPassword,
} from '../validation/account-validation.policy.js';

import {
  normalizeLoginIdentifier,
} from '../validation/login-identifier.policy.js';

function LoginField(
  name: string,
  message: string,
  validate: (value: unknown) => boolean,
): PropertyDecorator {
  return (target, propertyKey) => {
    registerDecorator({
      name,
      target: target.constructor,
      propertyName: String(propertyKey),
      options: { message },
      validator: { validate },
    });
  };
}

export class LoginDto {
  @LoginField(
    'loginIdentifier',
    'Enter a valid username or email address.',
    value => normalizeLoginIdentifier(value) !== null,
  )
  identifier!: string;

  @LoginField(
    'loginPassword',
    'Enter a valid password.',
    value => isValidPassword(value),
  )
  password!: string;
}
