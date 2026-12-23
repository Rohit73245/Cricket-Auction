import { BadRequestException } from '@nestjs/common';
import type { Request } from 'express';

function invalidRequest(): BadRequestException {
  return new BadRequestException(
    'Invalid authentication request.',
  );
}

function readExactFields(
  input: unknown,
  fields: readonly string[],
): Record<string, string> {
  if (
    input === null ||
    typeof input !== 'object' ||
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

  const result: Record<string, string> =
    Object.create(null);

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

    result[field] = descriptor.value;
  }

  return Object.freeze(result);
}

export function validateCoordinatedRequest(
  request: Request,
  body: unknown,
  fields: readonly string[],
): Record<string, string> {
  readExactFields(request.query, []);

  if (request.headers.authorization !== undefined) {
    throw invalidRequest();
  }

  return readExactFields(body, fields);
}
