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

@Module({
  imports: [
    PrismaModule,
    AuthModule,
  ],
  providers: [
    AccountLookupService,
    AccountCreationService,
    AccountUpdateService,
  ],
  exports: [
    AccountLookupService,
    AccountCreationService,
    AccountUpdateService,
  ],
})
export class AccountModule {}
