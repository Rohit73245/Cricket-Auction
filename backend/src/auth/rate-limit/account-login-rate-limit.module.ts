import { Module } from '@nestjs/common';

import { PrismaModule } from '../../prisma.module.js';

import {
  AccountLoginReservationService,
} from './account-login-reservation.service.js';

import {
  AccountLoginFailureService,
} from './account-login-failure.service.js';

import {
  AccountLoginReleaseService,
} from './account-login-release.service.js';

@Module({
  imports: [PrismaModule],
  providers: [
    AccountLoginReservationService,
    AccountLoginFailureService,
    AccountLoginReleaseService,
  ],
  exports: [
    AccountLoginReservationService,
    AccountLoginFailureService,
    AccountLoginReleaseService,
  ],
})
export class AccountLoginRateLimitModule {}
