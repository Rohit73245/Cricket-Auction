import {
  BadRequestException,
  type PipeTransform,
} from '@nestjs/common';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { RegisterDto } from '../dto/register.dto.js';
import { LoginDto } from '../dto/login.dto.js';

export type AuthBodyKind = 'REGISTER' | 'LOGIN';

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
    Promise<RegisterDto | LoginDto>
  >
{
  constructor(
    private readonly kind: AuthBodyKind,
  ) {
    if (kind !== 'REGISTER' && kind !== 'LOGIN') {
      throw new Error(
        'Unsupported authentication body type.',
      );
    }
  }

  async transform(
    input: unknown,
  ): Promise<RegisterDto | LoginDto> {
    const fields = this.kind === 'REGISTER'
      ? REGISTER_FIELDS
      : LOGIN_FIELDS;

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

    const dto = this.kind === 'REGISTER'
      ? plainToInstance(
          RegisterDto,
          safeBody,
          options,
        )
      : plainToInstance(
          LoginDto,
          safeBody,
          options,
        );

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
