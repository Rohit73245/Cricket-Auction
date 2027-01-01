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
