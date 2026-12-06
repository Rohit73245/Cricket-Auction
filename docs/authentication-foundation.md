# Authentication Database Foundation

Date: 2026-12-06

Development checkpoint: Step 1230.26.2

## Scope

This checkpoint establishes the database and dependency
foundation for user authentication in the Cricket Auction
Website.

The first release remains focused on IPL 2026 Existing
League auctions.

Match simulation is outside the approved Version 1 scope.

Authentication functionality itself is not yet complete.

## Approved authentication architecture

- Full name, unique username and email address.
- Username length: 3 to 20 characters.
- Username characters: ASCII letters, digits,
  underscore, period and hyphen.
- Case-insensitive username uniqueness.
- Normalized unique email addresses.
- Password and confirm-password registration fields.
- Password length: 8 to 128 characters.
- Argon2id password hashing.
- Google sign-in with username selection for new users.
- Email verification before creating an auction or
  joining as a team owner.
- Access token lifetime: 15 minutes.
- Refresh session lifetime: 30 days.
- Email verification token lifetime: 24 hours.
- Password reset token lifetime: 15 minutes.
- Multiple device sessions.
- Individual session revocation and logout-all support.

These are approved implementation requirements, not
claims that the authentication service is operational.

## Database models

### User

Stores the account identity and profile:

- UUID primary key.
- Full name.
- Display username.
- Unique normalized username.
- Unique normalized email.
- Nullable password hash.
- Nullable email verification timestamp.
- Creation and update timestamps.

Nullable password hashes support Google-only accounts.

### AuthSession

Stores authentication session state:

- UUID primary key.
- User foreign key.
- Unique refresh token hash.
- Expiration timestamp.
- Nullable revocation timestamp.
- Last-used timestamp.
- Creation and update timestamps.

Multiple sessions per user are supported.

### AuthIdentity

Stores external identity associations:

- UUID primary key.
- User foreign key.
- Authentication provider.
- External provider user identifier.
- Creation and update timestamps.

The provider and external user identifier combination
is unique.

GOOGLE is the currently defined provider.

Safe account-linking policy must be enforced by the
future authentication service.

### AuthToken

Stores temporary authentication token state:

- UUID primary key.
- User foreign key.
- Unique token hash.
- Token purpose.
- Expiration timestamp.
- Nullable used timestamp.
- Creation timestamp.

Supported purposes:

- EMAIL_VERIFICATION
- PASSWORD_RESET

Expiration and single-use enforcement require
application-level implementation.

## Database constraints

- Username format enforced by PostgreSQL CHECK.
- Username normalization enforced by PostgreSQL CHECK.
- Email normalization and nonempty storage enforced
  by PostgreSQL CHECK.
- Normalized username and email uniqueness.
- Refresh token hash uniqueness.
- External provider identity uniqueness.
- Authentication token hash uniqueness.
- Three foreign keys referencing User.
- ON DELETE CASCADE and ON UPDATE CASCADE.

The schema does not establish a user-facing account
deletion or UUID modification feature.

Full email format validation remains an application
responsibility.

## Migration

Migration:
20261205214440_add_authentication_models

SHA-256:
7ff27b223eefdf762f6c561ce534cf8da13ef437b36d2319a9f811cc62d140e9

The migration adds four authentication tables and
two authentication enums.

All existing auction models and enums are preserved.

Database verification:

- 14 application tables.
- 27 successful migrations.
- One historical rolled-back migration.
- Zero unfinished migrations.
- No detected Prisma schema difference.
- All ten original application table fingerprints
  unchanged.
- All 1,623 original application records preserved.
- All four authentication tables empty after testing.

## Authentication dependencies

| Dependency | Version |
| --- | --- |
| @nestjs/jwt | 12.0.5 |
| @nestjs/throttler | 6.8.0 |
| argon2 | 0.45.2 |
| cookie-parser | 1.4.7 |
| google-auth-library | 11.3.4 |
| nodemailer | 10.6.3 |
| @types/cookie-parser | 1.4.10 |
| @types/nodemailer | 8.0.2 |
| prisma | 7.10.1 |
| @prisma/client | 7.10.1 |
| @prisma/adapter-pg | 7.10.1 |

See dependency-security.md for the remaining audit
findings and dependency maintenance requirements.

## Verification results

| Category | Passed |
| --- | ---: |
| Backend automated regression tests | 372/372 |
| Frontend automated regression tests | 256/256 |
| Username and email database checks | 16/16 |
| Session, identity and token checks | 20/20 |
| Foreign key and cascade checks | 15/15 |
| Prisma transactional CRUD checks | 22/22 |
| Total | 701/701 |

The total consists of 628 automated application tests
and 73 manually executed database integration checks.

All temporary authentication records were rolled back.

Backend and frontend production builds passed without
reported warnings or errors.

HTTP availability was verified for the backend,
frontend and Prisma Studio.

Existing auctions and player API responses contained
36 and 542 records respectively.

HTTP availability does not establish complete
browser or authentication functionality.

## Security implementation requirements

- Keep access tokens in browser memory.
- Store refresh tokens in appropriately configured
  HttpOnly cookies.
- Store token hashes rather than raw refresh,
  verification or password reset tokens.
- Enforce token expiration and revocation.
- Implement atomic refresh token rotation.
- Define replay detection and concurrent refresh
  handling before implementing session renewal.
- Enforce safe Google account linking.
- Implement rate limiting and origin/CSRF protections.
- Prevent credential exposure through logs or responses.
- Require HTTPS and secure cookie configuration
  in production.
- Keep credentials outside version control.

The existing session model stores the current refresh
token hash. Additional design or schema changes may
be required for robust replay detection.

## Remaining implementation

- Authentication configuration and environment validation.
- Authentication module and DTOs.
- Registration and password hashing.
- Login and access token issuance.
- Refresh sessions and logout.
- Email verification and password recovery.
- Google sign-in and username completion.
- Profile management.
- Frontend authentication pages, service and guards.
- Authenticated participant and Socket.IO authorization
  in the appropriate subsequent checkpoint.

No global HOST or OWNER role is introduced in this
database foundation. Auction-specific roles and
permissions belong to the participant checkpoint.

## Foundation checkpoint closure

The foundation checkpoint was committed and remotely
verified at:

    9602915b66f15cac3b86347b10a84844a1338637

Commit message:

    Add authentication database foundation and security dependencies

Corrected verification evidence counts:

| Evidence category | Count |
| --- | ---: |
| Original evidence manifests | 11 |
| Original checksum entries | 39 |
| Original unique evidence files | 39 |
| Copied evidence manifests | 10 |
| Copied checksum entries | 28 |
| Copied unique evidence files | 28 |
| Final backup checksum entries | 57 |

These counts supersede the earlier estimate of 37
original evidence checksum entries.

Historical backup evidence remains unchanged.

The subsequent authentication infrastructure checkpoint
is documented in authentication-infrastructure.md.

Final database verification at Step 1230.26.3.8.6.2
confirmed that all ten original table fingerprints
still match the foundation baseline, all 1,623 original
records remain preserved, and all four authentication
tables remain empty.
