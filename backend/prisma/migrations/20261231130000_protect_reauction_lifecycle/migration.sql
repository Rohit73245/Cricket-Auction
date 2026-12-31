BEGIN;

CREATE FUNCTION public.cp20_reauction_reject(reason text)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
    RAISE EXCEPTION 'Reauction protection: %', reason
        USING ERRCODE = '23514';
END;
$$;

CREATE FUNCTION public.cp20_reauction_lock_parent(parent_id uuid)
RETURNS public."Auction"
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
    parent_row public."Auction"%ROWTYPE;
BEGIN
    SELECT *
    INTO parent_row
    FROM public."Auction"
    WHERE "id" = parent_id
    FOR UPDATE;

    IF NOT FOUND
        OR parent_row."format"::text IS DISTINCT FROM 'FRESH_SQUAD'
        OR parent_row."mode"::text IS DISTINCT FROM 'EXISTING_LEAGUE'
    THEN
        PERFORM public.cp20_reauction_reject('invalid parent scope');
    END IF;

    RETURN parent_row;
END;
$$;

CREATE FUNCTION public.cp20_guard_reauction_round()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
    parent_row public."Auction"%ROWTYPE;
BEGIN
    IF TG_OP = 'DELETE' THEN
        PERFORM public.cp20_reauction_reject('round history is permanent');
    END IF;

    parent_row := public.cp20_reauction_lock_parent(NEW."auctionId");

    IF parent_row."status"::text <> 'ACTIVE'
        OR parent_row."phase"::text <> 'BIDDING'
        OR parent_row."emergencyPausedAt" IS NOT NULL
    THEN
        PERFORM public.cp20_reauction_reject('round mutation unavailable');
    END IF;

    IF TG_OP = 'INSERT' THEN

        IF NEW."status"::text <> 'DRAFT'
            OR NEW."roundNumber" <> (
                SELECT COALESCE(MAX("roundNumber"), 0) + 1
                FROM public."ReauctionRound"
                WHERE "auctionId" = NEW."auctionId"
            )
            OR EXISTS (
                SELECT 1 FROM public."ReauctionRound"
                WHERE "auctionId" = NEW."auctionId"
                AND "status" IN ('DRAFT', 'FINALIZED', 'ACTIVE')
            )
            OR EXISTS (
                SELECT 1 FROM public."ReauctionAttempt"
                WHERE "auctionId" = NEW."auctionId"
                AND "status" = 'NOT_AUCTIONED'
            )
            OR NOT EXISTS (
                SELECT 1 FROM public."AuctionTeam"
                WHERE "auctionId" = NEW."auctionId"
                AND "squadCompletedAt" IS NULL
                AND "ownerUserId" IS NOT NULL
            )
        THEN
            PERFORM public.cp20_reauction_reject('invalid new round');
        END IF;

        RETURN NEW;
    END IF;

    IF ROW(
        NEW."id", NEW."auctionId",
        NEW."roundNumber", NEW."createdAt"
    ) IS DISTINCT FROM ROW(
        OLD."id", OLD."auctionId",
        OLD."roundNumber", OLD."createdAt"
    ) THEN
        PERFORM public.cp20_reauction_reject('round identity is immutable');
    END IF;

    IF NOT (
        (OLD."status" = 'DRAFT'
            AND NEW."status" IN ('FINALIZED', 'CANCELLED'))
        OR
        (OLD."status" = 'FINALIZED'
            AND NEW."status" IN ('ACTIVE', 'COMPLETED'))
        OR
        (OLD."status" = 'ACTIVE'
            AND NEW."status" = 'COMPLETED')
    ) THEN
        PERFORM public.cp20_reauction_reject('invalid round transition');
    END IF;

    IF (
        OLD."finalizedAt" IS NOT NULL
        AND NEW."finalizedAt" IS DISTINCT FROM OLD."finalizedAt"
    ) OR (
        OLD."startedAt" IS NOT NULL
        AND NEW."startedAt" IS DISTINCT FROM OLD."startedAt"
    ) THEN
        PERFORM public.cp20_reauction_reject('round timestamps are immutable');
    END IF;

    RETURN NEW;
END;
$$;

CREATE FUNCTION public.cp20_guard_reauction_attempt()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
    parent_row public."Auction"%ROWTYPE;
    round_row public."ReauctionRound"%ROWTYPE;
    player_row public."AuctionPlayer"%ROWTYPE;
BEGIN
    IF TG_OP = 'DELETE' THEN
        PERFORM public.cp20_reauction_reject('attempt history is permanent');
    END IF;

    parent_row := public.cp20_reauction_lock_parent(NEW."auctionId");

    SELECT * INTO round_row
    FROM public."ReauctionRound"
    WHERE "id" = NEW."roundId"
      AND "auctionId" = NEW."auctionId";

    IF NOT FOUND OR parent_row."phase"::text <> 'BIDDING' THEN
        PERFORM public.cp20_reauction_reject('invalid attempt scope');
    END IF;

    IF TG_OP = 'INSERT' THEN

        SELECT * INTO player_row
        FROM public."AuctionPlayer"
        WHERE "id" = NEW."auctionPlayerId"
          AND "auctionId" = NEW."auctionId";

        IF NOT FOUND
            OR parent_row."status"::text <> 'ACTIVE'
            OR parent_row."emergencyPausedAt" IS NOT NULL
            OR round_row."status" <> 'DRAFT'
            OR NEW."status" <> 'QUEUED'
            OR player_row."status"::text <> 'UNSOLD'
            OR player_row."teamId" IS NOT NULL
            OR player_row."soldPrice" IS NOT NULL
            OR NEW."basePrice" IS DISTINCT FROM player_row."basePrice"
            OR EXISTS (
                SELECT 1 FROM public."ReauctionAttempt"
                WHERE "auctionId" = NEW."auctionId"
                  AND "auctionPlayerId" = NEW."auctionPlayerId"
                  AND "status" IN ('SOLD', 'NOT_AUCTIONED')
            )
        THEN
            PERFORM public.cp20_reauction_reject('invalid queue entry');
        END IF;

        RETURN NEW;
    END IF;

    IF ROW(
        NEW."id", NEW."auctionId", NEW."roundId",
        NEW."auctionPlayerId", NEW."queueOrder",
        NEW."basePrice", NEW."createdAt"
    ) IS DISTINCT FROM ROW(
        OLD."id", OLD."auctionId", OLD."roundId",
        OLD."auctionPlayerId", OLD."queueOrder",
        OLD."basePrice", OLD."createdAt"
    ) THEN
        PERFORM public.cp20_reauction_reject('queue identity is immutable');
    END IF;

    IF OLD."status" = 'LIVE' AND NEW."status" = 'LIVE' THEN

        IF round_row."status" <> 'ACTIVE'
            OR parent_row."status"::text NOT IN ('ACTIVE', 'PAUSED')
            OR NEW."biddingStartedAt" IS DISTINCT FROM OLD."biddingStartedAt"
            OR NEW."biddingEndsAt" < OLD."biddingEndsAt"
        THEN
            PERFORM public.cp20_reauction_reject('invalid live timer mutation');
        END IF;

        RETURN NEW;
    END IF;

    IF parent_row."status"::text <> 'ACTIVE'
        OR parent_row."emergencyPausedAt" IS NOT NULL
        OR round_row."status" NOT IN ('FINALIZED', 'ACTIVE')
    THEN
        PERFORM public.cp20_reauction_reject('attempt mutation unavailable');
    END IF;

    IF OLD."status" = 'QUEUED' AND NEW."status" = 'LIVE' THEN

        IF EXISTS (
            SELECT 1 FROM public."ReauctionAttempt"
            WHERE "roundId" = NEW."roundId"
              AND "queueOrder" < NEW."queueOrder"
              AND "status" NOT IN ('SOLD', 'UNSOLD')
        ) OR NOT EXISTS (
            SELECT 1 FROM public."AuctionTeam"
            WHERE "auctionId" = NEW."auctionId"
              AND "squadCompletedAt" IS NULL
              AND "ownerUserId" IS NOT NULL
        ) THEN
            PERFORM public.cp20_reauction_reject('invalid queue progression');
        END IF;

    ELSIF OLD."status" = 'QUEUED'
        AND NEW."status" = 'NOT_AUCTIONED'
    THEN

        IF EXISTS (
            SELECT 1 FROM public."AuctionTeam"
            WHERE "auctionId" = NEW."auctionId"
              AND "squadCompletedAt" IS NULL
        ) OR EXISTS (
            SELECT 1 FROM public."Bid"
            WHERE "reauctionAttemptId" = NEW."id"
        ) THEN
            PERFORM public.cp20_reauction_reject('unpresented attempt cannot terminate');
        END IF;

    ELSIF OLD."status" = 'LIVE'
        AND NEW."status" IN ('SOLD', 'UNSOLD')
    THEN

        IF NEW."biddingStartedAt" IS DISTINCT FROM OLD."biddingStartedAt"
            OR NEW."biddingEndsAt" IS DISTINCT FROM OLD."biddingEndsAt"
        THEN
            PERFORM public.cp20_reauction_reject('settlement changed timer history');
        END IF;

        IF NEW."status" = 'SOLD' THEN

            IF NOT EXISTS (
                SELECT 1 FROM public."Bid"
                WHERE "reauctionAttemptId" = NEW."id"
                  AND "teamId" = NEW."teamId"
                  AND "amount" = NEW."soldPrice"
                  AND "status"::text = 'VALID'
            ) OR EXISTS (
                SELECT 1 FROM public."Bid"
                WHERE "reauctionAttemptId" = NEW."id"
                  AND "status"::text = 'VALID'
                  AND "amount" > NEW."soldPrice"
            ) THEN
                PERFORM public.cp20_reauction_reject('sale does not match winning bid');
            END IF;

        ELSIF EXISTS (
            SELECT 1 FROM public."Bid"
            WHERE "reauctionAttemptId" = NEW."id"
              AND "status"::text = 'VALID'
        ) THEN
            PERFORM public.cp20_reauction_reject('accepted bid prevents unsold settlement');
        END IF;

    ELSE
        PERFORM public.cp20_reauction_reject('invalid attempt transition');
    END IF;

    RETURN NEW;
END;
$$;

CREATE FUNCTION public.cp20_guard_reauction_request()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
    parent_row public."Auction"%ROWTYPE;
BEGIN
    IF TG_OP = 'DELETE' THEN
        PERFORM public.cp20_reauction_reject('request history is permanent');
    END IF;

    parent_row := public.cp20_reauction_lock_parent(NEW."auctionId");

    IF parent_row."status"::text <> 'ACTIVE'
        OR parent_row."phase"::text <> 'BIDDING'
        OR parent_row."emergencyPausedAt" IS NOT NULL
        OR NOT EXISTS (
            SELECT 1 FROM public."ReauctionRound"
            WHERE "id" = NEW."roundId"
              AND "auctionId" = NEW."auctionId"
              AND "status" = 'DRAFT'
        )
        OR NOT EXISTS (
            SELECT 1 FROM public."AuctionPlayer"
            WHERE "id" = NEW."auctionPlayerId"
              AND "auctionId" = NEW."auctionId"
              AND "status"::text = 'UNSOLD'
        )
        OR NOT EXISTS (
            SELECT 1 FROM public."AuctionTeam"
            WHERE "id" = NEW."teamId"
              AND "auctionId" = NEW."auctionId"
              AND "ownerUserId" IS NOT NULL
        )
    THEN
        PERFORM public.cp20_reauction_reject('request unavailable');
    END IF;

    IF TG_OP = 'UPDATE' THEN

        IF ROW(
            NEW."id", NEW."auctionId", NEW."roundId",
            NEW."auctionPlayerId", NEW."teamId", NEW."createdAt"
        ) IS DISTINCT FROM ROW(
            OLD."id", OLD."auctionId", OLD."roundId",
            OLD."auctionPlayerId", OLD."teamId", OLD."createdAt"
        ) THEN
            PERFORM public.cp20_reauction_reject('request identity is immutable');
        END IF;

    ELSIF NEW."withdrawnAt" IS NOT NULL THEN
        PERFORM public.cp20_reauction_reject('new request is already withdrawn');
    END IF;

    IF NEW."withdrawnAt" IS NULL AND EXISTS (
        SELECT 1 FROM public."AuctionTeam"
        WHERE "id" = NEW."teamId"
          AND "auctionId" = NEW."auctionId"
          AND "squadCompletedAt" IS NOT NULL
    ) THEN
        PERFORM public.cp20_reauction_reject('completed team cannot request');
    END IF;

    RETURN NEW;
END;
$$;

CREATE FUNCTION public.cp20_guard_reauction_bid()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
    parent_row public."Auction"%ROWTYPE;
    attempt_row public."ReauctionAttempt"%ROWTYPE;
BEGIN
    IF TG_OP = 'DELETE' THEN

        IF OLD."reauctionAttemptId" IS NOT NULL THEN
            PERFORM public.cp20_reauction_reject('reauction bid is permanent');
        END IF;

        RETURN OLD;
    END IF;

    IF TG_OP = 'UPDATE' THEN

        IF OLD."reauctionAttemptId" IS NOT NULL
            OR NEW."reauctionAttemptId" IS NOT NULL
        THEN
            PERFORM public.cp20_reauction_reject('reauction bid is immutable');
        END IF;

        RETURN NEW;
    END IF;

    IF NEW."reauctionAttemptId" IS NULL THEN
        RETURN NEW;
    END IF;

    parent_row := public.cp20_reauction_lock_parent(NEW."auctionId");

    SELECT * INTO attempt_row
    FROM public."ReauctionAttempt"
    WHERE "id" = NEW."reauctionAttemptId"
      AND "auctionId" = NEW."auctionId"
      AND "auctionPlayerId" = NEW."auctionPlayerId";

    IF NOT FOUND
        OR parent_row."status"::text <> 'ACTIVE'
        OR parent_row."phase"::text <> 'BIDDING'
        OR parent_row."emergencyPausedAt" IS NOT NULL
        OR attempt_row."status" <> 'LIVE'
        OR NEW."status"::text <> 'VALID'
        OR NEW."amount" < attempt_row."basePrice"
        OR NEW."createdAt" < attempt_row."biddingStartedAt"
        OR NEW."createdAt" >= attempt_row."biddingEndsAt"
        OR NEW."createdAt" + INTERVAL '30 seconds'
            <> attempt_row."biddingEndsAt"
        OR NOT EXISTS (
            SELECT 1 FROM public."AuctionTeam"
            WHERE "auctionId" = NEW."auctionId"
              AND "id" = NEW."teamId"
              AND "ownerUserId" IS NOT NULL
              AND "squadCompletedAt" IS NULL
        )
        OR EXISTS (
            SELECT 1 FROM public."Bid"
            WHERE "reauctionAttemptId" = NEW."reauctionAttemptId"
              AND (
                  "amount" >= NEW."amount"
                  OR "createdAt" > NEW."createdAt"
              )
        )
    THEN
        PERFORM public.cp20_reauction_reject('invalid reauction bid');
    END IF;

    RETURN NEW;
END;
$$;

CREATE FUNCTION public.cp20_verify_reauction_round_shape()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
    rid uuid;
    r public."ReauctionRound"%ROWTYPE;
    n bigint;
    live_count bigint;
    queued_count bigint;
    omitted_count bigint;
    first_order integer;
    last_order integer;
    live_order integer;
BEGIN
    IF TG_TABLE_NAME = 'ReauctionRound' THEN
        rid := NEW."id";
    ELSE
        rid := NEW."roundId";
    END IF;

    SELECT * INTO r
    FROM public."ReauctionRound"
    WHERE "id" = rid;

    IF NOT FOUND THEN
        PERFORM public.cp20_reauction_reject('missing persisted round');
    END IF;

    SELECT
        COUNT(*),
        COUNT(*) FILTER (WHERE "status" = 'LIVE'),
        COUNT(*) FILTER (WHERE "status" = 'QUEUED'),
        COUNT(*) FILTER (WHERE "status" = 'NOT_AUCTIONED'),
        MIN("queueOrder"),
        MAX("queueOrder"),
        MIN("queueOrder") FILTER (WHERE "status" = 'LIVE')
    INTO n, live_count, queued_count, omitted_count,
         first_order, last_order, live_order
    FROM public."ReauctionAttempt"
    WHERE "roundId" = rid;

    IF r."status" IN ('DRAFT', 'CANCELLED') THEN

        IF n <> 0 THEN
            PERFORM public.cp20_reauction_reject('draft or cancelled round has attempts');
        END IF;

        RETURN NULL;
    END IF;

    IF n = 0 OR first_order <> 1 OR last_order <> n THEN
        PERFORM public.cp20_reauction_reject('queue positions are incomplete');
    END IF;

    IF r."status" = 'FINALIZED' AND queued_count <> n THEN
        PERFORM public.cp20_reauction_reject('finalized queue is not pristine');
    END IF;

    IF r."status" = 'ACTIVE' THEN

        IF live_count <> 1 OR omitted_count <> 0 OR EXISTS (
            SELECT 1 FROM public."ReauctionAttempt"
            WHERE "roundId" = rid
              AND (
                  ("queueOrder" < live_order AND "status" NOT IN ('SOLD', 'UNSOLD'))
                  OR
                  ("queueOrder" > live_order AND "status" <> 'QUEUED')
              )
        ) THEN
            PERFORM public.cp20_reauction_reject('active queue is inconsistent');
        END IF;

    END IF;

    IF r."status" = 'COMPLETED' THEN

        IF live_count <> 0 OR queued_count <> 0 THEN
            PERFORM public.cp20_reauction_reject('completed round has unresolved attempts');
        END IF;

        IF omitted_count > 0 AND (
            EXISTS (
                SELECT 1 FROM public."ReauctionAttempt" omitted
                JOIN public."ReauctionAttempt" later
                  ON later."roundId" = omitted."roundId"
                 AND later."queueOrder" > omitted."queueOrder"
                WHERE omitted."roundId" = rid
                  AND omitted."status" = 'NOT_AUCTIONED'
                  AND later."status" <> 'NOT_AUCTIONED'
            )
            OR EXISTS (
                SELECT 1 FROM public."AuctionTeam"
                WHERE "auctionId" = r."auctionId"
                  AND (
                      "squadCompletedAt" IS NULL
                      OR "squadCompletedAt" > r."completedAt"
                  )
            )
            OR NOT EXISTS (
                SELECT 1 FROM public."Auction"
                WHERE "id" = r."auctionId"
                  AND (
                      ("status"::text = 'ACTIVE' AND "phase"::text = 'FINAL_REVIEW')
                      OR "status"::text = 'COMPLETED'
                  )
            )
        ) THEN
            PERFORM public.cp20_reauction_reject('invalid terminal omissions');
        END IF;

    END IF;

    RETURN NULL;
END;
$$;

CREATE FUNCTION public.cp20_guard_reauction_parent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM public."ReauctionRound"
        WHERE "auctionId" = OLD."id"
          AND "status" IN ('DRAFT', 'FINALIZED', 'ACTIVE')
    ) AND (
        NEW."status"::text NOT IN ('ACTIVE', 'PAUSED')
        OR NEW."phase"::text <> 'BIDDING'
        OR NEW."format" IS DISTINCT FROM OLD."format"
        OR NEW."mode" IS DISTINCT FROM OLD."mode"
    ) THEN
        PERFORM public.cp20_reauction_reject('parent has an unfinished round');
    END IF;

    RETURN NEW;
END;
$$;

CREATE FUNCTION public.cp20_guard_reauction_truncate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
    IF TG_TABLE_NAME <> 'Bid' THEN
        PERFORM public.cp20_reauction_reject('history truncation forbidden');
    END IF;

    IF EXISTS (
        SELECT 1 FROM public."Bid"
        WHERE "reauctionAttemptId" IS NOT NULL
    ) THEN
        PERFORM public.cp20_reauction_reject('reauction bid truncation forbidden');
    END IF;

    RETURN NULL;
END;
$$;

CREATE TRIGGER "ReauctionRound_lifecycle_guard"
BEFORE INSERT OR UPDATE OR DELETE ON public."ReauctionRound"
FOR EACH ROW EXECUTE FUNCTION public.cp20_guard_reauction_round();

CREATE TRIGGER "ReauctionAttempt_lifecycle_guard"
BEFORE INSERT OR UPDATE OR DELETE ON public."ReauctionAttempt"
FOR EACH ROW EXECUTE FUNCTION public.cp20_guard_reauction_attempt();

CREATE TRIGGER "ReauctionRequest_lifecycle_guard"
BEFORE INSERT OR UPDATE OR DELETE ON public."ReauctionRequest"
FOR EACH ROW EXECUTE FUNCTION public.cp20_guard_reauction_request();

CREATE TRIGGER "Bid_01_reauction_lifecycle_guard"
BEFORE INSERT OR UPDATE OR DELETE ON public."Bid"
FOR EACH ROW EXECUTE FUNCTION public.cp20_guard_reauction_bid();

CREATE TRIGGER "Auction_reauction_lifecycle_guard"
BEFORE UPDATE ON public."Auction"
FOR EACH ROW EXECUTE FUNCTION public.cp20_guard_reauction_parent();

CREATE CONSTRAINT TRIGGER "ReauctionRound_verify_lifecycle"
AFTER INSERT OR UPDATE ON public."ReauctionRound"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.cp20_verify_reauction_round_shape();

CREATE CONSTRAINT TRIGGER "ReauctionAttempt_verify_lifecycle"
AFTER INSERT OR UPDATE ON public."ReauctionAttempt"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.cp20_verify_reauction_round_shape();

CREATE TRIGGER "ReauctionRound_protect_truncation"
BEFORE TRUNCATE ON public."ReauctionRound"
FOR EACH STATEMENT EXECUTE FUNCTION public.cp20_guard_reauction_truncate();

CREATE TRIGGER "ReauctionAttempt_protect_truncation"
BEFORE TRUNCATE ON public."ReauctionAttempt"
FOR EACH STATEMENT EXECUTE FUNCTION public.cp20_guard_reauction_truncate();

CREATE TRIGGER "ReauctionRequest_protect_truncation"
BEFORE TRUNCATE ON public."ReauctionRequest"
FOR EACH STATEMENT EXECUTE FUNCTION public.cp20_guard_reauction_truncate();

CREATE TRIGGER "Bid_reauction_protect_truncation"
BEFORE TRUNCATE ON public."Bid"
FOR EACH STATEMENT EXECUTE FUNCTION public.cp20_guard_reauction_truncate();

COMMIT;
