BEGIN;

ALTER TYPE public."AuctionSetAssignmentSource" ADD VALUE 'CUSTOM_HOST';

ALTER TABLE public."Auction"
  DROP CONSTRAINT "Auction_format_references_check",
  ADD CONSTRAINT "Auction_format_references_check"
  CHECK ((
    ((((format IS NULL) AND ("rulebookId" IS NULL) AND ("datasetId" IS NULL)) OR ((format IS NOT NULL) AND (mode = 'EXISTING_LEAGUE'::"AuctionMode") AND ("leagueId" IS NOT NULL) AND (season IS NOT NULL) AND ("rulebookId" IS NOT NULL) AND ("datasetId" IS NOT NULL)) OR (((format = 'CUSTOM_RETENTION'::"AuctionFormat") AND (mode = 'CUSTOM'::"AuctionMode") AND ("leagueId" IS NULL) AND (season IS NULL) AND ("rulebookId" IS NULL) AND ("datasetId" IS NULL) AND ("leagueRulesId" IS NULL) AND ("hostUserId" IS NOT NULL) AND (status = 'DRAFT'::"AuctionStatus") AND (phase = 'IDLE'::"AuctionPhase") AND ("configurationLockedAt" IS NULL) AND ("queueFinalizedAt" IS NULL)) IS TRUE) OR (((format = 'CUSTOM_RETENTION'::"AuctionFormat") AND (mode = 'CUSTOM'::"AuctionMode") AND ("leagueId" IS NULL) AND (season IS NULL) AND ("rulebookId" IS NULL) AND ("datasetId" IS NULL) AND ("leagueRulesId" IS NULL) AND ("hostUserId" IS NOT NULL) AND ("configurationLockedAt" IS NOT NULL) AND ("queueMode" IS NOT NULL) AND (jsonb_typeof("selectedTeams") = 'array'::text) AND ("excludedPlayerIds" = '[]'::jsonb) AND ((("queueFinalizedAt" IS NULL) AND (status = 'DRAFT'::"AuctionStatus") AND (phase = 'IDLE'::"AuctionPhase")) OR (("queueFinalizedAt" IS NOT NULL) AND ("queueFinalizedAt" >= "configurationLockedAt") AND (((status = 'DRAFT'::"AuctionStatus") AND (phase = 'IDLE'::"AuctionPhase")) OR ((status = 'ACTIVE'::"AuctionStatus") AND (phase = ANY (ARRAY['IDLE'::"AuctionPhase", 'SET_PREPARATION'::"AuctionPhase", 'BIDDING'::"AuctionPhase", 'FINAL_REVIEW'::"AuctionPhase"]))) OR ((status = 'PAUSED'::"AuctionStatus") AND (phase = ANY (ARRAY['SET_PREPARATION'::"AuctionPhase", 'BIDDING'::"AuctionPhase"]))) OR ((status = 'COMPLETED'::"AuctionStatus") AND (phase = 'FINISHED'::"AuctionPhase")))))) IS TRUE)))
    OR ((
        format = 'FRESH_SQUAD'
        AND mode = 'CUSTOM'
        AND "leagueId" IS NULL
        AND season IS NULL
        AND "rulebookId" IS NULL
        AND "datasetId" IS NULL
        AND "leagueRulesId" IS NULL
        AND "hostUserId" IS NOT NULL
        AND status = 'DRAFT'
        AND phase = 'IDLE'
        AND "configurationLockedAt" IS NULL
        AND "queueFinalizedAt" IS NULL
        AND "selectedTeams" IS NULL
        AND "excludedPlayerIds" IS NULL
        AND "queueMode" IS NULL
        AND "bidIncrements" IS NULL
        AND "currentSetNumber" IS NULL
        AND "preparationEndsAt" IS NULL
) IS TRUE)) OR (
(
  format = 'FRESH_SQUAD'
  AND mode = 'CUSTOM'
  AND "leagueId" IS NULL
  AND season IS NULL
  AND "rulebookId" IS NULL
  AND "datasetId" IS NULL
  AND "leagueRulesId" IS NULL
  AND "hostUserId" IS NOT NULL
  AND status = 'DRAFT'
  AND phase = 'IDLE'
  AND "configurationLockedAt" IS NOT NULL
  AND ("queueFinalizedAt" IS NULL OR "queueFinalizedAt" >= "configurationLockedAt")
  AND jsonb_typeof("selectedTeams") = 'array'
  AND jsonb_array_length("selectedTeams") >= 2
  AND "excludedPlayerIds" = '[]'::jsonb
  AND "queueMode" IS NOT NULL
  AND "bidIncrements" IS NULL
  AND "currentSetNumber" IS NULL
  AND "preparationEndsAt" IS NULL
) IS TRUE
));

ALTER TABLE public."Auction"
  DROP CONSTRAINT "auction_configuration_lock_check",
  ADD CONSTRAINT "auction_configuration_lock_check"
  CHECK (((("configurationLockedAt" IS NULL) OR (((NOT (format IS DISTINCT FROM 'FRESH_SQUAD'::"AuctionFormat")) OR (NOT (format IS DISTINCT FROM 'OFFICIAL_RETENTION'::"AuctionFormat")) OR (NOT (format IS DISTINCT FROM 'CUSTOM_RETENTION'::"AuctionFormat"))) AND (mode = 'EXISTING_LEAGUE'::"AuctionMode") AND ("hostUserId" IS NOT NULL) AND ("queueMode" IS NOT NULL) AND ("excludedPlayerIds" IS NOT NULL) AND ("selectedTeams" IS NOT NULL) AND (jsonb_typeof("selectedTeams") = 'array'::text)) OR (((format = 'CUSTOM_RETENTION'::"AuctionFormat") AND (mode = 'CUSTOM'::"AuctionMode") AND ("leagueId" IS NULL) AND (season IS NULL) AND ("rulebookId" IS NULL) AND ("datasetId" IS NULL) AND ("leagueRulesId" IS NULL) AND ("hostUserId" IS NOT NULL) AND ("configurationLockedAt" IS NOT NULL) AND ("queueMode" IS NOT NULL) AND (jsonb_typeof("selectedTeams") = 'array'::text) AND ("excludedPlayerIds" = '[]'::jsonb) AND ((("queueFinalizedAt" IS NULL) AND (status = 'DRAFT'::"AuctionStatus") AND (phase = 'IDLE'::"AuctionPhase")) OR (("queueFinalizedAt" IS NOT NULL) AND ("queueFinalizedAt" >= "configurationLockedAt") AND (((status = 'DRAFT'::"AuctionStatus") AND (phase = 'IDLE'::"AuctionPhase")) OR ((status = 'ACTIVE'::"AuctionStatus") AND (phase = ANY (ARRAY['IDLE'::"AuctionPhase", 'SET_PREPARATION'::"AuctionPhase", 'BIDDING'::"AuctionPhase", 'FINAL_REVIEW'::"AuctionPhase"]))) OR ((status = 'PAUSED'::"AuctionStatus") AND (phase = ANY (ARRAY['SET_PREPARATION'::"AuctionPhase", 'BIDDING'::"AuctionPhase"]))) OR ((status = 'COMPLETED'::"AuctionStatus") AND (phase = 'FINISHED'::"AuctionPhase")))))) IS TRUE))) OR (
(
  format = 'FRESH_SQUAD'
  AND mode = 'CUSTOM'
  AND "leagueId" IS NULL
  AND season IS NULL
  AND "rulebookId" IS NULL
  AND "datasetId" IS NULL
  AND "leagueRulesId" IS NULL
  AND "hostUserId" IS NOT NULL
  AND status = 'DRAFT'
  AND phase = 'IDLE'
  AND "configurationLockedAt" IS NOT NULL
  AND ("queueFinalizedAt" IS NULL OR "queueFinalizedAt" >= "configurationLockedAt")
  AND jsonb_typeof("selectedTeams") = 'array'
  AND jsonb_array_length("selectedTeams") >= 2
  AND "excludedPlayerIds" = '[]'::jsonb
  AND "queueMode" IS NOT NULL
  AND "bidIncrements" IS NULL
  AND "currentSetNumber" IS NULL
  AND "preparationEndsAt" IS NULL
) IS TRUE
));

ALTER TABLE public."Auction"
  DROP CONSTRAINT "auction_queue_finalization_check",
  ADD CONSTRAINT "auction_queue_finalization_check" CHECK (
    "queueFinalizedAt" IS NULL OR (
      (
        (format = 'FRESH_SQUAD' AND mode IN ('EXISTING_LEAGUE','CUSTOM'))
        OR (format = 'OFFICIAL_RETENTION' AND mode = 'EXISTING_LEAGUE')
        OR (format = 'CUSTOM_RETENTION' AND mode IN ('EXISTING_LEAGUE','CUSTOM'))
      )
      AND "hostUserId" IS NOT NULL AND "configurationLockedAt" IS NOT NULL
      AND "queueMode" IS NOT NULL
      AND "queueFinalizedAt" >= "configurationLockedAt"
    )
  );

CREATE OR REPLACE FUNCTION public.auction_guard_custom_fresh_parent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  p public."AuctionCustomFreshSquadInitialization"%ROWTYPE;
BEGIN
  IF NEW.mode IS DISTINCT FROM 'CUSTOM'
     OR NEW.format IS DISTINCT FROM 'FRESH_SQUAD'
  THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."configurationLockedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'Custom Fresh Squad cannot be created locked'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF OLD."configurationLockedAt" IS NOT NULL THEN
    IF OLD."queueFinalizedAt" IS NULL
       AND NEW."queueFinalizedAt" IS NOT NULL
       AND (to_jsonb(NEW) - ARRAY['queueFinalizedAt', 'updatedAt'])
           IS NOT DISTINCT FROM
           (to_jsonb(OLD) - ARRAY['queueFinalizedAt', 'updatedAt'])
    THEN
      RETURN NEW;
    END IF;

    IF (to_jsonb(NEW) - 'updatedAt') IS DISTINCT FROM
       (to_jsonb(OLD) - 'updatedAt')
    THEN
      RAISE EXCEPTION 'Materialized Custom Fresh Squad is immutable'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF NEW."configurationLockedAt" IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO STRICT p
  FROM public."AuctionCustomFreshSquadInitialization"
  WHERE "auctionId" = NEW.id;

  IF NEW."configurationLockedAt" IS DISTINCT FROM p."createdAt"
     OR NEW."selectedTeams" IS DISTINCT FROM p.payload->'selectedTeams'
     OR NEW."excludedPlayerIds" IS DISTINCT FROM '[]'::jsonb
     OR NEW."queueMode"::text IS DISTINCT FROM p.payload->>'queueMode'
     OR NEW."queueFinalizedAt" IS NOT NULL
     OR NEW.status IS DISTINCT FROM 'DRAFT'
     OR NEW.phase IS DISTINCT FROM 'IDLE'
     OR (
       to_jsonb(NEW) - ARRAY[
         'configurationLockedAt', 'selectedTeams',
         'excludedPlayerIds', 'queueMode', 'updatedAt'
       ]
     ) IS DISTINCT FROM (
       to_jsonb(OLD) - ARRAY[
         'configurationLockedAt', 'selectedTeams',
         'excludedPlayerIds', 'queueMode', 'updatedAt'
       ]
     )
  THEN
    RAISE EXCEPTION 'Invalid Custom Fresh Squad lock transition'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.auction_guard_scoped_custom_allocation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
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

  -- Allow only a finalized-in-this-transaction set reorder.
  -- Original inventory identity, finances and lifecycle remain immutable.
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'AuctionPlayer' THEN
    SELECT * INTO a FROM public."Auction"
    WHERE id = OLD."auctionId"
      AND mode = 'CUSTOM'
      AND format IN ('FRESH_SQUAD', 'CUSTOM_RETENTION')
      AND status = 'DRAFT'
      AND phase = 'IDLE'
      AND "queueMode" = 'SET_WISE'
      AND "configurationLockedAt" IS NOT NULL
      AND "queueFinalizedAt" IS NULL
    FOR UPDATE;

    IF FOUND AND a.mode = 'CUSTOM'
       AND a.format IN ('FRESH_SQUAD', 'CUSTOM_RETENTION')
       AND a.status = 'DRAFT'
       AND a.phase = 'IDLE'
       AND a."queueMode" = 'SET_WISE'
       AND a."configurationLockedAt" IS NOT NULL
       AND a."queueFinalizedAt" IS NULL
    THEN
      IF (to_jsonb(NEW) - ARRAY['queueOrder','setNumber','setCode','setAssignmentSource','updatedAt'])
           IS DISTINCT FROM
         (to_jsonb(OLD) - ARRAY['queueOrder','setNumber','setCode','setAssignmentSource','updatedAt'])
         OR NEW."queueOrder" <= 0
         OR NOT (
           NEW."queueOrder" IS DISTINCT FROM OLD."queueOrder"
           OR NEW."setNumber" IS DISTINCT FROM OLD."setNumber"
           OR NEW."setCode" IS DISTINCT FROM OLD."setCode"
           OR NEW."setAssignmentSource" IS DISTINCT FROM OLD."setAssignmentSource"
         )
         OR NOT (
           (NEW."setNumber" IS NULL AND NEW."setCode" IS NULL
             AND NEW."setAssignmentSource" IS NULL)
           OR (NEW."setNumber" IS NOT NULL AND NEW."setNumber" > 0
             AND NEW."setCode" IS NOT NULL AND btrim(NEW."setCode") <> ''
             AND btrim(NEW."setCode") = NEW."setCode"
             AND NEW."setAssignmentSource"::text IS NOT DISTINCT FROM 'CUSTOM_HOST')
         )
         OR NOT (
           (a.format = 'FRESH_SQUAD' AND EXISTS (
             SELECT 1 FROM public."AuctionCustomFreshSquadInventoryIdentity" i
             WHERE i."auctionId" = a.id AND i."playerId" = OLD."playerId"
           ))
           OR (a.format = 'CUSTOM_RETENTION' AND EXISTS (
             SELECT 1 FROM public."AuctionCustomRetentionInventoryIdentity" i
             WHERE i."auctionId" = a.id AND i."playerId" = OLD."playerId"
           ))
         )
      THEN
        RAISE EXCEPTION 'Invalid custom queue-only mutation' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND EXISTS (
    SELECT 1 FROM public."AuctionCustomFreshSquadInventoryIdentity"
    WHERE "playerId" = OLD."playerId"
  ) THEN
    RAISE EXCEPTION 'Scoped Custom Fresh Squad allocation is immutable'
      USING ERRCODE = '23514';
  END IF;

  SELECT "auctionId" INTO scope_auction
  FROM public."AuctionCustomFreshSquadInventoryIdentity"
  WHERE "playerId" = target_player;

  IF scope_auction IS NOT NULL
     OR EXISTS (
       SELECT 1 FROM public."Auction" x
       WHERE x.id = target_auction
         AND x.mode = 'CUSTOM'
         AND x.format = 'FRESH_SQUAD'
     )
  THEN
    SELECT * INTO STRICT a
    FROM public."Auction"
    WHERE id = target_auction
    FOR UPDATE;

    IF scope_auction IS DISTINCT FROM target_auction
       OR a.mode IS DISTINCT FROM 'CUSTOM'
       OR a.format IS DISTINCT FROM 'FRESH_SQUAD'
       OR a."configurationLockedAt" IS NULL
       OR a."queueFinalizedAt" IS NOT NULL
       OR a.status IS DISTINCT FROM 'DRAFT'
       OR a.phase IS DISTINCT FROM 'IDLE'
       OR TG_OP <> 'INSERT'
    THEN
      RAISE EXCEPTION 'Invalid scoped Custom Fresh Squad allocation'
        USING ERRCODE = '23514';
    END IF;

    item := public.auction_custom_fresh_inventory_entry(
      target_auction, target_player
    );

    IF item IS NULL THEN
      RAISE EXCEPTION 'Missing Custom Fresh Squad inventory identity'
        USING ERRCODE = '23514';
    END IF;

    IF TG_TABLE_NAME = 'AuctionPlayer' THEN
      IF NEW.status IS DISTINCT FROM 'QUEUED'
         OR NEW."teamId" IS NOT NULL
         OR NEW."soldPrice" IS NOT NULL
         OR NEW."basePrice" IS DISTINCT FROM
            (item->'source'->>'basePrice')::numeric
         OR NEW."queueOrder" IS DISTINCT FROM
            (item->>'queueOrder')::integer
         OR NEW."officialSerial" IS NOT NULL
         OR NEW."setNumber" IS NOT NULL
         OR NEW."setCode" IS NOT NULL
         OR NEW."setAssignmentSource" IS NOT NULL
         OR NEW."biddingStartedAt" IS NOT NULL
         OR NEW."biddingEndsAt" IS NOT NULL
         OR NEW."completedAt" IS NOT NULL
      THEN
        RAISE EXCEPTION 'Custom Fresh Squad pool source mismatch'
          USING ERRCODE = '23514';
      END IF;
    ELSIF TG_TABLE_NAME = 'AuctionPlayerAllocation' THEN
      IF NEW."allocationType" IS DISTINCT FROM 'AUCTION_POOL' THEN
        RAISE EXCEPTION 'Invalid Custom Fresh Squad allocation type'
          USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'Fresh Squad cannot contain retained allocation'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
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

CREATE OR REPLACE FUNCTION public.auction_protect_queue_finalization()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  player_count bigint;
  team_count bigint;
  retained_count bigint;
  allocation_count bigint;
  unowned_team_count bigint;
  uninitialized_team_count bigint;
  minimum_position integer;
  maximum_position integer;
  bad_set_order boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."queueFinalizedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'Auction cannot be created with a finalized queue'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."queueFinalizedAt" IS NOT NULL THEN
    IF NEW."queueFinalizedAt" IS DISTINCT FROM OLD."queueFinalizedAt" THEN
      RAISE EXCEPTION 'Auction queue finalization is permanent'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."queueFinalizedAt" IS NULL THEN
    RETURN NEW;
  END IF;

  IF NOT (
       (OLD."format" = 'FRESH_SQUAD' AND OLD."mode" IN ('EXISTING_LEAGUE', 'CUSTOM'))
       OR (OLD."format" = 'OFFICIAL_RETENTION' AND OLD."mode" = 'EXISTING_LEAGUE')
       OR (OLD."format" = 'CUSTOM_RETENTION' AND OLD."mode" IN ('EXISTING_LEAGUE', 'CUSTOM'))
     )
     OR NEW."format" IS DISTINCT FROM OLD."format"
     OR NEW."mode" IS DISTINCT FROM OLD."mode"
     OR OLD."status" IS DISTINCT FROM 'DRAFT'
     OR NEW."status" IS DISTINCT FROM 'DRAFT'
     OR OLD."phase" IS DISTINCT FROM 'IDLE'
     OR NEW."phase" IS DISTINCT FROM 'IDLE'
     OR OLD."hostUserId" IS NULL
     OR NEW."hostUserId" IS DISTINCT FROM OLD."hostUserId"
     OR OLD."configurationLockedAt" IS NULL
     OR NEW."configurationLockedAt" IS DISTINCT FROM OLD."configurationLockedAt"
     OR OLD."queueMode" IS NULL
     OR NEW."queueMode" IS DISTINCT FROM OLD."queueMode"
     OR NEW."queueFinalizedAt" < OLD."configurationLockedAt"
  THEN
    RAISE EXCEPTION 'Invalid auction queue finalization transition'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_catalog.count(*), pg_catalog.min("queueOrder"), pg_catalog.max("queueOrder")
  INTO player_count, minimum_position, maximum_position
  FROM public."AuctionPlayer"
  WHERE "auctionId" = OLD."id";

  SELECT pg_catalog.count(*),
         pg_catalog.count(*) FILTER (WHERE "ownerUserId" IS NULL),
         pg_catalog.count(*) FILTER (
           WHERE "retentionInitializedAt" IS DISTINCT FROM OLD."configurationLockedAt"
         )
  INTO team_count, unowned_team_count, uninitialized_team_count
  FROM public."AuctionTeam"
  WHERE "auctionId" = OLD."id";

  IF player_count = 0
     OR minimum_position IS DISTINCT FROM 1
     OR maximum_position IS DISTINCT FROM player_count
     OR team_count < 2
  THEN
    RAISE EXCEPTION 'Incomplete queue finalization inventory'
      USING ERRCODE = '23514';
  END IF;

  IF OLD."mode" = 'EXISTING_LEAGUE' THEN
    IF pg_catalog.jsonb_typeof(OLD."selectedTeams") IS DISTINCT FROM 'array'
       OR team_count <> pg_catalog.jsonb_array_length(OLD."selectedTeams")
    THEN
      RAISE EXCEPTION 'Incomplete participating team inventory'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public."AuctionPlayer"
    WHERE "auctionId" = OLD."id"
      AND (
        "status" IS DISTINCT FROM 'QUEUED'
        OR "teamId" IS NOT NULL
        OR "soldPrice" IS NOT NULL
        OR "biddingStartedAt" IS NOT NULL
        OR "biddingEndsAt" IS NOT NULL
        OR "completedAt" IS NOT NULL
      )
  ) OR EXISTS (
    SELECT 1
    FROM public."Bid"
    WHERE "auctionId" = OLD."id"
  ) THEN
    RAISE EXCEPTION 'Processed auction inventory cannot be finalized'
      USING ERRCODE = '23514';
  END IF;

  IF OLD."mode" = 'CUSTOM' AND OLD."format" = 'FRESH_SQUAD' THEN
    IF unowned_team_count <> 0 OR
       NOT EXISTS (
         SELECT 1 FROM public."AuctionCustomFreshSquadInitialization" p
         WHERE p."auctionId" = OLD.id
           AND p."createdAt" = OLD."configurationLockedAt"
           AND p.payload->'selectedTeams' = OLD."selectedTeams"
           AND jsonb_array_length(p.payload->'teams') = team_count
           AND jsonb_array_length(p.payload->'inventory') = player_count
       )
       OR (SELECT count(*) FROM public."AuctionCustomFreshSquadInventoryIdentity"
           WHERE "auctionId" = OLD.id) <> player_count
       OR (SELECT count(*) FROM public."AuctionPlayerAllocation"
           WHERE "auctionId" = OLD.id) <> player_count
       OR EXISTS (
         SELECT 1 FROM public."AuctionPlayer" ap
         LEFT JOIN public."AuctionCustomFreshSquadInventoryIdentity" i
           ON i."auctionId" = ap."auctionId" AND i."playerId" = ap."playerId"
         LEFT JOIN public."AuctionPlayerAllocation" pa
           ON pa."auctionId" = ap."auctionId" AND pa."playerId" = ap."playerId"
             AND pa."allocationType"::text = 'AUCTION_POOL'
         WHERE ap."auctionId" = OLD.id
           AND (i."playerId" IS NULL OR pa."playerId" IS NULL)
       )
    THEN
      RAISE EXCEPTION 'Incomplete Custom Fresh Squad queue provenance'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF OLD."format" = 'FRESH_SQUAD' THEN
    IF EXISTS (
      SELECT 1 FROM public."AuctionRetainedPlayer" WHERE "auctionId" = OLD."id"
    ) THEN
      RAISE EXCEPTION 'Fresh Squad cannot contain retained players'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF uninitialized_team_count <> 0 THEN
      RAISE EXCEPTION 'All participating teams must be retention-initialized'
        USING ERRCODE = '23514';
    END IF;

    IF OLD."format" = 'CUSTOM_RETENTION' AND unowned_team_count <> 0 THEN
      RAISE EXCEPTION 'All Custom Retention participating teams require accepted owners'
        USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public."AuctionCustomRetentionRtmDecision"
      WHERE "auctionId" = OLD."id"
        AND "settledAt" IS NULL
    ) THEN
      RAISE EXCEPTION 'Outstanding RTM decision blocks queue finalization'
        USING ERRCODE = '23514';
    END IF;

    SELECT pg_catalog.count(*) INTO retained_count
    FROM public."AuctionRetainedPlayer"
    WHERE "auctionId" = OLD."id";

    SELECT pg_catalog.count(*) INTO allocation_count
    FROM public."AuctionPlayerAllocation"
    WHERE "auctionId" = OLD."id";

    IF allocation_count <> (player_count + retained_count)
       OR EXISTS (
         SELECT 1
         FROM public."AuctionRetainedPlayer" rp
         JOIN public."AuctionPlayer" ap
           ON ap."auctionId" = rp."auctionId"
          AND ap."playerId" = rp."playerId"
         WHERE rp."auctionId" = OLD."id"
       )
       OR EXISTS (
         SELECT 1
         FROM public."AuctionPlayer" ap
         LEFT JOIN public."AuctionPlayerAllocation" pa
           ON pa."auctionId" = ap."auctionId"
          AND pa."playerId" = ap."playerId"
          AND pa."allocationType"::text = 'AUCTION_POOL'
         WHERE ap."auctionId" = OLD."id"
           AND pa."playerId" IS NULL
       )
       OR EXISTS (
         SELECT 1
         FROM public."AuctionRetainedPlayer" rp
         LEFT JOIN public."AuctionPlayerAllocation" pa
           ON pa."auctionId" = rp."auctionId"
          AND pa."playerId" = rp."playerId"
          AND pa."allocationType"::text = 'RETAINED'
         WHERE rp."auctionId" = OLD."id"
           AND pa."playerId" IS NULL
       )
    THEN
      RAISE EXCEPTION 'Exclusive retained and auction-pool allocation violated'
        USING ERRCODE = '23514';
    END IF;

    IF OLD."format" = 'CUSTOM_RETENTION' AND OLD."mode" = 'CUSTOM' THEN
      IF NOT EXISTS (
        SELECT 1
        FROM public."AuctionCustomRetentionFinalizationProvenance" f
        WHERE f."auctionId" = OLD."id"
          AND f.payload ? 'minimumSquadSize'
          AND f.payload ? 'bidIncrements'
          AND (NOT (f.payload ? 'maximumOverseasPlayers')
               OR f.payload->'maximumOverseasPlayers' = 'null'::jsonb)
      ) THEN
        RAISE EXCEPTION 'Custom Retention missing authoritative persisted live rules'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  IF OLD."queueMode" = 'ALL_PLAYERS'
     AND EXISTS (
       SELECT 1
       FROM public."AuctionPlayer"
       WHERE "auctionId" = OLD."id"
         AND (
           "setNumber" IS NOT NULL
           OR "setCode" IS NOT NULL
           OR "setAssignmentSource" IS NOT NULL
         )
     )
  THEN
    RAISE EXCEPTION 'Unexpected All Players set metadata'
      USING ERRCODE = '23514';
  END IF;

  IF OLD."queueMode" = 'SET_WISE' THEN
    IF OLD.mode = 'CUSTOM' THEN
      IF EXISTS (
        SELECT 1 FROM public."AuctionPlayer"
        WHERE "auctionId" = OLD.id
          AND ("officialSerial" IS NOT NULL
            OR "setAssignmentSource"::text IS DISTINCT FROM 'CUSTOM_HOST'
            OR "setCode" IS NULL OR btrim("setCode") <> "setCode")
      ) OR (
        SELECT min("setNumber") IS DISTINCT FROM 1
            OR max("setNumber") IS DISTINCT FROM count(DISTINCT "setNumber")::integer
        FROM public."AuctionPlayer" WHERE "auctionId" = OLD.id
      ) OR EXISTS (
        SELECT 1 FROM public."AuctionPlayer" WHERE "auctionId" = OLD.id
        GROUP BY "setNumber" HAVING count(DISTINCT "setCode") <> 1
      ) OR EXISTS (
        SELECT 1 FROM public."AuctionPlayer" WHERE "auctionId" = OLD.id
        GROUP BY lower("setCode") HAVING count(DISTINCT "setNumber") <> 1
      ) THEN
        RAISE EXCEPTION 'Invalid host-defined set partition' USING ERRCODE = '23514';
      END IF;
    ELSIF EXISTS (
      SELECT 1 FROM public."AuctionPlayer" WHERE "auctionId" = OLD.id
        AND "setAssignmentSource"::text = 'CUSTOM_HOST'
    ) THEN
      RAISE EXCEPTION 'Custom sets are not permitted in official queues' USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public."AuctionPlayer"
      WHERE "auctionId" = OLD."id"
        AND (
          "setNumber" IS NULL
          OR "setNumber" <= 0
          OR "setCode" IS NULL
          OR pg_catalog.btrim("setCode") = ''
          OR "setAssignmentSource" IS NULL
        )
    ) THEN
      RAISE EXCEPTION 'Incomplete Set-wise queue metadata'
        USING ERRCODE = '23514';
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM (
        SELECT
          "setNumber",
          pg_catalog.lag("setNumber") OVER (ORDER BY "queueOrder" ASC) AS prev_set
        FROM public."AuctionPlayer"
        WHERE "auctionId" = OLD."id"
      ) ordered
      WHERE ordered.prev_set IS NOT NULL
        AND ordered."setNumber" < ordered.prev_set
    ) INTO bad_set_order;

    IF bad_set_order THEN
      RAISE EXCEPTION 'Non-monotonic SET_WISE queue ordering'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE FUNCTION public.auction_require_atomic_custom_queue_finalization()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public."Auction" a
    WHERE a.id = NEW."auctionId"
      AND a.mode = 'CUSTOM'
      AND a.format IN ('FRESH_SQUAD', 'CUSTOM_RETENTION')
      AND a."queueFinalizedAt" IS NULL
  ) THEN
    RAISE EXCEPTION 'Custom queue changes require atomic finalization'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$function$;

CREATE CONSTRAINT TRIGGER custom_queue_require_atomic_finalization
AFTER UPDATE ON public."AuctionPlayer"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (
  OLD."queueOrder" IS DISTINCT FROM NEW."queueOrder" OR
  OLD."setNumber" IS DISTINCT FROM NEW."setNumber" OR
  OLD."setCode" IS DISTINCT FROM NEW."setCode" OR
  OLD."setAssignmentSource" IS DISTINCT FROM NEW."setAssignmentSource"
)
EXECUTE FUNCTION public.auction_require_atomic_custom_queue_finalization();

COMMIT;
