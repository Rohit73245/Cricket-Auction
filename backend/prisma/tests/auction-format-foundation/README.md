# Auction Format Foundation — Isolated Regression

## Purpose

Permanent PostgreSQL regression harness for Git Checkpoint 19,
Stage 1230.26A.

Verifies the additive auction-format foundation while preserving
existing auction behavior and historical authentication migrations.

This is foundation verification, not activation of the new
auction formats.

## Requirements

- macOS with Homebrew PostgreSQL 16
- PostgreSQL binaries at /opt/homebrew/opt/postgresql@16/bin
- Bash
- Python 3.9 or newer
- Git and standard macOS command-line utilities

## Execution

Run from the repository root:

```bash
EVIDENCE="$(mktemp -d "${TMPDIR:-/tmp}/auction-foundation-XXXXXXXX")"

bash backend/prisma/tests/auction-format-foundation/run-isolated-regression.sh \
  "$PWD" "$EVIDENCE/runtime"
```

The runtime directory must not already exist.

## Safety boundaries

The harness creates its own independent PostgreSQL cluster,
private Unix socket and synthetic databases.

It does not use the application's DATABASE_URL or connect to
the original application database.

TCP listening is disabled.

The concurrency runner validates the private socket, cluster
system identifier, data directory, database name, role, port
and timezone before executing test SQL on each connection.

The concurrency runner is an internal harness component and
must not be invoked against an application database.

Do not execute the SQL fixtures manually against an existing
application database.

The independent cluster is stopped after execution and its
data and evidence are preserved.

## Verification coverage

| Suite | UTC | IST | Total |
|---|---:|---:|---:|
| Foundation security | 37 | 37 | 74 |
| Restricted-role security | 53 | 53 | 106 |
| Concurrent transactions | 7 | 7 | 14 |
| Legacy compatibility | 2 | 2 | 4 |
| Total | 99 | 99 | 198 |

Counts represent executions, not distinct test cases.

Concurrency coverage includes:

1. Duplicate allocation rejection.
2. Double retention deduction prevention.
3. Dataset publication versus concurrent child mutation.
4. Lock timeout without auction mutation.
5. Atomic rollback of source and allocation registry.
6. Concurrent deletion and reinsertion consistency.
7. Final allocation registry integrity.

The harness also verifies populated legacy snapshots,
synthetic fixture rollback, mandatory security probes,
historical migration checksums and evidence integrity.

Legacy snapshots are compared again after concurrency testing.

## Migration baseline

This harness is intentionally pinned to the 43 migrations
available at Checkpoint 19.

The final migration is:

20261223112443_add_auction_format_foundation

Future migration additions require deliberate harness review
and baseline updates. Do not silently bypass the migration
inventory check.

## Scope limitations

The foundation supports three auction format identifiers,
versioned rulebooks, verified dataset references, retained
allocations and allocation-registry integrity.

New auction formats remain fenced from live activation.

Production authorization, trusted dataset publication,
official dataset completeness, final database privileges,
application integration, Custom Retention and RTM activation
remain separate development work.

The restricted-role suite verifies database protections under
a synthetic non-superuser role. It does not establish final
production least-privilege configuration.

The concurrency suite verifies the seven listed scenarios;
it is not exhaustive verification of all future auction
application concurrency workflows.

No original database migration, deployment or cleanup is
authorized by this harness.
