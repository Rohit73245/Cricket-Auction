#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

if [ "$#" -ne 2 ]; then
  echo "Usage: $0 repository-root new-evidence-directory" >&2
  exit 2
fi

ROOT="$(cd "$1" && pwd -P)"
OUT="$2"
HERE="$(cd "$(dirname "$0")" && pwd -P)"

test ! -e "$OUT"
mkdir -m 700 "$OUT"
OUT="$(cd "$OUT" && pwd -P)"

PGBIN="/opt/homebrew/opt/postgresql@16/bin"
MIGRATION="20261223112443_add_auction_format_foundation"
MIGDIR="$ROOT/backend/prisma/migrations"
ROLE="cp19_regression_admin"
PORT=60941

for TOOL in initdb pg_ctl postgres psql createdb pg_controldata
do
  test -x "$PGBIN/$TOOL"
done

unset DATABASE_URL DIRECT_URL
unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER
unset PGPASSWORD PGPASSFILE PGSERVICE PGSERVICEFILE
unset PGOPTIONS PGSSLMODE PGCONNECT_TIMEOUT

PGDATA="$OUT/pgdata"
SOCKET="$(mktemp -d /tmp/cricket-cp19-regression-XXXXXXXX)"
chmod 700 "$SOCKET"

STARTED=0

cleanup() {
  local RC=$?
  trap - EXIT

  if [ "$STARTED" = 1 ]; then
    if ! "$PGBIN/pg_ctl" \
      -D "$PGDATA" -m fast -w stop \
      >> "$OUT/cluster-stop.log" 2>&1
    then
      echo "ERROR: isolated cluster shutdown failed" >&2
      RC=1
    fi
  fi

  if [ "$RC" -ne 0 ]; then
    echo "REGRESSION FAILED" > "$OUT/result.txt"
  fi

  echo "Preserved evidence: $OUT"
  exit "$RC"
}

trap cleanup EXIT

"$PGBIN/initdb" \
  -D "$PGDATA" \
  -U "$ROLE" \
  --auth-local=trust \
  --auth-host=reject \
  --encoding=UTF8 \
  --locale=C \
  > "$OUT/initdb.log" 2>&1

cat >> "$PGDATA/postgresql.conf" <<CONF
listen_addresses = ''
port = $PORT
unix_socket_directories = '$SOCKET'
unix_socket_permissions = 0700
CONF

"$PGBIN/pg_controldata" "$PGDATA" \
  > "$OUT/cluster-control.txt"

SYSTEM_ID="$(
  awk -F: '/Database system identifier/ {
    gsub(/[[:space:]]/, "", $2)
    print $2
  }' "$OUT/cluster-control.txt"
)"

test -n "$SYSTEM_ID"

"$PGBIN/pg_ctl" \
  -D "$PGDATA" \
  -l "$OUT/postgres.log" \
  -w start

STARTED=1

psql_db() {
  local DB="$1"
  shift

  "$PGBIN/psql" \
    -X \
    -h "$SOCKET" \
    -p "$PORT" \
    -U "$ROLE" \
    -d "$DB" \
    -v ON_ERROR_STOP=1 \
    "$@"
}

verify_identity() {
  local DB="$1"
  local ACTUAL

  ACTUAL="$(psql_db "$DB" -Atc "
    SELECT
      current_database() || '|' ||
      current_user || '|' ||
      system_identifier::text || '|' ||
      (inet_server_addr() IS NULL)::text || '|' ||
      current_setting('data_directory') || '|' ||
      current_setting('listen_addresses')
    FROM pg_control_system();
  ")"

  test "$ACTUAL" = \
    "$DB|$ROLE|$SYSTEM_ID|true|$PGDATA|"

  printf '%s\n' "$ACTUAL" >> "$OUT/database-identities.txt"
}

verify_identity postgres

echo "=== MIGRATION INVENTORY ==="

find "$MIGDIR" -mindepth 2 -maxdepth 2 \
  -name migration.sql -type f |
  LC_ALL=C sort > "$OUT/all-migrations.txt"

test "$(wc -l < "$OUT/all-migrations.txt" | tr -d ' ')" = 43

test "$(tail -1 "$OUT/all-migrations.txt")" = \
  "$MIGDIR/$MIGRATION/migration.sql"

head -n 42 "$OUT/all-migrations.txt" \
  > "$OUT/historical-migrations.txt"

while IFS= read -r FILE
do
  shasum -a 256 "$FILE"
done < "$OUT/all-migrations.txt" \
  > "$OUT/MIGRATION-SHA256SUMS"

run_sql() {
  local DB="$1"
  local FILE="$2"
  local LOG="$3"

  verify_identity "$DB"

  if ! psql_db "$DB" -f "$FILE" > "$LOG" 2>&1
  then
    cat "$LOG"
    return 1
  fi

  if grep -Eq \
    'PROBE [0-9]+ GAP:|ERROR:|FATAL:|PANIC:' "$LOG"
  then
    cat "$LOG"
    echo "Mandatory SQL security verification failed" >&2
    return 1
  fi
}

check_notices() {
  local LOG="$1"
  local EXPECTED="$2"
  local ACTUAL

  ACTUAL="$(
    grep -Ec \
      'NOTICE:.*(TEST|PROBE|HARDENING|ROLE) [0-9]+ PASS:' \
      "$LOG" || true
  )"

  test "$ACTUAL" = "$EXPECTED"

  for N in 01 02 03
  do
    test "$(grep -Ec "PROBE $N PASS:" "$LOG" || true)" = 1
  done
}

for ZONE in UTC Asia/Kolkata
do
  if [ "$ZONE" = UTC ]; then
    LABEL=UTC
    DB=cp19_regression_utc
  else
    LABEL=IST
    DB=cp19_regression_ist
  fi

  echo "=== $LABEL ISOLATED VERIFICATION ==="

  "$PGBIN/createdb" \
    -h "$SOCKET" \
    -p "$PORT" \
    -U "$ROLE" \
    "$DB"

  verify_identity "$DB"

  psql_db postgres -c \
    "ALTER DATABASE \"$DB\" SET timezone TO '$ZONE';"

  test "$(psql_db "$DB" -Atc 'SHOW timezone')" = "$ZONE"

  echo "Replaying historical migrations"

  while IFS= read -r FILE
  do
    NAME="$(basename "$(dirname "$FILE")")"

    run_sql "$DB" "$FILE" \
      "$OUT/$LABEL-migration-$NAME.log"
  done < "$OUT/historical-migrations.txt"

  echo "Creating synthetic legacy fixtures"

  run_sql "$DB" "$HERE/legacy-fixtures.sql" \
    "$OUT/$LABEL-legacy-fixtures.log"

  psql_db "$DB" -At \
    -f "$HERE/legacy-snapshot.sql" \
    > "$OUT/$LABEL-legacy-before.txt"

  echo "Applying auction format foundation migration"

  run_sql "$DB" "$MIGDIR/$MIGRATION/migration.sql" \
    "$OUT/$LABEL-foundation-migration.log"

  psql_db "$DB" -At \
    -f "$HERE/legacy-snapshot.sql" \
    > "$OUT/$LABEL-legacy-after.txt"

  cmp "$OUT/$LABEL-legacy-before.txt" \
      "$OUT/$LABEL-legacy-after.txt"

  run_sql "$DB" "$HERE/legacy-compatibility.sql" \
    "$OUT/$LABEL-legacy-compatibility.log"

  grep -Fq \
    'Legacy defaults and allocation isolation: PASS' \
    "$OUT/$LABEL-legacy-compatibility.log"

  grep -Fq \
    'Legacy lifecycle and settlement compatibility: PASS' \
    "$OUT/$LABEL-legacy-compatibility.log"

  echo "Running foundation security tests"

  run_sql "$DB" "$HERE/foundation-security.sql" \
    "$OUT/$LABEL-foundation-security.log"

  check_notices "$OUT/$LABEL-foundation-security.log" 37

  echo "Running restricted-role security tests"

  run_sql "$DB" "$HERE/restricted-role-security.sql" \
    "$OUT/$LABEL-restricted-role-security.log"

  check_notices "$OUT/$LABEL-restricted-role-security.log" 53

  for N in $(seq -w 1 16)
  do
    test "$(
      grep -Ec "ROLE $N PASS:" \
        "$OUT/$LABEL-restricted-role-security.log" || true
    )" = 1
  done

  psql_db "$DB" -Atc '
    SELECT
      (SELECT count(*) FROM "Auction"),
      (SELECT count(*) FROM "AuctionTeam"),
      (SELECT count(*) FROM "AuctionPlayer"),
      (SELECT count(*) FROM "Bid"),
      (SELECT count(*) FROM "Player"),
      (SELECT count(*) FROM "AuctionDataset"),
      (SELECT count(*) FROM "AuctionRulebook"),
      (SELECT count(*) FROM "AuctionRetainedPlayer"),
      (SELECT count(*) FROM "AuctionPlayerAllocation");
  ' > "$OUT/$LABEL-final-counts.txt"

  test "$(cat "$OUT/$LABEL-final-counts.txt")" = \
    '3|3|3|2|4|0|0|0|0'

  psql_db "$DB" -At \
    -f "$HERE/legacy-snapshot.sql" \
    > "$OUT/$LABEL-legacy-final.txt"

  cmp "$OUT/$LABEL-legacy-before.txt" \
      "$OUT/$LABEL-legacy-final.txt"

  echo "$LABEL: PASS — 90 security checks and 2 legacy checks"
done


echo "=== INDEPENDENT CONCURRENCY VERIFICATION ==="

verify_identity cp19_regression_utc
verify_identity cp19_regression_ist

mkdir -m 700 "$OUT/concurrency"

python3 "$HERE/concurrency.py" \
  "$OUT/concurrency" \
  "$PGBIN" "$SOCKET" "$PORT" "$ROLE" \
  cp19_regression_utc "$SYSTEM_ID" "$PGDATA" \
  | tee "$OUT/concurrency/concurrency-run.log"

grep -Fxq \
  'CONCURRENT TRANSACTION TESTS: 14/14 PASS' \
  "$OUT/concurrency/concurrency-run.log"

test "$(wc -l < "$OUT/concurrency/concurrency-results.txt" | tr -d ' ')" = 14

test "$(wc -l < "$OUT/concurrency/disposable-databases.txt" | tr -d ' ')" = 2

echo "=== POST-CONCURRENCY LEGACY VERIFICATION ==="

for LABEL in UTC IST
do
  if [ "$LABEL" = UTC ]; then
    DB=cp19_regression_utc
  else
    DB=cp19_regression_ist
  fi

  verify_identity "$DB"

  psql_db "$DB" -At \
    -f "$HERE/legacy-snapshot.sql" \
    > "$OUT/$LABEL-legacy-post-concurrency.txt"

  cmp "$OUT/$LABEL-legacy-before.txt" \
      "$OUT/$LABEL-legacy-post-concurrency.txt"

  test "$(psql_db "$DB" -Atc 'SELECT count(*) FROM "AuctionDataset"')" = 0

  test "$(psql_db "$DB" -Atc 'SELECT count(*) FROM "AuctionRulebook"')" = 0

  test "$(psql_db "$DB" -Atc 'SELECT count(*) FROM "AuctionPlayerAllocation"')" = 0

  test "$(psql_db "$DB" -Atc 'SELECT count(*) FROM "AuctionRetainedPlayer"')" = 0
done

shasum -a 256 -c "$OUT/MIGRATION-SHA256SUMS"

"$PGBIN/pg_ctl" \
  -D "$PGDATA" -m fast -w stop \
  > "$OUT/cluster-stop.log" 2>&1

STARTED=0

if "$PGBIN/pg_ctl" -D "$PGDATA" status >/dev/null 2>&1
then
  echo "Unexpected running cluster" >&2
  exit 1
fi

cat > "$OUT/result.txt" <<RESULT
PERMANENT REGRESSION HARNESS PASSED
Historical migrations: 42 per database
Foundation migration: 1 per database
UTC security checks: 90/90
IST security checks: 90/90
Legacy compatibility checks: 4/4
Concurrent transaction checks: 14/14
Legacy preservation after concurrency: PASSED
Mandatory security probes: PASSED
Legacy snapshot preservation: PASSED
Synthetic security fixture rollback: PASSED
Original database access: NONE
Independent cluster: STOPPED AND PRESERVED
RESULT

TZ=Asia/Kolkata date '+%d %B %Y %H:%M:%S IST' \
  > "$OUT/completed-at.txt"

(
  cd "$OUT"
  find . -path './pgdata' -prune -o \
    -type f ! -name SHA256SUMS -print |
    LC_ALL=C sort |
    while IFS= read -r FILE
    do
      shasum -a 256 "$FILE"
    done > SHA256SUMS

  shasum -a 256 -c SHA256SUMS
)

cat "$OUT/result.txt"
