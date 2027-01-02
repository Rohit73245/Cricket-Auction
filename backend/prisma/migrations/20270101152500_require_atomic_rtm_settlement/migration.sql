CREATE FUNCTION public.auction_require_atomic_rtm_settlement()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  d public."AuctionCustomRetentionRtmDecision"%ROWTYPE;
  p public."AuctionPlayer"%ROWTYPE;
  t public."AuctionTeam"%ROWTYPE;
  purchased_spend numeric;
BEGIN
  SELECT * INTO d
  FROM public."AuctionCustomRetentionRtmDecision"
  WHERE "auctionId" = NEW."auctionId"
    AND "auctionPlayerId" = NEW."auctionPlayerId";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RTM decision disappeared before commit'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO p
  FROM public."AuctionPlayer"
  WHERE "auctionId" = d."auctionId"
    AND id = d."auctionPlayerId";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RTM player disappeared before commit'
      USING ERRCODE = '23514';
  END IF;

  IF d.phase <> 'RESOLVED' THEN
    IF d."settledAt" IS NOT NULL
       OR p.status IS DISTINCT FROM 'LIVE'
       OR p."teamId" IS NOT NULL
       OR p."soldPrice" IS NOT NULL
    THEN
      RAISE EXCEPTION 'Pending RTM player cannot be settled'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF d."settledAt" IS NULL
     OR d."winningTeamId" IS NULL
     OR p.status IS DISTINCT FROM 'SOLD'
     OR p."teamId" IS DISTINCT FROM d."winningTeamId"
     OR p."soldPrice" IS DISTINCT FROM d."currentPrice"
     OR p."completedAt" IS DISTINCT FROM d."settledAt"
  THEN
    RAISE EXCEPTION 'Resolved RTM requires atomic financial settlement'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO t
  FROM public."AuctionTeam"
  WHERE "auctionId" = d."auctionId"
    AND id = d."winningTeamId";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RTM winning team unavailable'
      USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(sum("soldPrice"), 0)
    INTO purchased_spend
  FROM public."AuctionPlayer"
  WHERE "auctionId" = d."auctionId"
    AND "teamId" = d."winningTeamId"
    AND status = 'SOLD';

  IF t."remainingPurse" < 0
     OR t."totalPurse" IS DISTINCT FROM (
       t."retentionDeduction" +
       purchased_spend +
       t."remainingPurse"
     )
  THEN
    RAISE EXCEPTION 'RTM final purse reconciliation failed'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE CONSTRAINT TRIGGER rtm_require_atomic_settlement
AFTER INSERT OR UPDATE
ON public."AuctionCustomRetentionRtmDecision"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION public.auction_require_atomic_rtm_settlement();
