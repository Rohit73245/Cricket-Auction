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
import { provideRouter } from '@angular/router';

import { routes } from './app.routes';
import { authInterceptor } from './auth/http/auth.interceptor';
import { AuthStartupService } from './auth/services/auth-startup.service';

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
    provideHttpClient(
      withInterceptors([authInterceptor]),
    ),
    provideAppInitializer(() => {
      inject(AuthStartupService).start();
    }),
  ],
};
