BEGIN;

-- 20270101183000_enable_retention_live_lifecycle_transitions
--
-- Completes controlled live lifecycle support for OFFICIAL_RETENTION and
-- CUSTOM_RETENTION (both EXISTING_LEAGUE and CUSTOM) while strictly
-- preserving:
--   * legacy auctions (format IS NULL),
--   * the FRESH_SQUAD activation fence (DRAFT/IDLE & DRAFT/QUEUED only),
--   * immutable configuration, snapshot, team, retained, queue, and
--     allocation identities,
--   * exact financial reconciliation and paused-state mutation blocks.

-- 1. Parent Auction lifecycle guard: lift DRAFT-only block for retention
--    formats only; keep FRESH_SQUAD fenced and all inserts DRAFT/IDLE.
CREATE OR REPLACE FUNCTION public.auction_protect_foundation_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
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

-- 2. AuctionPlayer lifecycle guard: keep FRESH_SQUAD strictly DRAFT/QUEUED
--    and all inserts DRAFT/QUEUED, while permitting live state transitions
--    for finalized OFFICIAL_RETENTION and CUSTOM_RETENTION pools.
CREATE OR REPLACE FUNCTION public.auction_require_draft_pool_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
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
           AND t.id = NEW."teamId"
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

-- 3. Fully Customised parent lock guard: keep every configuration and
--    provenance field strictly immutable after lock, while allowing
--    lifecycle columns to advance through dedicated queue/activation/
--    pause/final-review guards.
CREATE OR REPLACE FUNCTION public.auction_guard_custom_materialized_parent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  p public."AuctionCustomRetentionFinalizationProvenance"%ROWTYPE;
  chosen jsonb;
BEGIN
  IF NEW.mode IS DISTINCT FROM 'CUSTOM'
     OR NEW.format IS DISTINCT FROM 'CUSTOM_RETENTION'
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
  WHERE "auctionId" = NEW.id;

  SELECT pg_catalog.jsonb_agg(v->>'teamCode' ORDER BY position)
  INTO chosen
  FROM pg_catalog.jsonb_array_elements(p.payload->'teams')
    WITH ORDINALITY x(v, position);

  IF NEW."configurationLockedAt" IS DISTINCT FROM p."createdAt"
     OR NEW."selectedTeams" IS DISTINCT FROM chosen
     OR NEW."excludedPlayerIds" IS DISTINCT FROM '[]'::jsonb
     OR NEW."queueMode"::text IS DISTINCT FROM p.payload->>'queueMode'
     OR NEW."queueFinalizedAt" IS NOT NULL
     OR NEW.status IS DISTINCT FROM 'DRAFT'
     OR NEW.phase IS DISTINCT FROM 'IDLE'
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

-- 4. Fully Customised team guard: keep DELETE forbidden and all ownership/
--    initial-finance columns immutable after initialization, while allowing
--    live ACTIVE purse deductions (reconciled at commit by
--    AuctionTeam_reconcile_retention_purse) and squad completion timestamps.
CREATE OR REPLACE FUNCTION public.auction_guard_custom_materialized_team()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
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

  SELECT * INTO a FROM public."Auction" WHERE id = target_auction;

  IF a.mode IS DISTINCT FROM 'CUSTOM'
     OR a.format IS DISTINCT FROM 'CUSTOM_RETENTION'
  THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO STRICT a
  FROM public."Auction"
  WHERE id = target_auction
  FOR UPDATE;

  IF TG_OP = 'DELETE' OR a."configurationLockedAt" IS NULL THEN
    RAISE EXCEPTION 'Invalid custom retention team mutation'
      USING ERRCODE = '23514';
  END IF;

  -- Live ACTIVE team updates after retention initialization:
  -- only remainingPurse and squad completion fields may change.
  IF TG_OP = 'UPDATE'
     AND OLD."retentionInitializedAt" IS NOT NULL
     AND a.status = 'ACTIVE'
  THEN
    IF NEW.id IS DISTINCT FROM OLD.id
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

  IF a.status IS DISTINCT FROM 'DRAFT' OR a.phase IS DISTINCT FROM 'IDLE' THEN
    RAISE EXCEPTION 'Invalid custom retention team mutation'
      USING ERRCODE = '23514';
  END IF;

  SELECT v INTO team
  FROM public."AuctionCustomRetentionFinalizationProvenance" p
  CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(p.payload->'teams') v
  WHERE p."auctionId" = a.id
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
     OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW."auctionId" IS DISTINCT FROM OLD."auctionId"
     OR NEW."teamCode" IS DISTINCT FROM OLD."teamCode"
     OR NEW."ownerUserId" IS DISTINCT FROM OLD."ownerUserId"
     OR NEW."totalPurse" IS DISTINCT FROM OLD."totalPurse"
     OR NEW."retentionInitializedAt" IS DISTINCT FROM a."configurationLockedAt"
  THEN
    RAISE EXCEPTION 'Finalized custom retention team is immutable'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_catalog.count(*), COALESCE(pg_catalog.sum(salary), 0)
  INTO retained_count, salary_total
  FROM public."AuctionRetainedPlayer"
  WHERE "auctionId" = a.id AND "teamId" = NEW.id;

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

-- 5. Scoped custom allocation guard: keep retained rows, registry rows,
--    INSERT, DELETE, and pool identity/price/order strictly immutable,
--    while permitting live AuctionPlayer lifecycle updates during ACTIVE
--    (and timer-only updates during PAUSED).
CREATE OR REPLACE FUNCTION public.auction_guard_scoped_custom_allocation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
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

  SELECT * INTO a FROM public."Auction" WHERE id = target_auction;

  IF a.mode IS DISTINCT FROM 'CUSTOM'
     OR a.format IS DISTINCT FROM 'CUSTOM_RETENTION'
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
  WHERE id = target_auction
  FOR UPDATE;

  IF TG_OP = 'UPDATE'
     AND TG_TABLE_NAME = 'AuctionPlayer'
     AND a."configurationLockedAt" IS NOT NULL
     AND a."queueFinalizedAt" IS NOT NULL
     AND a.status IN ('ACTIVE', 'PAUSED')
  THEN
    IF NEW.id IS NOT DISTINCT FROM OLD.id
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
     OR a.status IS DISTINCT FROM 'DRAFT'
     OR a.phase IS DISTINCT FROM 'IDLE'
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
       OR NEW.status IS DISTINCT FROM 'QUEUED'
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
         WHERE "auctionId" = a.id
           AND "retentionInitializedAt" IS DISTINCT FROM a."configurationLockedAt"
       )
    THEN
      RAISE EXCEPTION 'Custom auction pool provenance mismatch'
        USING ERRCODE = '23514';
    END IF;

  ELSIF TG_TABLE_NAME = 'AuctionRetainedPlayer' THEN
    SELECT "teamCode" INTO team_code
    FROM public."AuctionTeam"
    WHERE "auctionId" = a.id AND id = NEW."teamId";

    IF item->>'disposition' IS DISTINCT FROM 'RETAINED'
       OR team_code IS DISTINCT FROM item->>'teamCode'
       OR NEW.salary IS DISTINCT FROM (item->>'salary')::numeric
       OR NEW."purseDeduction" IS DISTINCT FROM (item->>'purseDeduction')::numeric
       OR NEW.classification::text IS DISTINCT FROM NULLIF(item->'source'->>'classification', '')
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

-- 6. Relax DRAFT/queueFinalizedAt-only clauses in Auction_format_references_check
--    for locked & finalized CUSTOM + CUSTOM_RETENTION auctions while preserving
--    every null-reference, host, queueMode, selectedTeams, and exclusion check.
ALTER TABLE public."Auction"
  DROP CONSTRAINT "Auction_format_references_check",
  ADD CONSTRAINT "Auction_format_references_check"
  CHECK (
    (
      "format" IS NULL
      AND "rulebookId" IS NULL
      AND "datasetId" IS NULL
    )
    OR (
      "format" IS NOT NULL
      AND "mode" = 'EXISTING_LEAGUE'::"AuctionMode"
      AND "leagueId" IS NOT NULL
      AND "season" IS NOT NULL
      AND "rulebookId" IS NOT NULL
      AND "datasetId" IS NOT NULL
    )
    OR (
      (
        "format" = 'CUSTOM_RETENTION'::"AuctionFormat"
        AND "mode" = 'CUSTOM'::"AuctionMode"
        AND "leagueId" IS NULL
        AND "season" IS NULL
        AND "rulebookId" IS NULL
        AND "datasetId" IS NULL
        AND "leagueRulesId" IS NULL
        AND "hostUserId" IS NOT NULL
        AND "status" = 'DRAFT'::"AuctionStatus"
        AND "phase" = 'IDLE'::"AuctionPhase"
        AND "configurationLockedAt" IS NULL
        AND "queueFinalizedAt" IS NULL
      ) IS TRUE
    )
    OR (
      (
        "format" = 'CUSTOM_RETENTION'::"AuctionFormat"
        AND "mode" = 'CUSTOM'::"AuctionMode"
        AND "leagueId" IS NULL
        AND "season" IS NULL
        AND "rulebookId" IS NULL
        AND "datasetId" IS NULL
        AND "leagueRulesId" IS NULL
        AND "hostUserId" IS NOT NULL
        AND "configurationLockedAt" IS NOT NULL
        AND "queueMode" IS NOT NULL
        AND pg_catalog.jsonb_typeof("selectedTeams") = 'array'::text
        AND "excludedPlayerIds" = '[]'::jsonb
        AND (
          (
            "queueFinalizedAt" IS NULL
            AND "status" = 'DRAFT'::"AuctionStatus"
            AND "phase" = 'IDLE'::"AuctionPhase"
          )
          OR (
            "queueFinalizedAt" IS NOT NULL
            AND "queueFinalizedAt" >= "configurationLockedAt"
            AND (
              ("status" = 'DRAFT'::"AuctionStatus" AND "phase" = 'IDLE'::"AuctionPhase")
              OR ("status" = 'ACTIVE'::"AuctionStatus" AND "phase" IN ('IDLE'::"AuctionPhase", 'SET_PREPARATION'::"AuctionPhase", 'BIDDING'::"AuctionPhase", 'FINAL_REVIEW'::"AuctionPhase"))
              OR ("status" = 'PAUSED'::"AuctionStatus" AND "phase" IN ('SET_PREPARATION'::"AuctionPhase", 'BIDDING'::"AuctionPhase"))
              OR ("status" = 'COMPLETED'::"AuctionStatus" AND "phase" = 'FINISHED'::"AuctionPhase")
            )
          )
        )
      ) IS TRUE
    )
  );

-- 7. Align auction_configuration_lock_check with finalized/active CUSTOM +
--    CUSTOM_RETENTION auctions (matching Auction_format_references_check).
ALTER TABLE public."Auction"
  DROP CONSTRAINT "auction_configuration_lock_check",
  ADD CONSTRAINT "auction_configuration_lock_check"
  CHECK (
    "configurationLockedAt" IS NULL
    OR (
      (
        (NOT ("format" IS DISTINCT FROM 'FRESH_SQUAD'::"AuctionFormat"))
        OR (NOT ("format" IS DISTINCT FROM 'OFFICIAL_RETENTION'::"AuctionFormat"))
        OR (NOT ("format" IS DISTINCT FROM 'CUSTOM_RETENTION'::"AuctionFormat"))
      )
      AND "mode" = 'EXISTING_LEAGUE'::"AuctionMode"
      AND "hostUserId" IS NOT NULL
      AND "queueMode" IS NOT NULL
      AND "excludedPlayerIds" IS NOT NULL
      AND "selectedTeams" IS NOT NULL
      AND pg_catalog.jsonb_typeof("selectedTeams") = 'array'::text
    )
    OR (
      (
        "format" = 'CUSTOM_RETENTION'::"AuctionFormat"
        AND "mode" = 'CUSTOM'::"AuctionMode"
        AND "leagueId" IS NULL
        AND "season" IS NULL
        AND "rulebookId" IS NULL
        AND "datasetId" IS NULL
        AND "leagueRulesId" IS NULL
        AND "hostUserId" IS NOT NULL
        AND "configurationLockedAt" IS NOT NULL
        AND "queueMode" IS NOT NULL
        AND pg_catalog.jsonb_typeof("selectedTeams") = 'array'::text
        AND "excludedPlayerIds" = '[]'::jsonb
        AND (
          (
            "queueFinalizedAt" IS NULL
            AND "status" = 'DRAFT'::"AuctionStatus"
            AND "phase" = 'IDLE'::"AuctionPhase"
          )
          OR (
            "queueFinalizedAt" IS NOT NULL
            AND "queueFinalizedAt" >= "configurationLockedAt"
            AND (
              ("status" = 'DRAFT'::"AuctionStatus" AND "phase" = 'IDLE'::"AuctionPhase")
              OR ("status" = 'ACTIVE'::"AuctionStatus" AND "phase" IN ('IDLE'::"AuctionPhase", 'SET_PREPARATION'::"AuctionPhase", 'BIDDING'::"AuctionPhase", 'FINAL_REVIEW'::"AuctionPhase"))
              OR ("status" = 'PAUSED'::"AuctionStatus" AND "phase" IN ('SET_PREPARATION'::"AuctionPhase", 'BIDDING'::"AuctionPhase"))
              OR ("status" = 'COMPLETED'::"AuctionStatus" AND "phase" = 'FINISHED'::"AuctionPhase")
            )
          )
        )
      ) IS TRUE
    )
  );

COMMIT;
