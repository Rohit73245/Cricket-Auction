from pathlib import Path
import subprocess
import sys
import os
import time
import uuid
import re
import stat


if len(sys.argv) != 9:
    raise RuntimeError("Invalid isolated harness arguments")

b = Path(sys.argv[1]).resolve(strict=True)

(
    pgbin, socket, port, role, source,
    system_id, pgdata
) = sys.argv[2:]

pgdata = str(Path(pgdata).resolve(strict=True))

if pgdata != str(b.parent / "pgdata"):
    raise RuntimeError("Unexpected isolated data directory")

if role != "cp19_regression_admin":
    raise RuntimeError("Unexpected isolated role")

if port != "60941":
    raise RuntimeError("Unexpected isolated port")

if source != "cp19_regression_utc":
    raise RuntimeError("Unexpected source database")

if not re.fullmatch(r"[0-9]+", system_id):
    raise RuntimeError("Invalid system identifier")

socket_path = Path(socket)

if not socket_path.is_absolute():
    raise RuntimeError("Socket must be absolute")

if not socket_path.name.startswith(
    "cricket-cp19-regression-"
):
    raise RuntimeError("Unexpected socket directory")

if socket_path.is_symlink() or not socket_path.is_dir():
    raise RuntimeError("Unsafe socket directory")

socket_stat = socket_path.stat()

if socket_stat.st_uid != os.getuid():
    raise RuntimeError("Socket owner mismatch")

if stat.S_IMODE(socket_stat.st_mode) != 0o700:
    raise RuntimeError("Socket permissions mismatch")

if not (
    socket_path / f".s.PGSQL.{port}"
).is_socket():
    raise RuntimeError("Private PostgreSQL socket missing")

if not (Path(pgdata) / "PG_VERSION").is_file():
    raise RuntimeError("Invalid PostgreSQL data directory")


psql = str(Path(pgbin) / "psql")
suffix = uuid.uuid4().hex[:10]

def require(condition, message):
    if not condition:
        raise RuntimeError(message)

def args(db):
    return [
        psql, "-X", "-w", "-qAt",
        "-h", socket, "-p", port,
        "-U", role, "-d", db,
        "-v", "ON_ERROR_STOP=1"
    ]


def clean_env(zone):
    require(
        zone in {"UTC", "Asia/Kolkata"},
        "Unsupported timezone"
    )

    env = {
        key: value
        for key, value in os.environ.items()
        if not key.startswith("PG")
        and key not in {"DATABASE_URL", "DIRECT_URL"}
    }

    env["PGOPTIONS"] = f"-c timezone={zone}"
    env["PGCONNECT_TIMEOUT"] = "5"

    return env


def identity_sql(db, zone):
    require(
        db == source or re.fullmatch(
            r"cp19_concurrency_(utc|ist)_[0-9a-f]{10}",
            db
        ) is not None,
        "Unsafe database name"
    )

    def literal(value):
        return "'" + value.replace("'", "''") + "'"

    return f"""
DO $cp19_identity$
BEGIN
    IF current_database() <> {literal(db)}
       OR current_user <> {literal(role)}
       OR inet_server_addr() IS NOT NULL
       OR current_setting('data_directory') <> {literal(pgdata)}
       OR current_setting('listen_addresses') <> ''
       OR current_setting('port') <> {literal(port)}
       OR current_setting('TimeZone') <> {literal(zone)}
       OR (SELECT system_identifier::text
           FROM pg_control_system()) <> {literal(system_id)}
    THEN
        RAISE EXCEPTION 'Unsafe CP19 database identity';
    END IF;
END;
$cp19_identity$;
"""


def run(db, sql, zone="UTC", expected=None):
    env = clean_env(zone)

    result = subprocess.run(
        args(db),
        input=identity_sql(db, zone) + "\\set VERBOSITY verbose\n" + sql,
        text=True,
        capture_output=True,
        env=env,
        timeout=25
    )

    output = result.stdout + result.stderr

    with (b / "transaction-executions.log").open("a") as f:
        f.write(f"\n=== {db} | {zone} ===\n")
        f.write(sql + "\n")
        f.write(output + "\n")

    if expected is None:
        require(
            result.returncode == 0,
            output
        )
    else:
        require(
            result.returncode != 0
            and re.search(
                r"ERROR:\s+" + re.escape(expected) + r":",
                result.stderr
            ) is not None,
            f"Expected SQLSTATE {expected}: {output}"
        )

    return result.stdout.strip()

def scalar(db, sql, zone):
    return run(db, sql, zone).strip()

def start_holder(db, sql, zone):
    env = clean_env(zone)

    process = subprocess.Popen(
        args(db),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env
    )

    process.stdin.write(
        identity_sql(db, zone) + ("\\set VERBOSITY verbose\n"
        "BEGIN;\n"
        "SET LOCAL statement_timeout = '20s';\n"
        + sql + "\n"
        "SELECT 'HOLDER_READY';\n")
    )
    process.stdin.flush()

    # Readiness is emitted only after the first
    # transaction has acquired its required locks.
    import select

    ready, _, _ = select.select(
        [process.stdout], [], [], 15
    )

    if not ready:
        process.kill()
        process.communicate()
        raise RuntimeError("Holder readiness timeout")

    line = process.stdout.readline().strip()

    if line != "HOLDER_READY":
        process.kill()
        _, err = process.communicate()
        raise RuntimeError(
            f"Unexpected holder response: {line} {err}"
        )

    return process

def finish_holder(process, action="COMMIT"):
    process.stdin.write(action + ";\n\\q\n")
    process.stdin.flush()

    out, err = process.communicate(timeout=20)

    require(
        process.returncode == 0,
        out + err
    )

def contention(db, zone, first, second,
               expected="55P03",
               action="COMMIT"):

    holder = start_holder(db, first, zone)

    try:
        run(
            db,
            "SET lock_timeout = '500ms';\n"
            "SET statement_timeout = '5s';\n"
            + second,
            zone,
            expected
        )
        finish_holder(holder, action)

    finally:
        if holder.poll() is None:
            holder.kill()
            holder.communicate()

def fixture(db, zone):
    original = (
        Path(__file__).resolve().parent / "foundation-security.sql"
    ).read_text()

    # Reuse the verified official fixture setup
    # without running the earlier regression tests.
    start = original.index(
        '  INSERT INTO public."Player"'
    )

    end = original.index(
        "  RAISE NOTICE 'TEST 01 PASS:"
    )

    setup = original[start:end]

    ids = {
        key: str(uuid.uuid4())
        for key in [
            "d", "r", "a", "a2", "t", "t2",
            "t3", "p", "q", "rp"
        ]
    }

    declarations = "\n".join(
        f"  {key} uuid := '{value}';"
        for key, value in ids.items()
    )

    sql = (
        "DO $fixture$\nDECLARE\n"
        + declarations
        + "\nBEGIN\n"
        + setup
        + "\nEND;\n$fixture$;"
    )

    run(db, sql, zone)

    return ids

def check(db, zone, sql, expected):
    actual = scalar(db, sql, zone)
    require(
        actual == expected,
        f"Expected {expected}, got {actual}"
    )

def report(zone, number, message):
    line = f"{zone} TEST {number:02d} PASS: {message}"
    print(line, flush=True)

    with (b / "concurrency-results.txt").open("a") as f:
        f.write(line + "\n")

for zone, label in [
    ("UTC", "utc"),
    ("Asia/Kolkata", "ist")
]:
    db = f"cp19_concurrency_{label}_{suffix}"

    require(
        db.startswith("cp19_concurrency_"),
        "Invalid disposable database name"
    )

    run(
        source,
        f'CREATE DATABASE "{db}" TEMPLATE "{source}";'
    )

    with (b / "disposable-databases.txt").open("a") as f:
        f.write(db + "\n")

    check(db, zone, "SHOW TimeZone;", zone)

    i = fixture(db, zone)

    a, t, p, q, rp = [
        i[k] for k in ["a", "t", "p", "q", "rp"]
    ]

    pool_id = str(uuid.uuid4())

    pool = f'''
    INSERT INTO public."AuctionPlayer" (
      "id", "auctionId", "playerId",
      "queueOrder", "basePrice", "updatedAt"
    ) VALUES (
      '{pool_id}', '{a}', '{q}',
      1, 2000000, CURRENT_TIMESTAMP
    );
    '''

    competing_pool = pool.replace(
        pool_id, str(uuid.uuid4())
    )

    # 1. Concurrent duplicate allocation.
    contention(
        db, zone, pool, competing_pool
    )

    run(
        db, competing_pool, zone,
        expected="23505"
    )

    check(db, zone, f'''
      SELECT count(*)
      FROM public."AuctionPlayer"
      WHERE "auctionId" = '{a}'
        AND "playerId" = '{q}';
    ''', "1")

    check(db, zone, f'''
      SELECT count(*)
      FROM public."AuctionPlayerAllocation"
      WHERE "auctionId" = '{a}'
        AND "playerId" = '{q}'
        AND "allocationType" = 'AUCTION_POOL';
    ''', "1")

    report(zone, 1, "Concurrent duplicate allocation rejected")

    # 2. Concurrent retention financial initialization.
    retained = f'''
    INSERT INTO public."AuctionRetainedPlayer" (
      "id", "auctionId", "teamId", "playerId",
      "salary", "purseDeduction",
      "classification", "isOverseas"
    ) VALUES (
      '{rp}', '{a}', '{t}', '{p}',
      180000000, 180000000, 'CAPPED', false
    );
    '''

    run(db, retained, zone)

    finalize = f'''
    UPDATE public."AuctionTeam"
    SET "retentionInitializedAt" = CURRENT_TIMESTAMP,
        "retentionDeduction" = 180000000,
        "remainingPurse" = 1070000000
    WHERE "id" = '{t}';
    '''

    repeat_deduction = f'''
    UPDATE public."AuctionTeam"
    SET "retentionDeduction" =
          "retentionDeduction" + 180000000,
        "remainingPurse" =
          "remainingPurse" - 180000000
    WHERE "id" = '{t}';
    '''

    contention(
        db, zone, finalize, repeat_deduction
    )

    run(
        db, repeat_deduction, zone,
        expected="23514"
    )

    check(db, zone, f'''
      SELECT count(*)
      FROM public."AuctionTeam"
      WHERE "id" = '{t}'
        AND "retentionDeduction" = 180000000
        AND "remainingPurse" = 1070000000
        AND "retentionInitializedAt" IS NOT NULL;
    ''', "1")

    report(zone, 2, "Concurrent double deduction prevented")

    # 3. Dataset publication versus child mutation.
    d = str(uuid.uuid4())

    run(db, f'''
      INSERT INTO public."AuctionDataset" (
        "id", "leagueId", "season",
        "version", "sourceEvidence"
      ) VALUES (
        '{d}', 'CP19_CONCURRENT', 'TEST',
        1, '{{}}'::jsonb
      );
    ''', zone)

    publish = f'''
      UPDATE public."AuctionDataset"
      SET "verifiedAt" = CURRENT_TIMESTAMP,
          "contentDigest" = repeat('a',64),
          "freshSquadReady" = true
      WHERE "id" = '{d}'
        AND "contentRevision" = 0;
    '''

    child = f'''
      INSERT INTO public."AuctionDatasetTeam" (
        "datasetId", "teamCode", "teamName",
        "sourceEvidence"
      ) VALUES (
        '{d}', 'TEST_A', 'Synthetic A',
        '{{}}'::jsonb
      );
    '''

    contention(db, zone, publish, child)

    run(db, child, zone, expected="23514")

    check(db, zone, f'''
      SELECT count(*)
      FROM public."AuctionDatasetTeam"
      WHERE "datasetId" = '{d}';
    ''', "0")

    report(zone, 3, "Publication blocks concurrent child mutation")

    # 4. Parent lock timeout.
    lock = f'''
      SELECT 1 FROM public."Auction"
      WHERE "id" = '{a}' FOR UPDATE;
    '''

    # Suppress SELECT output before readiness marker.
    lock = f'''
      DO $lock$
      BEGIN
        PERFORM 1 FROM public."Auction"
        WHERE "id" = '{a}' FOR UPDATE;
      END;
      $lock$;
    '''

    change = f'''
      UPDATE public."Auction"
      SET "name" = 'CP19 Lock Timeout Probe'
      WHERE "id" = '{a}';
    '''

    contention(
        db, zone, lock, change,
        action="ROLLBACK"
    )

    check(db, zone, f'''
      SELECT count(*)
      FROM public."Auction"
      WHERE "id" = '{a}'
        AND "name" = 'CP19 Official Auction';
    ''', "1")

    report(zone, 4, "Lock timeout leaves auction unchanged")

    # 5. Atomic allocation rollback.
    delete_pool = f'''
      DELETE FROM public."AuctionPlayer"
      WHERE "id" = '{pool_id}';
    '''

    holder = start_holder(
        db, delete_pool, zone
    )

    try:
        # Another connection must still see
        # the previously committed allocation.
        check(db, zone, f'''
          SELECT count(*)
          FROM public."AuctionPlayer"
          WHERE "id" = '{pool_id}';
        ''', "1")

        finish_holder(holder, "ROLLBACK")

    finally:
        if holder.poll() is None:
            holder.kill()
            holder.communicate()

    check(db, zone, f'''
      SELECT count(*)
      FROM public."AuctionPlayerAllocation"
      WHERE "auctionId" = '{a}'
        AND "playerId" = '{q}';
    ''', "1")

    check(db, zone, f'''
      SELECT count(*)
      FROM public."AuctionPlayer"
      WHERE "id" = '{pool_id}';
    ''', "1")

    report(zone, 5, "Atomic rollback preserves source and registry")

    # 6. Committed deletion versus concurrent insertion.
    contention(
        db, zone,
        delete_pool, competing_pool
    )

    run(db, competing_pool, zone)

    check(db, zone, f'''
      SELECT count(*)
      FROM public."AuctionPlayerAllocation"
      WHERE "auctionId" = '{a}'
        AND "playerId" = '{q}'
        AND "allocationType" = 'AUCTION_POOL';
    ''', "1")

    check(db, zone, f'''
      SELECT count(*)
      FROM public."AuctionPlayer"
      WHERE "auctionId" = '{a}'
        AND "playerId" = '{q}';
    ''', "1")

    report(zone, 6, "Concurrent deletion and reinsertion consistent")

    # 7. Final cross-table integrity.
    check(db, zone, f'''
      SELECT count(*)
      FROM public."AuctionPlayerAllocation" x
      WHERE x."auctionId" = '{a}'
      AND (
        (
          x."allocationType" = 'AUCTION_POOL'
          AND NOT EXISTS (
            SELECT 1 FROM public."AuctionPlayer" y
            WHERE y."auctionId" = x."auctionId"
              AND y."playerId" = x."playerId"
          )
        )
        OR
        (
          x."allocationType" = 'RETAINED'
          AND NOT EXISTS (
            SELECT 1 FROM public."AuctionRetainedPlayer" y
            WHERE y."auctionId" = x."auctionId"
              AND y."playerId" = x."playerId"
          )
        )
      );
    ''', "0")

    report(zone, 7, "Final allocation registry integrity")

results = (
    b / "concurrency-results.txt"
).read_text().splitlines()

require(len(results) == 14, "Unexpected result count")

for zone in ("UTC", "Asia/Kolkata"):
    for number in range(1, 8):
        prefix = f"{zone} TEST {number:02d} PASS:"

        require(
            sum(
                line.startswith(prefix)
                for line in results
            ) == 1,
            f"Missing or duplicated result: {prefix}"
        )

print("CONCURRENT TRANSACTION TESTS: 14/14 PASS")
