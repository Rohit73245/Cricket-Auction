BEGIN;

-- 20270102050000_harden_retention_settlement_and_guards
--
-- Additive CP21 Part 2 final financial integrity and database hardening:
--   1. Deferred database-level retention purchase and purse reconciliation
--      on BOTH public."AuctionTeam" and public."AuctionPlayer"
--      (INSERT, UPDATE, DELETE) for OFFICIAL_RETENTION and CUSTOM_RETENTION
--      (both EXISTING_LEAGUE and CUSTOM modes), enforcing exact purse
--      reconciliation, exclusive AUCTION_POOL allocation, same-auction
--      player/team binding, and atomic RTM settlement parity.
--   2. Explicit validation of all four emergency pause metadata fields
--      during ACTIVE -> COMPLETED transitions in
--      public.auction_block_unimplemented_activation().
--   3. Tightened SET search_path = pg_catalog with explicit schema
--      qualification on RTM settlement and retention lifecycle triggers.
--
-- Preserves all previously committed migrations and the FRESH_SQUAD fence.

-- 1. Unified retention purse and purchase reconciliation trigger function.
CREATE OR REPLACE FUNCTION public.auction_reconcile_retention_team_purse()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  v_auction_id uuid;
  v_player_row_id uuid;
  v_old_team_id uuid := NULL;
  v_new_team_id uuid := NULL;
  v_team_ids uuid[] := ARRAY[]::uuid[];
  v_team_id uuid;
  a public."Auction"%ROWTYPE;
  p public."AuctionPlayer"%ROWTYPE;
  d public."AuctionCustomRetentionRtmDecision"%ROWTYPE;
  t public."AuctionTeam"%ROWTYPE;
  v_sold numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_auction_id := OLD."auctionId";
  ELSE
    v_auction_id := NEW."auctionId";
  END IF;

  SELECT * INTO a
  FROM public."Auction"
  WHERE "id" = v_auction_id;

  IF NOT FOUND
     OR a."format"::text NOT IN ('OFFICIAL_RETENTION', 'CUSTOM_RETENTION')
  THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'AuctionTeam' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;

    IF OLD."retentionInitializedAt" IS NULL THEN
      RETURN NEW;
    END IF;

    SELECT * INTO t
    FROM public."AuctionTeam"
    WHERE "auctionId" = v_auction_id
      AND "id" = NEW."id";

    IF NOT FOUND THEN
      RETURN NEW;
    END IF;

    SELECT COALESCE(pg_catalog.sum("soldPrice"), 0)
      INTO v_sold
    FROM public."AuctionPlayer"
    WHERE "auctionId" = v_auction_id
      AND "teamId" = t."id"
      AND "status"::text = 'SOLD';

    IF t."remainingPurse" IS NULL
       OR t."remainingPurse" < 0
       OR t."remainingPurse" = 'NaN'::numeric
       OR t."totalPurse" IS DISTINCT FROM (
         t."retentionDeduction" + v_sold + t."remainingPurse"
       )
    THEN
      RAISE EXCEPTION 'Retention team purse reconciliation failed'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  -- TG_TABLE_NAME = 'AuctionPlayer'
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    v_old_team_id := OLD."teamId";
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    v_new_team_id := NEW."teamId";
    v_player_row_id := NEW."id";

    -- Inspect the final end-of-transaction player state.
    SELECT * INTO p
    FROM public."AuctionPlayer"
    WHERE "auctionId" = v_auction_id
      AND "id" = v_player_row_id;

    IF FOUND THEN
      IF p."status"::text = 'SOLD' THEN
        IF p."teamId" IS NULL
           OR p."soldPrice" IS NULL
           OR p."soldPrice" = 'NaN'::numeric
           OR p."soldPrice" < p."basePrice"
           OR p."completedAt" IS NULL
        THEN
          RAISE EXCEPTION 'Retention sold player requires complete atomic settlement metadata'
            USING ERRCODE = '23514';
        END IF;

        IF NOT EXISTS (
          SELECT 1
          FROM public."AuctionTeam" tm
          WHERE tm."auctionId" = v_auction_id
            AND tm."id" = p."teamId"
        ) THEN
          RAISE EXCEPTION 'Retention sold player cross-auction or missing team binding'
            USING ERRCODE = '23514';
        END IF;

        IF NOT EXISTS (
          SELECT 1
          FROM public."AuctionPlayerAllocation" pa
          WHERE pa."auctionId" = v_auction_id
            AND pa."playerId" = p."playerId"
            AND pa."allocationType"::text = 'AUCTION_POOL'
        ) OR EXISTS (
          SELECT 1
          FROM public."AuctionRetainedPlayer" rp
          WHERE rp."auctionId" = v_auction_id
            AND rp."playerId" = p."playerId"
        ) THEN
          RAISE EXCEPTION 'Retention sold player violates exclusive auction-pool allocation'
            USING ERRCODE = '23514';
        END IF;

        SELECT * INTO d
        FROM public."AuctionCustomRetentionRtmDecision"
        WHERE "auctionId" = v_auction_id
          AND "auctionPlayerId" = p."id";

        IF FOUND THEN
          IF d."phase" IS DISTINCT FROM 'RESOLVED'
             OR d."settledAt" IS NULL
             OR d."winningTeamId" IS DISTINCT FROM p."teamId"
             OR d."currentPrice" IS DISTINCT FROM p."soldPrice"
             OR d."settledAt" IS DISTINCT FROM p."completedAt"
          THEN
            RAISE EXCEPTION 'Retention sold player conflicts with RTM decision settlement'
              USING ERRCODE = '23514';
          END IF;
        END IF;

        v_new_team_id := p."teamId";
      ELSE
        IF p."teamId" IS NOT NULL OR p."soldPrice" IS NOT NULL THEN
          RAISE EXCEPTION 'Unsold or active retention player cannot carry team or soldPrice'
            USING ERRCODE = '23514';
        END IF;
      END IF;
    END IF;
  END IF;

  IF v_old_team_id IS NOT NULL THEN
    v_team_ids := pg_catalog.array_append(v_team_ids, v_old_team_id);
  END IF;
  IF v_new_team_id IS NOT NULL
     AND (v_old_team_id IS NULL OR v_new_team_id IS DISTINCT FROM v_old_team_id)
  THEN
    v_team_ids := pg_catalog.array_append(v_team_ids, v_new_team_id);
  END IF;

  FOREACH v_team_id IN ARRAY v_team_ids LOOP
    SELECT * INTO t
    FROM public."AuctionTeam"
    WHERE "auctionId" = v_auction_id
      AND "id" = v_team_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Retention player references missing or cross-auction team'
        USING ERRCODE = '23514';
    END IF;

    IF t."retentionInitializedAt" IS NULL THEN
      CONTINUE;
    END IF;

    SELECT COALESCE(pg_catalog.sum("soldPrice"), 0)
      INTO v_sold
    FROM public."AuctionPlayer"
    WHERE "auctionId" = v_auction_id
      AND "teamId" = t."id"
      AND "status"::text = 'SOLD';

    IF t."remainingPurse" IS NULL
       OR t."remainingPurse" < 0
       OR t."remainingPurse" = 'NaN'::numeric
       OR t."totalPurse" IS DISTINCT FROM (
         t."retentionDeduction" + v_sold + t."remainingPurse"
       )
    THEN
      RAISE EXCEPTION 'Retention purchase purse reconciliation failed'
        USING ERRCODE = '23514';
    END IF;
  END LOOP;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS "AuctionPlayer_reconcile_retention_purse" ON public."AuctionPlayer";

CREATE CONSTRAINT TRIGGER "AuctionPlayer_reconcile_retention_purse"
AFTER INSERT OR UPDATE OF "status", "teamId", "soldPrice", "completedAt", "basePrice", "auctionId", "playerId" OR DELETE
ON public."AuctionPlayer"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION public.auction_reconcile_retention_team_purse();

-- 2. Explicit validation of all four emergency pause metadata fields on
--    ACTIVE -> COMPLETED while preserving the FRESH_SQUAD fence identically.
CREATE OR REPLACE FUNCTION public.auction_block_unimplemented_activation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  v_team_count bigint;
  v_player_count bigint;
  v_retained_count bigint;
  v_alloc_count bigint;
  v_min_order integer;
  v_max_order integer;
  v_rb public."AuctionRulebook"%ROWTYPE;
BEGIN
  IF NEW."format" IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW."format" = 'FRESH_SQUAD' AND NEW."status" IN ('ACTIVE', 'COMPLETED') THEN
    RAISE EXCEPTION 'Formatted auction activation is not enabled'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."status" NOT IN ('ACTIVE', 'COMPLETED') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'Formatted auction cannot be inserted directly as ACTIVE or COMPLETED'
      USING ERRCODE = '23514';
  END IF;

  IF OLD."status" = 'PAUSED' AND NEW."status" = 'ACTIVE' THEN
    IF NEW."format" NOT IN ('OFFICIAL_RETENTION', 'CUSTOM_RETENTION')
       OR NEW."configurationLockedAt" IS NULL
       OR NEW."queueFinalizedAt" IS NULL
       OR NEW."emergencyPausedAt" IS NOT NULL
       OR NEW."emergencyPauseRemainingMs" IS NOT NULL
       OR NEW."emergencyPausePhase" IS NOT NULL
       OR NEW."emergencyPausePlayerId" IS NOT NULL
       OR NEW."finalReviewStartedAt" IS NOT NULL
       OR NEW."finalReviewEndsAt" IS NOT NULL
    THEN
      RAISE EXCEPTION 'Invalid retention auction resume state'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."status" = 'ACTIVE' AND NEW."status" = 'COMPLETED' THEN
    IF NEW."format" NOT IN ('OFFICIAL_RETENTION', 'CUSTOM_RETENTION')
       OR OLD."phase" IS DISTINCT FROM 'FINAL_REVIEW'
       OR NEW."phase" IS DISTINCT FROM 'FINISHED'
       OR NEW."emergencyPausedAt" IS NOT NULL
       OR NEW."emergencyPauseRemainingMs" IS NOT NULL
       OR NEW."emergencyPausePhase" IS NOT NULL
       OR NEW."emergencyPausePlayerId" IS NOT NULL
       OR EXISTS (
         SELECT 1 FROM public."AuctionCustomRetentionRtmDecision"
         WHERE "auctionId" = NEW."id" AND "settledAt" IS NULL
       )
    THEN
      RAISE EXCEPTION 'Invalid retention auction completion transition'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."status" IS DISTINCT FROM 'DRAFT' OR NEW."status" IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'Formatted auction status transition not permitted'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."format" = 'OFFICIAL_RETENTION' AND NEW."mode" IS DISTINCT FROM 'EXISTING_LEAGUE' THEN
    RAISE EXCEPTION 'Invalid OFFICIAL_RETENTION mode'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."format" = 'CUSTOM_RETENTION' AND NEW."mode" NOT IN ('EXISTING_LEAGUE', 'CUSTOM') THEN
    RAISE EXCEPTION 'Invalid CUSTOM_RETENTION mode'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."hostUserId" IS NULL
     OR NEW."configurationLockedAt" IS NULL
     OR NEW."queueFinalizedAt" IS NULL
     OR NEW."queueFinalizedAt" < NEW."configurationLockedAt"
     OR NEW."queueMode" IS NULL
     OR NEW."phase" IS DISTINCT FROM 'IDLE'
     OR NEW."emergencyPausedAt" IS NOT NULL
     OR NEW."emergencyPauseRemainingMs" IS NOT NULL
     OR NEW."emergencyPausePhase" IS NOT NULL
     OR NEW."emergencyPausePlayerId" IS NOT NULL
     OR NEW."finalReviewStartedAt" IS NOT NULL
     OR NEW."finalReviewEndsAt" IS NOT NULL
  THEN
    RAISE EXCEPTION 'Retention auction incomplete or contains invalid pre-activation state'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."mode" = 'EXISTING_LEAGUE' THEN
    IF NEW."rulebookId" IS NULL OR NEW."datasetId" IS NULL THEN
      RAISE EXCEPTION 'Missing bound rulebook or dataset snapshot'
        USING ERRCODE = '23514';
    END IF;

    SELECT * INTO v_rb
    FROM public."AuctionRulebook"
    WHERE "id" = NEW."rulebookId"
      AND "verifiedAt" IS NOT NULL
      AND "contentDigest" ~ '^[0-9a-f]{64}$';

    IF NOT FOUND
       OR v_rb."format" IS DISTINCT FROM NEW."format"
       OR v_rb."leagueId" IS DISTINCT FROM NEW."leagueId"
       OR v_rb."season" IS DISTINCT FROM NEW."season"
    THEN
      RAISE EXCEPTION 'Invalid or unverified bound rulebook snapshot'
        USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public."AuctionDataset" d
      WHERE d."id" = NEW."datasetId"
        AND d."verifiedAt" IS NOT NULL
        AND d."contentDigest" ~ '^[0-9a-f]{64}$'
        AND d."leagueId" = NEW."leagueId"
        AND d."season" = NEW."season"
        AND (
          (NEW."format" = 'OFFICIAL_RETENTION' AND d."officialRetentionReady" IS TRUE)
          OR (NEW."format" = 'CUSTOM_RETENTION' AND d."customRetentionReady" IS TRUE)
        )
    ) THEN
      RAISE EXCEPTION 'Invalid or unverified bound dataset snapshot'
        USING ERRCODE = '23514';
    END IF;

    IF NEW."format" = 'CUSTOM_RETENTION' AND NOT EXISTS (
      SELECT 1 FROM public."AuctionExistingLeagueRetentionState" s
      WHERE s."auctionId" = NEW."id"
    ) THEN
      RAISE EXCEPTION 'Missing Existing League retention provenance state'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT 1
      FROM public."AuctionCustomRetentionFinalizationProvenance" f
      WHERE f."auctionId" = NEW."id"
        AND f."payload"->>'auctionId' = NEW."id"::text
        AND f."payload" ? 'minimumSquadSize'
        AND f."payload" ? 'bidIncrements'
        AND (NOT (f."payload" ? 'maximumOverseasPlayers')
             OR f."payload"->'maximumOverseasPlayers' = 'null'::jsonb)
    ) THEN
      RAISE EXCEPTION 'Custom Retention missing authoritative persisted live rules'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  SELECT pg_catalog.count(*) INTO v_team_count
  FROM public."AuctionTeam"
  WHERE "auctionId" = NEW."id";

  IF v_team_count < 2
     OR EXISTS (
       SELECT 1
       FROM public."AuctionTeam" t
       WHERE t."auctionId" = NEW."id"
         AND (
           t."retentionInitializedAt" IS DISTINCT FROM NEW."configurationLockedAt"
           OR (NEW."format" = 'CUSTOM_RETENTION' AND t."ownerUserId" IS NULL)
           OR t."remainingPurse" < 0
           OR t."remainingPurse" = 'NaN'::numeric
           OR t."totalPurse" IS DISTINCT FROM (t."retentionDeduction" + t."remainingPurse")
           OR t."squadCompletedAt" IS NOT NULL
         )
     )
  THEN
    RAISE EXCEPTION 'Retention teams incomplete or financially inconsistent'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_catalog.count(*), pg_catalog.min("queueOrder"), pg_catalog.max("queueOrder")
  INTO v_player_count, v_min_order, v_max_order
  FROM public."AuctionPlayer"
  WHERE "auctionId" = NEW."id";

  SELECT pg_catalog.count(*) INTO v_retained_count
  FROM public."AuctionRetainedPlayer"
  WHERE "auctionId" = NEW."id";

  SELECT pg_catalog.count(*) INTO v_alloc_count
  FROM public."AuctionPlayerAllocation"
  WHERE "auctionId" = NEW."id";

  IF v_player_count = 0
     OR v_min_order IS DISTINCT FROM 1
     OR v_max_order IS DISTINCT FROM v_player_count
     OR v_alloc_count <> (v_player_count + v_retained_count)
     OR EXISTS (
       SELECT 1 FROM public."AuctionPlayer"
       WHERE "auctionId" = NEW."id"
         AND ("status" IS DISTINCT FROM 'QUEUED' OR "teamId" IS NOT NULL OR "soldPrice" IS NOT NULL)
     )
     OR EXISTS (
       SELECT 1 FROM public."Bid" WHERE "auctionId" = NEW."id"
     )
     OR EXISTS (
       SELECT 1
       FROM public."AuctionRetainedPlayer" rp
       JOIN public."AuctionPlayer" ap
         ON ap."auctionId" = rp."auctionId" AND ap."playerId" = rp."playerId"
       WHERE rp."auctionId" = NEW."id"
     )
  THEN
    RAISE EXCEPTION 'Retention queue or allocation inconsistent at activation'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

-- 3. Tighten SET search_path = pg_catalog with explicit schema qualification.
CREATE OR REPLACE FUNCTION public.auction_require_atomic_rtm_settlement()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  d public."AuctionCustomRetentionRtmDecision"%ROWTYPE;
  p public."AuctionPlayer"%ROWTYPE;
  t public."AuctionTeam"%ROWTYPE;
  purchased_spend numeric;
BEGIN
  SELECT * INTO d
  FROM public."AuctionCustomRetentionRtmDecision"
  WHERE "auctionId" = NEW."auctionId"
    AND "auctionPlayerId" = NEW."auctionPlayerId";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RTM decision disappeared before commit'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO p
  FROM public."AuctionPlayer"
  WHERE "auctionId" = d."auctionId"
    AND "id" = d."auctionPlayerId";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RTM player disappeared before commit'
      USING ERRCODE = '23514';
  END IF;

  IF d."phase" <> 'RESOLVED' THEN
    IF d."settledAt" IS NOT NULL
       OR p."status"::text IS DISTINCT FROM 'LIVE'
       OR p."teamId" IS NOT NULL
       OR p."soldPrice" IS NOT NULL
    THEN
      RAISE EXCEPTION 'Pending RTM player cannot be settled'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF d."settledAt" IS NULL
     OR d."winningTeamId" IS NULL
     OR p."status"::text IS DISTINCT FROM 'SOLD'
     OR p."teamId" IS DISTINCT FROM d."winningTeamId"
     OR p."soldPrice" IS DISTINCT FROM d."currentPrice"
     OR p."completedAt" IS DISTINCT FROM d."settledAt"
  THEN
    RAISE EXCEPTION 'Resolved RTM requires atomic financial settlement'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO t
  FROM public."AuctionTeam"
  WHERE "auctionId" = d."auctionId"
    AND "id" = d."winningTeamId";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RTM winning team unavailable'
      USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(pg_catalog.sum("soldPrice"), 0)
    INTO purchased_spend
  FROM public."AuctionPlayer"
  WHERE "auctionId" = d."auctionId"
    AND "teamId" = d."winningTeamId"
    AND "status"::text = 'SOLD';

  IF t."remainingPurse" < 0
     OR t."totalPurse" IS DISTINCT FROM (
       t."retentionDeduction" +
       purchased_spend +
       t."remainingPurse"
     )
  THEN
    RAISE EXCEPTION 'RTM final purse reconciliation failed'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.auction_protect_foundation_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  IF NEW."format" IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW."format" = 'FRESH_SQUAD' THEN
    IF NEW."status"::text IS DISTINCT FROM 'DRAFT'
       OR NEW."phase"::text IS DISTINCT FROM 'IDLE'
    THEN
      RAISE EXCEPTION
        'Formatted auction activation is not implemented'
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."format" IN ('OFFICIAL_RETENTION', 'CUSTOM_RETENTION') THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW."status"::text IS DISTINCT FROM 'DRAFT'
         OR NEW."phase"::text IS DISTINCT FROM 'IDLE'
      THEN
        RAISE EXCEPTION
          'Retention auction must be created in DRAFT IDLE state'
          USING ERRCODE = '23514';
      END IF;
    ELSE
      IF NOT (
        (NEW."status"::text = 'DRAFT' AND NEW."phase"::text = 'IDLE')
        OR (
          NEW."status"::text = 'ACTIVE'
          AND NEW."phase"::text IN ('IDLE', 'SET_PREPARATION', 'BIDDING', 'FINAL_REVIEW')
        )
        OR (
          NEW."status"::text = 'PAUSED'
          AND NEW."phase"::text IN ('SET_PREPARATION', 'BIDDING')
        )
        OR (
          NEW."status"::text = 'COMPLETED'
          AND NEW."phase"::text = 'FINISHED'
        )
      ) THEN
        RAISE EXCEPTION
          'Invalid retention auction lifecycle state'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSE
    RAISE EXCEPTION
      'Formatted auction activation is not implemented'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."selectedTeams" IS NOT NULL
     AND pg_catalog.jsonb_typeof(NEW."selectedTeams") IS DISTINCT FROM 'array'
  THEN
    RAISE EXCEPTION
      'Selected teams must be a JSON array'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW."selectedTeams" IS DISTINCT FROM OLD."selectedTeams"
       AND EXISTS (
         SELECT 1
         FROM public."AuctionTeam"
         WHERE "auctionId" = OLD."id"
       )
    THEN
      RAISE EXCEPTION
        'Team selection is locked after initialization'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.auction_require_draft_pool_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  parent_format public."AuctionFormat";
  parent_status text;
  parent_finalized timestamp;
BEGIN
  SELECT "format", "status"::text, "queueFinalizedAt"
  INTO parent_format, parent_status, parent_finalized
  FROM public."Auction"
  WHERE "id" = NEW."auctionId"
  FOR UPDATE;

  IF parent_format IS NULL THEN
    RETURN NEW;
  END IF;

  IF parent_format = 'FRESH_SQUAD'
     OR TG_OP = 'INSERT'
     OR parent_status = 'DRAFT'
  THEN
    IF parent_status IS DISTINCT FROM 'DRAFT'
       OR NEW."status"::text IS DISTINCT FROM 'QUEUED'
       OR NEW."teamId" IS NOT NULL
       OR NEW."soldPrice" IS NOT NULL
    THEN
      RAISE EXCEPTION
        'Formatted auction pool must remain in draft state'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF parent_format NOT IN ('OFFICIAL_RETENTION', 'CUSTOM_RETENTION')
     OR parent_finalized IS NULL
  THEN
    RAISE EXCEPTION
      'Formatted auction pool must remain in draft state'
      USING ERRCODE = '23514';
  END IF;

  IF parent_status = 'PAUSED' THEN
    IF NEW."status" IS DISTINCT FROM OLD."status"
       OR NEW."teamId" IS DISTINCT FROM OLD."teamId"
       OR NEW."soldPrice" IS DISTINCT FROM OLD."soldPrice"
       OR NEW."completedAt" IS DISTINCT FROM OLD."completedAt"
    THEN
      RAISE EXCEPTION
        'Auction player cannot change status or settlement while paused'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF parent_status IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION
      'Auction player cannot be modified outside ACTIVE status'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."status"::text = 'SOLD' THEN
    IF NEW."teamId" IS NULL
       OR NEW."soldPrice" IS NULL
       OR NEW."soldPrice" = 'NaN'::numeric
       OR NEW."soldPrice" < NEW."basePrice"
       OR NOT EXISTS (
         SELECT 1
         FROM public."AuctionTeam" t
         WHERE t."auctionId" = NEW."auctionId"
           AND t."id" = NEW."teamId"
       )
    THEN
      RAISE EXCEPTION
        'Sold retention player requires valid same-auction team and price >= basePrice'
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."status"::text IN ('QUEUED', 'LIVE', 'UNSOLD', 'NOT_AUCTIONED') THEN
    IF NEW."teamId" IS NOT NULL OR NEW."soldPrice" IS NOT NULL THEN
      RAISE EXCEPTION
        'Unsold or active retention player cannot carry team or soldPrice'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION
      'Unsupported retention player status'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.auction_guard_custom_materialized_parent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  p public."AuctionCustomRetentionFinalizationProvenance"%ROWTYPE;
  chosen jsonb;
BEGIN
  IF NEW."mode" IS DISTINCT FROM 'CUSTOM'
     OR NEW."format" IS DISTINCT FROM 'CUSTOM_RETENTION'
  THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."configurationLockedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'Custom retention auction cannot be created locked'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."configurationLockedAt" IS NOT NULL THEN
    IF (
      pg_catalog.to_jsonb(NEW) - ARRAY[
        'queueFinalizedAt',
        'status',
        'phase',
        'currentSetNumber',
        'preparationEndsAt',
        'emergencyPausedAt',
        'emergencyPauseRemainingMs',
        'emergencyPausePhase',
        'emergencyPausePlayerId',
        'finalReviewStartedAt',
        'finalReviewEndsAt',
        'updatedAt'
      ]
    ) IS DISTINCT FROM (
      pg_catalog.to_jsonb(OLD) - ARRAY[
        'queueFinalizedAt',
        'status',
        'phase',
        'currentSetNumber',
        'preparationEndsAt',
        'emergencyPausedAt',
        'emergencyPauseRemainingMs',
        'emergencyPausePhase',
        'emergencyPausePlayerId',
        'finalReviewStartedAt',
        'finalReviewEndsAt',
        'updatedAt'
      ]
    ) THEN
      RAISE EXCEPTION 'Finalized custom retention configuration is immutable'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."configurationLockedAt" IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO STRICT p
  FROM public."AuctionCustomRetentionFinalizationProvenance"
  WHERE "auctionId" = NEW."id";

  SELECT pg_catalog.jsonb_agg(v->>'teamCode' ORDER BY position)
  INTO chosen
  FROM pg_catalog.jsonb_array_elements(p."payload"->'teams')
    WITH ORDINALITY x(v, position);

  IF NEW."configurationLockedAt" IS DISTINCT FROM p."createdAt"
     OR NEW."selectedTeams" IS DISTINCT FROM chosen
     OR NEW."excludedPlayerIds" IS DISTINCT FROM '[]'::jsonb
     OR NEW."queueMode"::text IS DISTINCT FROM p."payload"->>'queueMode'
     OR NEW."queueFinalizedAt" IS NOT NULL
     OR NEW."status" IS DISTINCT FROM 'DRAFT'
     OR NEW."phase" IS DISTINCT FROM 'IDLE'
     OR (
       pg_catalog.to_jsonb(NEW) - ARRAY[
         'configurationLockedAt', 'selectedTeams', 'excludedPlayerIds',
         'queueMode', 'updatedAt'
       ]
     ) IS DISTINCT FROM (
       pg_catalog.to_jsonb(OLD) - ARRAY[
         'configurationLockedAt', 'selectedTeams', 'excludedPlayerIds',
         'queueMode', 'updatedAt'
       ]
     )
  THEN
    RAISE EXCEPTION 'Invalid custom retention lock transition'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.auction_guard_custom_materialized_team()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  a public."Auction"%ROWTYPE;
  team jsonb;
  target_auction uuid;
  salary_total numeric;
  retained_count bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_auction := OLD."auctionId";
  ELSE
    target_auction := NEW."auctionId";
  END IF;

  SELECT * INTO a FROM public."Auction" WHERE "id" = target_auction;

  IF a."mode" IS DISTINCT FROM 'CUSTOM'
     OR a."format" IS DISTINCT FROM 'CUSTOM_RETENTION'
  THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO STRICT a
  FROM public."Auction"
  WHERE "id" = target_auction
  FOR UPDATE;

  IF TG_OP = 'DELETE' OR a."configurationLockedAt" IS NULL THEN
    RAISE EXCEPTION 'Invalid custom retention team mutation'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD."retentionInitializedAt" IS NOT NULL
     AND a."status" = 'ACTIVE'
  THEN
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."auctionId" IS DISTINCT FROM OLD."auctionId"
       OR NEW."teamCode" IS DISTINCT FROM OLD."teamCode"
       OR NEW."teamName" IS DISTINCT FROM OLD."teamName"
       OR NEW."ownerUserId" IS DISTINCT FROM OLD."ownerUserId"
       OR NEW."totalPurse" IS DISTINCT FROM OLD."totalPurse"
       OR NEW."retentionDeduction" IS DISTINCT FROM OLD."retentionDeduction"
       OR NEW."retentionPurseAdjustment" IS DISTINCT FROM OLD."retentionPurseAdjustment"
       OR NEW."retentionInitializedAt" IS DISTINCT FROM OLD."retentionInitializedAt"
       OR NEW."remainingPurse" < 0
       OR NEW."remainingPurse" = 'NaN'::numeric
       OR NEW."remainingPurse" > (NEW."totalPurse" - NEW."retentionDeduction")
    THEN
      RAISE EXCEPTION 'Finalized custom retention team is immutable'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF a."status" IS DISTINCT FROM 'DRAFT' OR a."phase" IS DISTINCT FROM 'IDLE' THEN
    RAISE EXCEPTION 'Invalid custom retention team mutation'
      USING ERRCODE = '23514';
  END IF;

  SELECT v INTO team
  FROM public."AuctionCustomRetentionFinalizationProvenance" p
  CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(p."payload"->'teams') v
  WHERE p."auctionId" = a."id"
    AND v->>'teamCode' = NEW."teamCode";

  IF team IS NULL
     OR NEW."ownerUserId" IS DISTINCT FROM (team->>'ownerUserId')::uuid
     OR NEW."teamName" IS DISTINCT FROM team->>'teamName'
     OR NEW."totalPurse" IS DISTINCT FROM (team->>'totalPurse')::numeric
     OR NEW."retentionPurseAdjustment" IS DISTINCT FROM 0
     OR NEW."squadCompletedAt" IS NOT NULL
     OR NEW."squadCompletionSource" IS NOT NULL
  THEN
    RAISE EXCEPTION 'Custom retention team ownership or purse mismatch'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."retentionInitializedAt" IS NOT NULL
       OR NEW."retentionDeduction" IS DISTINCT FROM 0
       OR NEW."remainingPurse" IS DISTINCT FROM NEW."totalPurse"
    THEN
      RAISE EXCEPTION 'Invalid initial custom retention purse'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."retentionInitializedAt" IS NOT NULL
     OR NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."auctionId" IS DISTINCT FROM OLD."auctionId"
     OR NEW."teamCode" IS DISTINCT FROM OLD."teamCode"
     OR NEW."ownerUserId" IS DISTINCT FROM OLD."ownerUserId"
     OR NEW."totalPurse" IS DISTINCT FROM OLD."totalPurse"
     OR NEW."retentionInitializedAt" IS DISTINCT FROM a."configurationLockedAt"
  THEN
    RAISE EXCEPTION 'Finalized custom retention team is immutable'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_catalog.count(*), COALESCE(pg_catalog.sum("salary"), 0)
  INTO retained_count, salary_total
  FROM public."AuctionRetainedPlayer"
  WHERE "auctionId" = a."id" AND "teamId" = NEW."id";

  IF retained_count IS DISTINCT FROM (team->>'retainedCount')::bigint
     OR salary_total IS DISTINCT FROM (team->>'retentionDeduction')::numeric
     OR NEW."retentionDeduction" IS DISTINCT FROM salary_total
     OR NEW."remainingPurse" IS DISTINCT FROM (NEW."totalPurse" - salary_total)
     OR NEW."remainingPurse" < 0
  THEN
    RAISE EXCEPTION 'Custom retention initialized ledger mismatch'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.auction_guard_scoped_custom_allocation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  a public."Auction"%ROWTYPE;
  target_auction uuid;
  target_player uuid;
  scope_auction uuid;
  item jsonb;
  team_code text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_auction := OLD."auctionId";
    target_player := OLD."playerId";
  ELSE
    target_auction := NEW."auctionId";
    target_player := NEW."playerId";
  END IF;

  SELECT "auctionId" INTO scope_auction
  FROM public."AuctionCustomRetentionInventoryIdentity"
  WHERE "playerId" = target_player;

  IF scope_auction IS NOT NULL
     AND scope_auction IS DISTINCT FROM target_auction
  THEN
    RAISE EXCEPTION 'Scoped custom player cannot cross auction'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO a FROM public."Auction" WHERE "id" = target_auction;

  IF a."mode" IS DISTINCT FROM 'CUSTOM'
     OR a."format" IS DISTINCT FROM 'CUSTOM_RETENTION'
  THEN
    IF TG_OP = 'UPDATE' AND EXISTS (
      SELECT 1 FROM public."AuctionCustomRetentionInventoryIdentity"
      WHERE "playerId" = OLD."playerId"
    ) THEN
      RAISE EXCEPTION 'Finalized scoped custom allocation is immutable'
        USING ERRCODE = '23514';
    END IF;
    IF scope_auction IS NOT NULL THEN
      RAISE EXCEPTION 'Scoped custom player cannot enter another format'
        USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO STRICT a
  FROM public."Auction"
  WHERE "id" = target_auction
  FOR UPDATE;

  IF TG_OP = 'UPDATE'
     AND TG_TABLE_NAME = 'AuctionPlayer'
     AND a."configurationLockedAt" IS NOT NULL
     AND a."queueFinalizedAt" IS NOT NULL
     AND a."status" IN ('ACTIVE', 'PAUSED')
  THEN
    IF NEW."id" IS NOT DISTINCT FROM OLD."id"
       AND NEW."auctionId" IS NOT DISTINCT FROM OLD."auctionId"
       AND NEW."playerId" IS NOT DISTINCT FROM OLD."playerId"
       AND NEW."queueOrder" IS NOT DISTINCT FROM OLD."queueOrder"
       AND NEW."basePrice" IS NOT DISTINCT FROM OLD."basePrice"
       AND NEW."officialSerial" IS NOT DISTINCT FROM OLD."officialSerial"
       AND NEW."setNumber" IS NOT DISTINCT FROM OLD."setNumber"
       AND NEW."setCode" IS NOT DISTINCT FROM OLD."setCode"
       AND NEW."setAssignmentSource" IS NOT DISTINCT FROM OLD."setAssignmentSource"
    THEN
      RETURN NEW;
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND EXISTS (
    SELECT 1 FROM public."AuctionCustomRetentionInventoryIdentity"
    WHERE "playerId" = OLD."playerId"
  ) THEN
    RAISE EXCEPTION 'Finalized scoped custom allocation is immutable'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP <> 'INSERT'
     OR a."configurationLockedAt" IS NULL
     OR a."status" IS DISTINCT FROM 'DRAFT'
     OR a."phase" IS DISTINCT FROM 'IDLE'
     OR a."queueFinalizedAt" IS NOT NULL
  THEN
    RAISE EXCEPTION 'Invalid custom allocation mutation'
      USING ERRCODE = '23514';
  END IF;

  item := public.auction_custom_inventory_entry(target_auction, target_player);

  IF item IS NULL THEN
    RAISE EXCEPTION 'Missing verified custom inventory identity'
      USING ERRCODE = '23514';
  END IF;

  IF TG_TABLE_NAME = 'AuctionPlayer' THEN
    IF item->>'disposition' IS DISTINCT FROM 'AUCTION_POOL'
       OR NEW."status" IS DISTINCT FROM 'QUEUED'
       OR NEW."teamId" IS NOT NULL
       OR NEW."soldPrice" IS NOT NULL
       OR NEW."basePrice" IS DISTINCT FROM (item->'source'->>'basePrice')::numeric
       OR NEW."queueOrder" IS DISTINCT FROM (item->>'queueOrder')::integer
       OR NEW."officialSerial" IS NOT NULL
       OR NEW."setNumber" IS NOT NULL
       OR NEW."setCode" IS NOT NULL
       OR NEW."setAssignmentSource" IS NOT NULL
       OR NEW."biddingStartedAt" IS NOT NULL
       OR NEW."biddingEndsAt" IS NOT NULL
       OR NEW."completedAt" IS NOT NULL
       OR EXISTS (
         SELECT 1 FROM public."AuctionTeam"
         WHERE "auctionId" = a."id"
           AND "retentionInitializedAt" IS DISTINCT FROM a."configurationLockedAt"
       )
    THEN
      RAISE EXCEPTION 'Custom auction pool provenance mismatch'
        USING ERRCODE = '23514';
    END IF;

  ELSIF TG_TABLE_NAME = 'AuctionRetainedPlayer' THEN
    SELECT "teamCode" INTO team_code
    FROM public."AuctionTeam"
    WHERE "auctionId" = a."id" AND "id" = NEW."teamId";

    IF item->>'disposition' IS DISTINCT FROM 'RETAINED'
       OR team_code IS DISTINCT FROM item->>'teamCode'
       OR NEW."salary" IS DISTINCT FROM (item->>'salary')::numeric
       OR NEW."purseDeduction" IS DISTINCT FROM (item->>'purseDeduction')::numeric
       OR NEW."classification"::text IS DISTINCT FROM NULLIF(item->'source'->>'classification', '')
       OR NEW."isOverseas" IS DISTINCT FROM COALESCE((item->'source'->>'isOverseas')::boolean, false)
       OR NEW."retentionSlot" IS NOT NULL
    THEN
      RAISE EXCEPTION 'Custom retained allocation provenance mismatch'
        USING ERRCODE = '23514';
    END IF;

  ELSIF TG_TABLE_NAME = 'AuctionPlayerAllocation' THEN
    IF NEW."allocationType"::text IS DISTINCT FROM item->>'disposition' THEN
      RAISE EXCEPTION 'Custom allocation registry provenance mismatch'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unknown custom allocation table';
  END IF;

  RETURN NEW;
END;
$function$;

COMMIT;
