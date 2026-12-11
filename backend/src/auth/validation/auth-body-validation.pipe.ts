import {
  BadRequestException,
  type PipeTransform,
} from '@nestjs/common';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { RegisterDto } from '../dto/register.dto.js';
import { LoginDto } from '../dto/login.dto.js';

import {
  VerifyEmailDto,
  ResendVerificationDto,
} from '../dto/email-verification.dto.js';

import {
  ForgotPasswordDto,
  ResetPasswordDto,
} from '../dto/password-recovery.dto.js';

export type AuthBodyKind =
  | 'REGISTER'
  | 'LOGIN'
  | 'VERIFY_EMAIL'
  | 'RESEND_VERIFICATION'
  | 'FORGOT_PASSWORD'
  | 'RESET_PASSWORD';

type AuthRequestDto =
  | RegisterDto
  | LoginDto
  | VerifyEmailDto
  | ResendVerificationDto
  | ForgotPasswordDto
  | ResetPasswordDto;

const FORGOT_PASSWORD_FIELDS = Object.freeze(['email']);

const RESET_PASSWORD_FIELDS = Object.freeze([
  'token',
  'password',
  'confirmPassword',
]);

const VERIFY_EMAIL_FIELDS = Object.freeze(['token']);

const RESEND_VERIFICATION_FIELDS = Object.freeze(['email']);

const REGISTER_FIELDS = Object.freeze([
  'fullName',
  'username',
  'email',
  'password',
  'confirmPassword',
]);

const LOGIN_FIELDS = Object.freeze([
  'identifier',
  'password',
]);

function invalidRequest(): BadRequestException {
  return new BadRequestException(
    'Invalid authentication request.',
  );
}

export class AuthBodyValidationPipe
  implements PipeTransform<
    unknown,
    Promise<AuthRequestDto>
  >
{
  constructor(
    private readonly kind: AuthBodyKind,
  ) {
    if (
      kind !== 'REGISTER' &&
      kind !== 'LOGIN' &&
      kind !== 'VERIFY_EMAIL' &&
      kind !== 'RESEND_VERIFICATION' &&
      kind !== 'FORGOT_PASSWORD' &&
      kind !== 'RESET_PASSWORD'
    ) {
      throw new Error(
        'Unsupported authentication body type.',
      );
    }
  }

  async transform(
    input: unknown,
  ): Promise<AuthRequestDto> {
    const fields = {
      REGISTER: REGISTER_FIELDS,
      LOGIN: LOGIN_FIELDS,
      VERIFY_EMAIL: VERIFY_EMAIL_FIELDS,
      RESEND_VERIFICATION: RESEND_VERIFICATION_FIELDS,
      FORGOT_PASSWORD: FORGOT_PASSWORD_FIELDS,
      RESET_PASSWORD: RESET_PASSWORD_FIELDS,
    }[this.kind];

    if (
      typeof input !== 'object' ||
      input === null ||
      Array.isArray(input)
    ) {
      throw invalidRequest();
    }

    const prototype = Object.getPrototypeOf(input);

    if (
      prototype !== Object.prototype &&
      prototype !== null
    ) {
      throw invalidRequest();
    }

    const keys = Reflect.ownKeys(input);

    if (
      keys.length !== fields.length ||
      keys.some(
        key =>
          typeof key !== 'string' ||
          !fields.includes(key),
      )
    ) {
      throw invalidRequest();
    }

    const safeBody: Record<string, string> = {};

    for (const field of fields) {
      const descriptor =
        Object.getOwnPropertyDescriptor(input, field);

      if (
        !descriptor ||
        !descriptor.enumerable ||
        !Object.hasOwn(descriptor, 'value') ||
        typeof descriptor.value !== 'string'
      ) {
        throw invalidRequest();
      }

      safeBody[field] = descriptor.value;
    }

    const options = {
      enableImplicitConversion: false,
    };

    let dto: AuthRequestDto;

    switch (this.kind) {
      case 'REGISTER':
        dto = plainToInstance(RegisterDto, safeBody, options);
        break;

      case 'LOGIN':
        dto = plainToInstance(LoginDto, safeBody, options);
        break;

      case 'VERIFY_EMAIL':
        dto = plainToInstance(VerifyEmailDto, safeBody, options);
        break;

      case 'RESEND_VERIFICATION':
        dto = plainToInstance(
          ResendVerificationDto,
          safeBody,
          options,
        );
        break;

      case 'FORGOT_PASSWORD':
        dto = plainToInstance(
          ForgotPasswordDto,
          safeBody,
          options,
        );
        break;

      case 'RESET_PASSWORD':
        dto = plainToInstance(
          ResetPasswordDto,
          safeBody,
          options,
        );
        break;

      default:
        throw invalidRequest();
    }

    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
      skipMissingProperties: false,
      skipUndefinedProperties: false,
      skipNullProperties: false,
      validationError: {
        target: false,
        value: false,
      },
    });

    if (errors.length > 0) {
      throw invalidRequest();
    }

    return dto;
  }
}
