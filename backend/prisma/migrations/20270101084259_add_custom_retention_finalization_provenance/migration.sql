
CREATE TABLE public."AuctionCustomRetentionFinalizationProvenance" (
  "auctionId" uuid PRIMARY KEY,
  "draftRevision" integer NOT NULL CHECK ("draftRevision" >= 1),
  "draftDigest" text NOT NULL CHECK ("draftDigest" ~ '^[0-9a-f]{64}$'),
  "payload" jsonb NOT NULL CHECK (jsonb_typeof("payload") = 'object'),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "CustomRetentionFinalizationProvenance_draft_fkey"
    FOREIGN KEY ("auctionId")
    REFERENCES public."AuctionCustomRetentionDraft" ("auctionId")
    ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE FUNCTION public.auction_validate_custom_finalization_provenance()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  a public."Auction"%ROWTYPE;
  d public."AuctionCustomRetentionDraft"%ROWTYPE;
  p jsonb;
  t jsonb;
  money_total numeric;
  retained_count integer;
  minimum_price numeric;
  maximum_slots integer;
  maximum_squad integer;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Custom retention provenance is immutable'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT a FROM public."Auction"
    WHERE id = NEW."auctionId" FOR UPDATE;

  SELECT * INTO STRICT d FROM public."AuctionCustomRetentionDraft"
    WHERE "auctionId" = NEW."auctionId" FOR UPDATE;

  IF a."mode" IS DISTINCT FROM 'CUSTOM'
     OR a."format" IS DISTINCT FROM 'CUSTOM_RETENTION'
     OR a."status" IS DISTINCT FROM 'DRAFT'
     OR a."phase" IS DISTINCT FROM 'IDLE'
     OR a."configurationLockedAt" IS NOT NULL
     OR a."queueFinalizedAt" IS NOT NULL
     OR a."hostUserId" IS NULL
     OR d."revision" IS DISTINCT FROM NEW."draftRevision"
     OR d."contentDigest" IS DISTINCT FROM NEW."draftDigest"
     OR NEW.payload->>'auctionId' IS DISTINCT FROM NEW."auctionId"::text
     OR (NEW.payload->>'draftRevision')::integer
          IS DISTINCT FROM d.revision
     OR NEW.payload->>'draftDigest'
          IS DISTINCT FROM d."contentDigest"
     OR NEW.payload->>'schemaVersion' IS DISTINCT FROM '1'
     OR NEW.payload->>'currency' IS DISTINCT FROM d.payload->>'currency'
  THEN
    RAISE EXCEPTION 'Custom retention provenance draft binding mismatch'
      USING ERRCODE = '23514';
  END IF;

  IF jsonb_typeof(NEW.payload->'teams') IS DISTINCT FROM 'array'
     OR jsonb_typeof(NEW.payload->'inventory') IS DISTINCT FROM 'array'
     OR jsonb_typeof(d.payload->'previousPlayers') IS DISTINCT FROM 'array'
     OR jsonb_typeof(NEW.payload->'rtmEnabled') IS DISTINCT FROM 'boolean'
     OR NOT COALESCE(
       NEW.payload->>'queueMode' IN ('ALL_PLAYERS', 'SET_WISE'), false
     )
  THEN
    RAISE EXCEPTION 'Invalid custom retention provenance structure'
      USING ERRCODE = '23514';
  END IF;

  minimum_price := (NEW.payload->>'minimumRetentionPrice')::numeric;
  maximum_slots := (NEW.payload->>'maximumRetentionSlots')::integer;
  maximum_squad := (NEW.payload->>'maximumSquadSize')::integer;

  IF minimum_price IS NULL OR minimum_price <= 0
     OR minimum_price = 'NaN'::numeric
     OR maximum_slots IS NULL OR maximum_slots < 0
     OR maximum_squad IS NULL OR maximum_squad < 1
     OR maximum_slots > maximum_squad
  THEN
    RAISE EXCEPTION 'Invalid custom retention financial policy'
      USING ERRCODE = '23514';
  END IF;

  IF jsonb_array_length(NEW.payload->'teams') < 2
     OR (
       SELECT count(DISTINCT v->>'teamCode')
       FROM jsonb_array_elements(NEW.payload->'teams') v
     ) <> jsonb_array_length(NEW.payload->'teams')
     OR (
       SELECT count(*) FROM public."AuctionCustomRetentionOwnership"
       WHERE "auctionId" = NEW."auctionId"
     ) <> jsonb_array_length(NEW.payload->'teams')
  THEN
    RAISE EXCEPTION 'Custom retention provenance ownership mismatch'
      USING ERRCODE = '23514';
  END IF;

  IF jsonb_array_length(NEW.payload->'inventory')
       <> jsonb_array_length(d.payload->'previousPlayers')
     OR (
       SELECT count(DISTINCT v->>'draftPlayerKey')
       FROM jsonb_array_elements(NEW.payload->'inventory') v
     ) <> jsonb_array_length(NEW.payload->'inventory')
     OR (
       SELECT count(DISTINCT (v->>'playerId')::uuid)
       FROM jsonb_array_elements(NEW.payload->'inventory') v
     ) <> jsonb_array_length(NEW.payload->'inventory')
  THEN
    RAISE EXCEPTION 'Custom retention provenance inventory mismatch'
      USING ERRCODE = '23514';
  END IF;

  FOR p IN SELECT value
    FROM jsonb_array_elements(NEW.payload->'inventory')
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(d.payload->'previousPlayers') s
      WHERE s->>'draftPlayerKey' = p->>'draftPlayerKey'
        AND s = p->'source'
    )
    OR EXISTS (
      SELECT 1 FROM public."Player"
      WHERE id = (p->>'playerId')::uuid
    )
    THEN
      RAISE EXCEPTION 'Custom retention provenance player scope mismatch'
        USING ERRCODE = '23514';
    END IF;

    IF p->>'disposition' = 'RETAINED' THEN
      IF p->>'teamCode' IS DISTINCT FROM
            p->'source'->>'previousTeamCode'
         OR NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements(NEW.payload->'teams') x
           WHERE x->>'teamCode' = p->>'teamCode'
         )
         OR (p->>'salary')::numeric IS NULL
         OR (p->>'salary')::numeric < minimum_price
         OR (p->>'salary')::numeric = 'NaN'::numeric
         OR (p->>'salary')::numeric IS DISTINCT FROM
              (p->>'purseDeduction')::numeric
         OR p->>'queueOrder' IS NOT NULL
         OR p->>'rtmEligibleFormerTeamCode' IS NOT NULL
      THEN
        RAISE EXCEPTION 'Invalid retained player provenance'
          USING ERRCODE = '23514';
      END IF;

    ELSIF p->>'disposition' = 'AUCTION_POOL' THEN
      IF p->>'teamCode' IS NOT NULL
         OR p->>'salary' IS NOT NULL
         OR p->>'purseDeduction' IS NOT NULL
         OR NOT COALESCE((p->>'queueOrder')::integer > 0, false)
         OR p->>'rtmEligibleFormerTeamCode' IS DISTINCT FROM (
           CASE WHEN (NEW.payload->>'rtmEnabled')::boolean
             AND EXISTS (
               SELECT 1 FROM jsonb_array_elements(NEW.payload->'teams') x
               WHERE x->>'teamCode' = p->'source'->>'previousTeamCode'
             )
             THEN p->'source'->>'previousTeamCode'
             ELSE NULL
           END
         )
      THEN
        RAISE EXCEPTION 'Invalid auction pool provenance'
          USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'Unknown inventory disposition'
        USING ERRCODE = '23514';
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(NEW.payload->'inventory') x
    WHERE x->>'disposition' = 'AUCTION_POOL'
    GROUP BY (x->>'queueOrder')::integer
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate custom draft queue position'
      USING ERRCODE = '23514';
  END IF;

  FOR t IN SELECT value
    FROM jsonb_array_elements(NEW.payload->'teams')
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public."AuctionCustomRetentionOwnership" o
      JOIN public."AuctionCustomRetentionOwnerInvitation" i
        ON i.id = o."invitationId"
      JOIN public."User" u ON u.id = o."ownerUserId"
      WHERE o."auctionId" = NEW."auctionId"
        AND o."teamCode" = t->>'teamCode'
        AND o."ownerUserId" = (t->>'ownerUserId')::uuid
        AND i."consumedAt" IS NOT NULL
        AND i."revokedAt" IS NULL
        AND u."emailVerifiedAt" IS NOT NULL
    )
    OR NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(d.payload->'teams') x
      WHERE x->>'teamCode' = t->>'teamCode'
        AND x->>'teamName' = t->>'teamName'
    )
    THEN
      RAISE EXCEPTION 'Custom retention provenance ownership mismatch'
        USING ERRCODE = '23514';
    END IF;

    SELECT count(*), COALESCE(sum((x->>'salary')::numeric), 0)
    INTO retained_count, money_total
    FROM jsonb_array_elements(NEW.payload->'inventory') x
    WHERE x->>'disposition' = 'RETAINED'
      AND x->>'teamCode' = t->>'teamCode';

    IF retained_count > maximum_slots
       OR retained_count > maximum_squad
       OR retained_count IS DISTINCT FROM
            (t->>'retainedCount')::integer
       OR (t->>'totalPurse')::numeric IS DISTINCT FROM
            (d.payload->>'teamPurse')::numeric
       OR (t->>'retentionDeduction')::numeric
            IS DISTINCT FROM money_total
       OR (t->>'remainingPurse')::numeric IS DISTINCT FROM
            (t->>'totalPurse')::numeric - money_total
       OR NOT COALESCE((t->>'remainingPurse')::numeric >= 0, false)
    THEN
      RAISE EXCEPTION 'Custom retention provenance financial mismatch'
        USING ERRCODE = '23514';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER custom_finalization_provenance_guard
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionCustomRetentionFinalizationProvenance"
FOR EACH ROW
EXECUTE FUNCTION public.auction_validate_custom_finalization_provenance();

CREATE TRIGGER custom_finalization_provenance_no_truncate
BEFORE TRUNCATE
ON public."AuctionCustomRetentionFinalizationProvenance"
FOR EACH STATEMENT
EXECUTE FUNCTION public.auction_validate_custom_finalization_provenance();


CREATE FUNCTION public.auction_require_custom_finalization_materialization()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  a public."Auction"%ROWTYPE;
  t jsonb;
  p jsonb;
BEGIN
  SELECT * INTO STRICT a FROM public."Auction"
    WHERE id = NEW."auctionId" FOR UPDATE;

  IF a."configurationLockedAt" IS NULL
     OR a."status" IS DISTINCT FROM 'DRAFT'
     OR a."phase" IS DISTINCT FROM 'IDLE'
     OR a."queueFinalizedAt" IS NOT NULL
     OR a."queueMode"::text IS DISTINCT FROM NEW.payload->>'queueMode'
     OR (
       SELECT count(*) FROM public."AuctionTeam"
       WHERE "auctionId" = a.id
     ) <> jsonb_array_length(NEW.payload->'teams')
     OR (
       SELECT count(*) FROM public."AuctionPlayerAllocation"
       WHERE "auctionId" = a.id
     ) <> jsonb_array_length(NEW.payload->'inventory')
  THEN
    RAISE EXCEPTION 'Custom retention materialization incomplete'
      USING ERRCODE = '23514';
  END IF;

  FOR t IN SELECT value FROM jsonb_array_elements(NEW.payload->'teams')
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public."AuctionTeam" x
      WHERE x."auctionId" = a.id
        AND x."teamCode" = t->>'teamCode'
        AND x."teamName" = t->>'teamName'
        AND x."ownerUserId" = (t->>'ownerUserId')::uuid
        AND x."totalPurse" = (t->>'totalPurse')::numeric
        AND x."retentionDeduction" = (t->>'retentionDeduction')::numeric
        AND x."remainingPurse" = (t->>'remainingPurse')::numeric
        AND x."retentionPurseAdjustment" = 0
        AND x."retentionInitializedAt" = a."configurationLockedAt"
    ) THEN
      RAISE EXCEPTION 'Custom retention team materialization incomplete'
        USING ERRCODE = '23514';
    END IF;
  END LOOP;

  FOR p IN SELECT value FROM jsonb_array_elements(NEW.payload->'inventory')
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public."AuctionPlayerAllocation" x
      WHERE x."auctionId" = a.id
        AND x."playerId" = (p->>'playerId')::uuid
        AND x."allocationType"::text = p->>'disposition'
    )
    OR NOT EXISTS (
      SELECT 1 FROM public."Player" x
      WHERE x.id = (p->>'playerId')::uuid
        AND x.name = p->'source'->>'name'
        AND x.role::text = p->'source'->>'role'
        AND x."basePrice" = (p->'source'->>'basePrice')::numeric
    )
    THEN
      RAISE EXCEPTION 'Custom retention inventory materialization incomplete'
        USING ERRCODE = '23514';
    END IF;

    IF p->>'disposition' = 'RETAINED' AND NOT EXISTS (
      SELECT 1 FROM public."AuctionRetainedPlayer" r
      JOIN public."AuctionTeam" t
        ON t.id = r."teamId"
        AND t."auctionId" = r."auctionId"
      WHERE r."auctionId" = a.id
        AND r."playerId" = (p->>'playerId')::uuid
        AND t."teamCode" = p->>'teamCode'
        AND r.salary = (p->>'salary')::numeric
        AND r."purseDeduction" = (p->>'purseDeduction')::numeric
    ) THEN
      RAISE EXCEPTION 'Custom retention retained materialization incomplete'
        USING ERRCODE = '23514';
    END IF;

    IF p->>'disposition' = 'AUCTION_POOL' AND NOT EXISTS (
      SELECT 1 FROM public."AuctionPlayer" x
      WHERE x."auctionId" = a.id
        AND x."playerId" = (p->>'playerId')::uuid
        AND x.status = 'QUEUED'
        AND x."teamId" IS NULL
        AND x."soldPrice" IS NULL
        AND x."basePrice" = (p->'source'->>'basePrice')::numeric
        AND x."queueOrder" = (p->>'queueOrder')::integer
    ) THEN
      RAISE EXCEPTION 'Custom retention pool materialization incomplete'
        USING ERRCODE = '23514';
    END IF;
  END LOOP;

  RETURN NULL;
END;
$function$;

CREATE CONSTRAINT TRIGGER custom_finalization_materialization_required
AFTER INSERT
ON public."AuctionCustomRetentionFinalizationProvenance"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION public.auction_require_custom_finalization_materialization();
