import 'dotenv/config';
import { ConsoleLogger, Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { AUTH_CONFIG } from './config/auth-config.module.js';
import {
  AuthConfigurationError,
  parseAuthConfig,
  type AuthConfig,
} from './config/auth.config.js';
import { createHttpCorsOptions } from './auth/http/http-cors.config.js';
import {
  createAuthJsonRoutesMiddleware,
} from './auth/validation/auth-json-routes.middleware.js';
import {
  authNoStoreMiddleware,
} from './auth/http/auth-no-store.middleware.js';
import { AppModule } from './app.module.js';

const STARTUP_TIMEOUT_MS = 15000;
const STARTUP_CLEANUP_TIMEOUT_MS = 5000;

type StartupStage =
  | 'configuration'
  | 'initialization'
  | 'listener';

async function cleanupFailedStartup(
  app: NestExpressApplication,
): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;

  try {
    await Promise.race([
      app.close(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          reject(new Error('Startup cleanup timed out.'));
        }, STARTUP_CLEANUP_TIMEOUT_MS);
      }),
    ]);
  } catch {
    console.error(
      '[Startup] Application cleanup did not complete.',
    );
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
  }
}

async function bootstrap(): Promise<void> {
  let app: NestExpressApplication | undefined;
  let stage: StartupStage = 'configuration';
  let startupTimedOut = false;

  // Bound asynchronous startup, including stalled
  // database readiness queries.
  const startupWatchdog = setTimeout(() => {
    startupTimedOut = true;

    Logger.overrideLogger(false);

    console.error(
      '[Startup] Application startup deadline exceeded.',
    );

    // Guarantee termination even if cleanup stalls.
    const forcedExit = setTimeout(() => {
      process.exit(1);
    }, STARTUP_CLEANUP_TIMEOUT_MS);

    void (async () => {
      try {
        if (app !== undefined) {
          await cleanupFailedStartup(app);
        }
      } finally {
        clearTimeout(forcedExit);
        process.exit(1);
      }
    })();
  }, STARTUP_TIMEOUT_MS);

  try {
    // Validate authentication configuration before
    // initializing framework providers.
    parseAuthConfig(process.env);

    stage = 'initialization';

    // Prevent framework startup errors from printing
    // raw exceptions or confidential configuration.
    app = await NestFactory.create<NestExpressApplication>(
      AppModule,
      {
        abortOnError: false,
        logger: false,
      },
    );

    if (startupTimedOut) {
      return;
    }

    const config = app.get<AuthConfig>(AUTH_CONFIG);

    // Trust only the directly connected client address.
    app.set('trust proxy', false);

    app.setGlobalPrefix('api/v1');

    app.enableShutdownHooks();

    // Protect authentication responses before CORS,
    // body parsing, guards and controller execution.
    app.use(authNoStoreMiddleware);

    app.enableCors(createHttpCorsOptions(config));

    app.use(cookieParser());

    // Inspect authentication JSON before NestJS installs
    // its default body parsers during initialization.
    app.use(createAuthJsonRoutesMiddleware());

    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );

    await app.init();

    if (startupTimedOut) {
      return;
    }

    stage = 'listener';

    await app.listen(config.port);

    if (startupTimedOut) {
      return;
    }

    clearTimeout(startupWatchdog);

    // Restore normal framework logging only after
    // successful initialization and listener startup.
    app.useLogger(
      new ConsoleLogger({
        logLevels: [
          'log',
          'error',
          'warn',
          'debug',
          'verbose',
          'fatal',
        ],
      }),
    );

    Logger.log(
      `Cricket Auction API is ready on port ${config.port}.`,
      'Bootstrap',
    );
  } catch (error: unknown) {
    clearTimeout(startupWatchdog);

    // The watchdog owns termination after timeout.
    if (startupTimedOut) {
      return;
    }

    Logger.overrideLogger(false);

    if (
      stage === 'configuration'
      && error instanceof AuthConfigurationError
    ) {
      console.error(
        '[Startup] Invalid authentication configuration. Check the required environment settings.',
      );
    } else if (stage === 'listener') {
      console.error(
        '[Startup] Unable to start the HTTP listener.',
      );
    } else {
      console.error(
        '[Startup] Application initialization failed.',
      );
    }

    if (app !== undefined) {
      await cleanupFailedStartup(app);
    }

    process.exit(1);
  }
}

void bootstrap();
