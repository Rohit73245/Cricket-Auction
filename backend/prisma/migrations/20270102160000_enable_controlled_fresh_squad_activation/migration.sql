BEGIN;

-- 20270102160000_enable_controlled_fresh_squad_activation
--
-- Narrowly scoped additive migration completing controlled activation for
-- BOTH Fresh Squad combinations (1230.26A - Part A - Push 01/21):
--   1. EXISTING_LEAGUE + FRESH_SQUAD
--   2. CUSTOM + FRESH_SQUAD
--
-- Preserves:
--   * all previously committed migrations,
--   * legacy (format IS NULL) behavior,
--   * OFFICIAL_RETENTION and CUSTOM_RETENTION lifecycle, RTM, and finance guards,
--   * permanent configuration lock and queue finalization,
--   * immutable player identity, base price, and scoped cross-auction isolation,
--   * strict rejection of premature/invalid lifecycle transitions, COMPLETED/PAUSED
--     on Fresh Squad (until later runtime steps verify them), and non-opening
--     player status/settlement writes.

-- 1. Extend CHECK constraints for finalized, actively-opening CUSTOM + FRESH_SQUAD.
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
      AND "mode" = 'EXISTING_LEAGUE'::public."AuctionMode"
      AND "leagueId" IS NOT NULL
      AND "season" IS NOT NULL
      AND "rulebookId" IS NOT NULL
      AND "datasetId" IS NOT NULL
    )
    OR (
      (
        "format" = 'CUSTOM_RETENTION'::public."AuctionFormat"
        AND "mode" = 'CUSTOM'::public."AuctionMode"
        AND "leagueId" IS NULL
        AND "season" IS NULL
        AND "rulebookId" IS NULL
        AND "datasetId" IS NULL
        AND "leagueRulesId" IS NULL
        AND "hostUserId" IS NOT NULL
        AND "status" = 'DRAFT'::public."AuctionStatus"
        AND "phase" = 'IDLE'::public."AuctionPhase"
        AND "configurationLockedAt" IS NULL
        AND "queueFinalizedAt" IS NULL
      ) IS TRUE
    )
    OR (
      (
        "format" = 'CUSTOM_RETENTION'::public."AuctionFormat"
        AND "mode" = 'CUSTOM'::public."AuctionMode"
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
            AND "status" = 'DRAFT'::public."AuctionStatus"
            AND "phase" = 'IDLE'::public."AuctionPhase"
          )
          OR (
            "queueFinalizedAt" IS NOT NULL
            AND "queueFinalizedAt" >= "configurationLockedAt"
            AND (
              ("status" = 'DRAFT'::public."AuctionStatus" AND "phase" = 'IDLE'::public."AuctionPhase")
              OR ("status" = 'ACTIVE'::public."AuctionStatus" AND "phase" IN ('IDLE'::public."AuctionPhase", 'SET_PREPARATION'::public."AuctionPhase", 'BIDDING'::public."AuctionPhase", 'FINAL_REVIEW'::public."AuctionPhase"))
              OR ("status" = 'PAUSED'::public."AuctionStatus" AND "phase" IN ('SET_PREPARATION'::public."AuctionPhase", 'BIDDING'::public."AuctionPhase"))
              OR ("status" = 'COMPLETED'::public."AuctionStatus" AND "phase" = 'FINISHED'::public."AuctionPhase")
            )
          )
        )
      ) IS TRUE
    )
    OR (
      (
        "format" = 'FRESH_SQUAD'::public."AuctionFormat"
        AND "mode" = 'CUSTOM'::public."AuctionMode"
        AND "leagueId" IS NULL
        AND "season" IS NULL
        AND "rulebookId" IS NULL
        AND "datasetId" IS NULL
        AND "leagueRulesId" IS NULL
        AND "hostUserId" IS NOT NULL
        AND "status" = 'DRAFT'::public."AuctionStatus"
        AND "phase" = 'IDLE'::public."AuctionPhase"
        AND "configurationLockedAt" IS NULL
        AND "queueFinalizedAt" IS NULL
        AND "selectedTeams" IS NULL
        AND "excludedPlayerIds" IS NULL
        AND "queueMode" IS NULL
        AND "bidIncrements" IS NULL
        AND "currentSetNumber" IS NULL
        AND "preparationEndsAt" IS NULL
      ) IS TRUE
    )
    OR (
      (
        "format" = 'FRESH_SQUAD'::public."AuctionFormat"
        AND "mode" = 'CUSTOM'::public."AuctionMode"
        AND "leagueId" IS NULL
        AND "season" IS NULL
        AND "rulebookId" IS NULL
        AND "datasetId" IS NULL
        AND "leagueRulesId" IS NULL
        AND "hostUserId" IS NOT NULL
        AND "configurationLockedAt" IS NOT NULL
        AND pg_catalog.jsonb_typeof("selectedTeams") = 'array'::text
        AND pg_catalog.jsonb_array_length("selectedTeams") >= 2
        AND "excludedPlayerIds" = '[]'::jsonb
        AND "queueMode" IS NOT NULL
        AND "bidIncrements" IS NULL
        AND (
          (
            ("queueFinalizedAt" IS NULL OR "queueFinalizedAt" >= "configurationLockedAt")
            AND "status" = 'DRAFT'::public."AuctionStatus"
            AND "phase" = 'IDLE'::public."AuctionPhase"
            AND "currentSetNumber" IS NULL
            AND "preparationEndsAt" IS NULL
          )
          OR (
            "queueFinalizedAt" IS NOT NULL
            AND "queueFinalizedAt" >= "configurationLockedAt"
            AND "status" = 'ACTIVE'::public."AuctionStatus"
            AND (
              ("phase" IN ('IDLE'::public."AuctionPhase", 'BIDDING'::public."AuctionPhase")
               AND "currentSetNumber" IS NULL
               AND "preparationEndsAt" IS NULL)
              OR ("phase" = 'SET_PREPARATION'::public."AuctionPhase"
                  AND "currentSetNumber" = 1
                  AND "preparationEndsAt" IS NOT NULL)
            )
          )
        )
      ) IS TRUE
    )
  );

ALTER TABLE public."Auction"
  DROP CONSTRAINT "auction_configuration_lock_check",
  ADD CONSTRAINT "auction_configuration_lock_check"
  CHECK (
    "configurationLockedAt" IS NULL
    OR (
      (
        (NOT ("format" IS DISTINCT FROM 'FRESH_SQUAD'::public."AuctionFormat"))
        OR (NOT ("format" IS DISTINCT FROM 'OFFICIAL_RETENTION'::public."AuctionFormat"))
        OR (NOT ("format" IS DISTINCT FROM 'CUSTOM_RETENTION'::public."AuctionFormat"))
      )
      AND "mode" = 'EXISTING_LEAGUE'::public."AuctionMode"
      AND "hostUserId" IS NOT NULL
      AND "queueMode" IS NOT NULL
      AND "excludedPlayerIds" IS NOT NULL
      AND "selectedTeams" IS NOT NULL
      AND pg_catalog.jsonb_typeof("selectedTeams") = 'array'::text
    )
    OR (
      (
        "format" = 'CUSTOM_RETENTION'::public."AuctionFormat"
        AND "mode" = 'CUSTOM'::public."AuctionMode"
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
            AND "status" = 'DRAFT'::public."AuctionStatus"
            AND "phase" = 'IDLE'::public."AuctionPhase"
          )
          OR (
            "queueFinalizedAt" IS NOT NULL
            AND "queueFinalizedAt" >= "configurationLockedAt"
            AND (
              ("status" = 'DRAFT'::public."AuctionStatus" AND "phase" = 'IDLE'::public."AuctionPhase")
              OR ("status" = 'ACTIVE'::public."AuctionStatus" AND "phase" IN ('IDLE'::public."AuctionPhase", 'SET_PREPARATION'::public."AuctionPhase", 'BIDDING'::public."AuctionPhase", 'FINAL_REVIEW'::public."AuctionPhase"))
              OR ("status" = 'PAUSED'::public."AuctionStatus" AND "phase" IN ('SET_PREPARATION'::public."AuctionPhase", 'BIDDING'::public."AuctionPhase"))
              OR ("status" = 'COMPLETED'::public."AuctionStatus" AND "phase" = 'FINISHED'::public."AuctionPhase")
            )
          )
        )
      ) IS TRUE
    )
    OR (
      (
        "format" = 'FRESH_SQUAD'::public."AuctionFormat"
        AND "mode" = 'CUSTOM'::public."AuctionMode"
        AND "leagueId" IS NULL
        AND "season" IS NULL
        AND "rulebookId" IS NULL
        AND "datasetId" IS NULL
        AND "leagueRulesId" IS NULL
        AND "hostUserId" IS NOT NULL
        AND "configurationLockedAt" IS NOT NULL
        AND pg_catalog.jsonb_typeof("selectedTeams") = 'array'::text
        AND pg_catalog.jsonb_array_length("selectedTeams") >= 2
        AND "excludedPlayerIds" = '[]'::jsonb
        AND "queueMode" IS NOT NULL
        AND "bidIncrements" IS NULL
        AND (
          (
            ("queueFinalizedAt" IS NULL OR "queueFinalizedAt" >= "configurationLockedAt")
            AND "status" = 'DRAFT'::public."AuctionStatus"
            AND "phase" = 'IDLE'::public."AuctionPhase"
            AND "currentSetNumber" IS NULL
            AND "preparationEndsAt" IS NULL
          )
          OR (
            "queueFinalizedAt" IS NOT NULL
            AND "queueFinalizedAt" >= "configurationLockedAt"
            AND "status" = 'ACTIVE'::public."AuctionStatus"
            AND (
              ("phase" IN ('IDLE'::public."AuctionPhase", 'BIDDING'::public."AuctionPhase")
               AND "currentSetNumber" IS NULL
               AND "preparationEndsAt" IS NULL)
              OR ("phase" = 'SET_PREPARATION'::public."AuctionPhase"
                  AND "currentSetNumber" = 1
                  AND "preparationEndsAt" IS NOT NULL)
            )
          )
        )
      ) IS TRUE
    )
  );

-- 2. Controlled activation guard for BOTH Fresh Squad modes + preserved retention branches.
CREATE OR REPLACE FUNCTION public.auction_block_unimplemented_activation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  v_team_count bigint;
  v_player_count bigint;
  v_retained_count bigint;
  v_alloc_count bigint;
  v_min_order integer;
  v_max_order integer;
  v_rb public."AuctionRulebook"%ROWTYPE;
BEGIN
  IF NEW."format" IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW."status" NOT IN ('ACTIVE', 'COMPLETED') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'Formatted auction cannot be inserted directly as ACTIVE or COMPLETED'
      USING ERRCODE = '23514';
  END IF;

  -- Narrowly scoped controlled Fresh Squad activation: DRAFT/IDLE -> ACTIVE/IDLE only.
  IF NEW."format" = 'FRESH_SQUAD' THEN
    IF OLD."status" IS DISTINCT FROM 'DRAFT'
       OR OLD."phase" IS DISTINCT FROM 'IDLE'
       OR NEW."status" IS DISTINCT FROM 'ACTIVE'
       OR NEW."phase" IS DISTINCT FROM 'IDLE'
       OR NEW."mode" NOT IN ('EXISTING_LEAGUE', 'CUSTOM')
       OR NEW."hostUserId" IS NULL
       OR NEW."configurationLockedAt" IS NULL
       OR NEW."queueFinalizedAt" IS NULL
       OR NEW."queueFinalizedAt" < NEW."configurationLockedAt"
       OR NEW."queueMode" IS NULL
       OR NEW."currentSetNumber" IS NOT NULL
       OR NEW."preparationEndsAt" IS NOT NULL
       OR NEW."emergencyPausedAt" IS NOT NULL
       OR NEW."emergencyPauseRemainingMs" IS NOT NULL
       OR NEW."emergencyPausePhase" IS NOT NULL
       OR NEW."emergencyPausePlayerId" IS NOT NULL
       OR NEW."finalReviewStartedAt" IS NOT NULL
       OR NEW."finalReviewEndsAt" IS NOT NULL
    THEN
      RAISE EXCEPTION 'Invalid Fresh Squad activation transition'
        USING ERRCODE = '23514';
    END IF;

    SELECT pg_catalog.count(*) INTO v_team_count
    FROM public."AuctionTeam"
    WHERE "auctionId" = NEW."id";

    IF NEW."mode" = 'EXISTING_LEAGUE' THEN
      IF NEW."rulebookId" IS NULL OR NEW."datasetId" IS NULL THEN
        RAISE EXCEPTION 'Missing bound Fresh Squad rulebook or dataset snapshot'
          USING ERRCODE = '23514';
      END IF;

      SELECT * INTO v_rb
      FROM public."AuctionRulebook"
      WHERE "id" = NEW."rulebookId"
        AND "verifiedAt" IS NOT NULL
        AND "contentDigest" ~ '^[0-9a-f]{64}$';

      IF NOT FOUND
         OR v_rb."format" IS DISTINCT FROM 'FRESH_SQUAD'::public."AuctionFormat"
         OR v_rb."leagueId" IS DISTINCT FROM NEW."leagueId"
         OR v_rb."season" IS DISTINCT FROM NEW."season"
      THEN
        RAISE EXCEPTION 'Invalid or unverified Fresh Squad rulebook snapshot'
          USING ERRCODE = '23514';
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM public."AuctionDataset" d
        WHERE d."id" = NEW."datasetId"
          AND d."verifiedAt" IS NOT NULL
          AND d."contentDigest" ~ '^[0-9a-f]{64}$'
          AND d."leagueId" = NEW."leagueId"
          AND d."season" = NEW."season"
          AND d."freshSquadReady" IS TRUE
      ) THEN
        RAISE EXCEPTION 'Invalid or unverified Fresh Squad dataset snapshot'
          USING ERRCODE = '23514';
      END IF;

      IF pg_catalog.jsonb_typeof(NEW."selectedTeams") IS DISTINCT FROM 'array'
         OR v_team_count <> pg_catalog.jsonb_array_length(NEW."selectedTeams")
      THEN
        RAISE EXCEPTION 'Incomplete Fresh Squad participating teams'
          USING ERRCODE = '23514';
      END IF;
    ELSE
      IF NEW."leagueId" IS NOT NULL
         OR NEW."season" IS NOT NULL
         OR NEW."rulebookId" IS NOT NULL
         OR NEW."datasetId" IS NOT NULL
         OR NEW."leagueRulesId" IS NOT NULL
      THEN
        RAISE EXCEPTION 'Custom Fresh Squad cannot reference official snapshots'
          USING ERRCODE = '23514';
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM public."AuctionCustomFreshSquadInitialization" p
        WHERE p."auctionId" = NEW."id"
          AND p."createdAt" = NEW."configurationLockedAt"
          AND p."payload"->'selectedTeams' = NEW."selectedTeams"
          AND pg_catalog.jsonb_array_length(p."payload"->'teams') = v_team_count
      ) THEN
        RAISE EXCEPTION 'Custom Fresh Squad initialization provenance mismatch'
          USING ERRCODE = '23514';
      END IF;
    END IF;

    IF v_team_count < 2
       OR EXISTS (
         SELECT 1 FROM public."AuctionTeam" t
         WHERE t."auctionId" = NEW."id"
           AND (
             t."totalPurse" IS NULL
             OR t."totalPurse" <= 0
             OR t."totalPurse" = 'NaN'::numeric
             OR t."remainingPurse" IS DISTINCT FROM t."totalPurse"
             OR t."retentionDeduction" IS DISTINCT FROM 0
             OR t."retentionPurseAdjustment" IS DISTINCT FROM 0
             OR t."retentionInitializedAt" IS NOT NULL
             OR t."squadCompletedAt" IS NOT NULL
             OR t."squadCompletionSource" IS NOT NULL
             OR (NEW."mode" = 'CUSTOM' AND t."ownerUserId" IS NULL)
           )
       )
    THEN
      RAISE EXCEPTION 'Fresh Squad teams incomplete or financially inconsistent'
        USING ERRCODE = '23514';
    END IF;

    SELECT pg_catalog.count(*), pg_catalog.min("queueOrder"), pg_catalog.max("queueOrder")
    INTO v_player_count, v_min_order, v_max_order
    FROM public."AuctionPlayer"
    WHERE "auctionId" = NEW."id";

    SELECT pg_catalog.count(*) INTO v_retained_count
    FROM public."AuctionRetainedPlayer"
    WHERE "auctionId" = NEW."id";

    SELECT pg_catalog.count(*) INTO v_alloc_count
    FROM public."AuctionPlayerAllocation"
    WHERE "auctionId" = NEW."id";

    IF v_player_count = 0
       OR v_min_order IS DISTINCT FROM 1
       OR v_max_order IS DISTINCT FROM v_player_count
       OR v_retained_count <> 0
       OR v_alloc_count <> v_player_count
       OR EXISTS (
         SELECT 1 FROM public."AuctionPlayer" ap
         WHERE ap."auctionId" = NEW."id"
           AND (
             ap."status"::text IS DISTINCT FROM 'QUEUED'
             OR ap."teamId" IS NOT NULL
             OR ap."soldPrice" IS NOT NULL
             OR ap."biddingStartedAt" IS NOT NULL
             OR ap."biddingEndsAt" IS NOT NULL
             OR ap."completedAt" IS NOT NULL
           )
       )
       OR EXISTS (
         SELECT 1 FROM public."Bid" WHERE "auctionId" = NEW."id"
       )
       OR EXISTS (
         SELECT 1 FROM public."AuctionPlayer" ap
         LEFT JOIN public."AuctionPlayerAllocation" pa
           ON pa."auctionId" = ap."auctionId"
          AND pa."playerId" = ap."playerId"
          AND pa."allocationType"::text = 'AUCTION_POOL'
         WHERE ap."auctionId" = NEW."id"
           AND pa."playerId" IS NULL
       )
    THEN
      RAISE EXCEPTION 'Fresh Squad queue or allocation inconsistent at activation'
        USING ERRCODE = '23514';
    END IF;

    IF NEW."mode" = 'CUSTOM' AND (
      (SELECT pg_catalog.count(*) FROM public."AuctionCustomFreshSquadInventoryIdentity"
       WHERE "auctionId" = NEW."id") <> v_player_count
      OR EXISTS (
        SELECT 1 FROM public."AuctionCustomFreshSquadInitialization" p
        WHERE p."auctionId" = NEW."id"
          AND pg_catalog.jsonb_array_length(p."payload"->'inventory') <> v_player_count
      )
    ) THEN
      RAISE EXCEPTION 'Custom Fresh Squad scoped inventory incomplete at activation'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  -- Preserved retention branches (OFFICIAL_RETENTION and CUSTOM_RETENTION).
  IF OLD."status" = 'PAUSED' AND NEW."status" = 'ACTIVE' THEN
    IF NEW."format" NOT IN ('OFFICIAL_RETENTION', 'CUSTOM_RETENTION')
       OR NEW."configurationLockedAt" IS NULL
       OR NEW."queueFinalizedAt" IS NULL
       OR NEW."emergencyPausedAt" IS NOT NULL
       OR NEW."emergencyPauseRemainingMs" IS NOT NULL
       OR NEW."emergencyPausePhase" IS NOT NULL
       OR NEW."emergencyPausePlayerId" IS NOT NULL
       OR NEW."finalReviewStartedAt" IS NOT NULL
       OR NEW."finalReviewEndsAt" IS NOT NULL
    THEN
      RAISE EXCEPTION 'Invalid retention auction resume state'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."status" = 'ACTIVE' AND NEW."status" = 'COMPLETED' THEN
    IF NEW."format" NOT IN ('OFFICIAL_RETENTION', 'CUSTOM_RETENTION')
       OR OLD."phase" IS DISTINCT FROM 'FINAL_REVIEW'
       OR NEW."phase" IS DISTINCT FROM 'FINISHED'
       OR NEW."emergencyPausedAt" IS NOT NULL
       OR NEW."emergencyPauseRemainingMs" IS NOT NULL
       OR NEW."emergencyPausePhase" IS NOT NULL
       OR NEW."emergencyPausePlayerId" IS NOT NULL
       OR EXISTS (
         SELECT 1 FROM public."AuctionCustomRetentionRtmDecision"
         WHERE "auctionId" = NEW."id" AND "settledAt" IS NULL
       )
    THEN
      RAISE EXCEPTION 'Invalid retention auction completion transition'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."status" IS DISTINCT FROM 'DRAFT' OR NEW."status" IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'Formatted auction status transition not permitted'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."format" = 'OFFICIAL_RETENTION' AND NEW."mode" IS DISTINCT FROM 'EXISTING_LEAGUE' THEN
    RAISE EXCEPTION 'Invalid OFFICIAL_RETENTION mode'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."format" = 'CUSTOM_RETENTION' AND NEW."mode" NOT IN ('EXISTING_LEAGUE', 'CUSTOM') THEN
    RAISE EXCEPTION 'Invalid CUSTOM_RETENTION mode'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."hostUserId" IS NULL
     OR NEW."configurationLockedAt" IS NULL
     OR NEW."queueFinalizedAt" IS NULL
     OR NEW."queueFinalizedAt" < NEW."configurationLockedAt"
     OR NEW."queueMode" IS NULL
     OR NEW."phase" IS DISTINCT FROM 'IDLE'
     OR NEW."emergencyPausedAt" IS NOT NULL
     OR NEW."emergencyPauseRemainingMs" IS NOT NULL
     OR NEW."emergencyPausePhase" IS NOT NULL
     OR NEW."emergencyPausePlayerId" IS NOT NULL
     OR NEW."finalReviewStartedAt" IS NOT NULL
     OR NEW."finalReviewEndsAt" IS NOT NULL
  THEN
    RAISE EXCEPTION 'Retention auction incomplete or contains invalid pre-activation state'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."mode" = 'EXISTING_LEAGUE' THEN
    IF NEW."rulebookId" IS NULL OR NEW."datasetId" IS NULL THEN
      RAISE EXCEPTION 'Missing bound rulebook or dataset snapshot'
        USING ERRCODE = '23514';
    END IF;

    SELECT * INTO v_rb
    FROM public."AuctionRulebook"
    WHERE "id" = NEW."rulebookId"
      AND "verifiedAt" IS NOT NULL
      AND "contentDigest" ~ '^[0-9a-f]{64}$';

    IF NOT FOUND
       OR v_rb."format" IS DISTINCT FROM NEW."format"
       OR v_rb."leagueId" IS DISTINCT FROM NEW."leagueId"
       OR v_rb."season" IS DISTINCT FROM NEW."season"
    THEN
      RAISE EXCEPTION 'Invalid or unverified bound rulebook snapshot'
        USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public."AuctionDataset" d
      WHERE d."id" = NEW."datasetId"
        AND d."verifiedAt" IS NOT NULL
        AND d."contentDigest" ~ '^[0-9a-f]{64}$'
        AND d."leagueId" = NEW."leagueId"
        AND d."season" = NEW."season"
        AND (
          (NEW."format" = 'OFFICIAL_RETENTION' AND d."officialRetentionReady" IS TRUE)
          OR (NEW."format" = 'CUSTOM_RETENTION' AND d."customRetentionReady" IS TRUE)
        )
    ) THEN
      RAISE EXCEPTION 'Invalid or unverified bound dataset snapshot'
        USING ERRCODE = '23514';
    END IF;

    IF NEW."format" = 'CUSTOM_RETENTION' AND NOT EXISTS (
      SELECT 1 FROM public."AuctionExistingLeagueRetentionState" s
      WHERE s."auctionId" = NEW."id"
    ) THEN
      RAISE EXCEPTION 'Missing Existing League retention provenance state'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT 1
      FROM public."AuctionCustomRetentionFinalizationProvenance" f
      WHERE f."auctionId" = NEW."id"
        AND f."payload"->>'auctionId' = NEW."id"::text
        AND f."payload" ? 'minimumSquadSize'
        AND f."payload" ? 'bidIncrements'
        AND (NOT (f."payload" ? 'maximumOverseasPlayers')
             OR f."payload"->'maximumOverseasPlayers' = 'null'::jsonb)
    ) THEN
      RAISE EXCEPTION 'Custom Retention missing authoritative persisted live rules'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  SELECT pg_catalog.count(*) INTO v_team_count
  FROM public."AuctionTeam"
  WHERE "auctionId" = NEW."id";

  IF v_team_count < 2
     OR EXISTS (
       SELECT 1
       FROM public."AuctionTeam" t
       WHERE t."auctionId" = NEW."id"
         AND (
           t."retentionInitializedAt" IS DISTINCT FROM NEW."configurationLockedAt"
           OR (NEW."format" = 'CUSTOM_RETENTION' AND t."ownerUserId" IS NULL)
           OR t."remainingPurse" < 0
           OR t."remainingPurse" = 'NaN'::numeric
           OR t."totalPurse" IS DISTINCT FROM (t."retentionDeduction" + t."remainingPurse")
           OR t."squadCompletedAt" IS NOT NULL
         )
     )
  THEN
    RAISE EXCEPTION 'Retention teams incomplete or financially inconsistent'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_catalog.count(*), pg_catalog.min("queueOrder"), pg_catalog.max("queueOrder")
  INTO v_player_count, v_min_order, v_max_order
  FROM public."AuctionPlayer"
  WHERE "auctionId" = NEW."id";

  SELECT pg_catalog.count(*) INTO v_retained_count
  FROM public."AuctionRetainedPlayer"
  WHERE "auctionId" = NEW."id";

  SELECT pg_catalog.count(*) INTO v_alloc_count
  FROM public."AuctionPlayerAllocation"
  WHERE "auctionId" = NEW."id";

  IF v_player_count = 0
     OR v_min_order IS DISTINCT FROM 1
     OR v_max_order IS DISTINCT FROM v_player_count
     OR v_alloc_count <> (v_player_count + v_retained_count)
     OR EXISTS (
       SELECT 1 FROM public."AuctionPlayer"
       WHERE "auctionId" = NEW."id"
         AND ("status" IS DISTINCT FROM 'QUEUED' OR "teamId" IS NOT NULL OR "soldPrice" IS NOT NULL)
     )
     OR EXISTS (
       SELECT 1 FROM public."Bid" WHERE "auctionId" = NEW."id"
     )
     OR EXISTS (
       SELECT 1
       FROM public."AuctionRetainedPlayer" rp
       JOIN public."AuctionPlayer" ap
         ON ap."auctionId" = rp."auctionId" AND ap."playerId" = rp."playerId"
       WHERE rp."auctionId" = NEW."id"
     )
  THEN
    RAISE EXCEPTION 'Retention queue or allocation inconsistent at activation'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

-- 3. Foundation lifecycle guard: permit only controlled opening ACTIVE states on FRESH_SQUAD.
CREATE OR REPLACE FUNCTION public.auction_protect_foundation_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  IF NEW."format" IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW."format" = 'FRESH_SQUAD' THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW."status"::text IS DISTINCT FROM 'DRAFT'
         OR NEW."phase"::text IS DISTINCT FROM 'IDLE'
      THEN
        RAISE EXCEPTION 'Formatted auction activation is not implemented'
          USING ERRCODE = '23514';
      END IF;
    ELSE
      IF NOT (
        (NEW."status"::text = 'DRAFT' AND NEW."phase"::text = 'IDLE')
        OR (
          NEW."configurationLockedAt" IS NOT NULL
          AND NEW."queueFinalizedAt" IS NOT NULL
          AND NEW."status"::text = 'ACTIVE'
          AND NEW."phase"::text IN ('IDLE', 'SET_PREPARATION', 'BIDDING')
        )
      ) THEN
        RAISE EXCEPTION 'Invalid Fresh Squad lifecycle state'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSIF NEW."format" IN ('OFFICIAL_RETENTION', 'CUSTOM_RETENTION') THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW."status"::text IS DISTINCT FROM 'DRAFT'
         OR NEW."phase"::text IS DISTINCT FROM 'IDLE'
      THEN
        RAISE EXCEPTION 'Retention auction must be created in DRAFT IDLE state'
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
        RAISE EXCEPTION 'Invalid retention auction lifecycle state'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSE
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
         SELECT 1
         FROM public."AuctionTeam"
         WHERE "auctionId" = OLD."id"
       )
    THEN
      RAISE EXCEPTION 'Team selection is locked after initialization'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

-- 4. Custom Fresh parent guard: permit exact ordered activation transitions only.
CREATE OR REPLACE FUNCTION public.auction_guard_custom_fresh_parent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  p public."AuctionCustomFreshSquadInitialization"%ROWTYPE;
BEGIN
  IF NEW."mode" IS DISTINCT FROM 'CUSTOM'
     OR NEW."format" IS DISTINCT FROM 'FRESH_SQUAD'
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
    -- Single-shot permanent queue finalization in DRAFT/IDLE.
    IF OLD."queueFinalizedAt" IS NULL
       AND NEW."queueFinalizedAt" IS NOT NULL
       AND (pg_catalog.to_jsonb(NEW) - ARRAY['queueFinalizedAt', 'updatedAt'])
           IS NOT DISTINCT FROM
           (pg_catalog.to_jsonb(OLD) - ARRAY['queueFinalizedAt', 'updatedAt'])
    THEN
      RETURN NEW;
    END IF;

    -- Step 1 of controlled activation: DRAFT/IDLE -> ACTIVE/IDLE.
    IF OLD."queueFinalizedAt" IS NOT NULL
       AND OLD."status" = 'DRAFT'::public."AuctionStatus"
       AND OLD."phase" = 'IDLE'::public."AuctionPhase"
       AND NEW."status" = 'ACTIVE'::public."AuctionStatus"
       AND NEW."phase" = 'IDLE'::public."AuctionPhase"
       AND (pg_catalog.to_jsonb(NEW) - ARRAY['status', 'updatedAt'])
           IS NOT DISTINCT FROM
           (pg_catalog.to_jsonb(OLD) - ARRAY['status', 'updatedAt'])
    THEN
      RETURN NEW;
    END IF;

    -- Step 3 of controlled activation: ACTIVE/IDLE -> BIDDING or SET_PREPARATION.
    IF OLD."queueFinalizedAt" IS NOT NULL
       AND OLD."status" = 'ACTIVE'::public."AuctionStatus"
       AND OLD."phase" = 'IDLE'::public."AuctionPhase"
       AND NEW."status" = 'ACTIVE'::public."AuctionStatus"
       AND (
         (NEW."phase" = 'BIDDING'::public."AuctionPhase"
          AND NEW."currentSetNumber" IS NULL
          AND NEW."preparationEndsAt" IS NULL)
         OR (NEW."phase" = 'SET_PREPARATION'::public."AuctionPhase"
             AND NEW."currentSetNumber" = 1
             AND NEW."preparationEndsAt" IS NOT NULL)
       )
       AND (pg_catalog.to_jsonb(NEW) - ARRAY['phase', 'currentSetNumber', 'preparationEndsAt', 'updatedAt'])
           IS NOT DISTINCT FROM
           (pg_catalog.to_jsonb(OLD) - ARRAY['phase', 'currentSetNumber', 'preparationEndsAt', 'updatedAt'])
    THEN
      RETURN NEW;
    END IF;

    IF (pg_catalog.to_jsonb(NEW) - 'updatedAt') IS DISTINCT FROM
       (pg_catalog.to_jsonb(OLD) - 'updatedAt')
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
  WHERE "auctionId" = NEW."id";

  IF NEW."configurationLockedAt" IS DISTINCT FROM p."createdAt"
     OR NEW."selectedTeams" IS DISTINCT FROM p."payload"->'selectedTeams'
     OR NEW."excludedPlayerIds" IS DISTINCT FROM '[]'::jsonb
     OR NEW."queueMode"::text IS DISTINCT FROM p."payload"->>'queueMode'
     OR NEW."queueFinalizedAt" IS NOT NULL
     OR NEW."status" IS DISTINCT FROM 'DRAFT'
     OR NEW."phase" IS DISTINCT FROM 'IDLE'
     OR (
       pg_catalog.to_jsonb(NEW) - ARRAY[
         'configurationLockedAt', 'selectedTeams',
         'excludedPlayerIds', 'queueMode', 'updatedAt'
       ]
     ) IS DISTINCT FROM (
       pg_catalog.to_jsonb(OLD) - ARRAY[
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

-- 5. Pool draft guard: allow only opening QUEUED -> LIVE on queueOrder=1 for active Fresh Squad.
CREATE OR REPLACE FUNCTION public.auction_require_draft_pool_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  parent_format public."AuctionFormat";
  parent_status text;
  parent_phase text;
  parent_finalized timestamp;
BEGIN
  SELECT "format", "status"::text, "phase"::text, "queueFinalizedAt"
  INTO parent_format, parent_status, parent_phase, parent_finalized
  FROM public."Auction"
  WHERE "id" = NEW."auctionId"
  FOR UPDATE;

  IF parent_format IS NULL THEN
    RETURN NEW;
  END IF;

  IF parent_format = 'FRESH_SQUAD' THEN
    IF TG_OP = 'UPDATE'
       AND parent_status = 'ACTIVE'
       AND parent_phase = 'IDLE'
       AND parent_finalized IS NOT NULL
       AND OLD."status"::text = 'QUEUED'
       AND OLD."queueOrder" = 1
       AND NEW."status"::text = 'LIVE'
       AND NEW."teamId" IS NULL
       AND NEW."soldPrice" IS NULL
       AND NEW."completedAt" IS NULL
       AND NEW."biddingStartedAt" IS NOT NULL
       AND NEW."biddingEndsAt" IS NOT NULL
       AND NEW."biddingEndsAt" > NEW."biddingStartedAt"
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
  END IF;

  IF TG_OP = 'INSERT' OR parent_status = 'DRAFT' THEN
    IF parent_status IS DISTINCT FROM 'DRAFT'
       OR NEW."status"::text IS DISTINCT FROM 'QUEUED'
       OR NEW."teamId" IS NOT NULL
       OR NEW."soldPrice" IS NOT NULL
    THEN
      RAISE EXCEPTION 'Formatted auction pool must remain in draft state'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF parent_format NOT IN ('OFFICIAL_RETENTION', 'CUSTOM_RETENTION')
     OR parent_finalized IS NULL
  THEN
    RAISE EXCEPTION 'Formatted auction pool must remain in draft state'
      USING ERRCODE = '23514';
  END IF;

  IF parent_status = 'PAUSED' THEN
    IF NEW."status" IS DISTINCT FROM OLD."status"
       OR NEW."teamId" IS DISTINCT FROM OLD."teamId"
       OR NEW."soldPrice" IS DISTINCT FROM OLD."soldPrice"
       OR NEW."completedAt" IS DISTINCT FROM OLD."completedAt"
    THEN
      RAISE EXCEPTION 'Auction player cannot change status or settlement while paused'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF parent_status IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'Auction player cannot be modified outside ACTIVE status'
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
           AND t."id" = NEW."teamId"
       )
    THEN
      RAISE EXCEPTION 'Sold retention player requires valid same-auction team and price >= basePrice'
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."status"::text IN ('QUEUED', 'LIVE', 'UNSOLD', 'NOT_AUCTIONED') THEN
    IF NEW."teamId" IS NOT NULL OR NEW."soldPrice" IS NOT NULL THEN
      RAISE EXCEPTION 'Unsold or active retention player cannot carry team or soldPrice'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unsupported retention player status'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

-- 6. Scoped custom allocation guard: permit exact opening QUEUED -> LIVE for Custom Fresh.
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

  -- Allow only a finalized-in-this-transaction set reorder.
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'AuctionPlayer' THEN
    SELECT * INTO a FROM public."Auction"
    WHERE "id" = OLD."auctionId"
      AND "mode" = 'CUSTOM'
      AND "format" IN ('FRESH_SQUAD', 'CUSTOM_RETENTION')
      AND "status" = 'DRAFT'
      AND "phase" = 'IDLE'
      AND "queueMode" = 'SET_WISE'
      AND "configurationLockedAt" IS NOT NULL
      AND "queueFinalizedAt" IS NULL
    FOR UPDATE;

    IF FOUND AND a."mode" = 'CUSTOM'
       AND a."format" IN ('FRESH_SQUAD', 'CUSTOM_RETENTION')
       AND a."status" = 'DRAFT'
       AND a."phase" = 'IDLE'
       AND a."queueMode" = 'SET_WISE'
       AND a."configurationLockedAt" IS NOT NULL
       AND a."queueFinalizedAt" IS NULL
    THEN
      IF (pg_catalog.to_jsonb(NEW) - ARRAY['queueOrder','setNumber','setCode','setAssignmentSource','updatedAt'])
           IS DISTINCT FROM
         (pg_catalog.to_jsonb(OLD) - ARRAY['queueOrder','setNumber','setCode','setAssignmentSource','updatedAt'])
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
             AND NEW."setCode" IS NOT NULL AND pg_catalog.btrim(NEW."setCode") <> ''
             AND pg_catalog.btrim(NEW."setCode") = NEW."setCode"
             AND NEW."setAssignmentSource"::text IS NOT DISTINCT FROM 'CUSTOM_HOST')
         )
         OR NOT (
           (a."format" = 'FRESH_SQUAD' AND EXISTS (
             SELECT 1 FROM public."AuctionCustomFreshSquadInventoryIdentity" i
             WHERE i."auctionId" = a."id" AND i."playerId" = OLD."playerId"
           ))
           OR (a."format" = 'CUSTOM_RETENTION' AND EXISTS (
             SELECT 1 FROM public."AuctionCustomRetentionInventoryIdentity" i
             WHERE i."auctionId" = a."id" AND i."playerId" = OLD."playerId"
           ))
         )
      THEN
        RAISE EXCEPTION 'Invalid custom queue-only mutation' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
  END IF;

  -- Allow ONLY opening QUEUED -> LIVE on queueOrder=1 during controlled Custom Fresh activation.
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'AuctionPlayer' THEN
    SELECT * INTO a FROM public."Auction"
    WHERE "id" = OLD."auctionId"
      AND "mode" = 'CUSTOM'
      AND "format" = 'FRESH_SQUAD'
      AND "status" = 'ACTIVE'
      AND "phase" = 'IDLE'
      AND "configurationLockedAt" IS NOT NULL
      AND "queueFinalizedAt" IS NOT NULL
    FOR UPDATE;

    IF FOUND AND EXISTS (
      SELECT 1 FROM public."AuctionCustomFreshSquadInventoryIdentity" i
      WHERE i."auctionId" = a."id" AND i."playerId" = OLD."playerId"
    ) THEN
      IF OLD."status"::text = 'QUEUED'
         AND OLD."queueOrder" = 1
         AND NEW."status"::text = 'LIVE'
         AND NEW."teamId" IS NULL
         AND NEW."soldPrice" IS NULL
         AND NEW."completedAt" IS NULL
         AND NEW."biddingStartedAt" IS NOT NULL
         AND NEW."biddingEndsAt" IS NOT NULL
         AND NEW."biddingEndsAt" > NEW."biddingStartedAt"
         AND (pg_catalog.to_jsonb(NEW) - ARRAY['status', 'biddingStartedAt', 'biddingEndsAt', 'updatedAt'])
             IS NOT DISTINCT FROM
             (pg_catalog.to_jsonb(OLD) - ARRAY['status', 'biddingStartedAt', 'biddingEndsAt', 'updatedAt'])
      THEN
        RETURN NEW;
      END IF;

      RAISE EXCEPTION 'Scoped Custom Fresh Squad allocation is immutable'
        USING ERRCODE = '23514';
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
       WHERE x."id" = target_auction
         AND x."mode" = 'CUSTOM'
         AND x."format" = 'FRESH_SQUAD'
     )
  THEN
    SELECT * INTO STRICT a
    FROM public."Auction"
    WHERE "id" = target_auction
    FOR UPDATE;

    IF scope_auction IS DISTINCT FROM target_auction
       OR a."mode" IS DISTINCT FROM 'CUSTOM'
       OR a."format" IS DISTINCT FROM 'FRESH_SQUAD'
       OR a."configurationLockedAt" IS NULL
       OR a."queueFinalizedAt" IS NOT NULL
       OR a."status" IS DISTINCT FROM 'DRAFT'
       OR a."phase" IS DISTINCT FROM 'IDLE'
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
      IF NEW."status" IS DISTINCT FROM 'QUEUED'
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

COMMIT;
