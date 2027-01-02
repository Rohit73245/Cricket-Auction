BEGIN;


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
  AND "queueFinalizedAt" IS NULL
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
  AND "queueFinalizedAt" IS NULL
  AND jsonb_typeof("selectedTeams") = 'array'
  AND jsonb_array_length("selectedTeams") >= 2
  AND "excludedPlayerIds" = '[]'::jsonb
  AND "queueMode" IS NOT NULL
  AND "bidIncrements" IS NULL
  AND "currentSetNumber" IS NULL
  AND "preparationEndsAt" IS NULL
) IS TRUE
));


CREATE TABLE public."AuctionCustomFreshSquadInitialization" (
  "auctionId" uuid PRIMARY KEY,
  "draftRevision" integer NOT NULL CHECK ("draftRevision" >= 1),
  "draftDigest" text NOT NULL
      CHECK ("draftDigest" ~ '^[0-9a-f]{64}$'),
  "payload" jsonb NOT NULL,
  "createdAt" timestamp(3) NOT NULL
      DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),

  CONSTRAINT "AuctionCustomFreshSquadInitialization_auctionId_fkey"
    FOREIGN KEY ("auctionId")
    REFERENCES public."AuctionCustomFreshSquadDraft" ("auctionId")
    ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE public."AuctionCustomFreshSquadInventoryIdentity" (
  "playerId" uuid PRIMARY KEY,
  "auctionId" uuid NOT NULL,
  "draftPlayerKey" text NOT NULL
      CHECK ("draftPlayerKey" ~ '^[0-9a-f]{64}$'),

  CONSTRAINT custom_fresh_inventory_auction_key
    UNIQUE ("auctionId", "draftPlayerKey"),

  CONSTRAINT "AuctionCustomFreshSquadInventoryIdentity_auctionId_fkey"
    FOREIGN KEY ("auctionId")
    REFERENCES public."AuctionCustomFreshSquadInitialization" ("auctionId")
    ON DELETE RESTRICT ON UPDATE RESTRICT,

  CONSTRAINT "AuctionCustomFreshSquadInventoryIdentity_playerId_fkey"
    FOREIGN KEY ("playerId")
    REFERENCES public."Player" ("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT
    DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX "AuctionCustomFreshSquadInventoryIdentity_auctionId_idx"
ON public."AuctionCustomFreshSquadInventoryIdentity" ("auctionId");

CREATE FUNCTION public.auction_validate_custom_fresh_initialization()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  a public."Auction"%ROWTYPE;
  d public."AuctionCustomFreshSquadDraft"%ROWTYPE;
  p jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Custom Fresh Squad initialization is immutable'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT a
  FROM public."Auction"
  WHERE id = NEW."auctionId"
  FOR UPDATE;

  SELECT * INTO STRICT d
  FROM public."AuctionCustomFreshSquadDraft"
  WHERE "auctionId" = NEW."auctionId"
  FOR UPDATE;

  p := NEW.payload;

  IF a.mode IS DISTINCT FROM 'CUSTOM'
     OR a.format IS DISTINCT FROM 'FRESH_SQUAD'
     OR a.status IS DISTINCT FROM 'DRAFT'
     OR a.phase IS DISTINCT FROM 'IDLE'
     OR a."configurationLockedAt" IS NOT NULL
     OR a."queueFinalizedAt" IS NOT NULL
     OR d.revision IS DISTINCT FROM NEW."draftRevision"
     OR d."contentDigest" IS DISTINCT FROM NEW."draftDigest"
     OR p->>'auctionId' IS DISTINCT FROM NEW."auctionId"::text
     OR p->>'mode' IS DISTINCT FROM 'CUSTOM'
     OR p->>'format' IS DISTINCT FROM 'FRESH_SQUAD'
     OR p->'currency' IS DISTINCT FROM d.payload->'currency'
     OR p->'teamPurse' IS DISTINCT FROM d.payload->'teamPurse'
     OR p->'queueMode' IS DISTINCT FROM d.payload->'queueMode'
     OR p->'minimumSquadSize' IS DISTINCT FROM d.payload->'minimumSquadSize'
     OR p->'maximumSquadSize' IS DISTINCT FROM d.payload->'maximumSquadSize'
     OR p->'maximumOverseasPlayers' IS DISTINCT FROM 'null'::jsonb
     OR p->'bidIncrements' IS DISTINCT FROM d.payload->'bidIncrements'
     OR jsonb_typeof(p->'teams') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p->'inventory') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p->'selectedTeams') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p->'removedTeamCodes') IS DISTINCT FROM 'array'
  THEN
    RAISE EXCEPTION 'Custom Fresh Squad initialization draft mismatch'
      USING ERRCODE = '23514';
  END IF;

  IF jsonb_array_length(p->'teams') < 2
     OR jsonb_array_length(p->'inventory') = 0
     OR jsonb_array_length(p->'inventory') <>
        jsonb_array_length(d.payload->'players')
     OR p->'selectedTeams' IS DISTINCT FROM (
       SELECT jsonb_agg(v->>'teamCode' ORDER BY position)
       FROM jsonb_array_elements(p->'teams')
         WITH ORDINALITY AS x(v, position)
     )
     OR jsonb_array_length(p->'teams') +
        jsonb_array_length(p->'removedTeamCodes') <>
        jsonb_array_length(d.payload->'teams')
     OR (
       SELECT count(DISTINCT code)
       FROM jsonb_array_elements_text(
         (p->'selectedTeams') || (p->'removedTeamCodes')
       ) AS x(code)
     ) <> jsonb_array_length(d.payload->'teams')
     OR EXISTS (
       SELECT 1
       FROM jsonb_array_elements_text(
         (p->'selectedTeams') || (p->'removedTeamCodes')
       ) AS x(code)
       WHERE NOT EXISTS (
         SELECT 1
         FROM jsonb_array_elements(d.payload->'teams') t
         WHERE t->>'teamCode' = code
       )
     )
  THEN
    RAISE EXCEPTION 'Incomplete Custom Fresh Squad materialization'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p->'teams') t
    WHERE NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(d.payload->'teams') original
      JOIN public."User" u
        ON u.id = (t->>'ownerUserId')::uuid
       AND u."emailVerifiedAt" IS NOT NULL
      WHERE original->'teamCode' = t->'teamCode'
        AND original->'teamName' = t->'teamName'
        AND original->'logoUrl' = t->'logoUrl'
        AND t->>'auctionId' = NEW."auctionId"::text
        AND t->'totalPurse' = d.payload->'teamPurse'
        AND t->'remainingPurse' = d.payload->'teamPurse'
    )
  ) THEN
    RAISE EXCEPTION 'Custom Fresh Squad team provenance mismatch'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p->'inventory')
      WITH ORDINALITY AS x(v, position)
    WHERE
      v->>'auctionId' IS DISTINCT FROM NEW."auctionId"::text
      OR NOT COALESCE(
        v->>'draftPlayerKey' ~ '^[0-9a-f]{64}$',
        false
      )
      OR v->'draftPlayerKey' IS DISTINCT FROM
         v->'source'->'draftPlayerKey'
      OR (
        (v->'source') - 'sourcePlayerId' - 'draftPlayerKey'
        || jsonb_build_object(
          'playerId', v->'source'->'sourcePlayerId'
        )
      ) IS DISTINCT FROM (
        d.payload->'players'->((position - 1)::integer)
      )
      OR (v->>'queueOrder')::integer IS DISTINCT FROM position::integer
      OR v->>'allocationType' IS DISTINCT FROM 'AUCTION_POOL'
      OR v->>'status' IS DISTINCT FROM 'QUEUED'
  ) THEN
    RAISE EXCEPTION 'Custom Fresh Squad player provenance mismatch'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER custom_fresh_initialization_guard
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionCustomFreshSquadInitialization"
FOR EACH ROW
EXECUTE FUNCTION public.auction_validate_custom_fresh_initialization();

CREATE FUNCTION public.auction_guard_custom_fresh_inventory_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Custom Fresh Squad inventory identity is immutable'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public."AuctionCustomFreshSquadInitialization" p
    CROSS JOIN LATERAL jsonb_array_elements(p.payload->'inventory') v
    WHERE p."auctionId" = NEW."auctionId"
      AND (v->>'playerId')::uuid = NEW."playerId"
      AND v->>'draftPlayerKey' = NEW."draftPlayerKey"
  ) OR EXISTS (
    SELECT 1 FROM public."Player"
    WHERE id = NEW."playerId"
  ) OR EXISTS (
    SELECT 1 FROM public."AuctionCustomRetentionInventoryIdentity"
    WHERE "playerId" = NEW."playerId"
  ) THEN
    RAISE EXCEPTION 'Invalid Custom Fresh Squad identity reservation'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER custom_fresh_inventory_identity_guard
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionCustomFreshSquadInventoryIdentity"
FOR EACH ROW
EXECUTE FUNCTION public.auction_guard_custom_fresh_inventory_identity();

CREATE FUNCTION public.auction_reserve_custom_fresh_inventory()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  INSERT INTO public."AuctionCustomFreshSquadInventoryIdentity" (
    "playerId", "auctionId", "draftPlayerKey"
  )
  SELECT
    (v->>'playerId')::uuid,
    NEW."auctionId",
    v->>'draftPlayerKey'
  FROM jsonb_array_elements(NEW.payload->'inventory') v;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER custom_fresh_reserve_inventory
AFTER INSERT ON public."AuctionCustomFreshSquadInitialization"
FOR EACH ROW
EXECUTE FUNCTION public.auction_reserve_custom_fresh_inventory();

CREATE FUNCTION public.auction_custom_fresh_inventory_entry(
  target_auction uuid,
  target_player uuid
)
RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $function$
  SELECT v
  FROM public."AuctionCustomFreshSquadInventoryIdentity" i
  JOIN public."AuctionCustomFreshSquadInitialization" p
    ON p."auctionId" = i."auctionId"
  CROSS JOIN LATERAL jsonb_array_elements(p.payload->'inventory') v
  WHERE i."auctionId" = target_auction
    AND i."playerId" = target_player
    AND (v->>'playerId')::uuid = i."playerId"
    AND v->>'draftPlayerKey' = i."draftPlayerKey";
$function$;

CREATE FUNCTION public.auction_guard_custom_fresh_parent()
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

CREATE TRIGGER "00_custom_fresh_parent_guard"
BEFORE INSERT OR UPDATE ON public."Auction"
FOR EACH ROW
EXECUTE FUNCTION public.auction_guard_custom_fresh_parent();

CREATE FUNCTION public.auction_require_complete_custom_fresh_initialization()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  a public."Auction"%ROWTYPE;
  expected_players integer;
  expected_teams integer;
BEGIN
  SELECT * INTO STRICT a
  FROM public."Auction"
  WHERE id = NEW."auctionId";

  expected_players := jsonb_array_length(NEW.payload->'inventory');
  expected_teams := jsonb_array_length(NEW.payload->'teams');

  IF a."configurationLockedAt" IS DISTINCT FROM NEW."createdAt"
     OR a."selectedTeams" IS DISTINCT FROM NEW.payload->'selectedTeams'
     OR a.status IS DISTINCT FROM 'DRAFT'
     OR a.phase IS DISTINCT FROM 'IDLE'
     OR (
       SELECT count(*) FROM public."AuctionTeam"
       WHERE "auctionId" = NEW."auctionId"
     ) <> expected_teams
     OR (
       SELECT count(*) FROM public."AuctionPlayer"
       WHERE "auctionId" = NEW."auctionId"
     ) <> expected_players
     OR (
       SELECT count(*)
       FROM public."AuctionCustomFreshSquadInventoryIdentity"
       WHERE "auctionId" = NEW."auctionId"
     ) <> expected_players
     OR (
       SELECT count(*) FROM public."AuctionPlayerAllocation"
       WHERE "auctionId" = NEW."auctionId"
         AND "allocationType" = 'AUCTION_POOL'
     ) <> expected_players
     OR EXISTS (
       SELECT 1 FROM public."AuctionRetainedPlayer"
       WHERE "auctionId" = NEW."auctionId"
     )
     OR EXISTS (
       SELECT 1 FROM public."Bid"
       WHERE "auctionId" = NEW."auctionId"
     )
  THEN
    RAISE EXCEPTION 'Incomplete Custom Fresh Squad atomic initialization'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$function$;

CREATE CONSTRAINT TRIGGER custom_fresh_require_complete_initialization
AFTER INSERT ON public."AuctionCustomFreshSquadInitialization"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION public.auction_require_complete_custom_fresh_initialization();

CREATE TRIGGER custom_fresh_initialization_no_truncate
BEFORE TRUNCATE ON public."AuctionCustomFreshSquadInitialization"
FOR EACH STATEMENT
EXECUTE FUNCTION public.auction_reject_snapshot_truncate();

CREATE TRIGGER custom_fresh_inventory_no_truncate
BEFORE TRUNCATE ON public."AuctionCustomFreshSquadInventoryIdentity"
FOR EACH STATEMENT
EXECUTE FUNCTION public.auction_reject_snapshot_truncate();

CREATE OR REPLACE FUNCTION public.auction_protect_fresh_squad_configuration()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    configuration_changed boolean;
BEGIN
    IF OLD.mode = 'CUSTOM' AND OLD.format = 'FRESH_SQUAD'
       AND NEW.mode = OLD.mode AND NEW.format = OLD.format
    THEN
        -- Dedicated provenance guard protects this combination.
        RETURN NEW;
    END IF;

    -- A permanent lock must never be cleared or replaced.
    IF OLD."configurationLockedAt" IS NOT NULL THEN
        IF NEW."configurationLockedAt"
                IS DISTINCT FROM OLD."configurationLockedAt"
            OR NEW."selectedTeams"
                IS DISTINCT FROM OLD."selectedTeams"
            OR NEW."excludedPlayerIds"
                IS DISTINCT FROM OLD."excludedPlayerIds"
            OR NEW."queueMode"
                IS DISTINCT FROM OLD."queueMode"
        THEN
            RAISE EXCEPTION
                'Fresh Squad configuration is permanently locked'
                USING ERRCODE = '23514';
        END IF;

        RETURN NEW;
    END IF;

    IF (
        OLD."format" IS DISTINCT FROM 'FRESH_SQUAD'
        AND OLD."format" IS DISTINCT FROM 'OFFICIAL_RETENTION'
        AND (OLD."format" IS DISTINCT FROM 'CUSTOM_RETENTION'
             OR OLD."mode" IS DISTINCT FROM 'EXISTING_LEAGUE')
    ) AND (
        NEW."format" IS DISTINCT FROM 'FRESH_SQUAD'
        AND NEW."format" IS DISTINCT FROM 'OFFICIAL_RETENTION'
        AND (NEW."format" IS DISTINCT FROM 'CUSTOM_RETENTION'
             OR NEW."mode" IS DISTINCT FROM 'EXISTING_LEAGUE')
    )
    THEN
        RETURN NEW;
    END IF;

    configuration_changed :=
        NEW."selectedTeams"
            IS DISTINCT FROM OLD."selectedTeams"
        OR NEW."excludedPlayerIds"
            IS DISTINCT FROM OLD."excludedPlayerIds"
        OR NEW."queueMode"
            IS DISTINCT FROM OLD."queueMode";

    IF NOT configuration_changed
       AND NEW."configurationLockedAt" IS NULL
    THEN
        RETURN NEW;
    END IF;

    IF (
        OLD."format" IS DISTINCT FROM 'FRESH_SQUAD'
        AND OLD."format" IS DISTINCT FROM 'OFFICIAL_RETENTION'
        AND OLD."format" IS DISTINCT FROM 'CUSTOM_RETENTION'
    )
        OR NEW."format" IS DISTINCT FROM OLD."format"
       OR OLD."mode" IS DISTINCT FROM 'EXISTING_LEAGUE'
       OR NEW."mode" IS DISTINCT FROM 'EXISTING_LEAGUE'
       OR OLD."status" IS DISTINCT FROM 'DRAFT'
       OR NEW."status" IS DISTINCT FROM 'DRAFT'
       OR OLD."phase" IS DISTINCT FROM 'IDLE'
       OR NEW."phase" IS DISTINCT FROM 'IDLE'
       OR OLD."hostUserId" IS NULL
       OR NEW."hostUserId"
            IS DISTINCT FROM OLD."hostUserId"
    THEN
        RAISE EXCEPTION
            'Invalid Fresh Squad configuration transition'
            USING ERRCODE = '23514';
    END IF;

    -- Lock acquisition must preserve the already
    -- validated configuration.
    IF NEW."configurationLockedAt" IS NOT NULL
       AND configuration_changed
    THEN
        RAISE EXCEPTION
            'Configuration cannot change during locking'
            USING ERRCODE = '23514';
    END IF;

    -- Reject configuration mutation or late locking
    -- after any initialization records exist.
    IF EXISTS (
        SELECT 1 FROM public."AuctionTeam"
        WHERE "auctionId" = OLD."id"
    ) OR EXISTS (
        SELECT 1 FROM public."AuctionPlayer"
        WHERE "auctionId" = OLD."id"
    ) OR EXISTS (
        SELECT 1 FROM public."Bid"
        WHERE "auctionId" = OLD."id"
    ) OR EXISTS (
        SELECT 1 FROM public."AuctionRetainedPlayer"
        WHERE "auctionId" = OLD."id"
    ) OR EXISTS (
        SELECT 1 FROM public."AuctionPlayerAllocation"
        WHERE "auctionId" = OLD."id"
    ) THEN
        RAISE EXCEPTION
            'Fresh Squad initialization inventory already exists'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.auction_protect_team_finances()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  a public."Auction"%ROWTYPE;
  r public."AuctionRulebook"%ROWTYPE;
  d public."AuctionDatasetTeam"%ROWTYPE;
  target_auction uuid;
  custom_count bigint;
  custom_capped bigint;
  custom_uncapped bigint;
  custom_invalid bigint;
  custom_salary_total numeric;
  custom_minimum numeric;
  custom_expected_deduction numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_auction := OLD."auctionId";
  ELSE
    target_auction := NEW."auctionId";
  END IF;

  SELECT * INTO a
  FROM public."Auction"
  WHERE "id" = target_auction
  FOR UPDATE;

  IF NOT FOUND THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;

    RAISE EXCEPTION 'Auction team parent missing'
      USING ERRCODE = '23503';
  END IF;


  IF a.mode = 'CUSTOM' AND a.format = 'FRESH_SQUAD' THEN
    IF TG_OP <> 'INSERT'
       OR a."configurationLockedAt" IS NULL
       OR a.status IS DISTINCT FROM 'DRAFT'
       OR a.phase IS DISTINCT FROM 'IDLE'
    THEN
      RAISE EXCEPTION 'Invalid Custom Fresh Squad team mutation'
        USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM public."AuctionCustomFreshSquadInitialization" p
      CROSS JOIN LATERAL jsonb_array_elements(p.payload->'teams') t
      WHERE p."auctionId" = a.id
        AND t->>'teamCode' = NEW."teamCode"
        AND t->>'teamName' = NEW."teamName"
        AND (t->>'ownerUserId')::uuid = NEW."ownerUserId"
        AND (t->>'totalPurse')::numeric = NEW."totalPurse"
        AND NEW."remainingPurse" = NEW."totalPurse"
        AND NEW."retentionDeduction" = 0
        AND NEW."retentionPurseAdjustment" = 0
        AND NEW."retentionInitializedAt" IS NULL
        AND NEW."squadCompletedAt" IS NULL
        AND NEW."squadCompletionSource" IS NULL
    ) THEN
      RAISE EXCEPTION 'Custom Fresh Squad team finance mismatch'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF a.mode = 'CUSTOM' AND a.format = 'CUSTOM_RETENTION' THEN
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

  IF a."format" IS NULL THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD."retentionInitializedAt" IS NOT NULL
       OR a."status" IS DISTINCT FROM 'DRAFT'
    THEN
      RAISE EXCEPTION 'Finalized team cannot be deleted'
        USING ERRCODE = '23514';
    END IF;

    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW."auctionId" IS DISTINCT FROM OLD."auctionId"
       OR NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."teamCode" IS DISTINCT FROM OLD."teamCode"
    THEN
      RAISE EXCEPTION 'Formatted team identity is immutable'
        USING ERRCODE = '23514';
    END IF;



    -- Completion-only updates cannot alter finances.
    IF a."format"::text = 'FRESH_SQUAD'
      AND a."mode"::text = 'EXISTING_LEAGUE'
      AND a."status"::text = 'ACTIVE'
      AND a."phase"::text IN ('BIDDING', 'SET_PREPARATION')
      AND a."emergencyPausedAt" IS NULL
      AND a."configurationLockedAt" IS NOT NULL
      AND a."queueFinalizedAt" IS NOT NULL
      AND OLD."ownerUserId" IS NOT NULL
      AND OLD."retentionInitializedAt" IS NULL
      AND OLD."retentionDeduction" = 0
      AND OLD."squadCompletedAt" IS NULL
      AND OLD."squadCompletionSource" IS NULL
      AND NEW."squadCompletedAt" IS NOT NULL
      AND isfinite(NEW."squadCompletedAt")
      AND NEW."squadCompletionSource"::text
          IN ('DECLARE', 'AUTO_MAXIMUM')
      AND (
        to_jsonb(NEW) - ARRAY[
          'squadCompletedAt',
          'squadCompletionSource',
          'updatedAt'
        ]
      ) = (
        to_jsonb(OLD) - ARRAY[
          'squadCompletedAt',
          'squadCompletionSource',
          'updatedAt'
        ]
      )
    THEN
      SELECT * INTO STRICT r
      FROM public."AuctionRulebook"
      WHERE "id" = a."rulebookId";

      IF NEW."totalPurse" IS DISTINCT FROM r."teamPurse"
        OR NEW."remainingPurse" IS DISTINCT FROM
          NEW."totalPurse" -
          public.cp20_fresh_squad_purchase_total(
            NEW."auctionId", NEW."id"
          )
      THEN
        RAISE EXCEPTION
          'CP20 Fresh Squad completion purse mismatch'
          USING ERRCODE = '23514';
      END IF;

      RETURN NEW;
    END IF;

    -- Narrow Fresh Squad reauction settlement exception.
    -- The original retention and initialization branches remain intact.
    IF a."format"::text = 'FRESH_SQUAD'
       AND a."mode"::text = 'EXISTING_LEAGUE'
       AND a."status"::text = 'ACTIVE'
       AND a."phase"::text = 'BIDDING'
       AND a."emergencyPausedAt" IS NULL
       AND OLD."retentionInitializedAt" IS NULL
    THEN
      IF a."configurationLockedAt" IS NULL
         OR a."queueFinalizedAt" IS NULL
         OR OLD."ownerUserId" IS NULL
         OR OLD."squadCompletedAt" IS NOT NULL
         OR OLD."squadCompletionSource" IS NOT NULL
         OR OLD."retentionDeduction" IS DISTINCT FROM 0
         OR NEW."retentionDeduction" IS DISTINCT FROM 0
         OR NEW."retentionInitializedAt" IS NOT NULL
         OR NEW."remainingPurse" IS NULL
         OR NEW."remainingPurse" = 'NaN'::numeric
         OR NEW."remainingPurse" < 0
         OR NEW."remainingPurse" >= OLD."remainingPurse"
         OR (
           to_jsonb(NEW) - ARRAY[
             'remainingPurse',
             'squadCompletedAt',
             'squadCompletionSource',
             'updatedAt'
           ]
         ) IS DISTINCT FROM (
           to_jsonb(OLD) - ARRAY[
             'remainingPurse',
             'squadCompletedAt',
             'squadCompletionSource',
             'updatedAt'
           ]
         )
      THEN
        RAISE EXCEPTION 'CP20 Fresh Squad invalid settlement finance mutation'
          USING ERRCODE = '23514';
      END IF;

      SELECT * INTO STRICT r
      FROM public."AuctionRulebook"
      WHERE "id" = a."rulebookId";

      IF NEW."totalPurse" IS DISTINCT FROM r."teamPurse"
         OR OLD."remainingPurse" IS DISTINCT FROM
            OLD."totalPurse" -
            public.cp20_fresh_squad_purchase_total(
              OLD."auctionId", OLD."id"
            )
      THEN
        RAISE EXCEPTION 'CP20 Fresh Squad invalid pre-settlement purse'
          USING ERRCODE = '23514';
      END IF;

      IF NOT EXISTS (
        SELECT 1
        FROM public."AuctionPlayer" p
        JOIN public."Bid" b
          ON b."auctionPlayerId" = p."id"
         AND b."auctionId" = p."auctionId"
        WHERE p."auctionId" = NEW."auctionId"
          AND p."status"::text = 'LIVE'
          AND b."reauctionAttemptId" IS NULL
          AND b."status"::text = 'VALID'
          AND b."teamId" = NEW."id"
          AND b."amount" =
              OLD."remainingPurse" - NEW."remainingPurse"
          AND NOT EXISTS (
            SELECT 1
            FROM public."Bid" higher
            WHERE higher."auctionId" = p."auctionId"
              AND higher."auctionPlayerId" = p."id"
              AND higher."reauctionAttemptId" IS NULL
              AND higher."status"::text = 'VALID'
              AND (
                higher."amount" > b."amount"
                OR (
                  higher."amount" = b."amount"
                  AND ROW(higher."createdAt", higher."id")
                    < ROW(b."createdAt", b."id")
                )
              )
          )
      ) AND NOT EXISTS (
        SELECT 1
        FROM public."ReauctionAttempt" p
        JOIN public."ReauctionRound" rr
          ON rr."id" = p."roundId"
         AND rr."auctionId" = p."auctionId"
        JOIN public."Bid" b
          ON b."reauctionAttemptId" = p."id"
         AND b."auctionId" = p."auctionId"
         AND b."auctionPlayerId" = p."auctionPlayerId"
        WHERE p."auctionId" = NEW."auctionId"
          AND rr."status" = 'ACTIVE'
          AND p."status" = 'LIVE'
          AND b."status"::text = 'VALID'
          AND b."teamId" = NEW."id"
          AND b."amount" =
              OLD."remainingPurse" - NEW."remainingPurse"
          AND NOT EXISTS (
            SELECT 1
            FROM public."Bid" higher
            WHERE higher."reauctionAttemptId" = p."id"
              AND higher."status"::text = 'VALID'
              AND (
                higher."amount" > b."amount"
                OR (
                  higher."amount" = b."amount"
                  AND ROW(higher."createdAt", higher."id")
                    < ROW(b."createdAt", b."id")
                )
              )
          )
      ) THEN
        RAISE EXCEPTION 'CP20 Fresh Squad deduction does not match winning bid'
          USING ERRCODE = '23514';
      END IF;

      IF NEW."squadCompletedAt" IS NOT NULL THEN
        IF NOT isfinite(NEW."squadCompletedAt")
           OR NEW."squadCompletionSource"::text
              IS DISTINCT FROM 'AUTO_MAXIMUM'
        THEN
          RAISE EXCEPTION 'CP20 Fresh Squad invalid settlement completion'
            USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."squadCompletionSource" IS NOT NULL THEN
        RAISE EXCEPTION 'CP20 Fresh Squad invalid completion source'
          USING ERRCODE = '23514';
      END IF;

      RETURN NEW;
    END IF;

    IF OLD."retentionInitializedAt" IS NOT NULL THEN
      IF NEW."retentionInitializedAt"
           IS DISTINCT FROM OLD."retentionInitializedAt"
         OR NEW."retentionDeduction"
           IS DISTINCT FROM OLD."retentionDeduction"
         OR NEW."totalPurse"
           IS DISTINCT FROM OLD."totalPurse"
      THEN
        RAISE EXCEPTION 'Finalized retention finances are immutable'
          USING ERRCODE = '23514';
      END IF;

      IF NEW."remainingPurse" < 0
         OR NEW."remainingPurse" = 'NaN'::numeric
         OR NEW."remainingPurse" >
            NEW."totalPurse" - NEW."retentionDeduction"
      THEN
        RAISE EXCEPTION 'Invalid remaining purse'
          USING ERRCODE = '23514';
      END IF;

      IF a."status" = 'DRAFT'
         AND NEW."remainingPurse"
             IS DISTINCT FROM OLD."remainingPurse"
      THEN
        RAISE EXCEPTION 'Finalized draft purse cannot change'
          USING ERRCODE = '23514';
      END IF;

      RETURN NEW;
    END IF;
  END IF;

  IF a."status" IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'Team initialization requires DRAFT status'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT r
  FROM public."AuctionRulebook"
  WHERE "id" = a."rulebookId";

  SELECT * INTO d
  FROM public."AuctionDatasetTeam"
  WHERE "datasetId" = a."datasetId"
    AND "teamCode" = NEW."teamCode";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team absent from verified dataset'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."totalPurse" IS DISTINCT FROM r."teamPurse" THEN
    RAISE EXCEPTION 'Team purse differs from rulebook'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."retentionInitializedAt" IS NULL THEN
    IF NEW."retentionDeduction" IS DISTINCT FROM 0
       OR NEW."remainingPurse"
          IS DISTINCT FROM NEW."totalPurse"
    THEN
      RAISE EXCEPTION 'Uninitialized team must have full purse'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF NOT isfinite(NEW."retentionInitializedAt") THEN
    RAISE EXCEPTION 'Invalid initialization timestamp'
      USING ERRCODE = '23514';
  END IF;

  IF a."format" = 'FRESH_SQUAD' THEN
    IF NEW."retentionDeduction" IS DISTINCT FROM 0
       OR NEW."remainingPurse"
          IS DISTINCT FROM r."teamPurse"
    THEN
      RAISE EXCEPTION 'Fresh Squad requires full purse'
        USING ERRCODE = '23514';
    END IF;

  ELSIF a."format" = 'OFFICIAL_RETENTION' THEN
    IF d."officialTotalSpent" IS NULL
       OR d."officialRemainingPurse" IS NULL
       OR d."officialTotalSpent" +
          d."officialRemainingPurse"
          IS DISTINCT FROM r."teamPurse"
       OR NEW."retentionDeduction"
          IS DISTINCT FROM d."officialTotalSpent"
       OR NEW."remainingPurse"
          IS DISTINCT FROM d."officialRemainingPurse"
    THEN
      RAISE EXCEPTION 'Official retention finances mismatch'
        USING ERRCODE = '23514';
    END IF;

  ELSIF a."format" = 'CUSTOM_RETENTION'
      AND a."mode" = 'EXISTING_LEAGUE'
  THEN
    IF a."status" IS DISTINCT FROM 'DRAFT'
       OR a."phase" IS DISTINCT FROM 'IDLE'
       OR a."configurationLockedAt" IS NULL
       OR a."queueFinalizedAt" IS NOT NULL
       OR a."hostUserId" IS NULL
       OR NEW."retentionInitializedAt" < a."configurationLockedAt"
       OR NOT COALESCE(a."selectedTeams" ? NEW."teamCode", false)
    THEN
      RAISE EXCEPTION 'Invalid custom retention draft finalization'
        USING ERRCODE = '23514';
    END IF;

    IF NEW."ownerUserId" IS NULL OR NOT EXISTS (
      SELECT 1 FROM public."User" u
      WHERE u."id" = NEW."ownerUserId"
        AND u."emailVerifiedAt" IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'Custom retention initialization owner missing'
        USING ERRCODE = '23514';
    END IF;

    IF r."verifiedAt" IS NULL
       OR NOT COALESCE(r."contentDigest" ~ '^[0-9a-f]{64}$', false)
       OR r."format" IS DISTINCT FROM a."format"
       OR r."leagueId" IS DISTINCT FROM a."leagueId"
       OR r."season" IS DISTINCT FROM a."season"
       OR r."maximumSquadSize" IS NULL
       OR r."retentionPolicy" IS DISTINCT FROM
           '{"cappedSlabs": ["180000000.00", "140000000.00", "110000000.00", "180000000.00", "140000000.00"], "currency": "INR", "deductionMethod": "AGGREGATE_MAX", "leagueCode": "IPL", "maximumCapped": 5, "maximumIndianUncapped": 2, "maximumTotal": 6, "policyId": "IPL_2025_MEGA_AGGREGATE_V1", "schemaVersion": 1, "sourceSeason": "2025", "status": "DRAFT_UNPUBLISHED", "uncappedSlab": "40000000.00"}'::jsonb
       OR r."leagueId" IS DISTINCT FROM
           r."retentionPolicy" ->> 'leagueCode'
       OR r."currency" IS DISTINCT FROM
           r."retentionPolicy" ->> 'currency'
    THEN
      RAISE EXCEPTION 'Invalid custom retention versioned rulebook'
        USING ERRCODE = '23514';
    END IF;

    SELECT
      COUNT(*),
      COUNT(*) FILTER (
        WHERE p."classification" = 'CAPPED'
          AND p."isIndianUncapped" IS DISTINCT FROM TRUE
      ),
      COUNT(*) FILTER (
        WHERE p."classification" = 'UNCAPPED'
          AND p."isIndianUncapped" IS TRUE
          AND p."isOverseas" IS FALSE
      ),
      COUNT(*) FILTER (
        WHERE p."playerId" IS NULL
           OR p."historicalTeamCode" IS DISTINCT FROM NEW."teamCode"
           OR NOT COALESCE(
             p."isOfficialAuctionListed"
             OR p."isEligibleReleasedPlayer"
             OR p."officialRetainedTeamCode" IS NOT NULL,
             false
           )
           OR p."classification" IS DISTINCT FROM rp."classification"
           OR p."isOverseas" IS NULL
           OR p."isOverseas" IS DISTINCT FROM rp."isOverseas"
           OR rp."salary" IS NULL
           OR rp."salary" <= 0
           OR rp."salary" = 'NaN'::numeric
           OR rp."purseDeduction" IS DISTINCT FROM rp."salary"
      ),
      COALESCE(SUM(rp."salary"), 0)
    INTO
      custom_count,
      custom_capped,
      custom_uncapped,
      custom_invalid,
      custom_salary_total
    FROM public."AuctionRetainedPlayer" rp
    LEFT JOIN public."AuctionDatasetPlayer" p
      ON p."datasetId" = a."datasetId"
      AND p."playerId" = rp."playerId"
    WHERE rp."auctionId" = NEW."auctionId"
      AND rp."teamId" = NEW."id";

    IF custom_invalid <> 0
       OR custom_count <> custom_capped + custom_uncapped
       OR custom_count > r."maximumSquadSize"
       OR custom_count >
           (r."retentionPolicy" ->> 'maximumTotal')::integer
       OR custom_capped >
           (r."retentionPolicy" ->> 'maximumCapped')::integer
       OR custom_uncapped >
           (r."retentionPolicy" ->> 'maximumIndianUncapped')::integer
    THEN
      RAISE EXCEPTION 'Invalid custom retention roster limits'
        USING ERRCODE = '23514';
    END IF;

    SELECT COALESCE(SUM(slab.value::numeric), 0)
    INTO custom_minimum
    FROM jsonb_array_elements_text(
      r."retentionPolicy" -> 'cappedSlabs'
    ) WITH ORDINALITY AS slab(value, slot_index)
    WHERE slab.slot_index <= custom_capped;

    custom_minimum := custom_minimum +
      custom_uncapped *
      (r."retentionPolicy" ->> 'uncappedSlab')::numeric;

    custom_expected_deduction :=
      GREATEST(custom_salary_total, custom_minimum);

    IF custom_expected_deduction > NEW."totalPurse"
       OR NEW."retentionDeduction"
            IS DISTINCT FROM custom_expected_deduction
       OR NEW."retentionPurseAdjustment"
            IS DISTINCT FROM
              custom_expected_deduction - custom_salary_total
       OR NEW."remainingPurse"
            IS DISTINCT FROM
              NEW."totalPurse" - custom_expected_deduction
    THEN
      RAISE EXCEPTION 'Custom retention versioned purse mismatch'
        USING ERRCODE = '23514';
    END IF;

  ELSE
    RAISE EXCEPTION 'Custom retention finalization is inactive'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.auction_guard_custom_inventory_identity()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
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
  ) OR EXISTS (
    SELECT 1 FROM public."AuctionCustomFreshSquadInventoryIdentity"
    WHERE "playerId" = NEW."playerId"
  ) THEN
    RAISE EXCEPTION 'Invalid custom inventory identity reservation'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.auction_guard_scoped_custom_player()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  target_id uuid;
  target_auction uuid;
  item jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN target_id := OLD.id;
  ELSE target_id := NEW.id; END IF;

  IF TG_OP = 'UPDATE' AND EXISTS (
    SELECT 1 FROM public."AuctionCustomFreshSquadInventoryIdentity"
    WHERE "playerId" = OLD.id
  ) THEN
    RAISE EXCEPTION 'Scoped Custom Fresh Squad player is immutable'
      USING ERRCODE = '23514';
  END IF;

  SELECT "auctionId" INTO target_auction
  FROM public."AuctionCustomFreshSquadInventoryIdentity"
  WHERE "playerId" = target_id;

  IF FOUND THEN
    IF TG_OP <> 'INSERT' THEN
      RAISE EXCEPTION 'Scoped Custom Fresh Squad player is immutable'
        USING ERRCODE = '23514';
    END IF;

    item := public.auction_custom_fresh_inventory_entry(
      target_auction, target_id
    );

    IF item IS NULL
       OR NEW.name IS DISTINCT FROM item->'source'->>'name'
       OR NEW.role::text IS DISTINCT FROM item->'source'->>'role'
       OR NEW."basePrice" IS DISTINCT FROM
          (item->'source'->>'basePrice')::numeric
       OR NEW.nationality IS DISTINCT FROM
          COALESCE(NULLIF(item->'source'->>'nationality', ''), 'N/A')
       OR NEW."photoUrl" IS DISTINCT FROM
          NULLIF(item->'source'->>'photoUrl', '')
       OR NEW.statistics IS NOT NULL
       OR NEW."dateOfBirth" IS NOT NULL
    THEN
      RAISE EXCEPTION 'Scoped Custom Fresh Squad player source mismatch'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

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

CREATE OR REPLACE FUNCTION public.auction_validate_pool_eligibility()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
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

  IF a."status" IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'Pool eligibility changes require DRAFT'
      USING ERRCODE = '23514';
  END IF;

  IF a.mode = 'CUSTOM' AND a.format = 'FRESH_SQUAD' THEN
    IF a."configurationLockedAt" IS NULL
       OR public.auction_custom_fresh_inventory_entry(
         NEW."auctionId", NEW."playerId"
       ) IS NULL
       OR NEW."basePrice" IS DISTINCT FROM (
         public.auction_custom_fresh_inventory_entry(
           NEW."auctionId", NEW."playerId"
         )->'source'->>'basePrice'
       )::numeric
    THEN
      RAISE EXCEPTION 'Unverified Custom Fresh Squad pool'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF a.mode = 'CUSTOM' AND a.format = 'CUSTOM_RETENTION' THEN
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

  ELSIF a."format" = 'OFFICIAL_RETENTION' THEN
    IF p."officialRetainedTeamCode" IS NOT NULL
       OR NOT (
         p."isOfficialAuctionListed"
         OR p."isEligibleReleasedPlayer"
       )
    THEN
      RAISE EXCEPTION 'Player ineligible for Official Retention'
        USING ERRCODE = '23514';
    END IF;

  ELSIF a."format" = 'CUSTOM_RETENTION'
    AND a."mode" = 'EXISTING_LEAGUE'
  THEN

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

    IF jsonb_typeof(a."selectedTeams") IS DISTINCT FROM 'array'
      OR jsonb_typeof(a."excludedPlayerIds") IS DISTINCT FROM 'array'
    THEN
      RAISE EXCEPTION 'Custom retention pool configuration invalid'
        USING ERRCODE = '23514';
    END IF;

    IF jsonb_array_length(a."selectedTeams") < 2
      OR (
        SELECT count(DISTINCT chosen.code)
        FROM jsonb_array_elements_text(a."selectedTeams")
          AS chosen(code)
      ) <> jsonb_array_length(a."selectedTeams")
      OR (
        SELECT count(*)
        FROM public."AuctionTeam" t
        WHERE t."auctionId" = a."id"
      ) <> jsonb_array_length(a."selectedTeams")
      OR EXISTS (
        SELECT 1
        FROM jsonb_array_elements_text(a."selectedTeams")
          AS chosen(code)
        LEFT JOIN public."AuctionTeam" t
          ON t."auctionId" = a."id"
          AND t."teamCode" = chosen.code
        WHERE t."id" IS NULL
          OR t."ownerUserId" IS NULL
          OR t."retentionInitializedAt"
            IS DISTINCT FROM a."configurationLockedAt"
      )
    THEN
      RAISE EXCEPTION 'Custom retention team finalization incomplete'
        USING ERRCODE = '23514';
    END IF;

    IF NEW."status" IS DISTINCT FROM 'QUEUED'
      OR NEW."teamId" IS NOT NULL
      OR NEW."soldPrice" IS NOT NULL
    THEN
      RAISE EXCEPTION 'Custom retention pool requires queued player'
        USING ERRCODE = '23514';
    END IF;

    IF a."excludedPlayerIds" ? (NEW."playerId"::text) THEN
      RAISE EXCEPTION 'Custom retention player excluded from pool'
        USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public."AuctionRetainedPlayer" r
      WHERE r."auctionId" = a."id"
        AND r."playerId" = NEW."playerId"
    ) THEN
      RAISE EXCEPTION 'Custom retention retained player cannot enter pool'
        USING ERRCODE = '23514';
    END IF;

    IF NOT (
      p."isOfficialAuctionListed"
      OR p."isEligibleReleasedPlayer"
      OR p."officialRetainedTeamCode" IS NOT NULL
    )
      OR (
        p."historicalTeamCode" IS NULL
        AND NOT p."isOfficialAuctionListed"
      )
    THEN
      RAISE EXCEPTION 'Custom retention player is ineligible'
        USING ERRCODE = '23514';
    END IF;

    IF p."priceSource" = 'OFFICIAL' THEN
      v_expected_price := p."basePrice";

      IF v_expected_price IS NULL
        OR v_expected_price <= 0
        OR v_expected_price = 'NaN'::numeric
      THEN
        RAISE EXCEPTION 'Custom retention official price invalid'
          USING ERRCODE = '23514';
      END IF;

    ELSE
      IF p."isOfficialAuctionListed" THEN
        RAISE EXCEPTION 'Custom retention official price required'
          USING ERRCODE = '23514';
      END IF;

      IF p."classification" = 'CAPPED' THEN
        v_expected_price := 20000000.00;
      ELSIF p."classification" = 'UNCAPPED' THEN
        v_expected_price := 5000000.00;
      ELSE
        RAISE EXCEPTION 'Custom retention fallback classification invalid'
          USING ERRCODE = '23514';
      END IF;

      IF p."priceSource" = 'RETAINED_FALLBACK' THEN
        IF p."basePrice" IS DISTINCT FROM v_expected_price THEN
          RAISE EXCEPTION 'Custom retention verified fallback mismatch'
            USING ERRCODE = '23514';
        END IF;
      ELSIF p."priceSource" IS NOT NULL
        OR p."basePrice" IS NOT NULL
      THEN
        RAISE EXCEPTION 'Custom retention price provenance invalid'
          USING ERRCODE = '23514';
      END IF;

    END IF;

    IF NEW."basePrice" IS DISTINCT FROM v_expected_price THEN
      RAISE EXCEPTION 'Custom retention pool base price mismatch'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;

  ELSE
    RAISE EXCEPTION 'Custom retention pool activation is inactive'
      USING ERRCODE = '23514';
  END IF;

  IF p."basePrice" IS NULL
     OR NEW."basePrice" IS DISTINCT FROM p."basePrice"
  THEN
    RAISE EXCEPTION 'Pool base price differs from verified dataset'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.auction_sync_player_allocation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  selected_auction public."Auction"%ROWTYPE;
  target_auction uuid;
  target_player uuid;
  target_type public."AuctionPlayerAllocationType";
BEGIN
  IF TG_TABLE_NAME = 'AuctionPlayer' THEN
    target_type := 'AUCTION_POOL';
  ELSIF TG_TABLE_NAME = 'AuctionRetainedPlayer' THEN
    target_type := 'RETAINED';
  ELSE
    RAISE EXCEPTION
      'Unexpected allocation source table';
  END IF;

  IF TG_OP = 'DELETE' THEN
    target_auction := OLD."auctionId";
    target_player := OLD."playerId";
  ELSE
    target_auction := NEW."auctionId";
    target_player := NEW."playerId";
  END IF;

  SELECT *
  INTO selected_auction
  FROM public."Auction"
  WHERE "id" = target_auction
  FOR UPDATE;

  IF NOT FOUND THEN
    IF TG_OP = 'DELETE' THEN
      -- Parent auction deletion lifecycle requires
      -- separate cascade verification.
      RETURN OLD;
    END IF;

    RAISE EXCEPTION
      'Allocation auction does not exist'
      USING ERRCODE = '23503';
  END IF;

  IF selected_auction."format" IS NULL THEN
    IF target_type = 'RETAINED' THEN
      RAISE EXCEPTION
        'Legacy auction cannot contain retained allocations'
        USING ERRCODE = '23514';
    END IF;

    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;

    RETURN NEW;
  END IF;

  IF selected_auction."status" IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION
      'Allocation insertion or removal requires DRAFT status'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN

    IF NOT (
      selected_auction.mode = 'CUSTOM'
      AND selected_auction.format = 'CUSTOM_RETENTION'
      AND public.auction_custom_inventory_entry(
        target_auction, target_player
      )->>'disposition' = target_type::text
      OR (
        selected_auction.mode = 'CUSTOM'
        AND selected_auction.format = 'FRESH_SQUAD'
        AND public.auction_custom_fresh_inventory_entry(
          target_auction, target_player
        )->>'allocationType' IS NOT DISTINCT FROM target_type::text
      )
    ) AND NOT EXISTS (
      SELECT 1
      FROM public."AuctionDatasetPlayer"
      WHERE "datasetId" = selected_auction."datasetId"
        AND "playerId" = target_player
    ) THEN
      RAISE EXCEPTION
        'Allocation player is absent from selected dataset'
        USING ERRCODE = '23514';
    END IF;

    INSERT INTO public."AuctionPlayerAllocation" (
      "auctionId",
      "playerId",
      "allocationType"
    )
    VALUES (
      target_auction,
      target_player,
      target_type
    );

    RETURN NEW;

  ELSIF TG_OP = 'DELETE' THEN

    DELETE FROM public."AuctionPlayerAllocation"
    WHERE "auctionId" = target_auction
      AND "playerId" = target_player
      AND "allocationType" = target_type;

    IF NOT FOUND THEN
      RAISE EXCEPTION
        'Allocation registry entry is missing or inconsistent'
        USING ERRCODE = '23514';
    END IF;

    RETURN OLD;

  END IF;

  RAISE EXCEPTION
    'Unsupported allocation operation';
END;
$function$;

CREATE OR REPLACE FUNCTION public.protect_fresh_squad_result_truncation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
BEGIN
    LOCK TABLE public."Auction" IN SHARE MODE;

    IF EXISTS (
        SELECT 1
        FROM public."Auction"
        WHERE "format"::text = 'FRESH_SQUAD'
          AND "mode"::text IN ('EXISTING_LEAGUE', 'CUSTOM')
    ) THEN
        RAISE EXCEPTION
            'Fresh Squad result tables cannot be truncated'
            USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
END;
$function$;

COMMIT;
