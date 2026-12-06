# Cricket Auction Backend

NestJS and TypeScript backend for the multiplayer
Cricket Auction Website.

Version 1 focuses on cricket auctions without match simulation.
The initial release targets IPL 2026 Existing League mode.

## Technology stack

- NestJS
- TypeScript
- PostgreSQL
- Prisma ORM
- Socket.IO
- Vitest

Authentication dependencies are installed as part of ongoing
account and participant implementation. Installation does not
mean authentication features are complete.

## Local setup

The current development environment uses Node.js 26.8.1
and npm 11.19.0.

Install dependencies from the committed lockfile:

    npm ci

For a new environment only, create a private environment
file from the example:

    cp .env.example .env
    chmod 600 .env

Do not overwrite an existing working .env file.

Configure DATABASE_URL using the intended PostgreSQL
database credentials.

Generate a unique authentication signing secret locally:

    openssl rand -hex 64

Store the generated value privately as AUTH_JWT_SECRET.
Never share or commit the generated secret.

Review all settings in .env.example. The local frontend
origin is http://localhost:4200 and the backend port is
3000.

Local HTTP development uses AUTH_COOKIE_SECURE=false.
Production requires HTTPS and secure cookies.

Google and SMTP configuration may remain unset until
their respective features are implemented and configured.

The application validates authentication configuration
before starting its HTTP listener.

Never commit .env, credentials or real authentication
tokens.

See [Authentication Infrastructure](../docs/authentication-infrastructure.md)
for configuration, JWT, cookie, origin protection,
rate limiting and startup behavior.

## Database

Validate the Prisma schema:

    npx prisma validate

Inspect migration status:

    npx prisma migrate status

Generate the Prisma client:

    npx prisma generate

Open Prisma Studio:

    npx prisma studio

Review migrations before applying them. Do not reset
a database containing important development or auction data.

## Development

    npm run start:dev

Default local API: http://localhost:3000/api/v1

## Build

    npm run build

## Production start

After building and configuring the required environment:

    npm run start:prod

## Testing

Backend regression:

    npx vitest run

TypeScript verification:

    npx tsc --noEmit

Application E2E tests:

    npm run test:e2e

Coverage:

    npm run test:cov

Use a separately created and migrated test database for
database-backed E2E tests. Verify the target database
before running the tests.

Do not point database-mutating tests at the working
auction database.

Frontend regression must use the Angular CLI runner
from the frontend directory:

    npm test -- --watch=false

Direct frontend Vitest execution does not provide the
required Angular test initialization.

## Dependency security

See [Dependency Security Record](../docs/dependency-security.md)
for known vulnerabilities, dependency overrides, installation
script approvals and pending security verification.

## Deployment

The production hosting platform has not been finalized.

Deployment requires separate environment configuration,
database migration planning, HTTPS, security verification
and production readiness testing.

Unused NestJS Mau deployment tooling has been removed.
