
DO $empty$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public."AuctionCustomRetentionFinalizationProvenance"
  ) THEN
    RAISE EXCEPTION 'Unexpected pre-existing finalization provenance';
  END IF;
END;
$empty$;

ALTER TABLE public."AuctionCustomRetentionFinalizationProvenance"
  ALTER COLUMN "createdAt"
  SET DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC');

CREATE TABLE public."AuctionCustomRetentionInventoryIdentity" (
  "playerId" uuid PRIMARY KEY,
  "auctionId" uuid NOT NULL,
  "draftPlayerKey" text NOT NULL,
  CONSTRAINT custom_retention_inventory_auction_key
    UNIQUE ("auctionId", "draftPlayerKey"),
  CONSTRAINT "AuctionCustomRetentionInventoryIdentity_auctionId_fkey"
    FOREIGN KEY ("auctionId")
    REFERENCES public."AuctionCustomRetentionFinalizationProvenance" ("auctionId")
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "AuctionCustomRetentionInventoryIdentity_playerId_fkey"
    FOREIGN KEY ("playerId")
    REFERENCES public."Player" (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
    DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX "AuctionCustomRetentionInventoryIdentity_auctionId_idx"
ON public."AuctionCustomRetentionInventoryIdentity" ("auctionId");

CREATE FUNCTION public.auction_guard_custom_inventory_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Custom inventory identity is immutable'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public."AuctionCustomRetentionFinalizationProvenance" p
    CROSS JOIN LATERAL jsonb_array_elements(p.payload->'inventory') v
    WHERE p."auctionId" = NEW."auctionId"
      AND (v->>'playerId')::uuid = NEW."playerId"
      AND v->>'draftPlayerKey' = NEW."draftPlayerKey"
  ) OR EXISTS (
    SELECT 1 FROM public."Player" WHERE id = NEW."playerId"
  ) THEN
    RAISE EXCEPTION 'Invalid custom inventory identity reservation'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER custom_inventory_identity_guard
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionCustomRetentionInventoryIdentity"
FOR EACH ROW EXECUTE FUNCTION public.auction_guard_custom_inventory_identity();

CREATE TRIGGER custom_inventory_identity_no_truncate
BEFORE TRUNCATE ON public."AuctionCustomRetentionInventoryIdentity"
FOR EACH STATEMENT EXECUTE FUNCTION public.auction_guard_custom_inventory_identity();

CREATE FUNCTION public.auction_reserve_custom_inventory_identities()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  pool_count bigint;
  maximum_position integer;
BEGIN
  SELECT count(*), max((v->>'queueOrder')::integer)
    INTO pool_count, maximum_position
  FROM jsonb_array_elements(NEW.payload->'inventory') v
  WHERE v->>'disposition' = 'AUCTION_POOL';

  IF pool_count > 0
     AND maximum_position IS DISTINCT FROM pool_count
  THEN
    RAISE EXCEPTION 'Non-contiguous custom inventory queue'
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO public."AuctionCustomRetentionInventoryIdentity" (
    "playerId", "auctionId", "draftPlayerKey"
  )
  SELECT (v->>'playerId')::uuid, NEW."auctionId", v->>'draftPlayerKey'
  FROM jsonb_array_elements(NEW.payload->'inventory') v;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER custom_inventory_reserve_identities
AFTER INSERT ON public."AuctionCustomRetentionFinalizationProvenance"
FOR EACH ROW
EXECUTE FUNCTION public.auction_reserve_custom_inventory_identities();

CREATE FUNCTION public.auction_custom_inventory_entry(
  target_auction uuid, target_player uuid
)
RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $function$
  SELECT v
  FROM public."AuctionCustomRetentionInventoryIdentity" i
  JOIN public."AuctionCustomRetentionFinalizationProvenance" p
    ON p."auctionId" = i."auctionId"
  CROSS JOIN LATERAL jsonb_array_elements(p.payload->'inventory') v
  WHERE i."auctionId" = target_auction
    AND i."playerId" = target_player
    AND (v->>'playerId')::uuid = i."playerId"
    AND v->>'draftPlayerKey' = i."draftPlayerKey";
$function$;

CREATE FUNCTION public.auction_guard_custom_materialized_parent()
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
  THEN RETURN NEW; END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."configurationLockedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'Custom retention auction cannot be created locked'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."configurationLockedAt" IS NOT NULL THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'Finalized custom retention configuration is immutable'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."configurationLockedAt" IS NULL THEN RETURN NEW; END IF;

  SELECT * INTO STRICT p
  FROM public."AuctionCustomRetentionFinalizationProvenance"
  WHERE "auctionId" = NEW.id;

  SELECT jsonb_agg(v->>'teamCode' ORDER BY position)
  INTO chosen
  FROM jsonb_array_elements(p.payload->'teams')
    WITH ORDINALITY x(v, position);

  IF NEW."configurationLockedAt" IS DISTINCT FROM p."createdAt"
     OR NEW."selectedTeams" IS DISTINCT FROM chosen
     OR NEW."excludedPlayerIds" IS DISTINCT FROM '[]'::jsonb
     OR NEW."queueMode"::text IS DISTINCT FROM p.payload->>'queueMode'
     OR NEW."queueFinalizedAt" IS NOT NULL
     OR NEW.status IS DISTINCT FROM 'DRAFT'
     OR NEW.phase IS DISTINCT FROM 'IDLE'
     OR (
       to_jsonb(NEW) - ARRAY[
         'configurationLockedAt','selectedTeams','excludedPlayerIds',
         'queueMode','updatedAt'
       ]
     ) IS DISTINCT FROM (
       to_jsonb(OLD) - ARRAY[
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

CREATE TRIGGER "00_custom_materialized_parent_guard"
BEFORE INSERT OR UPDATE ON public."Auction"
FOR EACH ROW
EXECUTE FUNCTION public.auction_guard_custom_materialized_parent();

CREATE FUNCTION public.auction_guard_custom_materialized_team()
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
  CROSS JOIN LATERAL jsonb_array_elements(p.payload->'teams') v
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

  SELECT count(*), COALESCE(sum(salary), 0)
    INTO retained_count, salary_total
  FROM public."AuctionRetainedPlayer"
  WHERE "auctionId" = a.id AND "teamId" = NEW.id;

  IF retained_count IS DISTINCT FROM (team->>'retainedCount')::bigint
     OR NEW."retentionDeduction" IS DISTINCT FROM salary_total
     OR NEW."retentionDeduction" IS DISTINCT FROM
          (team->>'retentionDeduction')::numeric
     OR NEW."remainingPurse" IS DISTINCT FROM
          (team->>'remainingPurse')::numeric
     OR NEW."remainingPurse" IS DISTINCT FROM NEW."totalPurse" - salary_total
  THEN
    RAISE EXCEPTION 'Custom retention initialized ledger mismatch'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER "00_custom_materialized_team_guard"
BEFORE INSERT OR UPDATE OR DELETE ON public."AuctionTeam"
FOR EACH ROW EXECUTE FUNCTION public.auction_guard_custom_materialized_team();

CREATE FUNCTION public.auction_guard_scoped_custom_player()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  target_id uuid;
  target_auction uuid;
  item jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN target_id := OLD.id;
  ELSE target_id := NEW.id; END IF;

  IF TG_OP = 'UPDATE' AND EXISTS (
    SELECT 1 FROM public."AuctionCustomRetentionInventoryIdentity"
    WHERE "playerId" = OLD.id
  ) THEN
    RAISE EXCEPTION 'Scoped custom player is immutable'
      USING ERRCODE = '23514';
  END IF;

  SELECT "auctionId" INTO target_auction
  FROM public."AuctionCustomRetentionInventoryIdentity"
  WHERE "playerId" = target_id;

  IF NOT FOUND THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Scoped custom player is immutable'
      USING ERRCODE = '23514';
  END IF;

  item := public.auction_custom_inventory_entry(target_auction, target_id);

  IF item IS NULL
     OR NEW.name IS DISTINCT FROM item->'source'->>'name'
     OR NEW.role::text IS DISTINCT FROM item->'source'->>'role'
     OR NEW."basePrice" IS DISTINCT FROM
          (item->'source'->>'basePrice')::numeric
     OR NEW.nationality IS DISTINCT FROM
          COALESCE(NULLIF(item->'source'->>'nationality',''), 'N/A')
     OR NEW."photoUrl" IS DISTINCT FROM NULLIF(item->'source'->>'photoUrl','')
     OR NEW.statistics IS NOT NULL
  THEN
    RAISE EXCEPTION 'Scoped custom player source mismatch'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER "00_scoped_custom_player_guard"
BEFORE INSERT OR UPDATE OR DELETE ON public."Player"
FOR EACH ROW EXECUTE FUNCTION public.auction_guard_scoped_custom_player();

CREATE FUNCTION public.auction_guard_scoped_custom_allocation()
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

  SELECT * INTO a FROM public."Auction" WHERE id = target_auction;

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

  item := public.auction_custom_inventory_entry(
    target_auction, target_player
  );

  IF item IS NULL THEN
    RAISE EXCEPTION 'Missing verified custom inventory identity'
      USING ERRCODE = '23514';
  END IF;

  IF TG_TABLE_NAME = 'AuctionPlayer' THEN
    IF item->>'disposition' IS DISTINCT FROM 'AUCTION_POOL'
       OR NEW.status IS DISTINCT FROM 'QUEUED'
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
       OR EXISTS (
         SELECT 1 FROM public."AuctionTeam"
         WHERE "auctionId" = a.id
           AND "retentionInitializedAt"
             IS DISTINCT FROM a."configurationLockedAt"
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
       OR NEW."purseDeduction" IS DISTINCT FROM
            (item->>'purseDeduction')::numeric
       OR NEW.classification::text IS DISTINCT FROM
            NULLIF(item->'source'->>'classification','')
       OR NEW."isOverseas" IS DISTINCT FROM
            COALESCE((item->'source'->>'isOverseas')::boolean,false)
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

CREATE TRIGGER "00_scoped_custom_pool_guard"
BEFORE INSERT OR UPDATE OR DELETE ON public."AuctionPlayer"
FOR EACH ROW EXECUTE FUNCTION public.auction_guard_scoped_custom_allocation();

CREATE TRIGGER "00_scoped_custom_retained_guard"
BEFORE INSERT OR UPDATE OR DELETE ON public."AuctionRetainedPlayer"
FOR EACH ROW EXECUTE FUNCTION public.auction_guard_scoped_custom_allocation();

CREATE TRIGGER "00_scoped_custom_registry_guard"
BEFORE INSERT OR UPDATE OR DELETE ON public."AuctionPlayerAllocation"
FOR EACH ROW EXECUTE FUNCTION public.auction_guard_scoped_custom_allocation();

CREATE FUNCTION public.auction_reject_custom_official_reference()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public."AuctionCustomRetentionInventoryIdentity"
    WHERE "playerId" = NEW."playerId"
  ) THEN
    RAISE EXCEPTION 'Scoped custom player cannot enter official inventory'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER "00_custom_scope_official_dataset_guard"
BEFORE INSERT OR UPDATE ON public."AuctionDatasetPlayer"
FOR EACH ROW EXECUTE FUNCTION public.auction_reject_custom_official_reference();

CREATE TRIGGER "00_custom_scope_league_guard"
BEFORE INSERT OR UPDATE ON public."LeagueAuctionPlayer"
FOR EACH ROW EXECUTE FUNCTION public.auction_reject_custom_official_reference();

CREATE TRIGGER "00_custom_scope_external_identity_guard"
BEFORE INSERT OR UPDATE ON public."PlayerExternalIdentity"
FOR EACH ROW EXECUTE FUNCTION public.auction_reject_custom_official_reference();

CREATE TRIGGER "00_custom_scope_season_stats_guard"
BEFORE INSERT OR UPDATE ON public."PlayerSeasonStats"
FOR EACH ROW EXECUTE FUNCTION public.auction_reject_custom_official_reference();

-- Preserve the existing constraint expressions and add only
-- the fully customised, locked, inactive draft branch.

DO $constraints$
DECLARE
  old_check text;
  custom_branch text :=
    $branch$
      (
        format = 'CUSTOM_RETENTION'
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
        AND "queueFinalizedAt" IS NULL
        AND "queueMode" IS NOT NULL
        AND jsonb_typeof("selectedTeams") = 'array'
        AND "excludedPlayerIds" = '[]'::jsonb
      ) IS TRUE
    $branch$;
  constraint_name text;
BEGIN
  FOREACH constraint_name IN ARRAY ARRAY[
    'Auction_format_references_check',
    'auction_configuration_lock_check'
  ]
  LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO STRICT old_check
    FROM pg_constraint
    WHERE conrelid = 'public."Auction"'::regclass
      AND conname = constraint_name
      AND contype = 'c'
      AND convalidated;

    EXECUTE format(
      'ALTER TABLE public."Auction" DROP CONSTRAINT %I',
      constraint_name
    );

    EXECUTE format(
      'ALTER TABLE public."Auction" ADD CONSTRAINT %I CHECK ((%s) OR (%s))',
      constraint_name, old_check, custom_branch
    );
  END LOOP;
END;
$constraints$;


DO $patch$
DECLARE
  original text;
  needle text := $old$    IF NOT EXISTS (
      SELECT 1
      FROM public."AuctionDatasetPlayer"$old$;
  replacement text := $new$    IF NOT (
      selected_auction.mode = 'CUSTOM'
      AND selected_auction.format = 'CUSTOM_RETENTION'
      AND public.auction_custom_inventory_entry(
        target_auction, target_player
      )->>'disposition' = target_type::text
    ) AND NOT EXISTS (
      SELECT 1
      FROM public."AuctionDatasetPlayer"$new$;
BEGIN
  SELECT pg_get_functiondef(
    'public.auction_sync_player_allocation()'::regprocedure
  ) INTO original;

  IF length(original) - length(replace(original, needle, ''))
       <> length(needle)
  THEN
    RAISE EXCEPTION 'Unexpected guard definition: auction_sync_player_allocation';
  END IF;

  EXECUTE replace(original, needle, replacement);
END;
$patch$;


DO $patch$
DECLARE
  original text;
  needle text := $old$  SELECT * INTO p
  FROM public."AuctionDatasetPlayer"$old$;
  replacement text := $new$  IF a.mode = 'CUSTOM' AND a.format = 'CUSTOM_RETENTION' THEN
    IF a."configurationLockedAt" IS NULL
       OR public.auction_custom_inventory_entry(
           NEW."auctionId", NEW."playerId"
         )->>'disposition' IS DISTINCT FROM 'AUCTION_POOL'
    THEN
      RAISE EXCEPTION 'Unverified custom retention pool';
    END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO p
  FROM public."AuctionDatasetPlayer"$new$;
BEGIN
  SELECT pg_get_functiondef(
    'public.auction_validate_pool_eligibility()'::regprocedure
  ) INTO original;

  IF length(original) - length(replace(original, needle, ''))
       <> length(needle)
  THEN
    RAISE EXCEPTION 'Unexpected guard definition: auction_validate_pool_eligibility';
  END IF;

  EXECUTE replace(original, needle, replacement);
END;
$patch$;


DO $patch$
DECLARE
  original text;
  needle text := $old$  SELECT *
  INTO selected_player
  FROM public."AuctionDatasetPlayer"$old$;
  replacement text := $new$  IF selected_auction.mode = 'CUSTOM'
     AND selected_auction.format = 'CUSTOM_RETENTION'
  THEN
    IF selected_auction."configurationLockedAt" IS NULL
       OR public.auction_custom_inventory_entry(
           NEW."auctionId", NEW."playerId"
         )->>'disposition' IS DISTINCT FROM 'RETAINED'
    THEN
      RAISE EXCEPTION 'Unverified custom retained allocation';
    END IF;
    RETURN NEW;
  END IF;

  SELECT *
  INTO selected_player
  FROM public."AuctionDatasetPlayer"$new$;
BEGIN
  SELECT pg_get_functiondef(
    'public.auction_validate_retained_allocation()'::regprocedure
  ) INTO original;

  IF length(original) - length(replace(original, needle, ''))
       <> length(needle)
  THEN
    RAISE EXCEPTION 'Unexpected guard definition: auction_validate_retained_allocation';
  END IF;

  EXECUTE replace(original, needle, replacement);
END;
$patch$;


DO $patch$
DECLARE
  original text;
  needle text := $old$  IF a."format" IS NULL THEN$old$;
  replacement text := $new$  IF a.mode = 'CUSTOM' AND a.format = 'CUSTOM_RETENTION' THEN
    IF TG_OP = 'DELETE'
       OR a."configurationLockedAt" IS NULL
       OR NOT EXISTS (
         SELECT 1
         FROM public."AuctionCustomRetentionFinalizationProvenance"
         WHERE "auctionId" = a.id
       )
    THEN
      RAISE EXCEPTION 'Unverified custom retention team finances';
    END IF;
    RETURN NEW;
  END IF;

  IF a."format" IS NULL THEN$new$;
BEGIN
  SELECT pg_get_functiondef(
    'public.auction_protect_team_finances()'::regprocedure
  ) INTO original;

  IF length(original) - length(replace(original, needle, ''))
       <> length(needle)
  THEN
    RAISE EXCEPTION 'Unexpected guard definition: auction_protect_team_finances';
  END IF;

  EXECUTE replace(original, needle, replacement);
END;
$patch$;
