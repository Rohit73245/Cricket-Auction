import {
  UnsupportedMediaTypeException,
} from '@nestjs/common';

const JSON_CONTENT_TYPE =
  /^[ \t]*application\/json[ \t]*(?:;[ \t]*charset[ \t]*=[ \t]*(?:utf-8|"utf-8")[ \t]*)?$/i;

export function isAuthJsonContentType(
  value: unknown,
): boolean {
  if (
    typeof value !== 'string' ||
    value.length > 128 ||
    /[\r\n\u0000]/.test(value)
  ) {
    return false;
  }

  return JSON_CONTENT_TYPE.test(value);
}

export function hasAuthJsonContentType(
  rawHeaders: unknown,
): boolean {
  if (
    !Array.isArray(rawHeaders) ||
    rawHeaders.length % 2 !== 0
  ) {
    return false;
  }

  let contentType: string | undefined;

  for (
    let index = 0;
    index < rawHeaders.length;
    index += 2
  ) {
    const name: unknown = rawHeaders[index];
    const value: unknown = rawHeaders[index + 1];

    if (
      typeof name !== 'string' ||
      typeof value !== 'string'
    ) {
      return false;
    }

    if (name.toLowerCase() !== 'content-type') {
      continue;
    }

    if (contentType !== undefined) {
      return false;
    }

    contentType = value;
  }

  return isAuthJsonContentType(contentType);
}

export function assertAuthJsonContentType(
  rawHeaders: unknown,
): void {
  if (!hasAuthJsonContentType(rawHeaders)) {
    throw new UnsupportedMediaTypeException(
      'Authentication requests require UTF-8 JSON.',
    );
  }
}
