import {
  ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import {
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import {
  provideRouter,
  Router,
  UrlSerializer,
} from '@angular/router';

import {
  VerificationUrlSerializer,
} from './auth/navigation/verification-url-serializer';

import {
  VerificationRouter,
} from './auth/navigation/verification-router';

import { LocationStrategy } from '@angular/common';

import {
  VerificationLocationStrategy,
} from './auth/navigation/verification-location-strategy';

import { routes } from './app.routes';
import { authInterceptor } from './auth/http/auth.interceptor';
import { AuthStartupService } from './auth/services/auth-startup.service';

import {
  VerificationNavigationService,
} from './auth/navigation/verification-navigation.service';

import {
  GOOGLE_CLIENT_ID,
  isValidGoogleClientId,
} from './auth/config/google-sdk.config';
import { googleClientEnvironment } from './auth/config/google-client.environment';

export const appConfig: ApplicationConfig = {
  providers: [
    {
      provide: GOOGLE_CLIENT_ID,
      useValue: isValidGoogleClientId(googleClientEnvironment.clientId)
        ? googleClientEnvironment.clientId
        : '',
    },
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes),
    VerificationUrlSerializer,
    {
      provide: UrlSerializer,
      useExisting: VerificationUrlSerializer,
    },
    {
      provide: Router,
      useClass: VerificationRouter,
    },
    {
      provide: LocationStrategy,
      useClass: VerificationLocationStrategy,
    },
    provideHttpClient(
      withInterceptors([authInterceptor]),
    ),
    provideAppInitializer(() => {
      inject(VerificationNavigationService).start();
      inject(AuthStartupService).start();
    }),
  ],
};
