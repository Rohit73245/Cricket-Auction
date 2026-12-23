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
  ForgotPasswordDto,
  ResetPasswordDto,
} from '../dto/password-recovery.dto.js';

import { AuthBody } from '../validation/auth-body.decorator.js';

import { AuthRateLimit } from '../rate-limit/auth-rate-limit.decorator.js';

import { AuthEmailRequestQueueService } from '../workflow/auth-email-request-queue.service.js';

import { PasswordResetConsumptionService } from '../token/password-reset-consumption.service.js';

import { AuthOriginGuard } from './auth-origin.guard.js';

export type ForgotPasswordHttpResponse = Readonly<{
  message: string;
}>;

export type ResetPasswordHttpResponse = Readonly<{
  reset: true;
}>;

const FORGOT_RESPONSE: ForgotPasswordHttpResponse = Object.freeze({
  message:
    'If an eligible account exists, a password reset email will be sent.',
});

/**
 * Password recovery never issues authentication credentials.
 *
 * Public email requests use bounded asynchronous admission.
 * Deployment still requires timing and delivery verification.
 */
@Controller('auth')
@UseGuards(AuthOriginGuard)
export class AuthPasswordRecoveryController {
  constructor(
    @Inject(AuthEmailRequestQueueService)
    private readonly emailQueue: AuthEmailRequestQueueService,

    @Inject(PasswordResetConsumptionService)
    private readonly resetConsumption: PasswordResetConsumptionService,
  ) {}

  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('forgotPassword')
  async forgotPassword(
    @AuthBody('FORGOT_PASSWORD') body: ForgotPasswordDto,
  ): Promise<ForgotPasswordHttpResponse> {
    try {
      this.emailQueue.enqueue('FORGOT_PASSWORD', body.email);
    } catch {
      // Preserve the generic response on admission failure.
    }

    return FORGOT_RESPONSE;
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('resetPassword')
  async resetPassword(
    @AuthBody('RESET_PASSWORD') body: ResetPasswordDto,
  ): Promise<ResetPasswordHttpResponse> {
    const result = await this.resetConsumption.consume(
      body.token,
      body.password,
      body.confirmPassword,
    );

    if (result?.reset !== true) {
      throw new ServiceUnavailableException(
        'Authentication temporarily unavailable. Please try again.',
      );
    }

    return Object.freeze({
      reset: true,
    });
  }
}
