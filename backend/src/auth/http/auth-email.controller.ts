import {
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';

import type {
  VerifyEmailDto,
  ResendVerificationDto,
} from '../dto/email-verification.dto.js';

import { AuthBody } from '../validation/auth-body.decorator.js';

import { AuthRateLimit } from '../rate-limit/auth-rate-limit.decorator.js';

import { EmailVerificationConsumptionService } from '../token/email-verification-consumption.service.js';

import { AuthEmailRequestQueueService } from '../workflow/auth-email-request-queue.service.js';
import { RESEND_VERIFICATION_RESPONSE } from '../workflow/resend-verification-workflow.service.js';

import { AuthOriginGuard } from './auth-origin.guard.js';

export type VerifyEmailHttpResponse = Readonly<{
  verified: true;
}>;

export type ResendVerificationHttpResponse = Readonly<{
  message: string;
}>;

/**
 * Email verification never creates or rotates sessions.
 * Neither endpoint issues authentication credentials.
 */
@Controller('auth')
@UseGuards(AuthOriginGuard)
export class AuthEmailController {
  constructor(
    @Inject(EmailVerificationConsumptionService)
    private readonly verification: EmailVerificationConsumptionService,

    @Inject(AuthEmailRequestQueueService)
    private readonly emailQueue: AuthEmailRequestQueueService,
  ) {}

  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('verifyEmail')
  async verifyEmail(
    @AuthBody('VERIFY_EMAIL') body: VerifyEmailDto,
  ): Promise<VerifyEmailHttpResponse> {
    const result = await this.verification.consume(body.token);

    if (result?.verified !== true) {
      throw new ServiceUnavailableException(
        'Authentication temporarily unavailable. Please try again.',
      );
    }

    return Object.freeze({
      verified: true,
    });
  }

  @Post('resend-verification')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('resendVerification')
  async resendVerification(
    @AuthBody('RESEND_VERIFICATION')
    body: ResendVerificationDto,
  ): Promise<ResendVerificationHttpResponse> {
    try {
      this.emailQueue.enqueue('RESEND_VERIFICATION', body.email);
    } catch {
      // Never expose admission failures or account-dependent outcomes.
    }

    // Never serialize internal workflow outcomes.
    return Object.freeze({
      message: RESEND_VERIFICATION_RESPONSE.message,
    });
  }
}
