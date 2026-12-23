import {
  ServiceUnavailableException,
} from '@nestjs/common';

import type { Response } from 'express';

import type {
  CoordinatedCredentialCookieService,
} from '../cookies/coordinated-credential-cookie.service.js';

import type {
  InternalCoordinatedLoginResult,
} from '../workflow/coordinated-login-workflow.service.js';

import type {
  OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

export type SessionDeliveryResponse = Pick<
  Response,
  'cookie' | 'getHeader' | 'setHeader' | 'removeHeader'
>;

export function deliverCoordinatedSession(
  response: SessionDeliveryResponse,
  cookies: CoordinatedCredentialCookieService,
  context: OperationFenceProof['context'],
  result: InternalCoordinatedLoginResult,
) {
  let previousHeader:
    ReturnType<Response['getHeader']>;

  let captured = false;

  try {
    const existing = response.getHeader('Set-Cookie');

    previousHeader = Array.isArray(existing)
      ? [...existing]
      : existing;

    captured = true;

    const expiresAt = new Date(result.sessionExpiresAt);

    const publicResult = Object.freeze({
      userId: result.userId,
      sessionId: result.sessionId,
      accessToken: result.accessToken,
      tokenType: result.tokenType,
      expiresIn: result.expiresIn,
      sessionCreatedAt: result.sessionCreatedAt,
      sessionExpiresAt: result.sessionExpiresAt,
      refreshCookieSlot: result.refreshCookieSlot,
      refreshGeneration: result.refreshGeneration.toString(),
      contextRevision: result.contextRevision.toString(),
    });

    cookies.set(
      response,
      'refresh',
      result.refreshCookieSlot,
      result.refreshToken,
      expiresAt,
    );

    cookies.set(
      response,
      'context',
      context.cookieSlot,
      context.credential,
      expiresAt,
    );

    return publicResult;
  } catch {
    if (captured) {
      try {
        if (previousHeader === undefined) {
          response.removeHeader('Set-Cookie');
        } else {
          response.setHeader(
            'Set-Cookie',
            previousHeader,
          );
        }
      } catch {
        // Preserve the generic error boundary.
        // Durable coordinated recovery remains available.
      }
    }

    // Never independently revoke a committed session.
    // Recovery must use its verified operation binding.
    throw new ServiceUnavailableException(
      'Authentication temporarily unavailable. Please try again.',
    );
  }
}
