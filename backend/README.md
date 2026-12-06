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

Configure DATABASE_URL in a local .env file using your
PostgreSQL database credentials.

Never commit the .env file or real credentials.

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

    npm test
    npm run test:e2e
    npm run test:cov

Use an appropriate isolated test database for tests
that modify database records.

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
