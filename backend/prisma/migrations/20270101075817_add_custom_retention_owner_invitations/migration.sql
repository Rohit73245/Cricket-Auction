
BEGIN;

CREATE TABLE "AuctionCustomRetentionOwnerInvitation" (
    "id" UUID NOT NULL PRIMARY KEY,
    "auctionId" UUID NOT NULL,
    "teamCode" TEXT NOT NULL,
    "recipientId" UUID NOT NULL,
    "createdById" UUID NOT NULL,
    "draftRevision" INTEGER NOT NULL,
    "draftDigest" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),

    CONSTRAINT "custom_owner_invite_revision_check"
        CHECK ("draftRevision" > 0),

    CONSTRAINT "custom_owner_invite_digest_check"
        CHECK ("draftDigest" ~ '^[0-9a-f]{64}$'),

    CONSTRAINT "custom_owner_invite_expiry_check"
        CHECK ("expiresAt" > "createdAt"),

    CONSTRAINT "custom_owner_invite_state_check"
        CHECK ("revokedAt" IS NULL OR "consumedAt" IS NULL),

    FOREIGN KEY ("auctionId")
        REFERENCES "AuctionCustomRetentionDraft"("auctionId")
        ON DELETE RESTRICT ON UPDATE RESTRICT,

    FOREIGN KEY ("recipientId")
        REFERENCES "User"("id")
        ON DELETE RESTRICT ON UPDATE RESTRICT,

    FOREIGN KEY ("createdById")
        REFERENCES "User"("id")
        ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX "AuctionCustomRetentionOwnerInvitation_auctionId_teamCode_idx"
ON "AuctionCustomRetentionOwnerInvitation"("auctionId", "teamCode");

CREATE INDEX "AuctionCustomRetentionOwnerInvitation_recipientId_idx"
ON "AuctionCustomRetentionOwnerInvitation"("recipientId");

CREATE INDEX "AuctionCustomRetentionOwnerInvitation_createdById_idx"
ON "AuctionCustomRetentionOwnerInvitation"("createdById");

CREATE UNIQUE INDEX "custom_owner_invite_pending_team_unique"
ON "AuctionCustomRetentionOwnerInvitation"("auctionId", "teamCode")
WHERE "revokedAt" IS NULL AND "consumedAt" IS NULL;

CREATE FUNCTION auction_guard_custom_owner_invitation()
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
          AND "emailVerifiedAt" <= CURRENT_TIMESTAMP
    ) THEN
        RAISE EXCEPTION 'Invitation recipient is not verified';
    END IF;

    IF NEW."revokedAt" IS NOT NULL
       OR NEW."consumedAt" IS NOT NULL
       OR NEW."expiresAt" <= CURRENT_TIMESTAMP
    THEN
        RAISE EXCEPTION 'Invalid initial invitation state';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER auction_guard_custom_owner_invitation
BEFORE INSERT OR UPDATE OR DELETE
ON "AuctionCustomRetentionOwnerInvitation"
FOR EACH ROW
EXECUTE FUNCTION auction_guard_custom_owner_invitation();

COMMIT;
