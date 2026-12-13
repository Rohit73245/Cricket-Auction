import { Module } from '@nestjs/common';

import { PrismaModule } from '../../prisma.module.js';

import { AuthModule } from '../auth.module.js';

import {
  AccountLookupService,
} from './account-lookup.service.js';

import {
  AccountCreationService,
} from './account-creation.service.js';

import {
  AccountUpdateService,
} from './account-update.service.js';

import {
  UsernameAvailabilityService,
} from './username-availability.service.js';

@Module({
  imports: [
    PrismaModule,
    AuthModule,
  ],
  providers: [
    AccountLookupService,
    AccountCreationService,
    AccountUpdateService,
    UsernameAvailabilityService,
  ],
  exports: [
    AccountLookupService,
    AccountCreationService,
    AccountUpdateService,
    UsernameAvailabilityService,
  ],
})
export class AccountModule {}
