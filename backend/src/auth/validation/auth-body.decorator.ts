import {
  createParamDecorator,
  type ExecutionContext,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  AuthBodyValidationPipe,
  type AuthBodyKind,
} from './auth-body-validation.pipe.js';

const ExtractAuthBody = createParamDecorator(
  (_data: unknown, context: ExecutionContext): unknown => {
    return context
      .switchToHttp()
      .getRequest<Request>()
      .body;
  },
);

export function AuthBody(
  kind: AuthBodyKind,
): ParameterDecorator {
  return ExtractAuthBody(
    undefined,
    new AuthBodyValidationPipe(kind),
  );
}
