BEGIN;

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

  ELSE
    RAISE EXCEPTION 'Custom retention finalization is inactive'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;


CREATE CONSTRAINT TRIGGER
    "AuctionPlayer_cp20_verify_original_purse"
AFTER UPDATE ON public."AuctionPlayer"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (
    NEW."status"::text = 'SOLD'
    AND OLD."status" IS DISTINCT FROM NEW."status"
)
EXECUTE FUNCTION
    public.cp20_verify_reauction_purse_accounting();

COMMIT;


-- Validate completion against the committed purchase inventory.
-- Deferred execution permits atomic settlement and completion.

CREATE FUNCTION public.cp20_verify_squad_completion_inventory()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
DECLARE
    a public."Auction"%ROWTYPE;
    r public."AuctionRulebook"%ROWTYPE;
    squad_size bigint;
    distinct_players bigint;
    overseas_count bigint;
    unknown_overseas bigint;
BEGIN
    SELECT * INTO STRICT a
    FROM public."Auction"
    WHERE id = NEW."auctionId"
    FOR UPDATE;

    IF a."format"::text IS DISTINCT FROM 'FRESH_SQUAD'
       OR a."mode"::text IS DISTINCT FROM 'EXISTING_LEAGUE'
    THEN
        RETURN NULL;
    END IF;

    SELECT * INTO STRICT r
    FROM public."AuctionRulebook"
    WHERE id = a."rulebookId";

    IF NEW."ownerUserId" IS NULL
       OR NEW."retentionInitializedAt" IS NOT NULL
       OR NEW."retentionDeduction" IS DISTINCT FROM 0
       OR NEW."squadCompletedAt" IS NULL
       OR NOT isfinite(NEW."squadCompletedAt")
       OR a."configurationLockedAt" IS NULL
       OR a."queueFinalizedAt" IS NULL
       OR NEW."squadCompletedAt" < a."queueFinalizedAt"
       OR r."minimumSquadSize" < 1
       OR COALESCE(r."minimumLocalPlayers", 0) > 0
       OR COALESCE(r."minimumUnder22Players", 0) > 0
    THEN
        RAISE EXCEPTION 'Invalid Fresh Squad completion context'
            USING ERRCODE = '23514';
    END IF;

    WITH purchases AS (
        SELECT p."playerId" AS player_id
        FROM public."AuctionPlayer" p
        WHERE p."auctionId" = NEW."auctionId"
          AND p."teamId" = NEW.id
          AND p."status"::text = 'SOLD'

        UNION ALL

        SELECT p."playerId"
        FROM public."ReauctionAttempt" x
        JOIN public."AuctionPlayer" p
          ON p.id = x."auctionPlayerId"
         AND p."auctionId" = x."auctionId"
        WHERE x."auctionId" = NEW."auctionId"
          AND x."teamId" = NEW.id
          AND x."status"::text = 'SOLD'
    )
    SELECT count(*),
           count(DISTINCT purchases.player_id),
           count(*) FILTER (WHERE p."isOverseas" IS TRUE),
           count(*) FILTER (
               WHERE p."playerId" IS NULL
                  OR p."isOverseas" IS NULL
           )
    INTO squad_size, distinct_players,
         overseas_count, unknown_overseas
    FROM purchases
    LEFT JOIN public."AuctionDatasetPlayer" p
      ON p."playerId" = purchases.player_id
     AND p."datasetId" = a."datasetId";

    IF a."datasetId" IS NULL
       OR squad_size <> distinct_players
       OR unknown_overseas > 0
       OR squad_size < r."minimumSquadSize"
       OR (
           r."maximumSquadSize" IS NOT NULL
           AND squad_size > r."maximumSquadSize"
       )
       OR (
           r."maximumOverseasPlayers" IS NOT NULL
           AND (
               overseas_count > r."maximumOverseasPlayers"
               OR unknown_overseas > 0
           )
       )
    THEN
        RAISE EXCEPTION 'Squad composition requirements not satisfied'
            USING ERRCODE = '23514';
    END IF;

    IF NEW."squadCompletionSource"::text = 'AUTO_MAXIMUM'
       AND (
           r."maximumSquadSize" IS NULL
           OR squad_size <> r."maximumSquadSize"
       )
    THEN
        RAISE EXCEPTION 'Automatic completion requires maximum squad'
            USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public."AuctionPlayer" p
        CROSS JOIN LATERAL (
            SELECT b."teamId"
            FROM public."Bid" b
            WHERE b."auctionId" = p."auctionId"
              AND b."auctionPlayerId" = p.id
              AND b."reauctionAttemptId" IS NULL
              AND b."status"::text = 'VALID'
            ORDER BY b.amount DESC, b."createdAt", b.id
            LIMIT 1
        ) winner
        WHERE p."auctionId" = NEW."auctionId"
          AND p."status"::text = 'LIVE'
          AND winner."teamId" = NEW.id
    ) OR EXISTS (
        SELECT 1
        FROM public."ReauctionAttempt" x
        CROSS JOIN LATERAL (
            SELECT b."teamId"
            FROM public."Bid" b
            WHERE b."auctionId" = x."auctionId"
              AND b."auctionPlayerId" = x."auctionPlayerId"
              AND b."reauctionAttemptId" = x.id
              AND b."status"::text = 'VALID'
            ORDER BY b.amount DESC, b."createdAt", b.id
            LIMIT 1
        ) winner
        WHERE x."auctionId" = NEW."auctionId"
          AND x."status"::text = 'LIVE'
          AND winner."teamId" = NEW.id
    )
    THEN
        RAISE EXCEPTION 'Unresolved leading bid prevents completion'
            USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
END;
$function$;

CREATE CONSTRAINT TRIGGER
    "AuctionTeam_cp20_verify_completion_inventory"
AFTER UPDATE ON public."AuctionTeam"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (
    OLD."squadCompletedAt" IS NULL
    AND NEW."squadCompletedAt" IS NOT NULL
)
EXECUTE FUNCTION public.cp20_verify_squad_completion_inventory();

