BEGIN;

-- 1. Foundation lifecycle guard: preserve FRESH_SQUAD DRAFT/IDLE lock;
--    permit OFFICIAL_RETENTION & CUSTOM_RETENTION live lifecycle ONLY after
--    both configurationLockedAt and queueFinalizedAt are permanently set.
CREATE OR REPLACE FUNCTION public.auction_protect_foundation_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  IF NEW."format" IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW."format" IN ('OFFICIAL_RETENTION', 'CUSTOM_RETENTION')
     AND NEW."configurationLockedAt" IS NOT NULL
     AND NEW."queueFinalizedAt" IS NOT NULL
  THEN
    IF NEW."status"::text NOT IN ('DRAFT', 'ACTIVE', 'PAUSED', 'COMPLETED') THEN
      RAISE EXCEPTION 'Invalid retention auction status'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."status"::text IS DISTINCT FROM 'DRAFT'
     OR NEW."phase"::text IS DISTINCT FROM 'IDLE'
  THEN
    RAISE EXCEPTION 'Formatted auction activation is not implemented'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."selectedTeams" IS NOT NULL
     AND pg_catalog.jsonb_typeof(NEW."selectedTeams") IS DISTINCT FROM 'array'
  THEN
    RAISE EXCEPTION 'Selected teams must be a JSON array'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW."selectedTeams" IS DISTINCT FROM OLD."selectedTeams"
       AND EXISTS (
         SELECT 1 FROM public."AuctionTeam" WHERE "auctionId" = OLD."id"
       )
    THEN
      RAISE EXCEPTION 'Team selection is locked after initialization'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

-- 2. Draft pool guard: permit live status/settlement updates on finalized, ACTIVE
--    retention auctions while preserving FRESH_SQUAD and DRAFT locks.
CREATE OR REPLACE FUNCTION public.auction_require_draft_pool_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  parent_format public."AuctionFormat";
  parent_status text;
  parent_queue_finalized timestamp(3);
BEGIN
  SELECT "format", "status"::text, "queueFinalizedAt"
  INTO parent_format, parent_status, parent_queue_finalized
  FROM public."Auction"
  WHERE "id" = NEW."auctionId"
  FOR UPDATE;

  IF parent_format IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
     AND parent_format IN ('OFFICIAL_RETENTION', 'CUSTOM_RETENTION')
     AND parent_status = 'ACTIVE'
     AND parent_queue_finalized IS NOT NULL
     AND NEW."auctionId" IS NOT DISTINCT FROM OLD."auctionId"
     AND NEW."playerId" IS NOT DISTINCT FROM OLD."playerId"
     AND NEW."basePrice" IS NOT DISTINCT FROM OLD."basePrice"
     AND NEW."queueOrder" IS NOT DISTINCT FROM OLD."queueOrder"
  THEN
    RETURN NEW;
  END IF;

  IF parent_status IS DISTINCT FROM 'DRAFT'
     OR NEW."status"::text IS DISTINCT FROM 'QUEUED'
     OR NEW."teamId" IS NOT NULL
     OR NEW."soldPrice" IS NOT NULL
  THEN
    RAISE EXCEPTION 'Formatted auction pool must remain in draft state'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

-- 3. Pool eligibility guard: permit live UPDATE (no player/basePrice changes) on
--    finalized, ACTIVE retention auctions; keep DRAFT/INSERT checks intact.
CREATE OR REPLACE FUNCTION public.auction_validate_pool_eligibility()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  a public."Auction"%ROWTYPE;
  p public."AuctionDatasetPlayer"%ROWTYPE;
  v_expected_price numeric;
BEGIN
  SELECT * INTO a
  FROM public."Auction"
  WHERE "id" = NEW."auctionId"
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pool auction missing'
      USING ERRCODE = '23503';
  END IF;

  IF a."format" IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
     AND a."format" IN ('OFFICIAL_RETENTION', 'CUSTOM_RETENTION')
     AND a."status" = 'ACTIVE'
     AND a."queueFinalizedAt" IS NOT NULL
     AND NEW."playerId" IS NOT DISTINCT FROM OLD."playerId"
     AND NEW."basePrice" IS NOT DISTINCT FROM OLD."basePrice"
     AND NEW."queueOrder" IS NOT DISTINCT FROM OLD."queueOrder"
  THEN
    RETURN NEW;
  END IF;

  IF a."status" IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'Pool eligibility changes require DRAFT'
      USING ERRCODE = '23514';
  END IF;

  IF a."format" = 'CUSTOM_RETENTION' AND a."mode" = 'CUSTOM' THEN
    -- Custom mode pool eligibility is governed by auction_guard_custom_materialized_pool.
    RETURN NEW;
  END IF;

  SELECT * INTO p
  FROM public."AuctionDatasetPlayer"
  WHERE "datasetId" = a."datasetId"
    AND "playerId" = NEW."playerId";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Player absent from verified dataset'
      USING ERRCODE = '23514';
  END IF;

  IF a."format" = 'FRESH_SQUAD' THEN
    IF NOT (
      p."isOfficialAuctionListed"
      OR p."isEligibleReleasedPlayer"
      OR p."officialRetainedTeamCode" IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'Player ineligible for Fresh Squad'
        USING ERRCODE = '23514';
    END IF;
    v_expected_price := p."basePrice";
  ELSIF a."format" = 'OFFICIAL_RETENTION' THEN
    IF p."officialRetainedTeamCode" IS NOT NULL
       OR NOT (p."isOfficialAuctionListed" OR p."isEligibleReleasedPlayer")
    THEN
      RAISE EXCEPTION 'Player ineligible for Official Retention'
        USING ERRCODE = '23514';
    END IF;
    v_expected_price := p."basePrice";
  ELSIF a."format" = 'CUSTOM_RETENTION' AND a."mode" = 'EXISTING_LEAGUE' THEN
    IF TG_OP <> 'INSERT'
       OR a."phase" IS DISTINCT FROM 'IDLE'
       OR a."configurationLockedAt" IS NULL
       OR a."queueFinalizedAt" IS NOT NULL
       OR a."hostUserId" IS NULL
       OR a."rulebookId" IS NULL
       OR a."datasetId" IS NULL
    THEN
      RAISE EXCEPTION 'Custom retention pool requires locked draft'
        USING ERRCODE = '23514';
    END IF;
    IF p."priceSource" = 'OFFICIAL' THEN
      v_expected_price := p."basePrice";
    ELSIF p."classification" = 'CAPPED' THEN
      v_expected_price := 20000000.00;
    ELSIF p."classification" = 'UNCAPPED' THEN
      v_expected_price := 5000000.00;
    ELSE
      RAISE EXCEPTION 'Custom retention fallback classification invalid'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'Custom retention pool activation is inactive'
      USING ERRCODE = '23514';
  END IF;

  IF v_expected_price IS NULL OR NEW."basePrice" IS DISTINCT FROM v_expected_price THEN
    RAISE EXCEPTION 'Pool base price differs from verified dataset'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

-- 4. Custom materialized parent guard: keep configuration, ownership & provenance
--    immutable after configurationLockedAt while permitting narrow live lifecycle columns.
CREATE OR REPLACE FUNCTION public.auction_guard_custom_materialized_parent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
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
        'queueFinalizedAt', 'status', 'phase', 'currentSetNumber',
        'preparationEndsAt', 'emergencyPausedAt', 'emergencyPauseRemainingMs',
        'emergencyPausePhase', 'emergencyPausePlayerId',
        'finalReviewStartedAt', 'finalReviewEndsAt', 'updatedAt'
      ]
    ) IS DISTINCT FROM (
      pg_catalog.to_jsonb(OLD) - ARRAY[
        'queueFinalizedAt', 'status', 'phase', 'currentSetNumber',
        'preparationEndsAt', 'emergencyPausedAt', 'emergencyPauseRemainingMs',
        'emergencyPausePhase', 'emergencyPausePlayerId',
        'finalReviewStartedAt', 'finalReviewEndsAt', 'updatedAt'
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
         'configurationLockedAt','selectedTeams','excludedPlayerIds',
         'queueMode','updatedAt'
       ]
     ) IS DISTINCT FROM (
       pg_catalog.to_jsonb(OLD) - ARRAY[
         'configurationLockedAt','selectedTeams','excludedPlayerIds',
         'queueMode','updatedAt'
       ]
     )
  THEN
    RAISE EXCEPTION 'Invalid custom retention lock transition'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

-- 5. Custom materialized team guard: keep identity, ownership & retention deductions
--    immutable after initialization while allowing live settlement updates reconciled
--    by AuctionTeam_reconcile_retention_purse.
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
  IF TG_OP = 'DELETE' THEN target_auction := OLD."auctionId";
  ELSE target_auction := NEW."auctionId"; END IF;

  SELECT * INTO a FROM public."Auction" WHERE id = target_auction;

  IF a.mode IS DISTINCT FROM 'CUSTOM'
     OR a.format IS DISTINCT FROM 'CUSTOM_RETENTION'
  THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO STRICT a FROM public."Auction"
  WHERE id = target_auction FOR UPDATE;

  IF TG_OP = 'UPDATE'
     AND a."configurationLockedAt" IS NOT NULL
     AND a."queueFinalizedAt" IS NOT NULL
     AND a.status = 'ACTIVE'
     AND OLD."retentionInitializedAt" IS NOT NULL
     AND (
       pg_catalog.to_jsonb(NEW) - ARRAY[
         'remainingPurse', 'squadCompletedAt', 'squadCompletionSource', 'updatedAt'
       ]
     ) = (
       pg_catalog.to_jsonb(OLD) - ARRAY[
         'remainingPurse', 'squadCompletedAt', 'squadCompletionSource', 'updatedAt'
       ]
     )
  THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE'
     OR a."configurationLockedAt" IS NULL
     OR a.status IS DISTINCT FROM 'DRAFT'
     OR a.phase IS DISTINCT FROM 'IDLE'
  THEN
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
  THEN
    RAISE EXCEPTION 'Finalized custom retention team is immutable'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_catalog.count(*), COALESCE(pg_catalog.sum(rp.salary), 0)
  INTO retained_count, salary_total
  FROM public."AuctionRetainedPlayer" rp
  WHERE rp."auctionId" = a.id
    AND rp."teamId" = NEW.id;

  IF NEW."retentionInitializedAt" IS DISTINCT FROM a."configurationLockedAt"
     OR NEW."retentionDeduction" IS DISTINCT FROM salary_total
     OR NEW."remainingPurse" IS DISTINCT FROM NEW."totalPurse" - salary_total
     OR NEW."remainingPurse" < 0
  THEN
    RAISE EXCEPTION 'Custom retention team initialization mismatch'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

-- 6. Scoped custom allocation guard: permit live AuctionPlayer status/settlement
--    updates on finalized ACTIVE CUSTOM_RETENTION auctions while preserving all
--    cross-auction, retained-player, registry and identity immutability fences.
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

  SELECT * INTO a FROM public."Auction" WHERE id = target_auction;

  IF TG_OP = 'UPDATE'
     AND TG_TABLE_NAME = 'AuctionPlayer'
     AND a.mode = 'CUSTOM'
     AND a.format = 'CUSTOM_RETENTION'
     AND a."configurationLockedAt" IS NOT NULL
     AND a."queueFinalizedAt" IS NOT NULL
     AND a.status = 'ACTIVE'
     AND (
       pg_catalog.to_jsonb(NEW) - ARRAY[
         'status', 'teamId', 'soldPrice', 'biddingStartedAt',
         'biddingEndsAt', 'completedAt', 'updatedAt'
       ]
     ) = (
       pg_catalog.to_jsonb(OLD) - ARRAY[
         'status', 'teamId', 'soldPrice', 'biddingStartedAt',
         'biddingEndsAt', 'completedAt', 'updatedAt'
       ]
     )
  THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND EXISTS (
    SELECT 1 FROM public."AuctionCustomRetentionInventoryIdentity"
    WHERE "playerId" = OLD."playerId"
  ) THEN
    RAISE EXCEPTION 'Finalized scoped custom allocation is immutable'
      USING ERRCODE = '23514';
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

  IF a.mode IS DISTINCT FROM 'CUSTOM'
     OR a.format IS DISTINCT FROM 'CUSTOM_RETENTION'
  THEN
    IF scope_auction IS NOT NULL THEN
      RAISE EXCEPTION 'Scoped custom player cannot enter another format'
        USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO STRICT a
  FROM public."Auction" WHERE id = target_auction FOR UPDATE;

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
       OR NEW.classification::text IS DISTINCT FROM NULLIF(item->'source'->>'classification','')
       OR NEW."isOverseas" IS DISTINCT FROM COALESCE((item->'source'->>'isOverseas')::boolean,false)
       OR NEW."retentionSlot" IS NOT NULL
    THEN
      RAISE EXCEPTION 'Custom retained allocation provenance mismatch'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

COMMIT;
