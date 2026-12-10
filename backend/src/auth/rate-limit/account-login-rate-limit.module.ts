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

import {
  AccountLoginCleanupService,
} from './account-login-cleanup.service.js';

import {
  AccountLoginCleanupScheduler,
} from './account-login-cleanup.scheduler.js';

@Module({
  imports: [PrismaModule],
  providers: [
    AccountLoginCleanupService,
    AccountLoginCleanupScheduler,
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
