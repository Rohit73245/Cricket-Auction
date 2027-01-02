BEGIN;

-- Dedicated non-login, non-inheriting proof-owner role.
-- Created idempotently so fresh clusters & pre-provisioned isolated clusters both succeed.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cricket_rtm_proof_owner') THEN
    CREATE ROLE cricket_rtm_proof_owner
      NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END $$;

-- Single-use, transaction-bound RTM pause/resume transition proof table.
CREATE TABLE public."AuctionRtmPauseTransitionProof" (
  "proofId" uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  "auctionId" uuid NOT NULL
    REFERENCES public."Auction"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "auctionPlayerId" uuid NOT NULL,
  "xactId" xid8 NOT NULL DEFAULT pg_catalog.pg_current_xact_id(),
  "transitionKind" text NOT NULL CHECK ("transitionKind" IN ('PAUSE', 'RESUME')),
  "decisionPhase" text NOT NULL CHECK (
    "decisionPhase" IN (
      'FORMER_TEAM_EXERCISE',
      'HIGHEST_BIDDER_FINAL_PRICE',
      'FORMER_TEAM_MATCH'
    )
  ),
  "decisionRevision" integer NOT NULL CHECK ("decisionRevision" >= 0),
  "pausedAtMs" bigint NOT NULL CHECK ("pausedAtMs" >= 0),
  "remainingMs" integer NOT NULL CHECK ("remainingMs" > 0 AND "remainingMs" <= 15000),
  "effectiveNowMs" bigint NOT NULL CHECK ("effectiveNowMs" >= 0),
  "consumedAtMs" bigint,
  CONSTRAINT "rtm_pause_proof_pk" PRIMARY KEY ("proofId"),
  CONSTRAINT "rtm_pause_proof_one_per_xact"
    UNIQUE ("auctionId", "xactId"),
  CONSTRAINT "rtm_pause_proof_consumed_check"
    CHECK ("consumedAtMs" IS NULL OR "consumedAtMs" = "effectiveNowMs"),
  CONSTRAINT "rtm_pause_proof_player_fk"
    FOREIGN KEY ("auctionId", "auctionPlayerId")
    REFERENCES public."AuctionPlayer"("auctionId", id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);

ALTER TABLE public."AuctionRtmPauseTransitionProof" OWNER TO cricket_rtm_proof_owner;
REVOKE ALL ON TABLE public."AuctionRtmPauseTransitionProof" FROM PUBLIC;

-- Minimum necessary privileges for cricket_rtm_proof_owner.
-- Column-level UPDATE ("id") is granted solely so SELECT ... FOR UPDATE works
-- without granting broad data modification privileges.
GRANT USAGE ON SCHEMA public TO cricket_rtm_proof_owner;
GRANT SELECT, UPDATE ("id") ON TABLE public."Auction" TO cricket_rtm_proof_owner;
GRANT SELECT, UPDATE ("id") ON TABLE public."AuctionPlayer" TO cricket_rtm_proof_owner;
GRANT SELECT, UPDATE ("auctionId") ON TABLE public."AuctionCustomRetentionRtmDecision" TO cricket_rtm_proof_owner;
GRANT SELECT ON TABLE public."Bid" TO cricket_rtm_proof_owner;
GRANT SELECT ON TABLE public."AuctionTeam" TO cricket_rtm_proof_owner;
GRANT SELECT ON TABLE public."AuctionDatasetPlayer" TO cricket_rtm_proof_owner;
GRANT SELECT ON TABLE public."AuctionCustomRetentionFinalizationProvenance" TO cricket_rtm_proof_owner;
GRANT SELECT ON TABLE public."AuctionExistingLeagueRetentionState" TO cricket_rtm_proof_owner;
GRANT SELECT, INSERT, UPDATE ("consumedAtMs") ON TABLE public."AuctionRtmPauseTransitionProof" TO cricket_rtm_proof_owner;

-- Authoritative BEFORE trigger on public."Auction":
-- * Never trusts caller-supplied emergencyPausedAt / emergencyPauseRemainingMs.
-- * Derives remainingMs strictly from locked pending RTM deadlineAtMs - now_ms.
-- * Stamps one authoritative floor-based millisecond clock on PAUSE & RESUME.
CREATE FUNCTION public.auction_enforce_and_issue_rtm_pause()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  v_pending_count integer;
  v_dec public."AuctionCustomRetentionRtmDecision"%ROWTYPE;
  v_now_ms bigint;
  v_now_ts timestamp(3);
  v_derived_remaining bigint;
  v_paused_at_ms bigint;
BEGIN
  IF TG_OP <> 'UPDATE'
     OR NEW.format IS DISTINCT FROM 'CUSTOM_RETENTION'
     OR OLD.phase IS DISTINCT FROM 'BIDDING'
     OR NEW.phase IS DISTINCT FROM 'BIDDING'
  THEN
    RETURN NEW;
  END IF;

  IF NOT (
    (OLD.status = 'ACTIVE' AND NEW.status = 'PAUSED')
    OR (OLD.status = 'PAUSED' AND NEW.status = 'ACTIVE')
  ) THEN
    RETURN NEW;
  END IF;

  SELECT pg_catalog.count(*) INTO v_pending_count
  FROM public."AuctionCustomRetentionRtmDecision"
  WHERE "auctionId" = NEW.id
    AND "settledAt" IS NULL;

  IF v_pending_count = 0 THEN
    RETURN NEW;
  END IF;

  IF v_pending_count > 1 THEN
    RAISE EXCEPTION 'Multiple pending RTM decisions detected'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT v_dec
  FROM public."AuctionCustomRetentionRtmDecision"
  WHERE "auctionId" = NEW.id
    AND "settledAt" IS NULL
  FOR UPDATE;

  IF v_dec.phase NOT IN (
       'FORMER_TEAM_EXERCISE',
       'HIGHEST_BIDDER_FINAL_PRICE',
       'FORMER_TEAM_MATCH'
     )
     OR v_dec."deadlineAtMs" IS NULL
  THEN
    RAISE EXCEPTION 'Only active pending RTM windows can be paused or resumed'
      USING ERRCODE = '23514';
  END IF;

  v_now_ms := pg_catalog.floor(
    EXTRACT(EPOCH FROM pg_catalog.clock_timestamp()) * 1000
  )::bigint;
  v_now_ts := (
    pg_catalog.to_timestamp(v_now_ms::double precision / 1000.0) AT TIME ZONE 'UTC'
  )::timestamp(3);

  IF OLD.status = 'ACTIVE' AND NEW.status = 'PAUSED' THEN
    IF NEW."emergencyPausePhase" IS DISTINCT FROM 'BIDDING'
       OR NEW."emergencyPausePlayerId" IS DISTINCT FROM v_dec."auctionPlayerId"::text
    THEN
      RAISE EXCEPTION 'RTM pause metadata must match locked pending RTM player'
        USING ERRCODE = '23514';
    END IF;

    v_derived_remaining := v_dec."deadlineAtMs" - v_now_ms;

    IF v_derived_remaining <= 0 OR v_derived_remaining > 15000 THEN
      RAISE EXCEPTION 'RTM window expired or remaining duration out of bounds'
        USING ERRCODE = '23514';
    END IF;

    IF NEW."emergencyPausedAt" IS NOT NULL
       AND pg_catalog.floor(EXTRACT(EPOCH FROM NEW."emergencyPausedAt") * 1000)::bigint
           IS DISTINCT FROM v_now_ms
    THEN
      RAISE EXCEPTION 'Fabricated RTM emergencyPausedAt rejected'
        USING ERRCODE = '23514';
    END IF;

    IF NEW."emergencyPauseRemainingMs" IS NOT NULL
       AND NEW."emergencyPauseRemainingMs" IS DISTINCT FROM v_derived_remaining::integer
    THEN
      RAISE EXCEPTION 'Fabricated RTM emergencyPauseRemainingMs rejected'
        USING ERRCODE = '23514';
    END IF;

    NEW."emergencyPausedAt" := v_now_ts;
    NEW."emergencyPauseRemainingMs" := v_derived_remaining::integer;

    INSERT INTO public."AuctionRtmPauseTransitionProof" (
      "auctionId", "auctionPlayerId", "transitionKind",
      "decisionPhase", "decisionRevision",
      "pausedAtMs", "remainingMs", "effectiveNowMs", "consumedAtMs"
    ) VALUES (
      NEW.id, v_dec."auctionPlayerId", 'PAUSE',
      v_dec.phase, v_dec.revision,
      v_now_ms, v_derived_remaining::integer, v_now_ms, v_now_ms
    );

    RETURN NEW;
  END IF;

  -- OLD.status = 'PAUSED' AND NEW.status = 'ACTIVE'
  IF OLD."emergencyPausedAt" IS NULL
     OR OLD."emergencyPauseRemainingMs" IS NULL
     OR OLD."emergencyPauseRemainingMs" <= 0
     OR OLD."emergencyPauseRemainingMs" > 15000
     OR OLD."emergencyPausePhase" IS DISTINCT FROM 'BIDDING'
     OR OLD."emergencyPausePlayerId" IS DISTINCT FROM v_dec."auctionPlayerId"::text
     OR NEW."emergencyPausedAt" IS NOT NULL
     OR NEW."emergencyPauseRemainingMs" IS NOT NULL
     OR NEW."emergencyPausePhase" IS NOT NULL
     OR NEW."emergencyPausePlayerId" IS NOT NULL
  THEN
    RAISE EXCEPTION 'Invalid RTM resume pause metadata'
      USING ERRCODE = '23514';
  END IF;

  v_paused_at_ms := pg_catalog.floor(
    EXTRACT(EPOCH FROM OLD."emergencyPausedAt" AT TIME ZONE 'UTC') * 1000
  )::bigint;

  IF (v_dec."deadlineAtMs" - v_paused_at_ms) IS DISTINCT FROM OLD."emergencyPauseRemainingMs"::bigint
     OR v_now_ms < v_paused_at_ms
  THEN
    RAISE EXCEPTION 'Persisted RTM pause metadata does not reconcile with decision deadline'
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO public."AuctionRtmPauseTransitionProof" (
    "auctionId", "auctionPlayerId", "transitionKind",
    "decisionPhase", "decisionRevision",
    "pausedAtMs", "remainingMs", "effectiveNowMs", "consumedAtMs"
  ) VALUES (
    NEW.id, v_dec."auctionPlayerId", 'RESUME',
    v_dec.phase, v_dec.revision,
    v_paused_at_ms, OLD."emergencyPauseRemainingMs", v_now_ms, NULL
  );

  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.auction_enforce_and_issue_rtm_pause() OWNER TO cricket_rtm_proof_owner;
REVOKE ALL ON FUNCTION public.auction_enforce_and_issue_rtm_pause() FROM PUBLIC;

CREATE TRIGGER "Auction_10_enforce_rtm_pause"
BEFORE UPDATE OF status
ON public."Auction"
FOR EACH ROW
EXECUTE FUNCTION public.auction_enforce_and_issue_rtm_pause();

-- Protected single-use proof consumer. Only invocable by cricket_rtm_proof_owner.
CREATE FUNCTION public.auction_consume_rtm_resume_proof(
  p_auction_id uuid,
  p_player_id uuid,
  p_old_phase text,
  p_old_revision integer,
  p_new_opened_ms bigint,
  p_new_deadline_ms bigint
)
RETURNS TABLE(effective_now_ms bigint, restored_deadline_ms bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  v_proof public."AuctionRtmPauseTransitionProof"%ROWTYPE;
  v_expected_deadline bigint;
BEGIN
  SELECT * INTO v_proof
  FROM public."AuctionRtmPauseTransitionProof"
  WHERE "auctionId" = p_auction_id
    AND "auctionPlayerId" = p_player_id
    AND "xactId" = pg_catalog.pg_current_xact_id()
    AND "transitionKind" = 'RESUME'
    AND "consumedAtMs" IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_expected_deadline := v_proof."effectiveNowMs" + v_proof."remainingMs"::bigint;

  IF v_proof."decisionPhase" IS DISTINCT FROM p_old_phase
     OR v_proof."decisionRevision" IS DISTINCT FROM p_old_revision
     OR (
       p_new_deadline_ms IS NOT NULL
       AND p_new_deadline_ms IS DISTINCT FROM v_expected_deadline
     )
     OR (
       p_new_opened_ms IS NOT NULL
       AND p_new_opened_ms IS DISTINCT FROM (v_expected_deadline - 15000)
     )
  THEN
    RAISE EXCEPTION 'RTM resume transition violates authoritative clock or proof binding'
      USING ERRCODE = '23514';
  END IF;

  UPDATE public."AuctionRtmPauseTransitionProof"
  SET "consumedAtMs" = v_proof."effectiveNowMs"
  WHERE "proofId" = v_proof."proofId"
    AND "consumedAtMs" IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RTM resume proof replay rejected'
      USING ERRCODE = '23514';
  END IF;

  effective_now_ms := v_proof."effectiveNowMs";
  restored_deadline_ms := v_expected_deadline;
  RETURN NEXT;
END;
$function$;

ALTER FUNCTION public.auction_consume_rtm_resume_proof(uuid, uuid, text, integer, bigint, bigint) OWNER TO cricket_rtm_proof_owner;
REVOKE ALL ON FUNCTION public.auction_consume_rtm_resume_proof(uuid, uuid, text, integer, bigint, bigint) FROM PUBLIC;

-- Deferred constraint trigger: no unconsumed RESUME proof may survive commit.
CREATE FUNCTION public.auction_assert_no_unconsumed_rtm_proof()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public."AuctionRtmPauseTransitionProof"
    WHERE "auctionId" = NEW."auctionId"
      AND "xactId" = NEW."xactId"
      AND "transitionKind" = 'RESUME'
      AND "consumedAtMs" IS NULL
  ) THEN
    RAISE EXCEPTION 'Parent RTM resume occurred without matching child deadline restoration'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.auction_assert_no_unconsumed_rtm_proof() OWNER TO cricket_rtm_proof_owner;
REVOKE ALL ON FUNCTION public.auction_assert_no_unconsumed_rtm_proof() FROM PUBLIC;

CREATE CONSTRAINT TRIGGER "rtm_pause_proof_must_be_consumed"
AFTER INSERT ON public."AuctionRtmPauseTransitionProof"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION public.auction_assert_no_unconsumed_rtm_proof();

-- Updated child RTM guard: SECURITY DEFINER owned by cricket_rtm_proof_owner
-- so restricted application role CANNOT invoke consumer directly.
-- On same-phase resume update, the DB authoritatively derives openedAtMs & deadlineAtMs
-- directly from the single captured effectiveNowMs proof if caller leaves them unchanged/NULL,
-- OR verifies exact equality if caller supplies them.
CREATE OR REPLACE FUNCTION public.auction_guard_rtm_decision_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  a public."Auction"%ROWTYPE;
  p public."AuctionPlayer"%ROWTYPE;
  b public."Bid"%ROWTYPE;
  former_code text;
  now_ms bigint;
  v_eff_ms bigint;
  v_restored_deadline bigint;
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

  now_ms := pg_catalog.floor(
    EXTRACT(EPOCH FROM pg_catalog.clock_timestamp()) * 1000
  )::bigint;

  IF TG_OP = 'UPDATE' THEN
    IF (pg_catalog.to_jsonb(NEW) - ARRAY[
          'phase', 'revision', 'currentPrice', 'openedAtMs',
          'deadlineAtMs', 'outcome', 'winningTeamId', 'settledAt'
        ])
       IS DISTINCT FROM
       (pg_catalog.to_jsonb(OLD) - ARRAY[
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
         OR (pg_catalog.to_jsonb(NEW) - 'settledAt')
              IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'settledAt')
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

    IF OLD.phase = 'RESOLVED' OR NEW.revision <> OLD.revision + 1 THEN
      RAISE EXCEPTION 'Invalid or stale RTM revision'
        USING ERRCODE = '23514';
    END IF;

    -- Dedicated same-phase RESUME branch (never falls through to ordinary phase logic).
    IF NEW.phase = OLD.phase
       AND NEW.phase IN (
         'FORMER_TEAM_EXERCISE',
         'HIGHEST_BIDDER_FINAL_PRICE',
         'FORMER_TEAM_MATCH'
       )
       AND NEW."currentPrice" = OLD."currentPrice"
       AND NEW.outcome IS NULL
       AND NEW."winningTeamId" IS NULL
    THEN
      -- Allow caller to omit/pass OLD timestamps so DB derives exact unified resume clock.
      SELECT c.effective_now_ms, c.restored_deadline_ms
      INTO v_eff_ms, v_restored_deadline
      FROM public.auction_consume_rtm_resume_proof(
        NEW."auctionId",
        NEW."auctionPlayerId",
        OLD.phase,
        OLD.revision,
        CASE WHEN NEW."openedAtMs" = OLD."openedAtMs" THEN NULL ELSE NEW."openedAtMs" END,
        CASE WHEN NEW."deadlineAtMs" = OLD."deadlineAtMs" THEN NULL ELSE NEW."deadlineAtMs" END
      ) AS c;

      IF v_restored_deadline IS NULL THEN
        RAISE EXCEPTION 'Unauthorized same-phase RTM deadline extension rejected'
          USING ERRCODE = '23514';
      END IF;

      NEW."openedAtMs" := v_restored_deadline - 15000;
      NEW."deadlineAtMs" := v_restored_deadline;
    ELSE
      IF NEW."openedAtMs" > now_ms OR NEW."openedAtMs" < OLD."openedAtMs" THEN
        RAISE EXCEPTION 'RTM decision clock is invalid'
          USING ERRCODE = '23514';
      END IF;

      IF OLD.phase = 'FORMER_TEAM_EXERCISE' THEN
        IF NEW.phase NOT IN ('HIGHEST_BIDDER_FINAL_PRICE', 'RESOLVED')
           OR NEW."currentPrice" <> OLD."currentPrice"
           OR NEW.outcome = 'FORMER_TEAM_MATCHED'
           OR (NEW.phase = 'HIGHEST_BIDDER_FINAL_PRICE' AND NEW."openedAtMs" >= OLD."deadlineAtMs")
        THEN
          RAISE EXCEPTION 'Invalid RTM exercise transition'
            USING ERRCODE = '23514';
        END IF;
      ELSIF OLD.phase = 'HIGHEST_BIDDER_FINAL_PRICE' THEN
        IF NEW.phase <> 'FORMER_TEAM_MATCH'
           OR NEW."currentPrice" < OLD."currentPrice"
           OR (NEW."openedAtMs" >= OLD."deadlineAtMs" AND NEW."currentPrice" <> OLD."currentPrice")
        THEN
          RAISE EXCEPTION 'Invalid RTM final price transition'
            USING ERRCODE = '23514';
        END IF;
      ELSIF OLD.phase = 'FORMER_TEAM_MATCH' THEN
        IF NEW.phase <> 'RESOLVED' OR NEW."currentPrice" <> OLD."currentPrice" THEN
          RAISE EXCEPTION 'Invalid RTM match transition'
            USING ERRCODE = '23514';
        END IF;
      ELSE
        RAISE EXCEPTION 'Unsupported RTM transition'
          USING ERRCODE = '23514';
      END IF;

      IF NEW.phase = 'RESOLVED'
         AND (
           (NEW.outcome = 'FORMER_TEAM_EXPIRED' AND NEW."openedAtMs" < OLD."deadlineAtMs")
           OR (NEW.outcome <> 'FORMER_TEAM_EXPIRED' AND NEW."openedAtMs" >= OLD."deadlineAtMs")
         )
      THEN
        RAISE EXCEPTION 'RTM deadline outcome mismatch'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSE
    IF NEW."openedAtMs" > now_ms
       OR NEW.phase <> 'FORMER_TEAM_EXERCISE'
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
     OR p."biddingEndsAt" > (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')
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
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(f.payload->'inventory') inventory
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

ALTER FUNCTION public.auction_guard_rtm_decision_write() OWNER TO cricket_rtm_proof_owner;
REVOKE ALL ON FUNCTION public.auction_guard_rtm_decision_write() FROM PUBLIC;

COMMIT;
