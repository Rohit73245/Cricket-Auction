import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AuthModule } from './auth/auth.module.js';

import { AuctionsModule } from './auctions/auctions.module.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaModule } from './prisma.module.js';
import { PlayersModule } from './players/players.module.js';
import { SeasonConfigModule } from './season-config/season-config.module.js';

import { AuthSchemaReadinessModule } from './auth/auth-schema-readiness.module.js';
import { AuthHttpModule } from './auth/http/auth-http.module.js';
import { CoordinatedHttpModule } from './auth/http/coordinated-http.module.js';
import { GoogleChallengeCleanupModule } from './auth/google/google-challenge-cleanup.module.js';
import { GoogleEnrollmentCleanupModule } from './auth/google/google-enrollment-cleanup.module.js';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    PrismaModule,
    AuctionsModule,
    PlayersModule,
    SeasonConfigModule,
    AuthModule,
    AuthSchemaReadinessModule,
    AuthHttpModule,
    CoordinatedHttpModule,
    GoogleChallengeCleanupModule,
    GoogleEnrollmentCleanupModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}