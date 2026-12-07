import express, {
  type Request,
  type Response,
  type NextFunction,
  type RequestHandler,
} from 'express';

import { HttpException } from '@nestjs/common';

import {
  hasAuthJsonContentType,
} from './auth-content-type.policy.js';

import {
  AUTH_JSON_POLICY,
  assertStrictAuthJson,
} from './auth-json.policy.js';

const ERROR_RESPONSES = Object.freeze({
  400: Object.freeze({
    statusCode: 400,
    message: 'Invalid authentication request.',
    error: 'Bad Request',
  }),

  413: Object.freeze({
    statusCode: 413,
    message: 'Authentication request is too large.',
    error: 'Payload Too Large',
  }),

  415: Object.freeze({
    statusCode: 415,
    message: 'Authentication requests require UTF-8 JSON.',
    error: 'Unsupported Media Type',
  }),

  500: Object.freeze({
    statusCode: 500,
    message: 'Internal server error.',
    error: 'Internal Server Error',
  }),
});

type SafeStatus = keyof typeof ERROR_RESPONSES;

function reject(
  response: Response,
  status: SafeStatus,
): void {
  response.status(status).json(
    ERROR_RESPONSES[status],
  );
}

export function hasSupportedAuthContentEncoding(
  rawHeaders: unknown,
): boolean {
  if (
    !Array.isArray(rawHeaders) ||
    rawHeaders.length % 2 !== 0
  ) {
    return false;
  }

  let encoding: string | undefined;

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

    if (
      name.toLowerCase() !== 'content-encoding'
    ) {
      continue;
    }

    if (encoding !== undefined) {
      return false;
    }

    encoding = value;
  }

  if (encoding === undefined) {
    return true;
  }

  // Permit only printable ASCII and horizontal tabs.
  // Reject controls and non-ASCII before matching.
  if (/[^\x09\x20-\x7E]/.test(encoding)) {
    return false;
  }

  return /^[ \t]*identity[ \t]*$/i.test(encoding);
}

function parserErrorStatus(
  error: unknown,
): SafeStatus {
  if (
    error === null ||
    typeof error !== 'object'
  ) {
    return 500;
  }

  const candidate = error as {
    status?: unknown;
    type?: unknown;
  };

  if (
    candidate.status === 413 &&
    candidate.type === 'entity.too.large'
  ) {
    return 413;
  }

  if (
    candidate.status === 415 &&
    candidate.type === 'encoding.unsupported'
  ) {
    return 415;
  }

  if (
    candidate.status === 400 &&
    (
      candidate.type === 'request.aborted' ||
      candidate.type === 'request.size.invalid'
    )
  ) {
    return 400;
  }

  return 500;
}

export function createAuthJsonMiddleware():
  RequestHandler {
  const parseRaw = express.raw({
    type: () => true,
    limit: AUTH_JSON_POLICY.maxBytes,
    inflate: false,
  });

  return (
    request: Request,
    response: Response,
    next: NextFunction,
  ): void => {
    if (
      !hasAuthJsonContentType(request.rawHeaders) ||
      !hasSupportedAuthContentEncoding(
        request.rawHeaders,
      )
    ) {
      reject(response, 415);
      return;
    }

    parseRaw(
      request,
      response,
      (error?: unknown): void => {
        if (error) {
          reject(
            response,
            parserErrorStatus(error),
          );

          return;
        }

        try {
          const rawBody: unknown = request.body;

          assertStrictAuthJson(rawBody);

          // The policy has already verified that
          // rawBody is a valid UTF-8 JSON buffer.
          request.body = JSON.parse(
            (rawBody as Buffer).toString('utf8'),
          );
        } catch (error) {
          if (error instanceof HttpException) {
            const status = error.getStatus();

            if (status === 400 || status === 413) {
              reject(response, status);
              return;
            }
          }

          reject(response, 500);
          return;
        }

        next();
      },
    );
  };
}
