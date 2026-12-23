# Auction Format Foundation — Checkpoint 19

Development stage: 1230.26A

## Scope

Version 1 remains an auction-only application.

This checkpoint introduces database foundations for:

- Fresh Squad Auction.
- Official Retention Auction.
- Custom Retention Auction.

It establishes infrastructure without activating the
new auction formats in production.

Match simulation and advanced AI functionality are
outside this checkpoint and the current Version 1 scope.

## Approved business requirements

Fresh Squad auctions begin without retained players.

Official Retention auctions use the verified official
retention list applicable to the selected league and
season. Officially retained players are allocated to
their respective teams rather than the auction pool.

Custom Retention auctions will allow eligible team
owners to select players from the applicable historical
squad, subject to verified season-specific rules.

Released and otherwise eligible players may enter the
auction pool, subject to the approved host exclusion
and eligibility rules.

Custom retention must support private selection,
final reveal, the approved ten-minute deadline,
automatic submission, financial safeguards and
minimum squad purse reservation.

Version 1 uses fixed retention prices with future
compatibility for flexible retention salaries.

Right to Match (RTM) is an approved subsequent
development requirement. It must follow the applicable
verified league and season rules.

Custom retention workflows and RTM are not activated
by this foundation checkpoint.

## Database foundation

The schema introduces versioned auction rulebooks,
historical datasets, team and player snapshots,
retained allocations and a shared allocation registry.

The shared registry protects against a player being
allocated to both the auction pool and retained roster
within the same auction.

Verified dataset and rulebook information is protected
against unauthorized modification.

Database protections cover:

- Snapshot consistency and immutability.
- League, season and format binding.
- Financial and retention integrity.
- Player eligibility.
- Duplicate allocation prevention.
- Registry synchronization and deferred consistency.
- Deletion and truncation safety.
- Dataset readiness and revision protection.
- Premature formatted-auction activation prevention.

New format activation remains blocked until the
corresponding application workflows and authorization
requirements have been implemented and verified.

Existing legacy auction behavior remains supported.

## Permanent PostgreSQL regression harness

Location:

    backend/prisma/tests/auction-format-foundation/

The harness contains eight files:

- README.md
- concurrency.py
- foundation-security.sql
- legacy-compatibility.sql
- legacy-fixtures.sql
- legacy-snapshot.sql
- restricted-role-security.sql
- run-isolated-regression.sh

The runner creates an independent PostgreSQL cluster
for regression verification.

It validates the historical migration sequence,
foundation migration, legacy fixtures, mandatory
security probes, concurrent transactions and
post-concurrency preservation.

Use the invocation and safety requirements in the
harness README. Do not execute its SQL fixtures or
migration sequence manually against a regular,
original or production database.

## Verified regression results

Permanent regression verification completed on
23 December 2026 at 17:38:28 IST.

| Verification | Passed |
|---|---:|
| UTC security checks | 90/90 |
| Asia/Kolkata security checks | 90/90 |
| Concurrent transaction checks | 14/14 |
| Legacy compatibility checks | 4/4 |
| Total permanent regression executions | 198/198 |

All 42 historical migration files were preserved.

Mandatory security probes, legacy snapshot
preservation and synthetic fixture rollback passed.

The independent PostgreSQL cluster was stopped and
preserved after verification.

## Timezone contract

Human-readable reports and development timestamps
use Asia/Kolkata (IST).

Database and security calculations preserve the
existing UTC-based contracts.

Both timezone configurations must continue to be
covered by regression verification.

## Security and deployment boundaries

Checkpoint 18 authentication contracts remain
unchanged.

The original database has not been accessed or
migrated by this checkpoint's verification.

Ten previously pending original database migrations
remain outside the authorized execution scope.

The new foundation migration also remains unapplied
to the original database.

Original database migration, isolated database
cleanup, production role/grant configuration,
production activation, real SMTP verification and
deployment verification require their applicable
authorization and verification steps.

Isolated regression success does not replace
production deployment or privilege verification.

## Subsequent development

Continue with the approved Version 1 roadmap.

Future implementation must include verified season
availability, trusted dataset publication, immutable
snapshot selection, role-based authorization,
retention workflow enforcement, financial validation,
auction pool integration and the approved RTM rules
at the appropriate development stage.

New functionality must not weaken the existing
authentication, bidding, lifecycle or database
security contracts.
