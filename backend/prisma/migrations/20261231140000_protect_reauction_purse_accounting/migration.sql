BEGIN;

CREATE FUNCTION public.cp20_fresh_squad_purchase_total(
    parent_id uuid,
    target_team uuid
)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
    SELECT
        COALESCE((
            SELECT sum(p."soldPrice")
            FROM public."AuctionPlayer" p
            WHERE p."auctionId" = parent_id
              AND p."teamId" = target_team
              AND p."status"::text = 'SOLD'
        ), 0)
        +
        COALESCE((
            SELECT sum(p."soldPrice")
            FROM public."ReauctionAttempt" p
            WHERE p."auctionId" = parent_id
              AND p."teamId" = target_team
              AND p."status" = 'SOLD'
        ), 0);
$$;

CREATE FUNCTION public.cp20_verify_reauction_purse_accounting()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
    target uuid;
    parent_id uuid;
    t public."AuctionTeam"%ROWTYPE;
    a public."Auction"%ROWTYPE;
BEGIN
    IF TG_TABLE_NAME = 'AuctionTeam' THEN
        target := NEW."id";
        parent_id := NEW."auctionId";
    ELSE
        target := NEW."teamId";
        parent_id := NEW."auctionId";
    END IF;

    SELECT * INTO a
    FROM public."Auction"
    WHERE "id" = parent_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'CP20 Fresh Squad parent missing'
            USING ERRCODE = '23514';
    END IF;

    IF a."format"::text IS DISTINCT FROM 'FRESH_SQUAD'
       OR a."mode"::text IS DISTINCT FROM 'EXISTING_LEAGUE'
    THEN
        RETURN NEW;
    END IF;

    SELECT * INTO t
    FROM public."AuctionTeam"
    WHERE "id" = target
      AND "auctionId" = parent_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'CP20 Fresh Squad team missing'
            USING ERRCODE = '23514';
    END IF;

    IF t."retentionDeduction" IS DISTINCT FROM 0
       OR t."retentionInitializedAt" IS NOT NULL
       OR t."remainingPurse" IS NULL
       OR t."remainingPurse" = 'NaN'::numeric
       OR t."remainingPurse" < 0
       OR t."remainingPurse" IS DISTINCT FROM
          t."totalPurse" -
          public.cp20_fresh_squad_purchase_total(
              parent_id, target
          )
    THEN
        RAISE EXCEPTION 'CP20 Fresh Squad purse ledger mismatch'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.auction_protect_team_finances()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  a public."Auction"%ROWTYPE;
  r public."AuctionRulebook"%ROWTYPE;
  d public."AuctionDatasetTeam"%ROWTYPE;
  target_auction uuid;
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
              AND higher."amount" > b."amount"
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

  ELSE
    RAISE EXCEPTION 'Custom retention finalization is inactive'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE CONSTRAINT TRIGGER "AuctionTeam_cp20_verify_reauction_purse"
AFTER UPDATE ON public."AuctionTeam"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (OLD."remainingPurse" IS DISTINCT FROM NEW."remainingPurse")
EXECUTE FUNCTION public.cp20_verify_reauction_purse_accounting();

CREATE CONSTRAINT TRIGGER "ReauctionAttempt_cp20_verify_reauction_purse"
AFTER UPDATE ON public."ReauctionAttempt"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (NEW."status" = 'SOLD' AND OLD."status" IS DISTINCT FROM NEW."status")
EXECUTE FUNCTION public.cp20_verify_reauction_purse_accounting();

COMMIT;
