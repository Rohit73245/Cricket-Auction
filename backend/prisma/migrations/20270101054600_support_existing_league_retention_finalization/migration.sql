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
