import {
  bootstrapApplication,
} from '@angular/platform-browser';

import { appConfig } from './app/app.config';
import { App } from './app/app';

import {
  prepareVerificationBootstrap,
} from './app/auth/navigation/verification-bootstrap';

function showStartupFailure(): void {
  const root = document.querySelector('app-root');

  if (root !== null) {
    root.textContent =
      'Unable to start the application safely. ' +
      'Please reopen the original email link or visit the home page.';
  }
}

async function startApplication(): Promise<void> {
  const preparation =
    prepareVerificationBootstrap(window);

  if (preparation.kind !== 'READY') {
    // Do not initialize Angular routing with an
    // unconfirmed verification URL cleanup.
    showStartupFailure();
    return;
  }

  const context = preparation.context;

  try {
    await bootstrapApplication(App, {
      ...appConfig,
      providers: [
        ...appConfig.providers,
        context.provider,
      ],
    });
  } catch {
    // Release any unconsumed verification credential.
    context.discard();

    // Never expose raw bootstrap errors that might
    // contain navigation or credential information.
    showStartupFailure();
  }
}

void startApplication();
