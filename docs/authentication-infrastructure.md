# Authentication Infrastructure

Date: 2026-12-06

Checkpoint: Step 1230.26.3

Foundation commit: 9602915

## Scope

Authentication infrastructure for the auction-only
Cricket Auction Website.

The first release targets IPL 2026 Existing League.
Match simulation is outside the approved scope.

This checkpoint establishes reusable security services.
It does not implement complete user authentication.

## Configuration

Authentication configuration is parsed and validated
before application startup.

Configuration is provided through AUTH_CONFIG and
AuthConfigModule.

The validated configuration is immutable.

| Setting | Local or approved default |
| --- | --- |
| NODE_ENV | development |
| PORT | 3000 |
| FRONTEND_URL | http://localhost:4200 |
| AUTH_JWT_SECRET | Unique 128-character hexadecimal secret |
| AUTH_JWT_ISSUER | cricket-auction-api |
| AUTH_JWT_AUDIENCE | cricket-auction-web |
| AUTH_ACCESS_TOKEN_TTL_SECONDS | 900 |
| AUTH_REFRESH_TOKEN_TTL_SECONDS | 2592000 |
| AUTH_EMAIL_VERIFICATION_TTL_SECONDS | 86400 |
| AUTH_PASSWORD_RESET_TTL_SECONDS | 900 |
| AUTH_COOKIE_SECURE | false locally; true in production |

DATABASE_URL remains required for database connectivity.

Google and SMTP settings are optional until configured.
Partial SMTP configuration is rejected.

Production frontend configuration requires HTTPS.

The example environment contains no real signing secret
or database credentials.

The private local environment is Git-ignored and has
file permissions 600.

## Access tokens

AccessTokenService implements HS256 signing and strict
verification.

- Signing key is decoded from hexadecimal.
- Issuer and audience are enforced.
- User, session and token identifiers use UUIDv4.
- Token type is explicitly access.
- Expiration and issuance timestamps are validated.
- Unexpected claims and malformed tokens are rejected.
- Invalid tokens produce a uniform unauthorized response.
- Verified token information is immutable.

Access tokens are not yet checked against active database
sessions. Frontend memory storage is a future task.

## Refresh cookies

Cookie name: cricket_auction_refresh

Cookie path: /api/v1/auth

- HttpOnly enabled.
- SameSite=Lax.
- Secure controlled by validated environment configuration.
- No Domain attribute.
- No signed-cookie mode.
- Expiration is bounded by remaining session lifetime.
- Cookie clearing uses matching cookie attributes.
- Duplicate and malformed target cookies are rejected.
- Raw and parsed cookie values must agree.

Actual refresh token generation, hashing, rotation and
revocation are not implemented in this checkpoint.

## Trusted origin and CORS

AuthOriginGuard enforces the exact configured frontend
origin for protected authentication operations.

Missing, duplicate and untrusted origins are rejected.

HTTP CORS permits the configured origin and credentials.

Allowed methods:

    GET POST PUT PATCH DELETE OPTIONS

Allowed request headers:

    Content-Type Authorization

Exposed response headers:

    Retry-After
    X-RateLimit-Limit
    X-RateLimit-Remaining
    X-RateLimit-Reset

Untrusted origins receive no CORS authorization.

CORS is not authentication and does not block all direct
non-browser requests.

Socket.IO authorization is outside this checkpoint.

## Authentication rate limiting

Rate limiting is route-specific rather than global.

Approved per-IP policy:

| Operation | Requests | Window |
| --- | ---: | --- |
| Registration | 20 | 15 minutes |
| Login | 50 | 15 minutes |
| Google authentication | 50 | 15 minutes |
| Forgot password | 15 | 15 minutes |
| Reset password | 20 | 15 minutes |
| Resend verification | 15 | 15 minutes |
| Verify email | 30 | 15 minutes |
| Refresh | 120 | 1 minute |

The guard normalizes IPv4 and IPv6 addresses, including
IPv4-mapped IPv6 addresses.

IPv6 addresses are grouped by /64 except the loopback
address.

Untrusted forwarding headers are ignored.

Express trust proxy is disabled for local development.

Rate-limited requests receive a generic HTTP 429 response
and retry information.

The local implementation uses process-local storage.
Limits expire automatically and reset on process restart.

The rate-limit guard is not installed globally.

Existing auction viewing, setup, bidding and Socket.IO
operations are not subject to these authentication limits.

### Approved future account and session limits

| Operation | Limit | Window |
| --- | ---: | --- |
| Failed login per account | 10 | 15 minutes |
| Forgot password per account | 3 | 15 minutes |
| Reset password per account | 5 | 15 minutes |
| Resend verification per account | 3 | 15 minutes |
| Verify email per account | 10 | 15 minutes |
| Refresh per session | 30 | 1 minute |

Approved email cooldown: 60 seconds.

These account and session limits and the email cooldown
are not yet enforced by actual authentication services.

No permanent lockout or automatic logout is intended
solely because a rate limit is exceeded.

### Concurrency verification

Concurrent HTTP tests used a dedicated HTTP agent with
a maximum of 64 active client sockets and no retries.

The refresh concurrency scenario submitted 130 requests:
120 accepted and 10 rate limited.

Unrestricted simultaneous 130-socket operation was not
successfully verified in the local environment.

Direct storage tests verified expiry, rejection behavior,
rolling windows, isolation and cleanup.

Separate direct storage concurrency was not tested.

Production shared storage and trusted proxy design
remain pending.

## Safe application startup

The application validates configuration before creating
the Nest application.

Startup logging is suppressed during initialization to
avoid exposing raw startup exceptions.

Startup errors are reported using sanitized messages.

The Prisma PostgreSQL adapter uses a five-second
connection timeout.

Prisma initialization performs a database connection
and SELECT 1 readiness query.

The asynchronous startup watchdog is 15 seconds.

Failed startup cleanup is bounded by five seconds.

Normal logging is restored using an explicit ConsoleLogger
after successful HTTP listener initialization.

Nest shutdown hooks are enabled.

The startup watchdog does not protect against a blocked
JavaScript event loop and is not a general SQL query
execution timeout.

Comprehensive runtime log redaction remains unverified.

## Verification results

| Regression category | Tests passed |
| --- | ---: |
| Existing backend functionality | 372 |
| Authentication infrastructure | 798 |
| Backend total | 1170 |
| Frontend total | 256 |
| Combined regression | 1426 |

Backend suites: 24.

Frontend suites: 18.

Both production builds and TypeScript verification passed.

Additional verification, reported separately:

| Category | Passed |
| --- | ---: |
| Application E2E tests | 2/2 |
| Healthy startup and shutdown checks | 26/26 |
| Configuration and startup failure scenarios | 16/16 |
| Stalled database handshake checks | 8/8 |
| Startup watchdog checks | 12/12 |
| Listener and cleanup checks | 48/48 |
| Actual HTTP CORS checks | 40/40 |

These categories include different types of tests and
assertions. They must not be interpreted as an additional
uniform automated regression test count.

Listener failure tests used isolated lifecycle fixtures.
Healthy startup used an actual isolated PostgreSQL database.

The isolated database contained all 27 migrations and
was removed after verification.

## Database integrity

Final verification confirmed:

- All 27 successful migrations remain applied.
- One historical rolled-back migration remains preserved.
- Zero unfinished migrations.
- All 14 application tables remain present.
- All ten original table fingerprints match the foundation.
- All 1,623 original records remain preserved.
- All four authentication tables remain empty.
- Prisma schema validation and migration status passed.
- The original database was not reset.

## Remaining implementation

- Authentication DTOs and account services.
- Registration and Argon2id password hashing.
- Login and database-backed session validation.
- Refresh token rotation, replay protection and logout.
- Email verification and password recovery.
- Google identity verification and safe account linking.
- Account and session rate-limit enforcement.
- Email cooldown enforcement.
- Profile management.
- Frontend authentication pages, service and guards.
- Participant and Socket.IO authorization.
- Production HTTPS, shared storage and security assessment.

The three previously verified high-severity dependency
audit findings remain open. No new audit is claimed here.

Full backup restoration remains untested.

This checkpoint does not establish production readiness.

## Backend authentication activation

The production AppModule imports AuthHttpModule,
AuthSchemaReadinessModule, GoogleChallengeCleanupModule,
and GoogleEnrollmentCleanupModule.

Authentication schema readiness is checked during module
initialization, before successful application startup.
The readiness service executes nine zero-row database
queries covering the required authentication tables
and columns. Database probe failures are converted into
a sanitized authentication schema readiness error.

These probes verify required table and column availability
and read access. They do not independently verify every
database constraint, index, migration record, or write
permission.

The production application exposes twelve authentication
HTTP endpoints under the existing /api/v1/auth prefix:

- POST /register
- POST /login
- POST /refresh
- POST /logout
- GET /me
- POST /verify-email
- POST /resend-verification
- POST /forgot-password
- POST /reset-password
- POST /google/challenge
- POST /google/login
- POST /google/enrollment

Existing origin validation, strict request validation,
authentication response cache controls, rate limits,
session policies, and credential protections remain
in effect.

The account login, Google challenge, and Google enrollment
cleanup schedulers are included in the production module
graph alongside the existing auction scheduler.
Their existing graceful shutdown behavior is preserved.

Activation verification on 11 December 2026 included:

- Authentication schema readiness unit and lifecycle tests.
- Production module graph and startup failure tests.
- Actual SIGTERM shutdown verification.
- 441 passing targeted scheduler regression tests.
- Actual startup rejection against an incomplete schema.
- Successful isolated deployment of all 31 migrations.
- Successful actual HTTP activation with 15 smoke checks.
- Working database backup and additive migration deployment.
- Existing application data fingerprint verification.
- Comparison of new authentication columns, constraints,
  and indexes against the isolated database.

The working database and isolated activation test database
both reached 31 successfully applied migrations.

The working database archive passed checksum, inventory,
and decoding verification. Full archive restoration was
not independently tested during this activation step.

The HTTP smoke checks verify endpoint availability,
untrusted-origin rejection, unauthenticated access rejection,
and invalid-request handling. They do not replace complete
credential-based authentication workflow testing.

Authentication activation does not introduce a global
authentication guard for existing auction endpoints.
Participant authorization and frontend authentication
integration remain separate development milestones.
