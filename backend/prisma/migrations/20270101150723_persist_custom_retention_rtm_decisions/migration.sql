CREATE TABLE public."AuctionCustomRetentionRtmDecision" (
  "auctionId" uuid NOT NULL,
  "auctionPlayerId" uuid NOT NULL,
  "formerTeamId" uuid NOT NULL,
  "highestBidderTeamId" uuid NOT NULL,
  "acceptedBidId" uuid NOT NULL,
  "originDigest" text NOT NULL,
  "initialPrice" decimal(12, 2) NOT NULL,
  "currentPrice" decimal(12, 2) NOT NULL,
  phase text NOT NULL,
  revision integer NOT NULL,
  "createdAtMs" bigint NOT NULL,
  "openedAtMs" bigint NOT NULL,
  "deadlineAtMs" bigint,
  outcome text,
  "winningTeamId" uuid,
  "settledAt" timestamp(3),

  CONSTRAINT rtm_decision_pk
    PRIMARY KEY ("auctionId", "auctionPlayerId"),

  CONSTRAINT rtm_decision_auction_fk
    FOREIGN KEY ("auctionId")
    REFERENCES public."Auction"(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,

  CONSTRAINT rtm_decision_player_fk
    FOREIGN KEY ("auctionId", "auctionPlayerId")
    REFERENCES public."AuctionPlayer"("auctionId", id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,

  CONSTRAINT rtm_decision_former_fk
    FOREIGN KEY ("auctionId", "formerTeamId")
    REFERENCES public."AuctionTeam"("auctionId", id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,

  CONSTRAINT rtm_decision_bidder_fk
    FOREIGN KEY ("auctionId", "highestBidderTeamId")
    REFERENCES public."AuctionTeam"("auctionId", id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,

  CONSTRAINT rtm_decision_bid_fk
    FOREIGN KEY ("acceptedBidId")
    REFERENCES public."Bid"(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,

  CONSTRAINT rtm_decision_identity_check CHECK (
    "formerTeamId" <> "highestBidderTeamId"
    AND "originDigest" ~ '^[0-9a-f]{64}$'
  ),

  CONSTRAINT rtm_decision_price_check CHECK (
    "initialPrice" > 0
    AND "currentPrice" >= "initialPrice"
    AND "initialPrice" <> 'NaN'::numeric
    AND "currentPrice" <> 'NaN'::numeric
  ),

  CONSTRAINT rtm_decision_time_check CHECK (
    revision >= 0
    AND "createdAtMs" >= 0
    AND "openedAtMs" >= "createdAtMs"
    AND "openedAtMs" <= 9007199254725991
  ),

  CONSTRAINT rtm_decision_phase_check CHECK (
    (
      phase IN (
        'FORMER_TEAM_EXERCISE',
        'HIGHEST_BIDDER_FINAL_PRICE',
        'FORMER_TEAM_MATCH'
      )
      AND "deadlineAtMs" IS NOT NULL
      AND "deadlineAtMs" = "openedAtMs" + 15000
      AND outcome IS NULL
      AND "winningTeamId" IS NULL
      AND "settledAt" IS NULL
    )
    OR
    (
      phase = 'RESOLVED'
      AND "deadlineAtMs" IS NULL
      AND outcome IS NOT NULL
      AND "winningTeamId" IS NOT NULL
      AND (
        (
          outcome = 'FORMER_TEAM_MATCHED'
          AND "winningTeamId" = "formerTeamId"
        )
        OR
        (
          outcome IN (
            'FORMER_TEAM_DECLINED',
            'FORMER_TEAM_EXPIRED'
          )
          AND "winningTeamId" = "highestBidderTeamId"
        )
      )
    )
  ),

  CONSTRAINT rtm_decision_initial_price_check CHECK (
    phase NOT IN (
      'FORMER_TEAM_EXERCISE',
      'HIGHEST_BIDDER_FINAL_PRICE'
    )
    OR "initialPrice" = "currentPrice"
  )
);

CREATE INDEX rtm_decision_deadline_idx
ON public."AuctionCustomRetentionRtmDecision"
("auctionId", phase, "deadlineAtMs");

CREATE INDEX rtm_decision_former_idx
ON public."AuctionCustomRetentionRtmDecision"
("auctionId", "formerTeamId");

-- Includes resolved but not yet financially settled decisions.
CREATE UNIQUE INDEX rtm_one_outstanding_decision_per_auction
ON public."AuctionCustomRetentionRtmDecision" ("auctionId")
WHERE "settledAt" IS NULL;

CREATE FUNCTION public.auction_guard_rtm_decision_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  a public."Auction"%ROWTYPE;
  p public."AuctionPlayer"%ROWTYPE;
  b public."Bid"%ROWTYPE;
  former_code text;
  now_ms bigint;
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'RTM decision history cannot be removed'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO a
  FROM public."Auction"
  WHERE id = NEW."auctionId"
  FOR UPDATE;

  IF NOT FOUND
     OR a.format IS DISTINCT FROM 'CUSTOM_RETENTION'
     OR a.mode::text NOT IN ('CUSTOM', 'EXISTING_LEAGUE')
     OR a.status IS DISTINCT FROM 'ACTIVE'
     OR a.phase IS DISTINCT FROM 'BIDDING'
     OR a."configurationLockedAt" IS NULL
     OR a."queueFinalizedAt" IS NULL
     OR a."emergencyPausedAt" IS NOT NULL
     OR a."emergencyPauseRemainingMs" IS NOT NULL
     OR a."emergencyPausePhase" IS NOT NULL
     OR a."emergencyPausePlayerId" IS NOT NULL
     OR a."finalReviewStartedAt" IS NOT NULL
     OR a."finalReviewEndsAt" IS NOT NULL
  THEN
    RAISE EXCEPTION 'RTM requires a finalized active unpaused auction'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO p
  FROM public."AuctionPlayer"
  WHERE "auctionId" = NEW."auctionId"
    AND id = NEW."auctionPlayerId"
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RTM player identity mismatch'
      USING ERRCODE = '23514';
  END IF;

  now_ms := floor(
    extract(epoch FROM clock_timestamp()) * 1000
  )::bigint;

  IF NEW."openedAtMs" > now_ms THEN
    RAISE EXCEPTION 'RTM decision clock is in the future'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - ARRAY[
          'phase', 'revision', 'currentPrice', 'openedAtMs',
          'deadlineAtMs', 'outcome', 'winningTeamId', 'settledAt'
        ])
       IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY[
          'phase', 'revision', 'currentPrice', 'openedAtMs',
          'deadlineAtMs', 'outcome', 'winningTeamId', 'settledAt'
        ])
    THEN
      RAISE EXCEPTION 'RTM immutable identity changed'
        USING ERRCODE = '23514';
    END IF;

    IF OLD."settledAt" IS NOT NULL THEN
      RAISE EXCEPTION 'Settled RTM decision is immutable'
        USING ERRCODE = '23514';
    END IF;

    IF NEW."settledAt" IS NOT NULL THEN
      IF OLD.phase IS DISTINCT FROM 'RESOLVED'
         OR (to_jsonb(NEW) - 'settledAt')
              IS DISTINCT FROM (to_jsonb(OLD) - 'settledAt')
         OR p.status IS DISTINCT FROM 'SOLD'
         OR p."teamId" IS DISTINCT FROM OLD."winningTeamId"
         OR p."soldPrice" IS DISTINCT FROM OLD."currentPrice"
         OR p."completedAt" IS NULL
      THEN
        RAISE EXCEPTION 'RTM settlement marker mismatch'
          USING ERRCODE = '23514';
      END IF;

      RETURN NEW;
    END IF;

    IF OLD.phase = 'RESOLVED'
       OR NEW.revision <> OLD.revision + 1
       OR NEW."openedAtMs" < OLD."openedAtMs"
    THEN
      RAISE EXCEPTION 'Invalid or stale RTM revision'
        USING ERRCODE = '23514';
    END IF;

    IF OLD.phase = 'FORMER_TEAM_EXERCISE' THEN
      IF NEW.phase NOT IN (
          'HIGHEST_BIDDER_FINAL_PRICE', 'RESOLVED'
        )
        OR NEW."currentPrice" <> OLD."currentPrice"
        OR NEW.outcome = 'FORMER_TEAM_MATCHED'
        OR (
          NEW.phase = 'HIGHEST_BIDDER_FINAL_PRICE'
          AND NEW."openedAtMs" >= OLD."deadlineAtMs"
        )
      THEN
        RAISE EXCEPTION 'Invalid RTM exercise transition'
          USING ERRCODE = '23514';
      END IF;

    ELSIF OLD.phase = 'HIGHEST_BIDDER_FINAL_PRICE' THEN
      IF NEW.phase <> 'FORMER_TEAM_MATCH'
         OR NEW."currentPrice" < OLD."currentPrice"
         OR (
           NEW."openedAtMs" >= OLD."deadlineAtMs"
           AND NEW."currentPrice" <> OLD."currentPrice"
         )
      THEN
        RAISE EXCEPTION 'Invalid RTM final price transition'
          USING ERRCODE = '23514';
      END IF;

    ELSIF OLD.phase = 'FORMER_TEAM_MATCH' THEN
      IF NEW.phase <> 'RESOLVED'
         OR NEW."currentPrice" <> OLD."currentPrice"
      THEN
        RAISE EXCEPTION 'Invalid RTM match transition'
          USING ERRCODE = '23514';
      END IF;

    ELSE
      RAISE EXCEPTION 'Unsupported RTM transition'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.phase = 'RESOLVED'
       AND (
         (
           NEW.outcome = 'FORMER_TEAM_EXPIRED'
           AND NEW."openedAtMs" < OLD."deadlineAtMs"
         )
         OR
         (
           NEW.outcome <> 'FORMER_TEAM_EXPIRED'
           AND NEW."openedAtMs" >= OLD."deadlineAtMs"
         )
       )
    THEN
      RAISE EXCEPTION 'RTM deadline outcome mismatch'
        USING ERRCODE = '23514';
    END IF;

  ELSE
    IF NEW.phase <> 'FORMER_TEAM_EXERCISE'
       OR NEW.revision <> 0
       OR NEW."createdAtMs" <> NEW."openedAtMs"
       OR NEW."settledAt" IS NOT NULL
    THEN
      RAISE EXCEPTION 'Invalid initial RTM decision'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF p.status IS DISTINCT FROM 'LIVE'
     OR p."teamId" IS NOT NULL
     OR p."soldPrice" IS NOT NULL
     OR p."biddingEndsAt" IS NULL
     OR p."biddingEndsAt" >
          (clock_timestamp() AT TIME ZONE 'UTC')
  THEN
    RAISE EXCEPTION 'RTM requires the expired live auction player'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO b
  FROM public."Bid"
  WHERE "auctionId" = NEW."auctionId"
    AND "auctionPlayerId" = NEW."auctionPlayerId"
    AND status = 'VALID'
  ORDER BY amount DESC, "createdAt" ASC, id ASC
  LIMIT 1;

  IF NOT FOUND
     OR b.id IS DISTINCT FROM NEW."acceptedBidId"
     OR b."teamId" IS DISTINCT FROM NEW."highestBidderTeamId"
     OR b.amount IS DISTINCT FROM NEW."initialPrice"
  THEN
    RAISE EXCEPTION 'RTM accepted highest bid changed'
      USING ERRCODE = '23514';
  END IF;

  SELECT "teamCode" INTO former_code
  FROM public."AuctionTeam"
  WHERE "auctionId" = NEW."auctionId"
    AND id = NEW."formerTeamId"
    AND "ownerUserId" IS NOT NULL
    AND "retentionInitializedAt" IS NOT NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RTM former team unavailable'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public."AuctionTeam"
    WHERE "auctionId" = NEW."auctionId"
      AND id = NEW."highestBidderTeamId"
      AND "ownerUserId" IS NOT NULL
      AND "retentionInitializedAt" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'RTM highest bidder unavailable'
      USING ERRCODE = '23514';
  END IF;

  IF a.mode = 'CUSTOM' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public."AuctionCustomRetentionFinalizationProvenance" f
      CROSS JOIN LATERAL jsonb_array_elements(
        f.payload->'inventory'
      ) inventory
      WHERE f."auctionId" = NEW."auctionId"
        AND f.payload->>'rtmEnabled' = 'true'
        AND inventory->>'playerId' = p."playerId"::text
        AND inventory->>'disposition' = 'AUCTION_POOL'
        AND inventory->>'rtmEligibleFormerTeamCode' = former_code
    ) THEN
      RAISE EXCEPTION 'RTM custom provenance mismatch'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT 1
      FROM public."AuctionDatasetPlayer" d
      WHERE d."datasetId" = a."datasetId"
        AND d."playerId" = p."playerId"
        AND d."historicalTeamCode" = former_code
    )
    OR NOT EXISTS (
      SELECT 1
      FROM public."AuctionExistingLeagueRetentionState" s
      WHERE s."auctionId" = a.id
    ) THEN
      RAISE EXCEPTION 'RTM Existing League origin mismatch'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER rtm_guard_decision_write
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionCustomRetentionRtmDecision"
FOR EACH ROW
EXECUTE FUNCTION public.auction_guard_rtm_decision_write();

CREATE TRIGGER rtm_guard_decision_truncate
BEFORE TRUNCATE
ON public."AuctionCustomRetentionRtmDecision"
FOR EACH STATEMENT
EXECUTE FUNCTION public.auction_guard_rtm_decision_write();
