import {
  registerDecorator,
  type ValidationArguments,
} from 'class-validator';

import {
  normalizeFullName,
  isValidUsername,
  normalizeEmail,
  isValidPassword,
  passwordsMatch,
} from '../validation/account-validation.policy.js';

type AccountFieldValidator = (
  value: unknown,
  args: ValidationArguments,
) => boolean;

function AccountField(
  name: string,
  message: string,
  validate: AccountFieldValidator,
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

export class RegisterDto {
  @AccountField(
    'accountFullName',
    'Full name must contain 2 to 100 valid characters.',
    value => normalizeFullName(value) !== null,
  )
  fullName!: string;

  @AccountField(
    'accountUsername',
    'Username must contain 3 to 20 permitted characters.',
    value => isValidUsername(value),
  )
  username!: string;

  @AccountField(
    'accountEmail',
    'Enter a valid email address.',
    value => normalizeEmail(value) !== null,
  )
  email!: string;

  @AccountField(
    'accountPassword',
    'Password must contain 8 to 128 valid characters.',
    value => isValidPassword(value),
  )
  password!: string;

  @AccountField(
    'accountPasswordConfirmation',
    'Passwords must match exactly.',
    (value, args) => {
      const dto = args.object as RegisterDto;

      return passwordsMatch(dto.password, value);
    },
  )
  confirmPassword!: string;
}
