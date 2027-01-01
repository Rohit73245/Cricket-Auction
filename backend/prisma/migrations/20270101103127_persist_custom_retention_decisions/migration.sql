
CREATE TABLE public."AuctionCustomRetentionDecisionConfig" (
    "auctionId" UUID NOT NULL,
    "draftRevision" INTEGER NOT NULL CHECK ("draftRevision" > 0),
    "draftDigest" TEXT NOT NULL CHECK ("draftDigest" ~ '^[0-9a-f]{64}$'),
    "settings" JSONB NOT NULL CHECK (jsonb_typeof("settings") = 'object'),
    "contentDigest" TEXT NOT NULL CHECK ("contentDigest" ~ '^[0-9a-f]{64}$'),
    "createdAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT custom_retention_config_pk
      PRIMARY KEY ("auctionId", "draftRevision"),

    CONSTRAINT custom_retention_config_draft_fk
      FOREIGN KEY ("auctionId")
      REFERENCES public."AuctionCustomRetentionDraft" ("auctionId")
      ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE public."AuctionCustomRetentionTeamDecision" (
    "auctionId" UUID NOT NULL,
    "draftRevision" INTEGER NOT NULL CHECK ("draftRevision" > 0),
    "draftDigest" TEXT NOT NULL CHECK ("draftDigest" ~ '^[0-9a-f]{64}$'),
    "teamCode" TEXT NOT NULL CHECK (length("teamCode") > 0),
    "invitationId" UUID NOT NULL,
    "selections" JSONB NOT NULL CHECK (jsonb_typeof("selections") = 'array'),
    "contentDigest" TEXT NOT NULL CHECK ("contentDigest" ~ '^[0-9a-f]{64}$'),
    "createdAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT custom_retention_decision_pk
      PRIMARY KEY ("auctionId", "draftRevision", "teamCode"),

    CONSTRAINT custom_retention_decision_config_fk
      FOREIGN KEY ("auctionId", "draftRevision")
      REFERENCES public."AuctionCustomRetentionDecisionConfig"
        ("auctionId", "draftRevision")
      ON DELETE RESTRICT ON UPDATE RESTRICT,

    CONSTRAINT custom_retention_decision_owner_fk
      FOREIGN KEY ("invitationId")
      REFERENCES public."AuctionCustomRetentionOwnership" ("invitationId")
      ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE FUNCTION public.auction_guard_custom_retention_decision_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO pg_catalog, public
AS $function$
DECLARE
    parent_row public."Auction"%ROWTYPE;
    draft_row public."AuctionCustomRetentionDraft"%ROWTYPE;
    config_row public."AuctionCustomRetentionDecisionConfig"%ROWTYPE;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'Finalized retention decisions are immutable';
    END IF;

    SELECT *
      INTO parent_row
      FROM public."Auction"
      WHERE id = NEW."auctionId"
      FOR UPDATE;

    IF NOT FOUND OR
       parent_row.mode::text <> 'CUSTOM' OR
       parent_row.format::text IS DISTINCT FROM 'CUSTOM_RETENTION' OR
       parent_row.status::text <> 'DRAFT' OR
       parent_row.phase::text <> 'IDLE' OR
       parent_row."hostUserId" IS NULL OR
       parent_row."configurationLockedAt" IS NOT NULL OR
       parent_row."queueFinalizedAt" IS NOT NULL
    THEN
        RAISE EXCEPTION 'Retention decision auction unavailable';
    END IF;

    SELECT *
      INTO draft_row
      FROM public."AuctionCustomRetentionDraft"
      WHERE "auctionId" = NEW."auctionId"
      FOR UPDATE;

    IF NOT FOUND OR
       draft_row.revision <> NEW."draftRevision" OR
       draft_row."contentDigest" <> NEW."draftDigest"
    THEN
        RAISE EXCEPTION 'Retention decision draft mismatch';
    END IF;

    IF TG_TABLE_NAME = 'AuctionCustomRetentionDecisionConfig' THEN
        IF jsonb_typeof(NEW.settings -> 'removedTeamCodes')
             IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'Missing removed-team inventory';
        END IF;

        IF EXISTS (
            SELECT 1
            FROM public."AuctionCustomRetentionOwnership" o
            WHERE o."auctionId" = NEW."auctionId"
              AND (NEW.settings -> 'removedTeamCodes') ? o."teamCode"
        ) THEN
            RAISE EXCEPTION 'An owned team cannot be removed';
        END IF;

    ELSIF TG_TABLE_NAME = 'AuctionCustomRetentionTeamDecision' THEN

        SELECT *
          INTO config_row
          FROM public."AuctionCustomRetentionDecisionConfig"
          WHERE "auctionId" = NEW."auctionId"
            AND "draftRevision" = NEW."draftRevision";

        IF NOT FOUND OR
           config_row."draftDigest" <> NEW."draftDigest" OR
           (config_row.settings -> 'removedTeamCodes') ? NEW."teamCode"
        THEN
            RAISE EXCEPTION 'Retention decision configuration mismatch';
        END IF;

        IF NOT EXISTS (
            SELECT 1
            FROM public."AuctionCustomRetentionOwnership" o
            JOIN public."AuctionCustomRetentionOwnerInvitation" i
              ON i.id = o."invitationId"
            WHERE o."invitationId" = NEW."invitationId"
              AND o."auctionId" = NEW."auctionId"
              AND o."teamCode" = NEW."teamCode"
              AND i."consumedAt" IS NOT NULL
              AND i."revokedAt" IS NULL
        ) THEN
            RAISE EXCEPTION 'Authoritative accepted ownership required';
        END IF;

        IF NOT EXISTS (
            SELECT 1
            FROM jsonb_array_elements(draft_row.payload -> 'teams') t
            WHERE t ->> 'teamCode' = NEW."teamCode"
        ) THEN
            RAISE EXCEPTION 'Unknown draft team';
        END IF;

    ELSE
        RAISE EXCEPTION 'Unexpected decision source';
    END IF;

    RETURN NEW;
END;
$function$;

CREATE TRIGGER custom_retention_config_immutable
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionCustomRetentionDecisionConfig"
FOR EACH ROW
EXECUTE FUNCTION public.auction_guard_custom_retention_decision_write();

CREATE TRIGGER custom_retention_team_decision_immutable
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionCustomRetentionTeamDecision"
FOR EACH ROW
EXECUTE FUNCTION public.auction_guard_custom_retention_decision_write();
