BEGIN;

ALTER TABLE public."Auction"
  DROP CONSTRAINT "auction_queue_finalization_check",
  ADD CONSTRAINT "auction_queue_finalization_check"
  CHECK (
    "queueFinalizedAt" IS NULL
    OR (
      (
        ("format" = 'FRESH_SQUAD' AND "mode" = 'EXISTING_LEAGUE')
        OR ("format" = 'OFFICIAL_RETENTION' AND "mode" = 'EXISTING_LEAGUE')
        OR ("format" = 'CUSTOM_RETENTION' AND "mode" IN ('EXISTING_LEAGUE', 'CUSTOM'))
      )
      AND "hostUserId" IS NOT NULL
      AND "configurationLockedAt" IS NOT NULL
      AND "queueMode" IS NOT NULL
      AND "queueFinalizedAt" >= "configurationLockedAt"
    )
  );

CREATE OR REPLACE FUNCTION public.auction_protect_queue_finalization()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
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
       (OLD."format" = 'FRESH_SQUAD' AND OLD."mode" = 'EXISTING_LEAGUE')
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

COMMIT;
