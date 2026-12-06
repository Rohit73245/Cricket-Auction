# Dependency Security Record

## Review checkpoint

- Checkpoint: Step 1230.26.2.3
- Review date: 2026-12-06
- Scope: Backend authentication dependency preparation
- Baseline Git commit: f73ac0d

## Audit results

| Stage | Total findings | Production findings |
|---|---:|---:|
| Initial authentication installation | 14 | 7 |
| Compatible security updates | 10 | 3 |
| Removal of unused NestJS Mau tooling | 5 | 3 |
| Targeted Minimatch override | 3 | 3 |

The remaining three high-severity findings are associated
with one underlying Effect vulnerability and its dependent
Prisma packages.

## Dependency remediation

- cross-spawn updated to 7.1.2.
- engine.io updated to 6.6.13.
- ws updated to 8.23.1.
- socket.io-adapter updated to 2.5.9.
- Unused @nestjs/mau deployment tooling removed.
- Vulnerable tmp and undici dependency chains removed.
- Minimatch updated to 11.0.10 using a scoped npm override.
- NestJS CLI retained at 12.0.15.

## Temporary dependency override

Minimatch 11.0.10 is overridden specifically under
@nestjs/cli.

Review this override when upgrading NestJS CLI.
Remove it when upstream provides a suitable patched
version and regression tests pass.

## Outstanding security finding

Status: OPEN.

Dependency chain:

    prisma@7.10.1
      -> @prisma/config@7.10.1
      -> effect@3.20.0

Advisory: GHSA-7589-6fvf-x4pw

https://github.com/advisories/GHSA-7589-6fvf-x4pw

The advisory concerns regular expression denial of service
in Effect Schema.TemplateLiteral.

The audit reports three high-severity findings across
the affected dependency chain.

A compatible patched Effect version matching ^3.23.0
was not available during the review.

The forced npm remediation proposes downgrading Prisma
to 6.12.0. This was rejected because it would introduce
breaking changes to the existing Prisma 7 architecture.

Prisma 8 release candidates were not adopted.

Application-level exploitability has not been established.
These findings must not be treated as resolved or harmless.

Before public deployment:

- Recheck current security advisories.
- Check compatible stable Prisma releases.
- Inspect the actual production dependency installation.
- Assess vulnerable code reachability.
- Apply and test compatible remediation where available.
- Document any remaining risk and release decision.

## Installation script policy

Version-specific approvals:

- prisma@7.10.1
- @prisma/engines@7.10.1
- argon2@0.45.2
- esbuild@0.28.2

The optional macOS fsevents@2.3.3 installation script
remains intentionally unapproved.

Do not approve all dependency installation scripts globally.

## Deprecation warning

node-domexception@1.0.0 is a transitive dependency
introduced through google-auth-library, gaxios,
node-fetch and fetch-blob.

Monitor upstream updates. Do not manually remove the
dependency without compatibility verification.

## Verification completed

- Isolated npm ci installation on macOS ARM64.
- Node.js 26.8.1 and npm 11.19.0.
- Argon2id password hashing.
- Correct password verification.
- Incorrect password rejection.
- esbuild TypeScript transformation.
- Authentication package runtime imports.
- NestJS, tsx and Prisma CLI execution.

- Selected authentication API TypeScript compatibility
  verified using TypeScript 6.0.3.
- Backend regression tests: 372 of 372 passed.
- Backend test suites: 6 of 6 passed.
- Backend production build passed.
- Prisma schema validation passed before authentication
  model changes.
- All 26 existing migrations verified up to date.
- Final dependency audit confirmed three known
  high-severity findings remain open.

## Verification pending

- Full authentication integration testing.
- Frontend regression testing at the authentication checkpoint.
- Clean installation on the future deployment platform.
- Real Google authentication and email delivery.
- Production security assessment.

## Maintenance policy

- Prefer compatible dependency security updates.
- Do not use npm audit fix --force without review.
- Review dependency overrides during upgrades.
- Preserve the package lockfile.
- Run builds and regression tests after dependency changes.
- Never commit credentials, environment secrets or raw tokens.

## Authentication foundation final verification

Verification date: 2026-12-06.

Checkpoint: Step 1230.26.2.6.6.

### Final verification results

- Backend automated regression tests: 372/372.
- Frontend automated regression tests: 256/256.
- Manual database integration checks: 73/73.
- Combined verified checks: 701/701.
- Backend and frontend production builds passed.
- No build errors or warnings were reported.
- Prisma schema validation passed.
- All 27 migrations are successfully applied.
- One historical rolled-back migration is preserved.
- No unfinished migrations exist.
- Database schema comparison reported no difference.
- All ten pre-existing application table fingerprints
  remain unchanged.
- All 1,623 pre-existing application records are preserved.
- All four authentication tables remain empty.
- Generated Prisma client and backend environment file
  are Git-ignored.
- Backend environment file is not tracked.
- All 39 checksum entries across 11 original evidence
  manifests passed. This is the corrected count.
- The final foundation backup contains 57 verified
  checksum entries.

### Final dependency audit

Both the full backend audit and production-only audit
reported:

| Severity | Findings |
| --- | ---: |
| Critical | 0 |
| High | 3 |
| Moderate | 0 |
| Low | 0 |
| Total | 3 |

Both audit commands returned exit code 1 because of
the remaining known findings.

The reported packages are:

- effect
- @prisma/config
- prisma

The underlying advisory is GHSA-7589-6fvf-x4pw,
concerning ReDoS in Effect Schema.TemplateLiteral.

Advisory:
https://github.com/advisories/GHSA-7589-6fvf-x4pw

No new package or severity findings were observed
relative to the previous audit baseline.

The current dependency versions are retained for
local development. This is not a declaration that
the remaining vulnerability is harmless or unreachable.

Before public deployment, reassess compatible stable
dependency updates, advisory reachability, production
dependency composition and security mitigations.

### Remaining verification limitations

- Full database backup restoration has not been tested.
- Authentication endpoints are not implemented yet.
- Actual password hashing and verification workflows
  remain to be implemented and tested.
- Secure refresh token rotation, replay protection and
  concurrent session handling remain pending.
- Google OAuth credentials and real identity
  verification remain pending.
- Email delivery and password recovery remain pending.
- Browser-level authentication testing remains pending.
- Production deployment security review remains pending.

## Authentication infrastructure verification

Checkpoint: Step 1230.26.3.

Verification date: 2026-12-06.

- Backend regression: 1,170 tests across 24 suites.
- Authentication infrastructure: 798 backend tests.
- Frontend regression: 256 tests across 18 suites.
- Combined regression: 1,426 tests across 42 suites.
- Both production builds passed without reported warnings.
- TypeScript verification passed.
- Application E2E: 2/2 passed separately.
- Prisma validation passed.
- All 27 migrations remain successfully applied.
- All original database fingerprints remain unchanged.
- All four authentication tables remain empty.

The package manifest and lockfile are unchanged from
the authentication foundation commit.

No fresh dependency audit is claimed by this checkpoint.
The last verified audit reported three high-severity
findings associated with GHSA-7589-6fvf-x4pw.

### Infrastructure security implemented

- Validated authentication configuration.
- HS256 access-token signing and strict verification.
- HttpOnly refresh-cookie infrastructure.
- Exact trusted-origin enforcement.
- Explicit credentialed HTTP CORS configuration.
- Route-specific per-IP authentication rate limiting.
- Sanitized startup failure reporting.
- Bounded asynchronous startup and cleanup handling.

### Security limitations and remaining work

- Actual registration and login services are pending.
- Application password hashing workflows are pending.
- Database-backed session validation is pending.
- Refresh rotation, replay detection and revocation are pending.
- Account and session rate limits are not yet enforced.
- Email cooldown enforcement is pending.
- Google identity verification and email delivery are pending.
- Rate-limit storage is process-local and resets on restart.
- Production shared storage and trusted proxy design are pending.
- Production HTTPS and browser authentication are unverified.
- Comprehensive runtime log redaction is not established.
- Socket.IO authentication and participant authorization are pending.
- Production-scale concurrency and load testing are pending.
- Full database backup restoration remains untested.

HTTP concurrency was verified with a maximum of 64
active client sockets and no automatic retries.
Separate direct storage concurrency was not verified.

Passing the planned regression tests does not establish
exhaustive security coverage or public deployment readiness.
