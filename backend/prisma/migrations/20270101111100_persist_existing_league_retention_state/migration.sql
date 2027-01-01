
CREATE TABLE public."AuctionExistingLeagueRetentionState" (
    "auctionId" UUID PRIMARY KEY
      REFERENCES public."Auction"(id)
      ON DELETE RESTRICT ON UPDATE RESTRICT,
    revision INTEGER NOT NULL CHECK (revision > 0),
    payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
    "contentDigest" TEXT NOT NULL
      CHECK ("contentDigest" ~ '^[0-9a-f]{64}$')
);

CREATE TABLE public."AuctionExistingLeagueRetentionInvite" (
    id UUID PRIMARY KEY,
    "auctionId" UUID NOT NULL
      REFERENCES public."AuctionExistingLeagueRetentionState"("auctionId")
      ON DELETE RESTRICT ON UPDATE RESTRICT,
    "teamCode" TEXT NOT NULL CHECK (length("teamCode") > 0),
    "recipientId" UUID NOT NULL
      REFERENCES public."User"(id)
      ON DELETE RESTRICT ON UPDATE RESTRICT,
    "createdById" UUID NOT NULL
      REFERENCES public."User"(id)
      ON DELETE RESTRICT ON UPDATE RESTRICT,
    "draftRevision" INTEGER NOT NULL CHECK ("draftRevision" > 0),
    "draftDigest" TEXT NOT NULL
      CHECK ("draftDigest" ~ '^[0-9a-f]{64}$'),
    "createdAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    CHECK ("expiresAt" > "createdAt"),
    CHECK ("consumedAt" IS NULL OR "revokedAt" IS NULL)
);

CREATE INDEX existing_retention_invite_team_idx
ON public."AuctionExistingLeagueRetentionInvite"
("auctionId", "teamCode");

CREATE UNIQUE INDEX existing_retention_active_invite_unique
ON public."AuctionExistingLeagueRetentionInvite"
("auctionId", "teamCode")
WHERE "revokedAt" IS NULL;

CREATE TABLE public."AuctionExistingLeagueRetentionDecision" (
    "auctionId" UUID NOT NULL
      REFERENCES public."AuctionExistingLeagueRetentionState"("auctionId")
      ON DELETE RESTRICT ON UPDATE RESTRICT,
    "draftRevision" INTEGER NOT NULL CHECK ("draftRevision" > 0),
    "draftDigest" TEXT NOT NULL
      CHECK ("draftDigest" ~ '^[0-9a-f]{64}$'),
    "teamCode" TEXT NOT NULL,
    "invitationId" UUID NOT NULL
      REFERENCES public."AuctionExistingLeagueRetentionInvite"(id)
      ON DELETE RESTRICT ON UPDATE RESTRICT,
    selections JSONB NOT NULL CHECK (jsonb_typeof(selections) = 'array'),
    "contentDigest" TEXT NOT NULL
      CHECK ("contentDigest" ~ '^[0-9a-f]{64}$'),
    "createdAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT existing_retention_decision_pk
      PRIMARY KEY ("auctionId", "draftRevision", "teamCode")
);

CREATE FUNCTION public.auction_guard_existing_retention_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO pg_catalog, public
AS $function$
DECLARE
    a public."Auction"%ROWTYPE;
    r public."AuctionRulebook"%ROWTYPE;
    d public."AuctionDataset"%ROWTYPE;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Existing retention state cannot be deleted';
    END IF;

    IF TG_OP = 'INSERT' AND NEW.revision <> 1 THEN
        RAISE EXCEPTION 'Initial retention revision must be one';
    END IF;

    IF TG_OP = 'UPDATE' AND (
        NEW."auctionId" <> OLD."auctionId"
        OR NEW.revision <> OLD.revision + 1
    ) THEN
        RAISE EXCEPTION 'Invalid retention revision transition';
    END IF;

    SELECT * INTO a
    FROM public."Auction"
    WHERE id = NEW."auctionId"
    FOR UPDATE;

    IF NOT FOUND OR
       a.mode::text <> 'EXISTING_LEAGUE' OR
       a.format::text IS DISTINCT FROM 'CUSTOM_RETENTION' OR
       a.status::text <> 'DRAFT' OR
       a.phase::text <> 'IDLE' OR
       a."configurationLockedAt" IS NOT NULL OR
       a."queueFinalizedAt" IS NOT NULL
    THEN
        RAISE EXCEPTION 'Invalid Existing League Retention draft';
    END IF;

    SELECT * INTO r
    FROM public."AuctionRulebook"
    WHERE id = a."rulebookId";

    SELECT * INTO d
    FROM public."AuctionDataset"
    WHERE id = a."datasetId";

    IF NEW.payload ->> 'rulebookId'
           IS DISTINCT FROM a."rulebookId"::text
       OR NEW.payload ->> 'datasetId'
           IS DISTINCT FROM a."datasetId"::text
       OR NEW.payload ->> 'rulebookDigest'
           IS DISTINCT FROM r."contentDigest"
       OR NEW.payload ->> 'datasetDigest'
           IS DISTINCT FROM d."contentDigest"
       OR NEW.payload -> 'selectedTeamCodes'
           IS DISTINCT FROM a."selectedTeams"
       OR NEW.payload -> 'excludedPlayerIds'
           IS DISTINCT FROM a."excludedPlayerIds"
       OR NEW.payload ->> 'queueMode'
           IS DISTINCT FROM a."queueMode"::text
       OR r."verifiedAt" IS NULL
       OR d."verifiedAt" IS NULL
       OR d."customRetentionReady" IS DISTINCT FROM TRUE
    THEN
        RAISE EXCEPTION 'Invalid retention snapshot or configuration binding';
    END IF;

    RETURN NEW;
END;
$function$;

CREATE TRIGGER existing_retention_state_guard
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionExistingLeagueRetentionState"
FOR EACH ROW
EXECUTE FUNCTION public.auction_guard_existing_retention_state();

CREATE FUNCTION public.auction_guard_existing_retention_invite()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO pg_catalog, public
AS $function$
DECLARE
    a public."Auction"%ROWTYPE;
    s public."AuctionExistingLeagueRetentionState"%ROWTYPE;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Retention invitation history is immutable';
    END IF;

    SELECT * INTO a
    FROM public."Auction"
    WHERE id = NEW."auctionId"
    FOR UPDATE;

    IF NOT FOUND OR
       a.mode::text <> 'EXISTING_LEAGUE' OR
       a.format::text IS DISTINCT FROM 'CUSTOM_RETENTION' OR
       a.status::text <> 'DRAFT' OR
       a.phase::text <> 'IDLE' OR
       a."configurationLockedAt" IS NOT NULL OR
       a."queueFinalizedAt" IS NOT NULL OR
       a."hostUserId" IS DISTINCT FROM NEW."createdById"
    THEN
        RAISE EXCEPTION 'Invalid invitation auction';
    END IF;

    SELECT * INTO s
    FROM public."AuctionExistingLeagueRetentionState"
    WHERE "auctionId" = NEW."auctionId"
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Missing retention state';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NEW."consumedAt" IS NOT NULL OR NEW."revokedAt" IS NOT NULL
           OR NEW."draftRevision" <> s.revision
           OR NEW."draftDigest" <> s."contentDigest"
           OR NOT COALESCE(a."selectedTeams" ? NEW."teamCode", false)
           OR NEW."expiresAt" <= clock_timestamp() AT TIME ZONE 'UTC'
        THEN
            RAISE EXCEPTION 'Invalid pending retention invitation';
        END IF;

    ELSE
        IF OLD."consumedAt" IS NOT NULL
           OR OLD."revokedAt" IS NOT NULL
           OR (to_jsonb(NEW) - ARRAY['consumedAt','revokedAt'])
              IS DISTINCT FROM
              (to_jsonb(OLD) - ARRAY['consumedAt','revokedAt'])
        THEN
            RAISE EXCEPTION 'Invitation ownership and identity are immutable';
        END IF;

        IF NEW."consumedAt" IS NOT NULL THEN
            IF NEW."revokedAt" IS NOT NULL
               OR NEW."draftRevision" <> s.revision
               OR NEW."draftDigest" <> s."contentDigest"
               OR NEW."expiresAt" <= clock_timestamp() AT TIME ZONE 'UTC'
               OR NOT COALESCE(a."selectedTeams" ? NEW."teamCode", false)
            THEN
                RAISE EXCEPTION 'Invalid invitation acceptance';
            END IF;

        ELSIF NEW."revokedAt" IS NULL THEN
            RAISE EXCEPTION 'Invalid invitation transition';
        END IF;
    END IF;

    IF NEW."revokedAt" IS NULL AND NOT EXISTS (
        SELECT 1
        FROM public."User" u
        WHERE u.id = NEW."recipientId"
          AND u."emailVerifiedAt" IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'Verified recipient required';
    END IF;

    RETURN NEW;
END;
$function$;

CREATE TRIGGER existing_retention_invite_guard
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionExistingLeagueRetentionInvite"
FOR EACH ROW
EXECUTE FUNCTION public.auction_guard_existing_retention_invite();

CREATE FUNCTION public.auction_guard_existing_retention_decision()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO pg_catalog, public
AS $function$
DECLARE
    a public."Auction"%ROWTYPE;
    s public."AuctionExistingLeagueRetentionState"%ROWTYPE;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'Finalized retention decisions are immutable';
    END IF;

    SELECT * INTO a
    FROM public."Auction"
    WHERE id = NEW."auctionId"
    FOR UPDATE;

    IF NOT FOUND OR
       a.mode::text <> 'EXISTING_LEAGUE' OR
       a.format::text IS DISTINCT FROM 'CUSTOM_RETENTION' OR
       a.status::text <> 'DRAFT' OR
       a.phase::text <> 'IDLE' OR
       a."configurationLockedAt" IS NOT NULL OR
       a."queueFinalizedAt" IS NOT NULL
    THEN
        RAISE EXCEPTION 'Invalid decision auction';
    END IF;

    SELECT * INTO s
    FROM public."AuctionExistingLeagueRetentionState"
    WHERE "auctionId" = NEW."auctionId"
    FOR UPDATE;

    IF NOT FOUND
       OR NEW."draftRevision" <> s.revision
       OR NEW."draftDigest" <> s."contentDigest"
       OR NOT COALESCE(a."selectedTeams" ? NEW."teamCode", false)
    THEN
        RAISE EXCEPTION 'Invalid decision binding';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public."AuctionExistingLeagueRetentionInvite" i
        WHERE i.id = NEW."invitationId"
          AND i."auctionId" = NEW."auctionId"
          AND i."teamCode" = NEW."teamCode"
          AND i."consumedAt" IS NOT NULL
          AND i."revokedAt" IS NULL
    ) THEN
        RAISE EXCEPTION 'Accepted authoritative ownership required';
    END IF;

    RETURN NEW;
END;
$function$;

CREATE TRIGGER existing_retention_decision_guard
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionExistingLeagueRetentionDecision"
FOR EACH ROW
EXECUTE FUNCTION public.auction_guard_existing_retention_decision();

CREATE FUNCTION public.auction_protect_existing_retention_owned_teams()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO pg_catalog, public
AS $function$
BEGIN
    IF NEW.mode::text = 'EXISTING_LEAGUE'
       AND NEW.format::text = 'CUSTOM_RETENTION'
       AND NEW."selectedTeams" IS DISTINCT FROM OLD."selectedTeams"
       AND EXISTS (
           SELECT 1
           FROM public."AuctionExistingLeagueRetentionInvite" i
           WHERE i."auctionId" = NEW.id
             AND i."consumedAt" IS NOT NULL
             AND i."revokedAt" IS NULL
             AND NOT COALESCE(NEW."selectedTeams" ? i."teamCode", false)
       )
    THEN
        RAISE EXCEPTION 'An accepted owned team cannot be removed';
    END IF;

    RETURN NEW;
END;
$function$;

CREATE TRIGGER existing_retention_owned_team_guard
BEFORE UPDATE ON public."Auction"
FOR EACH ROW
EXECUTE FUNCTION public.auction_protect_existing_retention_owned_teams();
