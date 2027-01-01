
BEGIN;

ALTER TABLE "AuctionCustomRetentionOwnerInvitation"
ALTER COLUMN "createdAt"
SET DEFAULT (clock_timestamp() AT TIME ZONE 'UTC');

ALTER TABLE "AuctionCustomRetentionOwnership"
ALTER COLUMN "acceptedAt"
SET DEFAULT (clock_timestamp() AT TIME ZONE 'UTC');

CREATE OR REPLACE FUNCTION auction_guard_custom_owner_invitation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    parent_row "Auction"%ROWTYPE;
    draft_row "AuctionCustomRetentionDraft"%ROWTYPE;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Invitation deletion is prohibited';
    END IF;

    SELECT * INTO STRICT parent_row
    FROM "Auction"
    WHERE "id" = NEW."auctionId"
    FOR UPDATE;

    IF parent_row."mode"::text <> 'CUSTOM'
       OR parent_row."format"::text <> 'CUSTOM_RETENTION'
       OR parent_row."status"::text <> 'DRAFT'
       OR parent_row."phase"::text <> 'IDLE'
       OR parent_row."configurationLockedAt" IS NOT NULL
       OR parent_row."queueFinalizedAt" IS NOT NULL
       OR parent_row."hostUserId" IS DISTINCT FROM NEW."createdById"
    THEN
        RAISE EXCEPTION 'Invalid invitation auction authority';
    END IF;

    IF TG_OP = 'UPDATE' THEN

        IF OLD."revokedAt" IS NULL
           AND OLD."consumedAt" IS NULL
           AND NEW."revokedAt" IS NULL
           AND NEW."consumedAt" IS NOT NULL
           AND OLD."expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
           AND (to_jsonb(NEW) - 'consumedAt')
               = (to_jsonb(OLD) - 'consumedAt')
           AND EXISTS (
               SELECT 1
               FROM "AuctionCustomRetentionOwnership" o
               WHERE o."invitationId" = OLD."id"
                 AND o."auctionId" = OLD."auctionId"
                 AND o."teamCode" = OLD."teamCode"
                 AND o."ownerUserId" = OLD."recipientId"
           )
        THEN
            RETURN NEW;
        END IF;
        IF OLD."revokedAt" IS NOT NULL
           OR OLD."consumedAt" IS NOT NULL
           OR NEW."consumedAt" IS NOT NULL
           OR NEW."revokedAt" IS NULL
           OR (
                to_jsonb(NEW) - 'revokedAt'
              ) IS DISTINCT FROM (
                to_jsonb(OLD) - 'revokedAt'
              )
        THEN
            RAISE EXCEPTION 'Invalid invitation mutation';
        END IF;

        RETURN NEW;
    END IF;


    IF EXISTS (
        SELECT 1 FROM "AuctionCustomRetentionOwnership" o
        WHERE o."auctionId" = NEW."auctionId"
          AND o."teamCode" = NEW."teamCode"
    ) THEN
        RAISE EXCEPTION 'Team already has an accepted owner';
    END IF;

    SELECT * INTO STRICT draft_row
    FROM "AuctionCustomRetentionDraft"
    WHERE "auctionId" = NEW."auctionId"
    FOR UPDATE;

    IF draft_row."revision" <> NEW."draftRevision"
       OR draft_row."contentDigest" <> NEW."draftDigest"
    THEN
        RAISE EXCEPTION 'Invitation draft binding mismatch';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(draft_row."payload"->'teams') AS t
        WHERE t->>'teamCode' = NEW."teamCode"
    ) THEN
        RAISE EXCEPTION 'Invitation team is not configured';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM "User"
        WHERE "id" = NEW."recipientId"
          AND "emailVerifiedAt" IS NOT NULL
          AND "emailVerifiedAt" <= (clock_timestamp() AT TIME ZONE 'UTC')
    ) THEN
        RAISE EXCEPTION 'Invitation recipient is not verified';
    END IF;

    IF NEW."revokedAt" IS NOT NULL
       OR NEW."consumedAt" IS NOT NULL
       OR NEW."expiresAt" <= (clock_timestamp() AT TIME ZONE 'UTC')
    THEN
        RAISE EXCEPTION 'Invalid initial invitation state';
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION auction_guard_accepted_custom_ownership()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    a "Auction"%ROWTYPE;
    d "AuctionCustomRetentionDraft"%ROWTYPE;
    i "AuctionCustomRetentionOwnerInvitation"%ROWTYPE;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'Accepted ownership is immutable';
    END IF;

    SELECT * INTO STRICT a FROM "Auction"
    WHERE "id" = NEW."auctionId" FOR UPDATE;

    IF a."mode"::text <> 'CUSTOM'
       OR a."format"::text <> 'CUSTOM_RETENTION'
       OR a."status"::text <> 'DRAFT'
       OR a."phase"::text <> 'IDLE'
       OR a."configurationLockedAt" IS NOT NULL
       OR a."queueFinalizedAt" IS NOT NULL
    THEN
        RAISE EXCEPTION 'Ownership auction is not writable';
    END IF;

    SELECT * INTO STRICT d
    FROM "AuctionCustomRetentionDraft"
    WHERE "auctionId" = NEW."auctionId" FOR UPDATE;

    SELECT * INTO STRICT i
    FROM "AuctionCustomRetentionOwnerInvitation"
    WHERE "id" = NEW."invitationId" FOR UPDATE;

    IF i."auctionId" <> NEW."auctionId"
       OR i."teamCode" <> NEW."teamCode"
       OR i."recipientId" <> NEW."ownerUserId"
       OR i."draftRevision" <> NEW."draftRevision"
       OR i."draftDigest" <> NEW."draftDigest"
       OR i."revokedAt" IS NOT NULL
       OR i."consumedAt" IS NOT NULL
       OR i."expiresAt" <= (clock_timestamp() AT TIME ZONE 'UTC')
       OR d."revision" <> NEW."draftRevision"
       OR d."contentDigest" <> NEW."draftDigest"
    THEN
        RAISE EXCEPTION 'Invalid ownership invitation binding';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(d."payload"->'teams') t
        WHERE t->>'teamCode' = NEW."teamCode"
    ) THEN
        RAISE EXCEPTION 'Ownership team is not configured';
    END IF;


    IF i."createdById" IS DISTINCT FROM a."hostUserId"
       OR NOT EXISTS (
           SELECT 1 FROM "User"
           WHERE "id" = NEW."ownerUserId"
             AND "emailVerifiedAt" IS NOT NULL
             AND "emailVerifiedAt" <=
                 (clock_timestamp() AT TIME ZONE 'UTC')
       )
    THEN
        RAISE EXCEPTION 'Invalid accepted ownership authority';
    END IF;

    RETURN NEW;
END;
$$;

CREATE FUNCTION auction_assert_consumed_custom_ownership()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM "AuctionCustomRetentionOwnerInvitation" i
        WHERE i."id" = NEW."invitationId"
          AND i."auctionId" = NEW."auctionId"
          AND i."teamCode" = NEW."teamCode"
          AND i."recipientId" = NEW."ownerUserId"
          AND i."draftRevision" = NEW."draftRevision"
          AND i."draftDigest" = NEW."draftDigest"
          AND i."revokedAt" IS NULL
          AND i."consumedAt" IS NOT NULL
    ) THEN
        RAISE EXCEPTION
            'Accepted ownership requires consumed invitation';
    END IF;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER
    auction_assert_consumed_custom_ownership
AFTER INSERT ON "AuctionCustomRetentionOwnership"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION auction_assert_consumed_custom_ownership();

COMMIT;
