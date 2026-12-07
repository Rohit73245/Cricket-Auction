import {
  BadRequestException,
  PayloadTooLargeException,
} from '@nestjs/common';

import { TextDecoder } from 'node:util';

export const AUTH_JSON_POLICY = Object.freeze({
  maxBytes: 16 * 1024,
  maxDepth: 16,
});

function invalidJson(): BadRequestException {
  return new BadRequestException(
    'Invalid authentication request.',
  );
}

export function assertStrictAuthJson(
  input: unknown,
): void {
  if (!Buffer.isBuffer(input)) {
    throw invalidJson();
  }

  if (input.length > AUTH_JSON_POLICY.maxBytes) {
    throw new PayloadTooLargeException(
      'Authentication request is too large.',
    );
  }

  let text: string;

  try {
    text = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    }).decode(input);
  } catch {
    throw invalidJson();
  }

  let index = 0;

  function fail(): never {
    throw invalidJson();
  }

  function skipWhitespace(): void {
    while (
      index < text.length &&
      (
        text[index] === ' ' ||
        text[index] === '\t' ||
        text[index] === '\r' ||
        text[index] === '\n'
      )
    ) {
      index += 1;
    }
  }

  function consume(expected: string): void {
    if (text[index] !== expected) {
      fail();
    }

    index += 1;
  }

  function readString(): string {
    const start = index;

    consume('"');

    while (index < text.length) {
      const character = text[index++];

      if (character === '\\') {
        if (index >= text.length) {
          fail();
        }

        index += 1;
        continue;
      }

      if (character === '"') {
        try {
          return JSON.parse(
            text.slice(start, index),
          ) as string;
        } catch {
          return fail();
        }
      }
    }

    return fail();
  }

  function readObject(depth: number): void {
    consume('{');
    skipWhitespace();

    const keys = new Set<string>();

    if (text[index] === '}') {
      index += 1;
      return;
    }

    while (true) {
      skipWhitespace();

      const key = readString();

      if (keys.has(key)) {
        fail();
      }

      keys.add(key);

      skipWhitespace();
      consume(':');

      readValue(depth + 1);

      skipWhitespace();

      if (text[index] === '}') {
        index += 1;
        return;
      }

      consume(',');
    }
  }

  function readArray(depth: number): void {
    consume('[');
    skipWhitespace();

    if (text[index] === ']') {
      index += 1;
      return;
    }

    while (true) {
      readValue(depth + 1);
      skipWhitespace();

      if (text[index] === ']') {
        index += 1;
        return;
      }

      consume(',');
    }
  }

  const numberPattern =
    /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;

  function readValue(depth: number): void {
    if (depth > AUTH_JSON_POLICY.maxDepth) {
      fail();
    }

    skipWhitespace();

    const character = text[index];

    if (character === '{') {
      readObject(depth);
      return;
    }

    if (character === '[') {
      readArray(depth);
      return;
    }

    if (character === '"') {
      readString();
      return;
    }

    for (const literal of [
      'true',
      'false',
      'null',
    ]) {
      if (text.startsWith(literal, index)) {
        index += literal.length;
        return;
      }
    }

    numberPattern.lastIndex = index;

    const match = numberPattern.exec(text);

    if (!match) {
      fail();
    }

    index = numberPattern.lastIndex;
  }

  skipWhitespace();

  // Authentication request bodies must be objects.
  if (text[index] !== '{') {
    fail();
  }

  readValue(1);

  skipWhitespace();

  if (index !== text.length) {
    fail();
  }
}
