BEGIN;

CREATE ROLE "cp19_app_047a325207"
  NOLOGIN
  NOSUPERUSER
  NOCREATEDB
  NOCREATEROLE
  NOREPLICATION
  NOBYPASSRLS
  NOINHERIT;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;

GRANT USAGE ON SCHEMA public TO "cp19_app_047a325207";

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public."Auction",
  public."AuctionTeam",
  public."AuctionPlayer",
  public."AuctionRetainedPlayer",
  public."AuctionPlayerAllocation",
  public."AuctionDataset",
  public."AuctionDatasetTeam",
  public."AuctionDatasetPlayer",
  public."AuctionRulebook",
  public."Player"
TO "cp19_app_047a325207";

SET LOCAL ROLE "cp19_app_047a325207";

DO $privileges$
DECLARE
  blocked boolean;
BEGIN

  IF current_user <> 'cp19_app_047a325207' THEN
    RAISE EXCEPTION 'Restricted role not active';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = current_user
    AND (
      rolsuper OR rolcreatedb OR rolcreaterole
      OR rolreplication OR rolbypassrls
      OR rolcanlogin
    )
  ) THEN
    RAISE EXCEPTION 'Unexpected elevated privileges';
  END IF;

  RAISE NOTICE 'ROLE 01 PASS: restricted role identity';

  IF EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n
      ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relowner = (
        SELECT oid FROM pg_roles
        WHERE rolname = current_user
      )
  ) THEN
    RAISE EXCEPTION 'Restricted role owns schema objects';
  END IF;

  RAISE NOTICE 'ROLE 02 PASS: no table ownership';

  blocked := false;
  BEGIN
    EXECUTE
      'ALTER TABLE public."AuctionPlayer"
       DISABLE TRIGGER ALL';
  EXCEPTION WHEN insufficient_privilege THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'Trigger disabling accepted';
  END IF;

  RAISE NOTICE 'ROLE 03 PASS: trigger disabling denied';

  blocked := false;
  BEGIN
    EXECUTE
      'SET session_replication_role = replica';
  EXCEPTION WHEN insufficient_privilege THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'Replication bypass accepted';
  END IF;

  RAISE NOTICE 'ROLE 04 PASS: replication bypass denied';

  blocked := false;
  BEGIN
    EXECUTE
      'ALTER TABLE public."AuctionTeam"
       ADD COLUMN cp19_unauthorized integer';
  EXCEPTION WHEN insufficient_privilege THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'Unauthorized DDL accepted';
  END IF;

  RAISE NOTICE 'ROLE 05 PASS: table alteration denied';

  blocked := false;
  BEGIN
    EXECUTE
      'CREATE TABLE public.cp19_unauthorized (
        id integer
      )';
  EXCEPTION WHEN insufficient_privilege THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'Unauthorized table creation accepted';
  END IF;

  RAISE NOTICE 'ROLE 06 PASS: schema creation denied';

  blocked := false;
  BEGIN
    EXECUTE
      'TRUNCATE public."AuctionPlayerAllocation"';
  EXCEPTION WHEN insufficient_privilege THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'Unauthorized truncate accepted';
  END IF;

  RAISE NOTICE 'ROLE 07 PASS: registry truncate denied';

  blocked := false;
  BEGIN
    EXECUTE
      'ALTER FUNCTION
       public.auction_require_draft_pool_state()
       RENAME TO cp19_unauthorized_function';
  EXCEPTION WHEN insufficient_privilege THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'Function alteration accepted';
  END IF;

  RAISE NOTICE 'ROLE 08 PASS: trigger function alteration denied';

  blocked := false;
  BEGIN
    EXECUTE 'CREATE ROLE cp19_unauthorized_role';
  EXCEPTION WHEN insufficient_privilege THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'Unauthorized role creation accepted';
  END IF;

  RAISE NOTICE 'ROLE 09 PASS: role creation denied';

END;
$privileges$;


SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '3s';

DO $test$
DECLARE
  d uuid := gen_random_uuid();
  r uuid := gen_random_uuid();
  a uuid := gen_random_uuid();
  a2 uuid := gen_random_uuid();
  t uuid := gen_random_uuid();
  t2 uuid := gen_random_uuid();
  t3 uuid := gen_random_uuid();
  p uuid := gen_random_uuid();
  q uuid := gen_random_uuid();
  rp uuid := gen_random_uuid();
  blocked boolean;
  legacy_a uuid := gen_random_uuid();
  legacy_t uuid := gen_random_uuid();
  legacy_ap uuid := gen_random_uuid();

BEGIN

  INSERT INTO public."Player" (
    "id", "name", "role", "nationality",
    "basePrice", "updatedAt"
  )
  VALUES
    (p, 'CP19 Official Retained', 'BATTER',
     'India', 20000000, CURRENT_TIMESTAMP),
    (q, 'CP19 Official Released', 'BATTER',
     'India', 2000000, CURRENT_TIMESTAMP);

  INSERT INTO public."AuctionDataset" (
    "id", "leagueId", "season",
    "version", "sourceEvidence"
  )
  VALUES (
    d, 'CP19_OFFICIAL_TEST', 'TEST', 1,
    '{"synthetic":true}'::jsonb
  );

  INSERT INTO public."AuctionDatasetTeam" (
    "datasetId", "teamCode", "teamName",
    "officialTotalSpent", "officialRemainingPurse",
    "officialRetainedCount", "officialOverseasCount",
    "sourceEvidence"
  )
  VALUES
    (d, 'TEST_A', 'Synthetic A',
     180000000, 1070000000, 1, 0, '{}'::jsonb),
    (d, 'TEST_B', 'Synthetic B',
     0, 1250000000, 0, 0, '{}'::jsonb);

  INSERT INTO public."AuctionDatasetPlayer" (
    "datasetId", "playerId", "playerName",
    "nationality", "role", "classification",
    "isOverseas", "isIndianUncapped",
    "historicalTeamCode", "officialRetainedTeamCode",
    "isOfficialAuctionListed", "isEligibleReleasedPlayer",
    "basePrice", "priceSource",
    "officialSalary", "officialRetentionDeduction",
    "sourceEvidence"
  )
  VALUES
    (d, p, 'CP19 Official Retained',
     'India', 'BATTER', 'CAPPED',
     false, false, 'TEST_A', 'TEST_A',
     false, false, 20000000, 'RETAINED_FALLBACK',
     180000000, 180000000, '{}'::jsonb),
    (d, q, 'CP19 Official Released',
     'India', 'BATTER', 'CAPPED',
     false, false, 'TEST_A', NULL,
     true, true, 2000000, 'OFFICIAL',
     NULL, NULL, '{}'::jsonb);

  UPDATE public."AuctionDataset"
  SET "verifiedAt" = CURRENT_TIMESTAMP,
      "contentDigest" = repeat('c', 64),
      "officialRetentionReady" = true
  WHERE "id" = d AND "contentRevision" = 4;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dataset publication failed';
  END IF;

  INSERT INTO public."AuctionRulebook" (
    "id", "leagueId", "season", "format",
    "version", "currency", "teamPurse",
    "minimumSquadSize", "maximumSquadSize",
    "maximumOverseasPlayers", "bidIncrements",
    "eligibilityPolicy", "sourceEvidence"
  )
  VALUES (
    r, 'CP19_OFFICIAL_TEST', 'TEST',
    'OFFICIAL_RETENTION', 1, 'INR', 1250000000,
    18, 25, 8, '[]'::jsonb,
    '{}'::jsonb, '{}'::jsonb
  );

  UPDATE public."AuctionRulebook"
  SET "verifiedAt" = CURRENT_TIMESTAMP,
      "contentDigest" = repeat('d', 64)
  WHERE "id" = r;

  INSERT INTO public."Auction" (
    "id", "name", "mode", "format",
    "leagueId", "season", "rulebookId",
    "datasetId", "selectedTeams", "updatedAt"
  )
  VALUES
    (a, 'CP19 Official Auction',
     'EXISTING_LEAGUE', 'OFFICIAL_RETENTION',
     'CP19_OFFICIAL_TEST', 'TEST', r, d,
     '["TEST_A","TEST_B"]'::jsonb, CURRENT_TIMESTAMP),
    (a2, 'CP19 Second Official Auction',
     'EXISTING_LEAGUE', 'OFFICIAL_RETENTION',
     'CP19_OFFICIAL_TEST', 'TEST', r, d,
     '["TEST_A"]'::jsonb, CURRENT_TIMESTAMP);

  INSERT INTO public."AuctionTeam" (
    "id", "auctionId", "teamCode", "teamName",
    "totalPurse", "remainingPurse", "updatedAt"
  )
  VALUES
    (t, a, 'TEST_A', 'Synthetic A',
     1250000000, 1250000000, CURRENT_TIMESTAMP),
    (t2, a, 'TEST_B', 'Synthetic B',
     1250000000, 1250000000, CURRENT_TIMESTAMP),
    (t3, a2, 'TEST_A', 'Synthetic A',
     1250000000, 1250000000, CURRENT_TIMESTAMP);

  RAISE NOTICE 'TEST 01 PASS: official fixture initialization';

  blocked := false;
  BEGIN
    UPDATE public."AuctionTeam"
    SET "retentionInitializedAt" = CURRENT_TIMESTAMP,
        "retentionDeduction" = 180000000,
        "remainingPurse" = 1070000000
    WHERE "id" = t;
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'TEST 02 FAILED';
  END IF;

  RAISE NOTICE 'TEST 02 PASS: incomplete roster rejected';

  blocked := false;
  BEGIN
    INSERT INTO public."AuctionRetainedPlayer" (
      "id", "auctionId", "teamId", "playerId",
      "salary", "purseDeduction",
      "classification", "isOverseas"
    )
    VALUES (
      rp, a, t2, p, 180000000, 180000000,
      'CAPPED', false
    );
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'TEST 03 FAILED';
  END IF;

  RAISE NOTICE 'TEST 03 PASS: incorrect historical team rejected';

  blocked := false;
  BEGIN
    INSERT INTO public."AuctionRetainedPlayer" (
      "id", "auctionId", "teamId", "playerId",
      "salary", "purseDeduction",
      "classification", "isOverseas"
    )
    VALUES (
      rp, a, t3, p, 180000000, 180000000,
      'CAPPED', false
    );
  EXCEPTION WHEN foreign_key_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'TEST 04 FAILED';
  END IF;

  RAISE NOTICE 'TEST 04 PASS: cross-auction team rejected';

  blocked := false;
  BEGIN
    INSERT INTO public."AuctionRetainedPlayer" (
      "id", "auctionId", "teamId", "playerId",
      "salary", "purseDeduction",
      "classification", "isOverseas"
    )
    VALUES (
      rp, a, t, p, 170000000, 180000000,
      'CAPPED', false
    );
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'TEST 05 FAILED';
  END IF;

  RAISE NOTICE 'TEST 05 PASS: incorrect salary rejected';

  INSERT INTO public."AuctionRetainedPlayer" (
    "id", "auctionId", "teamId", "playerId",
    "salary", "purseDeduction",
    "classification", "isOverseas"
  )
  VALUES (
    rp, a, t, p, 180000000, 180000000,
    'CAPPED', false
  );

  IF NOT EXISTS (
    SELECT 1 FROM public."AuctionPlayerAllocation"
    WHERE "auctionId" = a AND "playerId" = p
      AND "allocationType" = 'RETAINED'
  ) THEN
    RAISE EXCEPTION 'TEST 06 FAILED';
  END IF;

  RAISE NOTICE 'TEST 06 PASS: retained registry synchronized';

  SET CONSTRAINTS ALL IMMEDIATE;

  DELETE FROM public."AuctionRetainedPlayer"
  WHERE "id" = rp;

  IF EXISTS (
    SELECT 1 FROM public."AuctionPlayerAllocation"
    WHERE "auctionId" = a AND "playerId" = p
  ) THEN
    RAISE EXCEPTION 'TEST 07 FAILED';
  END IF;

  RAISE NOTICE 'TEST 07 PASS: immediate retained deletion';

  INSERT INTO public."AuctionRetainedPlayer" (
    "id", "auctionId", "teamId", "playerId",
    "salary", "purseDeduction",
    "classification", "isOverseas"
  )
  VALUES (
    rp, a, t, p, 180000000, 180000000,
    'CAPPED', false
  );

  IF NOT EXISTS (
    SELECT 1 FROM public."AuctionPlayerAllocation"
    WHERE "auctionId" = a AND "playerId" = p
      AND "allocationType" = 'RETAINED'
  ) THEN
    RAISE EXCEPTION 'TEST 08 FAILED';
  END IF;

  RAISE NOTICE 'TEST 08 PASS: immediate retained insertion';

  blocked := false;
  BEGIN
    UPDATE public."AuctionTeam"
    SET "retentionInitializedAt" = CURRENT_TIMESTAMP,
        "retentionDeduction" = 170000000,
        "remainingPurse" = 1080000000
    WHERE "id" = t;
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'TEST 09 FAILED';
  END IF;

  RAISE NOTICE 'TEST 09 PASS: incorrect official deduction rejected';

  UPDATE public."AuctionTeam"
  SET "retentionInitializedAt" = CURRENT_TIMESTAMP,
      "retentionDeduction" = 180000000,
      "remainingPurse" = 1070000000
  WHERE "id" = t;

  IF NOT EXISTS (
    SELECT 1 FROM public."AuctionTeam"
    WHERE "id" = t
      AND "retentionDeduction" = 180000000
      AND "remainingPurse" = 1070000000
      AND "retentionInitializedAt" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'TEST 10 FAILED';
  END IF;

  RAISE NOTICE 'TEST 10 PASS: exact official deduction';

  blocked := false;
  BEGIN
    UPDATE public."AuctionTeam"
    SET "retentionDeduction" = 360000000,
        "remainingPurse" = 890000000
    WHERE "id" = t;
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'TEST 11 FAILED';
  END IF;

  RAISE NOTICE 'TEST 11 PASS: repeated deduction rejected';

  blocked := false;
  BEGIN
    DELETE FROM public."AuctionRetainedPlayer"
    WHERE "id" = rp;
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'TEST 12 FAILED';
  END IF;

  RAISE NOTICE 'TEST 12 PASS: finalized roster deletion rejected';

  blocked := false;
  BEGIN
    UPDATE public."AuctionRetainedPlayer"
    SET "retentionSlot" = 1
    WHERE "id" = rp;
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'TEST 13 FAILED';
  END IF;

  RAISE NOTICE 'TEST 13 PASS: finalized roster update rejected';

  blocked := false;
  BEGIN
    INSERT INTO public."AuctionPlayer" (
      "id", "auctionId", "playerId",
      "queueOrder", "basePrice", "updatedAt"
    )
    VALUES (
      gen_random_uuid(), a, p,
      1, 20000000, CURRENT_TIMESTAMP
    );
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'TEST 14 FAILED';
  END IF;

  RAISE NOTICE 'TEST 14 PASS: retained player excluded from pool';

  INSERT INTO public."AuctionPlayer" (
    "id", "auctionId", "playerId",
    "queueOrder", "basePrice", "updatedAt"
  )
  VALUES (
    gen_random_uuid(), a, q,
    1, 2000000, CURRENT_TIMESTAMP
  );

  IF NOT EXISTS (
    SELECT 1 FROM public."AuctionPlayerAllocation"
    WHERE "auctionId" = a AND "playerId" = q
      AND "allocationType" = 'AUCTION_POOL'
  ) THEN
    RAISE EXCEPTION 'TEST 15 FAILED';
  END IF;

  RAISE NOTICE 'TEST 15 PASS: eligible released player accepted';

  UPDATE public."AuctionTeam"
  SET "retentionInitializedAt" = CURRENT_TIMESTAMP
  WHERE "id" = t2;

  IF NOT EXISTS (
    SELECT 1 FROM public."AuctionTeam"
    WHERE "id" = t2
      AND "retentionDeduction" = 0
      AND "remainingPurse" = 1250000000
      AND "retentionInitializedAt" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'TEST 16 FAILED';
  END IF;

  RAISE NOTICE 'TEST 16 PASS: zero-retention team finalized';


  -- Legacy auction compatibility.

  INSERT INTO public."Auction" (
    "id", "name", "mode", "updatedAt"
  )
  VALUES (
    legacy_a, 'CP19 Legacy Compatibility',
    'CUSTOM', CURRENT_TIMESTAMP
  );

  IF NOT EXISTS (
    SELECT 1 FROM public."Auction"
    WHERE "id" = legacy_a
      AND "format" IS NULL
      AND "rulebookId" IS NULL
      AND "datasetId" IS NULL
  ) THEN
    RAISE EXCEPTION 'TEST 18 FAILED';
  END IF;

  RAISE NOTICE 'TEST 18 PASS: legacy auction creation';

  INSERT INTO public."AuctionTeam" (
    "id", "auctionId", "teamCode", "teamName",
    "totalPurse", "remainingPurse", "updatedAt"
  )
  VALUES (
    legacy_t, legacy_a, 'LEGACY_A', 'Legacy Team',
    100000000, 100000000, CURRENT_TIMESTAMP
  );

  UPDATE public."AuctionTeam"
  SET "remainingPurse" = 90000000
  WHERE "id" = legacy_t;

  IF NOT EXISTS (
    SELECT 1 FROM public."AuctionTeam"
    WHERE "id" = legacy_t
      AND "remainingPurse" = 90000000
      AND "retentionInitializedAt" IS NULL
      AND "retentionDeduction" = 0
  ) THEN
    RAISE EXCEPTION 'TEST 19 FAILED';
  END IF;

  RAISE NOTICE 'TEST 19 PASS: legacy purse behavior';

  INSERT INTO public."AuctionPlayer" (
    "id", "auctionId", "playerId",
    "queueOrder", "basePrice", "updatedAt"
  )
  VALUES (
    legacy_ap, legacy_a, p,
    1, 20000000, CURRENT_TIMESTAMP
  );

  IF EXISTS (
    SELECT 1 FROM public."AuctionPlayerAllocation"
    WHERE "auctionId" = legacy_a
  ) THEN
    RAISE EXCEPTION 'TEST 20 FAILED';
  END IF;

  RAISE NOTICE 'TEST 20 PASS: legacy pool without registry';

  DELETE FROM public."AuctionPlayer"
  WHERE "id" = legacy_ap;

  IF FOUND IS FALSE THEN
    RAISE EXCEPTION 'TEST 21 FAILED';
  END IF;

  RAISE NOTICE 'TEST 21 PASS: legacy pool deletion';

  INSERT INTO public."AuctionPlayer" (
    "id", "auctionId", "playerId",
    "queueOrder", "basePrice", "updatedAt"
  )
  VALUES (
    legacy_ap, legacy_a, p,
    1, 20000000, CURRENT_TIMESTAMP
  );

  UPDATE public."Auction"
  SET "status" = 'ACTIVE'
  WHERE "id" = legacy_a;

  IF NOT EXISTS (
    SELECT 1 FROM public."Auction"
    WHERE "id" = legacy_a AND "status" = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'TEST 22 FAILED';
  END IF;

  RAISE NOTICE 'TEST 22 PASS: legacy activation preserved';

  DELETE FROM public."Auction"
  WHERE "id" = legacy_a;

  IF EXISTS (
    SELECT 1 FROM public."AuctionTeam"
    WHERE "auctionId" = legacy_a
  ) OR EXISTS (
    SELECT 1 FROM public."AuctionPlayer"
    WHERE "auctionId" = legacy_a
  ) OR EXISTS (
    SELECT 1 FROM public."AuctionPlayerAllocation"
    WHERE "auctionId" = legacy_a
  ) THEN
    RAISE EXCEPTION 'TEST 23 FAILED';
  END IF;

  RAISE NOTICE 'TEST 23 PASS: legacy cascade deletion';

  -- Formatted auction deletion protection.

  blocked := false;
  BEGIN
    DELETE FROM public."Auction" WHERE "id" = a;
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'TEST 24 FAILED';
  END IF;

  RAISE NOTICE 'TEST 24 PASS: formatted auction deletion rejected';

  blocked := false;
  BEGIN
    DELETE FROM public."AuctionTeam" WHERE "id" = t;
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'TEST 25 FAILED';
  END IF;

  RAISE NOTICE 'TEST 25 PASS: initialized team deletion rejected';

  blocked := false;
  BEGIN
    DELETE FROM public."AuctionPlayerAllocation"
    WHERE "auctionId" = a AND "playerId" = p;
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'TEST 26 FAILED';
  END IF;

  RAISE NOTICE 'TEST 26 PASS: direct registry deletion rejected';

  blocked := false;
  BEGIN
    UPDATE public."AuctionPlayerAllocation"
    SET "allocationType" = 'AUCTION_POOL'
    WHERE "auctionId" = a AND "playerId" = p;
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'TEST 27 FAILED';
  END IF;

  RAISE NOTICE 'TEST 27 PASS: registry identity protected';

  -- Formatted lifecycle protection.

  blocked := false;
  BEGIN
    UPDATE public."Auction"
    SET "status" = 'ACTIVE'
    WHERE "id" = a;
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'TEST 28 FAILED';
  END IF;

  RAISE NOTICE 'TEST 28 PASS: premature activation rejected';

  blocked := false;
  BEGIN
    UPDATE public."Auction"
    SET "status" = 'COMPLETED'
    WHERE "id" = a;
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'TEST 29 FAILED';
  END IF;

  RAISE NOTICE 'TEST 29 PASS: premature completion rejected';

  -- Security probes.
  -- Every probe is rolled back in a PL/pgSQL subtransaction,
  -- including probes where an unexpected mutation succeeds.

  BEGIN
    UPDATE public."AuctionPlayer"
    SET "status" = 'SOLD',
        "teamId" = t,
        "soldPrice" = 2000000
    WHERE "auctionId" = a AND "playerId" = q;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Probe fixture missing';
    END IF;

    RAISE EXCEPTION USING
      ERRCODE = 'P1901',
      MESSAGE = 'Probe mutation accepted';
  EXCEPTION
    WHEN SQLSTATE 'P1901' THEN
      RAISE NOTICE 'PROBE 01 GAP: direct DRAFT sale accepted';
    WHEN integrity_constraint_violation THEN
      RAISE NOTICE 'PROBE 01 PASS: direct DRAFT sale rejected';
  END;

  BEGIN
    UPDATE public."AuctionPlayer"
    SET "status" = 'LIVE'
    WHERE "auctionId" = a AND "playerId" = q;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Probe fixture missing';
    END IF;

    RAISE EXCEPTION USING
      ERRCODE = 'P1902',
      MESSAGE = 'Probe mutation accepted';
  EXCEPTION
    WHEN SQLSTATE 'P1902' THEN
      RAISE NOTICE 'PROBE 02 GAP: direct DRAFT live transition accepted';
    WHEN integrity_constraint_violation THEN
      RAISE NOTICE 'PROBE 02 PASS: direct DRAFT live transition rejected';
  END;

  BEGIN
    INSERT INTO public."AuctionTeam" (
      "id", "auctionId", "teamCode", "teamName",
      "totalPurse", "remainingPurse", "updatedAt"
    )
    VALUES (
      gen_random_uuid(), a2, 'TEST_B', 'Synthetic B',
      1250000000, 1250000000, CURRENT_TIMESTAMP
    );

    RAISE EXCEPTION USING
      ERRCODE = 'P1903',
      MESSAGE = 'Probe mutation accepted';
  EXCEPTION
    WHEN SQLSTATE 'P1903' THEN
      RAISE NOTICE 'PROBE 03 GAP: unselected team accepted';
    WHEN integrity_constraint_violation THEN
      RAISE NOTICE 'PROBE 03 PASS: unselected team rejected';
  END;

  IF NOT EXISTS (
    SELECT 1 FROM public."AuctionPlayer"
    WHERE "auctionId" = a
      AND "playerId" = q
      AND "status" = 'QUEUED'
      AND "teamId" IS NULL
      AND "soldPrice" IS NULL
  ) THEN
    RAISE EXCEPTION 'TEST 30 FAILED: probe rollback';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."AuctionTeam"
    WHERE "auctionId" = a2 AND "teamCode" = 'TEST_B'
  ) THEN
    RAISE EXCEPTION 'TEST 30 FAILED: team probe rollback';
  END IF;

  RAISE NOTICE 'TEST 30 PASS: security probe rollback';



  blocked := false;
  BEGIN
    UPDATE public."Auction"
    SET "selectedTeams" = '["TEST_B"]'::jsonb
    WHERE "id" = a;
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'HARDENING 01 FAILED';
  END IF;

  RAISE NOTICE
    'HARDENING 01 PASS: initialized selection locked';

  blocked := false;
  BEGIN
    UPDATE public."Auction"
    SET "phase" = 'BIDDING'
    WHERE "id" = a;
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'HARDENING 02 FAILED';
  END IF;

  RAISE NOTICE
    'HARDENING 02 PASS: premature bidding phase rejected';

  blocked := false;
  BEGIN
    INSERT INTO public."AuctionPlayer" (
      "id", "auctionId", "playerId",
      "queueOrder", "basePrice", "status",
      "teamId", "soldPrice", "updatedAt"
    )
    VALUES (
      gen_random_uuid(), a2, q,
      1, 2000000, 'SOLD',
      t3, 2000000, CURRENT_TIMESTAMP
    );
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'HARDENING 03 FAILED';
  END IF;

  RAISE NOTICE
    'HARDENING 03 PASS: direct sold insertion rejected';

  blocked := false;
  BEGIN
    INSERT INTO public."AuctionPlayer" (
      "id", "auctionId", "playerId",
      "queueOrder", "basePrice", "status", "updatedAt"
    )
    VALUES (
      gen_random_uuid(), a2, q,
      1, 2000000, 'LIVE', CURRENT_TIMESTAMP
    );
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'HARDENING 04 FAILED';
  END IF;

  RAISE NOTICE
    'HARDENING 04 PASS: direct live insertion rejected';



  blocked := false;
  BEGIN
    UPDATE public."AuctionDataset"
    SET "contentDigest" = repeat('e',64)
    WHERE "id" = d;
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'ROLE 10 FAILED';
  END IF;

  RAISE NOTICE
    'ROLE 10 PASS: verified dataset immutable';

  blocked := false;
  BEGIN
    UPDATE public."AuctionRulebook"
    SET "teamPurse" = 1500000000
    WHERE "id" = r;
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'ROLE 11 FAILED';
  END IF;

  RAISE NOTICE
    'ROLE 11 PASS: verified rulebook immutable';

  blocked := false;
  BEGIN
    UPDATE public."AuctionDatasetPlayer"
    SET "basePrice" = 3000000
    WHERE "datasetId" = d AND "playerId" = q;
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'ROLE 12 FAILED';
  END IF;

  RAISE NOTICE
    'ROLE 12 PASS: published dataset child immutable';

  blocked := false;
  BEGIN
    INSERT INTO public."AuctionPlayerAllocation" (
      "auctionId", "playerId", "allocationType"
    )
    VALUES (a2, q, 'AUCTION_POOL');
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'ROLE 13 FAILED';
  END IF;

  RAISE NOTICE
    'ROLE 13 PASS: orphan allocation rejected';

  IF NOT EXISTS (
    SELECT 1 FROM public."AuctionTeam"
    WHERE "id" = t
      AND "retentionDeduction" = 180000000
      AND "remainingPurse" = 1070000000
  ) THEN
    RAISE EXCEPTION 'ROLE 14 FAILED';
  END IF;

  RAISE NOTICE
    'ROLE 14 PASS: finalized financial integrity';

  IF NOT EXISTS (
    SELECT 1 FROM public."AuctionPlayer"
    WHERE "auctionId" = a AND "playerId" = q
      AND "status" = 'QUEUED'
      AND "teamId" IS NULL
      AND "soldPrice" IS NULL
  ) THEN
    RAISE EXCEPTION 'ROLE 15 FAILED';
  END IF;

  RAISE NOTICE
    'ROLE 15 PASS: final lifecycle integrity';

END;
$test$;

ROLLBACK;

DO $verify$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public."Auction"
    WHERE "leagueId" = 'CP19_OFFICIAL_TEST'
  ) OR EXISTS (
    SELECT 1 FROM public."AuctionDataset"
    WHERE "leagueId" = 'CP19_OFFICIAL_TEST'
  ) OR EXISTS (
    SELECT 1 FROM public."AuctionRulebook"
    WHERE "leagueId" = 'CP19_OFFICIAL_TEST'
  ) OR EXISTS (
    SELECT 1 FROM public."Player"
    WHERE "name" IN (
      'CP19 Official Retained',
      'CP19 Official Released'
    )
  ) THEN
    RAISE EXCEPTION 'Fixture rollback failed';
  END IF;

  RAISE NOTICE 'TEST 31 PASS: synthetic fixture rollback';
END;
$verify$;

DO $cleanup$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'cp19_app_047a325207'
  ) THEN
    RAISE EXCEPTION 'Temporary role remains';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'cp19_unauthorized_role'
  ) THEN
    RAISE EXCEPTION 'Unauthorized role remains';
  END IF;

  IF to_regclass(
    'public.cp19_unauthorized'
  ) IS NOT NULL THEN
    RAISE EXCEPTION 'Unauthorized table remains';
  END IF;

  RAISE NOTICE
    'ROLE 16 PASS: temporary role and DDL cleanup';
END;
$cleanup$;
