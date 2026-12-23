import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  CoordinatedGoogleAuthenticationWorkflowService,
  CoordinatedGoogleEnrollmentWorkflowService,
} from '../workflow/coordinated-google-authentication-workflow.service.js';

import {
  CoordinatedCredentialCookieService,
} from '../cookies/coordinated-credential-cookie.service.js';

import {
  CoordinatedHttpCredentialService,
} from './coordinated-http-credential.service.js';

import {
  deliverCoordinatedSession,
  type SessionDeliveryResponse,
} from './coordinated-session-delivery.policy.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

type CookieRequest = Pick<Request, 'headers' | 'cookies'>;

@Injectable()
export class CoordinatedHttpGoogleAuthenticationService {
  private readonly credentials =
    new BrowserContextCredentialService();

  constructor(
    private readonly authentication:
      CoordinatedGoogleAuthenticationWorkflowService,
    private readonly enrollment:
      CoordinatedGoogleEnrollmentWorkflowService,
    private readonly proofs: CoordinatedHttpCredentialService,
    private readonly cookies: CoordinatedCredentialCookieService,
  ) {}

  async authenticate(
    request: CookieRequest,
    response: SessionDeliveryResponse,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
    challengeSlot: unknown,
    nonce: unknown,
    credential: unknown,
  ) {
    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      'GOOGLE_LOGIN',
    );

    const binding = this.cookies.read(
      request,
      'challenge',
      challengeSlot,
    );

    if (binding === null) {
      throw new UnauthorizedException(
        'Invalid authentication credentials.',
      );
    }

    const result = await this.authentication.authenticate(
      credential,
      nonce,
      binding,
      challengeSlot,
      proof,
    );

    if (result.status === 'AUTHENTICATED') {
      return Object.freeze({
        status: 'AUTHENTICATED' as const,
        session: deliverCoordinatedSession(
          response,
          this.cookies,
          proof.context,
          result.session,
        ),
      });
    }

    if (result.status !== 'REGISTRATION_REQUIRED') {
      throw this.unavailable();
    }

    const handoff = result.enrollment;

    let previousHeader:
      ReturnType<SessionDeliveryResponse['getHeader']>;

    let captured = false;

    try {
      if (
        !this.credentials.isValidCookieSlot(
          handoff.recoveryCookieSlot,
        ) ||
        !this.credentials.isValidCookieSlot(
          handoff.enrollmentCookieSlot,
        ) ||
        handoff.recoveryCookieSlot === handoff.enrollmentCookieSlot
      ) {
        throw this.unavailable();
      }

      const operationExpiry = new Date(
        handoff.operationExpiresAt,
      );

      const enrollmentExpiry = new Date(
        handoff.enrollmentExpiresAt,
      );

      if (
        !Number.isFinite(operationExpiry.getTime()) ||
        !Number.isFinite(enrollmentExpiry.getTime()) ||
        enrollmentExpiry.getTime() > operationExpiry.getTime()
      ) {
        throw this.unavailable();
      }

      const publicResult = Object.freeze({
        status: 'REGISTRATION_REQUIRED' as const,
        enrollment: Object.freeze({
          operationId: handoff.operationId,
          operationSlot: handoff.recoveryCookieSlot,
          operationExpiresAt: operationExpiry.toISOString(),
          enrollmentSlot: handoff.enrollmentCookieSlot,
          enrollmentExpiresAt: enrollmentExpiry.toISOString(),
          token: handoff.token,
          fullName: handoff.fullName,
        }),
      });

      const existing = response.getHeader('Set-Cookie');

      previousHeader = Array.isArray(existing)
        ? [...existing]
        : existing;

      captured = true;

      this.cookies.set(
        response,
        'operation',
        handoff.recoveryCookieSlot,
        handoff.recoveryCredential,
        operationExpiry,
      );

      this.cookies.set(
        response,
        'enrollment',
        handoff.enrollmentCookieSlot,
        handoff.browserBinding,
        enrollmentExpiry,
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
          // Durable recovery remains authoritative.
        }
      }

      throw this.unavailable();
    }
  }

  async completeEnrollment(
    request: CookieRequest,
    response: SessionDeliveryResponse,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
    enrollmentSlot: unknown,
    token: unknown,
    fullName: unknown,
    username: unknown,
  ) {
    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      'GOOGLE_ENROLLMENT',
    );

    const binding = this.cookies.read(
      request,
      'enrollment',
      enrollmentSlot,
    );

    if (binding === null) {
      throw new UnauthorizedException(
        'Invalid authentication credentials.',
      );
    }

    const result = await this.enrollment.complete(
      token,
      binding,
      fullName,
      username,
      enrollmentSlot,
      proof,
    );

    return deliverCoordinatedSession(
      response,
      this.cookies,
      proof.context,
      result,
    );
  }

  async continueEnrollment(
    request: CookieRequest,
    response: SessionDeliveryResponse,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
  ) {
    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      'GOOGLE_ENROLLMENT',
    );

    const result = await this.enrollment.continueSession(
      proof,
    );

    return deliverCoordinatedSession(
      response,
      this.cookies,
      proof.context,
      result,
    );
  }

  private unavailable(): ServiceUnavailableException {
    return new ServiceUnavailableException(
      'Google authentication is temporarily unavailable.',
    );
  }
}
