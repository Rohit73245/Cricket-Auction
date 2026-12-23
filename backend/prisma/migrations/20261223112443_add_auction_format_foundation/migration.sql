-- CreateEnum
CREATE TYPE "AuctionFormat" AS ENUM ('FRESH_SQUAD', 'OFFICIAL_RETENTION', 'CUSTOM_RETENTION');

-- CreateEnum
CREATE TYPE "AuctionPlayerAllocationType" AS ENUM ('AUCTION_POOL', 'RETAINED');

-- AlterTable
ALTER TABLE "Auction" ADD COLUMN     "datasetId" UUID,
ADD COLUMN     "format" "AuctionFormat",
ADD COLUMN     "rulebookId" UUID;

-- AlterTable
ALTER TABLE "AuctionTeam" ADD COLUMN     "retentionDeduction" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "retentionInitializedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "AuctionRulebook" (
    "id" UUID NOT NULL,
    "leagueId" TEXT NOT NULL,
    "season" TEXT NOT NULL,
    "format" "AuctionFormat" NOT NULL,
    "version" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "teamPurse" DECIMAL(12,2) NOT NULL,
    "minimumSquadSize" INTEGER NOT NULL,
    "maximumSquadSize" INTEGER,
    "maximumOverseasPlayers" INTEGER,
    "maximumOverseasInXI" INTEGER,
    "minimumLocalPlayers" INTEGER,
    "minimumUnder22Players" INTEGER,
    "bidIncrements" JSONB NOT NULL,
    "retentionPolicy" JSONB,
    "rtmPolicy" JSONB,
    "eligibilityPolicy" JSONB NOT NULL,
    "sourceEvidence" JSONB NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "contentDigest" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuctionRulebook_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuctionDataset" (
    "freshSquadReady" BOOLEAN NOT NULL DEFAULT false,
    "officialRetentionReady" BOOLEAN NOT NULL DEFAULT false,
    "customRetentionReady" BOOLEAN NOT NULL DEFAULT false,
    "contentRevision" BIGINT NOT NULL DEFAULT 0,
    "id" UUID NOT NULL,
    "leagueId" TEXT NOT NULL,
    "season" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "sourceEvidence" JSONB NOT NULL,
    "contentDigest" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuctionDataset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuctionDatasetTeam" (
    "datasetId" UUID NOT NULL,
    "teamCode" TEXT NOT NULL,
    "teamName" TEXT NOT NULL,
    "officialTotalSpent" DECIMAL(12,2),
    "officialRemainingPurse" DECIMAL(12,2),
    "officialRetainedCount" INTEGER,
    "officialOverseasCount" INTEGER,
    "sourceEvidence" JSONB NOT NULL,

    CONSTRAINT "AuctionDatasetTeam_pkey" PRIMARY KEY ("datasetId","teamCode")
);

-- CreateTable
CREATE TABLE "AuctionDatasetPlayer" (
    "datasetId" UUID NOT NULL,
    "playerId" UUID NOT NULL,
    "playerName" TEXT NOT NULL,
    "nationality" TEXT NOT NULL,
    "role" "PlayerRole" NOT NULL,
    "classification" "PlayerClassification",
    "isOverseas" BOOLEAN,
    "isIndianUncapped" BOOLEAN,
    "historicalTeamCode" TEXT,
    "officialRetainedTeamCode" TEXT,
    "isOfficialAuctionListed" BOOLEAN NOT NULL DEFAULT false,
    "isEligibleReleasedPlayer" BOOLEAN NOT NULL DEFAULT false,
    "basePrice" DECIMAL(12,2),
    "priceSource" "AuctionPriceSource",
    "officialSerial" INTEGER,
    "officialSetNumber" INTEGER,
    "officialSetCode" TEXT,
    "officialSalary" DECIMAL(12,2),
    "officialRetentionDeduction" DECIMAL(12,2),
    "sourceEvidence" JSONB NOT NULL,

    CONSTRAINT "AuctionDatasetPlayer_pkey" PRIMARY KEY ("datasetId","playerId")
);

-- CreateTable
CREATE TABLE "AuctionRetainedPlayer" (
    "id" UUID NOT NULL,
    "auctionId" UUID NOT NULL,
    "teamId" UUID NOT NULL,
    "playerId" UUID NOT NULL,
    "salary" DECIMAL(12,2),
    "purseDeduction" DECIMAL(12,2),
    "classification" "PlayerClassification",
    "isOverseas" BOOLEAN NOT NULL,
    "retentionSlot" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuctionRetainedPlayer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuctionPlayerAllocation" (
    "auctionId" UUID NOT NULL,
    "playerId" UUID NOT NULL,
    "allocationType" "AuctionPlayerAllocationType" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuctionPlayerAllocation_pkey" PRIMARY KEY ("auctionId","playerId")
);

-- CreateIndex
CREATE INDEX "AuctionRulebook_leagueId_season_format_verifiedAt_idx" ON "AuctionRulebook"("leagueId", "season", "format", "verifiedAt");

-- CreateIndex
CREATE UNIQUE INDEX "AuctionRulebook_leagueId_season_format_version_key" ON "AuctionRulebook"("leagueId", "season", "format", "version");

-- CreateIndex
CREATE INDEX "AuctionDataset_leagueId_season_verifiedAt_idx" ON "AuctionDataset"("leagueId", "season", "verifiedAt");

-- CreateIndex
CREATE UNIQUE INDEX "AuctionDataset_leagueId_season_version_key" ON "AuctionDataset"("leagueId", "season", "version");

-- CreateIndex
CREATE INDEX "AuctionDatasetPlayer_datasetId_historicalTeamCode_idx" ON "AuctionDatasetPlayer"("datasetId", "historicalTeamCode");

-- CreateIndex
CREATE INDEX "AuctionDatasetPlayer_datasetId_officialRetainedTeamCode_idx" ON "AuctionDatasetPlayer"("datasetId", "officialRetainedTeamCode");

-- CreateIndex
CREATE INDEX "AuctionRetainedPlayer_auctionId_teamId_idx" ON "AuctionRetainedPlayer"("auctionId", "teamId");

-- CreateIndex
CREATE UNIQUE INDEX "AuctionRetainedPlayer_auctionId_playerId_key" ON "AuctionRetainedPlayer"("auctionId", "playerId");

-- CreateIndex
CREATE INDEX "AuctionPlayerAllocation_playerId_idx" ON "AuctionPlayerAllocation"("playerId");

-- CreateIndex
CREATE INDEX "Auction_rulebookId_idx" ON "Auction"("rulebookId");

-- CreateIndex
CREATE INDEX "Auction_datasetId_idx" ON "Auction"("datasetId");

-- CreateIndex
CREATE UNIQUE INDEX "AuctionTeam_auctionId_id_key" ON "AuctionTeam"("auctionId", "id");

-- AddForeignKey
ALTER TABLE "Auction" ADD CONSTRAINT "Auction_datasetId_fkey" FOREIGN KEY ("datasetId") REFERENCES "AuctionDataset"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Auction" ADD CONSTRAINT "Auction_rulebookId_fkey" FOREIGN KEY ("rulebookId") REFERENCES "AuctionRulebook"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuctionDatasetTeam" ADD CONSTRAINT "AuctionDatasetTeam_datasetId_fkey" FOREIGN KEY ("datasetId") REFERENCES "AuctionDataset"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuctionDatasetPlayer" ADD CONSTRAINT "AuctionDatasetPlayer_datasetId_fkey" FOREIGN KEY ("datasetId") REFERENCES "AuctionDataset"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuctionDatasetPlayer" ADD CONSTRAINT "AuctionDatasetPlayer_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuctionDatasetPlayer" ADD CONSTRAINT "AuctionDatasetPlayer_datasetId_historicalTeamCode_fkey" FOREIGN KEY ("datasetId", "historicalTeamCode") REFERENCES "AuctionDatasetTeam"("datasetId", "teamCode") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuctionDatasetPlayer" ADD CONSTRAINT "AuctionDatasetPlayer_datasetId_officialRetainedTeamCode_fkey" FOREIGN KEY ("datasetId", "officialRetainedTeamCode") REFERENCES "AuctionDatasetTeam"("datasetId", "teamCode") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuctionRetainedPlayer" ADD CONSTRAINT "AuctionRetainedPlayer_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "Auction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuctionRetainedPlayer" ADD CONSTRAINT "AuctionRetainedPlayer_auctionId_teamId_fkey" FOREIGN KEY ("auctionId", "teamId") REFERENCES "AuctionTeam"("auctionId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuctionRetainedPlayer" ADD CONSTRAINT "AuctionRetainedPlayer_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuctionPlayerAllocation" ADD CONSTRAINT "AuctionPlayerAllocation_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "Auction"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuctionPlayerAllocation" ADD CONSTRAINT "AuctionPlayerAllocation_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Auction format references must be complete.
-- Existing auctions remain valid with all three fields NULL.

ALTER TABLE "Auction"
ADD CONSTRAINT "Auction_format_references_check"
CHECK (
  (
    "format" IS NULL
    AND "rulebookId" IS NULL
    AND "datasetId" IS NULL
  )
  OR
  (
    "format" IS NOT NULL
    AND "mode" = 'EXISTING_LEAGUE'
    AND "leagueId" IS NOT NULL
    AND "season" IS NOT NULL
    AND "rulebookId" IS NOT NULL
    AND "datasetId" IS NOT NULL
  )
);

-- Versioned rulebook validation.

ALTER TABLE "AuctionRulebook"
ADD CONSTRAINT "AuctionRulebook_version_check"
CHECK ("version" > 0),

ADD CONSTRAINT "AuctionRulebook_identity_check"
CHECK (
  length(btrim("leagueId")) > 0
  AND length(btrim("season")) > 0
  AND length(btrim("currency")) > 0
),

ADD CONSTRAINT "AuctionRulebook_purse_check"
CHECK (
  "teamPurse" > 0
  AND "teamPurse" <> 'NaN'::numeric
),

ADD CONSTRAINT "AuctionRulebook_squad_limits_check"
CHECK (
  "minimumSquadSize" > 0
  AND (
    "maximumSquadSize" IS NULL
    OR "maximumSquadSize" >= "minimumSquadSize"
  )
  AND (
    "maximumOverseasPlayers" IS NULL
    OR "maximumOverseasPlayers" >= 0
  )
  AND (
    "maximumOverseasInXI" IS NULL
    OR "maximumOverseasInXI" BETWEEN 0 AND 11
  )
  AND (
    "minimumLocalPlayers" IS NULL
    OR "minimumLocalPlayers" >= 0
  )
  AND (
    "minimumUnder22Players" IS NULL
    OR "minimumUnder22Players" >= 0
  )
),

ADD CONSTRAINT "AuctionRulebook_verification_check"
CHECK (
  (
    "verifiedAt" IS NULL
    AND "contentDigest" IS NULL
  )
  OR
  (
    "verifiedAt" IS NOT NULL
    AND "contentDigest" IS NOT NULL
    AND "contentDigest" ~ '^[0-9a-f]{64}$'
  )
);

-- Dataset version and verification metadata.

ALTER TABLE "AuctionDataset"
ADD CONSTRAINT "AuctionDataset_version_check"
CHECK ("version" > 0),

ADD CONSTRAINT "AuctionDataset_identity_check"
CHECK (
  length(btrim("leagueId")) > 0
  AND length(btrim("season")) > 0
),

ADD CONSTRAINT "AuctionDataset_verification_check"
CHECK (
  (
    "verifiedAt" IS NULL
    AND "contentDigest" IS NULL
  )
  OR
  (
    "verifiedAt" IS NOT NULL
    AND "contentDigest" IS NOT NULL
    AND "contentDigest" ~ '^[0-9a-f]{64}$'
  )
);

-- Official team financial records.

ALTER TABLE "AuctionDatasetTeam"
ADD CONSTRAINT "AuctionDatasetTeam_identity_check"
CHECK (
  length(btrim("teamCode")) > 0
  AND length(btrim("teamName")) > 0
),

ADD CONSTRAINT "AuctionDatasetTeam_financial_check"
CHECK (
  (
    "officialTotalSpent" IS NULL
    OR (
      "officialTotalSpent" >= 0
      AND "officialTotalSpent" <> 'NaN'::numeric
    )
  )
  AND (
    "officialRemainingPurse" IS NULL
    OR (
      "officialRemainingPurse" >= 0
      AND "officialRemainingPurse" <> 'NaN'::numeric
    )
  )
),

ADD CONSTRAINT "AuctionDatasetTeam_counts_check"
CHECK (
  (
    "officialRetainedCount" IS NULL
    OR "officialRetainedCount" >= 0
  )
  AND (
    "officialOverseasCount" IS NULL
    OR "officialOverseasCount" >= 0
  )
  AND (
    "officialRetainedCount" IS NULL
    OR "officialOverseasCount" IS NULL
    OR "officialOverseasCount" <= "officialRetainedCount"
  )
);

-- Dataset player prices and classifications.

ALTER TABLE "AuctionDatasetPlayer"
ADD CONSTRAINT "AuctionDatasetPlayer_price_check"
CHECK (
  (
    "basePrice" IS NULL
    OR (
      "basePrice" > 0
      AND "basePrice" <> 'NaN'::numeric
    )
  )
  AND (
    "officialSalary" IS NULL
    OR (
      "officialSalary" >= 0
      AND "officialSalary" <> 'NaN'::numeric
    )
  )
  AND (
    "officialRetentionDeduction" IS NULL
    OR (
      "officialRetentionDeduction" >= 0
      AND "officialRetentionDeduction" <> 'NaN'::numeric
    )
  )
),

ADD CONSTRAINT "AuctionDatasetPlayer_serial_check"
CHECK (
  ("officialSerial" IS NULL OR "officialSerial" > 0)
  AND (
    "officialSetNumber" IS NULL
    OR "officialSetNumber" > 0
  )
),

ADD CONSTRAINT "AuctionDatasetPlayer_eligibility_check"
CHECK (
  NOT (
    "officialRetainedTeamCode" IS NOT NULL
    AND "isEligibleReleasedPlayer" = true
  )
  AND (
    "isIndianUncapped" IS DISTINCT FROM true
    OR (
      "classification" IS NOT DISTINCT FROM
        'UNCAPPED'::"PlayerClassification"
      AND "isOverseas" IS NOT DISTINCT FROM false
    )
  )
);

-- Retained allocation monetary values.

ALTER TABLE "AuctionRetainedPlayer"
ADD CONSTRAINT "AuctionRetainedPlayer_financial_check"
CHECK (
  (
    "salary" IS NULL
    OR (
      "salary" >= 0
      AND "salary" <> 'NaN'::numeric
    )
  )
  AND (
    "purseDeduction" IS NULL
    OR (
      "purseDeduction" >= 0
      AND "purseDeduction" <> 'NaN'::numeric
    )
  )
),

ADD CONSTRAINT "AuctionRetainedPlayer_slot_check"
CHECK (
  "retentionSlot" IS NULL
  OR "retentionSlot" > 0
);

-- New retention-specific financial fields.
-- Do not retroactively constrain unrelated legacy purse values.

ALTER TABLE "AuctionTeam"
ADD CONSTRAINT "AuctionTeam_retention_deduction_check"
CHECK (
  "retentionDeduction" >= 0
  AND "retentionDeduction" <> 'NaN'::numeric
  AND (
    "retentionDeduction" = 0
    OR "retentionInitializedAt" IS NOT NULL
  )
);


-- Protect verified rulebook and dataset versions.

CREATE FUNCTION "auction_protect_verified_version"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF OLD."verifiedAt" IS NOT NULL THEN
    RAISE EXCEPTION
      'Verified auction version is immutable'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionRulebook_protect_verified"
BEFORE UPDATE OR DELETE
ON public."AuctionRulebook"
FOR EACH ROW
EXECUTE FUNCTION "auction_protect_verified_version"();

CREATE TRIGGER "AuctionDataset_protect_verified"
BEFORE UPDATE OR DELETE
ON public."AuctionDataset"
FOR EACH ROW
EXECUTE FUNCTION "auction_protect_verified_version"();


-- Serialize dataset child mutations against publication.
--
-- A parent-row write, rather than only a read or existence
-- check, creates a transaction conflict for stale snapshots.
-- The assigned value is intentionally unchanged.

CREATE FUNCTION "auction_protect_dataset_child"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  target_dataset uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."datasetId" IS DISTINCT FROM OLD."datasetId" THEN
      RAISE EXCEPTION
        'Dataset child cannot change its parent version'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    target_dataset := OLD."datasetId";
  ELSE
    target_dataset := NEW."datasetId";
  END IF;

  UPDATE public."AuctionDataset"
  SET "contentRevision" = "contentRevision" + 1
  WHERE "id" = target_dataset
    AND "verifiedAt" IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Dataset version is missing or already verified'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionDatasetTeam_protect_version"
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionDatasetTeam"
FOR EACH ROW
EXECUTE FUNCTION "auction_protect_dataset_child"();

CREATE TRIGGER "AuctionDatasetPlayer_protect_version"
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionDatasetPlayer"
FOR EACH ROW
EXECUTE FUNCTION "auction_protect_dataset_child"();


-- Prevent direct TRUNCATE from bypassing row-level protection.
-- Applies only to the new versioned snapshot tables.

CREATE FUNCTION "auction_reject_snapshot_truncate"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  RAISE EXCEPTION
    'Auction snapshot tables cannot be truncated'
    USING ERRCODE = '23514';
END;
$function$;

CREATE TRIGGER "AuctionRulebook_reject_truncate"
BEFORE TRUNCATE ON public."AuctionRulebook"
FOR EACH STATEMENT
EXECUTE FUNCTION "auction_reject_snapshot_truncate"();

CREATE TRIGGER "AuctionDataset_reject_truncate"
BEFORE TRUNCATE ON public."AuctionDataset"
FOR EACH STATEMENT
EXECUTE FUNCTION "auction_reject_snapshot_truncate"();

CREATE TRIGGER "AuctionDatasetTeam_reject_truncate"
BEFORE TRUNCATE ON public."AuctionDatasetTeam"
FOR EACH STATEMENT
EXECUTE FUNCTION "auction_reject_snapshot_truncate"();

CREATE TRIGGER "AuctionDatasetPlayer_reject_truncate"
BEFORE TRUNCATE ON public."AuctionDatasetPlayer"
FOR EACH STATEMENT
EXECUTE FUNCTION "auction_reject_snapshot_truncate"();


-- Protect auction format and version references.

CREATE FUNCTION "auction_validate_snapshot_references"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  selected_rulebook public."AuctionRulebook"%ROWTYPE;
  selected_dataset public."AuctionDataset"%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN

    IF NEW."format" IS DISTINCT FROM OLD."format" THEN
      RAISE EXCEPTION
        'Auction format cannot change after creation'
        USING ERRCODE = '23514';
    END IF;

    IF NEW."rulebookId" IS DISTINCT FROM OLD."rulebookId"
       OR NEW."datasetId" IS DISTINCT FROM OLD."datasetId"
    THEN
      RAISE EXCEPTION
        'Auction snapshot references cannot change'
        USING ERRCODE = '23514';
    END IF;

    -- Preserve existing legacy auction update behaviour.
    IF OLD."format" IS NULL THEN
      RETURN NEW;
    END IF;

    IF NEW."mode" IS DISTINCT FROM OLD."mode"
       OR NEW."leagueId" IS DISTINCT FROM OLD."leagueId"
       OR NEW."season" IS DISTINCT FROM OLD."season"
    THEN
      RAISE EXCEPTION
        'Formatted auction identity cannot change'
        USING ERRCODE = '23514';
    END IF;

    -- References were validated at creation and are immutable.
    RETURN NEW;

  END IF;

  -- Legacy insertion remains compatible during foundation work.
  IF NEW."format" IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW."status" IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION
      'Formatted auctions must be created in DRAFT status'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."mode" IS DISTINCT FROM 'EXISTING_LEAGUE'
     OR NEW."leagueId" IS NULL
     OR NEW."season" IS NULL
     OR NEW."rulebookId" IS NULL
     OR NEW."datasetId" IS NULL
  THEN
    RAISE EXCEPTION
      'Formatted auction requires complete snapshot references'
      USING ERRCODE = '23514';
  END IF;

  SELECT *
  INTO selected_rulebook
  FROM public."AuctionRulebook"
  WHERE "id" = NEW."rulebookId"
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Auction rulebook does not exist'
      USING ERRCODE = '23503';
  END IF;

  IF selected_rulebook."verifiedAt" IS NULL
     OR selected_rulebook."contentDigest" IS NULL
     OR selected_rulebook."leagueId"
          IS DISTINCT FROM NEW."leagueId"
     OR selected_rulebook."season"
          IS DISTINCT FROM NEW."season"
     OR selected_rulebook."format"
          IS DISTINCT FROM NEW."format"
  THEN
    RAISE EXCEPTION
      'Auction rulebook verification or identity mismatch'
      USING ERRCODE = '23514';
  END IF;

  SELECT *
  INTO selected_dataset
  FROM public."AuctionDataset"
  WHERE "id" = NEW."datasetId"
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Auction dataset does not exist'
      USING ERRCODE = '23503';
  END IF;

  IF selected_dataset."verifiedAt" IS NULL
     OR selected_dataset."contentDigest" IS NULL
     OR selected_dataset."leagueId"
          IS DISTINCT FROM NEW."leagueId"
     OR selected_dataset."season"
          IS DISTINCT FROM NEW."season"
  THEN
    RAISE EXCEPTION
      'Auction dataset verification or identity mismatch'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "Auction_validate_snapshot_references"
BEFORE INSERT OR UPDATE
ON public."Auction"
FOR EACH ROW
EXECUTE FUNCTION "auction_validate_snapshot_references"();


-- Validate retained allocation membership and team identity.

CREATE FUNCTION "auction_validate_retained_allocation"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  selected_auction public."Auction"%ROWTYPE;
  selected_player public."AuctionDatasetPlayer"%ROWTYPE;
  selected_team_code text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."auctionId" IS DISTINCT FROM OLD."auctionId"
       OR NEW."playerId" IS DISTINCT FROM OLD."playerId"
       OR NEW."teamId" IS DISTINCT FROM OLD."teamId"
       OR NEW."id" IS DISTINCT FROM OLD."id"
    THEN
      RAISE EXCEPTION
        'Retained allocation identity is immutable'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  SELECT *
  INTO selected_auction
  FROM public."Auction"
  WHERE "id" = NEW."auctionId"
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Retained allocation auction does not exist'
      USING ERRCODE = '23503';
  END IF;

  IF selected_auction."format" IS NULL
     OR selected_auction."format" = 'FRESH_SQUAD'
  THEN
    RAISE EXCEPTION
      'Auction format does not permit retained allocations'
      USING ERRCODE = '23514';
  END IF;

  IF selected_auction."status" IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION
      'Retained allocations require DRAFT status'
      USING ERRCODE = '23514';
  END IF;

  SELECT "teamCode"
  INTO selected_team_code
  FROM public."AuctionTeam"
  WHERE "auctionId" = NEW."auctionId"
    AND "id" = NEW."teamId";

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Retained allocation team does not belong to auction'
      USING ERRCODE = '23503';
  END IF;

  SELECT *
  INTO selected_player
  FROM public."AuctionDatasetPlayer"
  WHERE "datasetId" = selected_auction."datasetId"
    AND "playerId" = NEW."playerId";

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Retained player is absent from selected dataset'
      USING ERRCODE = '23514';
  END IF;

  IF selected_player."isOverseas" IS NULL
     OR selected_player."isOverseas"
          IS DISTINCT FROM NEW."isOverseas"
     OR selected_player."classification"
          IS DISTINCT FROM NEW."classification"
  THEN
    RAISE EXCEPTION
      'Retained player classification mismatch'
      USING ERRCODE = '23514';
  END IF;

  IF selected_auction."format" = 'OFFICIAL_RETENTION' THEN

    IF selected_player."officialRetainedTeamCode"
         IS DISTINCT FROM selected_team_code
    THEN
      RAISE EXCEPTION
        'Official retained team mismatch'
        USING ERRCODE = '23514';
    END IF;

    IF NEW."salary"
         IS DISTINCT FROM selected_player."officialSalary"
       OR NEW."purseDeduction"
         IS DISTINCT FROM
           selected_player."officialRetentionDeduction"
    THEN
      RAISE EXCEPTION
        'Official retained financial data mismatch'
        USING ERRCODE = '23514';
    END IF;

  ELSIF selected_auction."format" = 'CUSTOM_RETENTION' THEN

    IF selected_player."historicalTeamCode"
         IS DISTINCT FROM selected_team_code
    THEN
      RAISE EXCEPTION
        'Custom retained historical team mismatch'
        USING ERRCODE = '23514';
    END IF;

  ELSE
    RAISE EXCEPTION
      'Unsupported retained allocation format'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionRetainedPlayer_validate_dataset"
BEFORE INSERT OR UPDATE
ON public."AuctionRetainedPlayer"
FOR EACH ROW
EXECUTE FUNCTION "auction_validate_retained_allocation"();


-- Preserve formatted auction player identity.

CREATE FUNCTION "auction_protect_pool_identity"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  old_format public."AuctionFormat";
  new_format public."AuctionFormat";
BEGIN
  IF NEW."auctionId" IS NOT DISTINCT FROM OLD."auctionId"
     AND NEW."playerId" IS NOT DISTINCT FROM OLD."playerId"
     AND NEW."id" IS NOT DISTINCT FROM OLD."id"
  THEN
    RETURN NEW;
  END IF;

  SELECT "format"
  INTO old_format
  FROM public."Auction"
  WHERE "id" = OLD."auctionId";

  SELECT "format"
  INTO new_format
  FROM public."Auction"
  WHERE "id" = NEW."auctionId";

  IF old_format IS NOT NULL OR new_format IS NOT NULL THEN
    RAISE EXCEPTION
      'Formatted auction player identity is immutable'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionPlayer_protect_allocation_identity"
BEFORE UPDATE
ON public."AuctionPlayer"
FOR EACH ROW
EXECUTE FUNCTION "auction_protect_pool_identity"();


-- Reserve and release the common allocation key.
--
-- AFTER INSERT is intentional: a skipped INSERT caused by
-- ON CONFLICT DO NOTHING must not create an orphan registry row.

CREATE FUNCTION "auction_sync_player_allocation"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  selected_auction public."Auction"%ROWTYPE;
  target_auction uuid;
  target_player uuid;
  target_type public."AuctionPlayerAllocationType";
BEGIN
  IF TG_TABLE_NAME = 'AuctionPlayer' THEN
    target_type := 'AUCTION_POOL';
  ELSIF TG_TABLE_NAME = 'AuctionRetainedPlayer' THEN
    target_type := 'RETAINED';
  ELSE
    RAISE EXCEPTION
      'Unexpected allocation source table';
  END IF;

  IF TG_OP = 'DELETE' THEN
    target_auction := OLD."auctionId";
    target_player := OLD."playerId";
  ELSE
    target_auction := NEW."auctionId";
    target_player := NEW."playerId";
  END IF;

  SELECT *
  INTO selected_auction
  FROM public."Auction"
  WHERE "id" = target_auction
  FOR UPDATE;

  IF NOT FOUND THEN
    IF TG_OP = 'DELETE' THEN
      -- Parent auction deletion lifecycle requires
      -- separate cascade verification.
      RETURN OLD;
    END IF;

    RAISE EXCEPTION
      'Allocation auction does not exist'
      USING ERRCODE = '23503';
  END IF;

  IF selected_auction."format" IS NULL THEN
    IF target_type = 'RETAINED' THEN
      RAISE EXCEPTION
        'Legacy auction cannot contain retained allocations'
        USING ERRCODE = '23514';
    END IF;

    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;

    RETURN NEW;
  END IF;

  IF selected_auction."status" IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION
      'Allocation insertion or removal requires DRAFT status'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN

    IF NOT EXISTS (
      SELECT 1
      FROM public."AuctionDatasetPlayer"
      WHERE "datasetId" = selected_auction."datasetId"
        AND "playerId" = target_player
    ) THEN
      RAISE EXCEPTION
        'Allocation player is absent from selected dataset'
        USING ERRCODE = '23514';
    END IF;

    INSERT INTO public."AuctionPlayerAllocation" (
      "auctionId",
      "playerId",
      "allocationType"
    )
    VALUES (
      target_auction,
      target_player,
      target_type
    );

    RETURN NEW;

  ELSIF TG_OP = 'DELETE' THEN

    DELETE FROM public."AuctionPlayerAllocation"
    WHERE "auctionId" = target_auction
      AND "playerId" = target_player
      AND "allocationType" = target_type;

    IF NOT FOUND THEN
      RAISE EXCEPTION
        'Allocation registry entry is missing or inconsistent'
        USING ERRCODE = '23514';
    END IF;

    RETURN OLD;

  END IF;

  RAISE EXCEPTION
    'Unsupported allocation operation';
END;
$function$;

CREATE TRIGGER "00_AuctionPlayer_sync_allocation"
AFTER INSERT OR DELETE
ON public."AuctionPlayer"
FOR EACH ROW
EXECUTE FUNCTION "auction_sync_player_allocation"();

CREATE TRIGGER "00_AuctionRetainedPlayer_sync_allocation"
AFTER INSERT OR DELETE
ON public."AuctionRetainedPlayer"
FOR EACH ROW
EXECUTE FUNCTION "auction_sync_player_allocation"();


-- Validate the final allocation state at transaction end.

CREATE FUNCTION "auction_assert_allocation_consistency"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  target_auction uuid;
  target_player uuid;
  selected_format public."AuctionFormat";
  pool_exists boolean;
  retained_exists boolean;
  registry_type public."AuctionPlayerAllocationType";
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_auction := OLD."auctionId";
    target_player := OLD."playerId";
  ELSE
    target_auction := NEW."auctionId";
    target_player := NEW."playerId";
  END IF;

  SELECT "format"
  INTO selected_format
  FROM public."Auction"
  WHERE "id" = target_auction
  FOR UPDATE;

  IF NOT FOUND THEN
    IF EXISTS (
      SELECT 1
      FROM public."AuctionPlayerAllocation"
      WHERE "auctionId" = target_auction
        AND "playerId" = target_player
    ) THEN
      RAISE EXCEPTION
        'Orphan allocation registry entry'
        USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
  END IF;

  SELECT "allocationType"
  INTO registry_type
  FROM public."AuctionPlayerAllocation"
  WHERE "auctionId" = target_auction
    AND "playerId" = target_player;

  SELECT EXISTS (
    SELECT 1
    FROM public."AuctionPlayer"
    WHERE "auctionId" = target_auction
      AND "playerId" = target_player
  ) INTO pool_exists;

  SELECT EXISTS (
    SELECT 1
    FROM public."AuctionRetainedPlayer"
    WHERE "auctionId" = target_auction
      AND "playerId" = target_player
  ) INTO retained_exists;

  IF selected_format IS NULL THEN
    IF registry_type IS NOT NULL OR retained_exists THEN
      RAISE EXCEPTION
        'Legacy auction allocation inconsistency'
        USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
  END IF;

  IF pool_exists AND retained_exists THEN
    RAISE EXCEPTION
      'Player cannot be retained and auctioned together'
      USING ERRCODE = '23514';
  END IF;

  IF pool_exists THEN
    IF registry_type IS DISTINCT FROM
       'AUCTION_POOL'::public."AuctionPlayerAllocationType"
    THEN
      RAISE EXCEPTION
        'Auction pool registry entry missing or incorrect'
        USING ERRCODE = '23514';
    END IF;

  ELSIF retained_exists THEN
    IF registry_type IS DISTINCT FROM
       'RETAINED'::public."AuctionPlayerAllocationType"
    THEN
      RAISE EXCEPTION
        'Retained registry entry missing or incorrect'
        USING ERRCODE = '23514';
    END IF;

  ELSIF registry_type IS NOT NULL THEN
    RAISE EXCEPTION
      'Registry entry has no source allocation'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$function$;


-- Registry identity and allocation type cannot be rewritten.

CREATE FUNCTION "auction_protect_registry_identity"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION
      'Allocation registry entries cannot be updated'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionPlayerAllocation_protect_identity"
BEFORE UPDATE
ON public."AuctionPlayerAllocation"
FOR EACH ROW
EXECUTE FUNCTION "auction_protect_registry_identity"();


-- Serialize direct registry changes using the auction row.
-- This is also invoked by legitimate synchronization triggers.

CREATE FUNCTION "auction_lock_registry_parent"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  target_auction uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_auction := OLD."auctionId";
  ELSE
    target_auction := NEW."auctionId";
  END IF;

  PERFORM 1
  FROM public."Auction"
  WHERE "id" = target_auction
  FOR UPDATE;

  IF NOT FOUND AND TG_OP <> 'DELETE' THEN
    RAISE EXCEPTION
      'Allocation parent auction does not exist'
      USING ERRCODE = '23503';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionPlayerAllocation_lock_parent"
BEFORE INSERT OR DELETE
ON public."AuctionPlayerAllocation"
FOR EACH ROW
EXECUTE FUNCTION "auction_lock_registry_parent"();


-- Check both directions of the source/registry relationship.

CREATE CONSTRAINT TRIGGER "AuctionPlayerAllocation_consistency"
AFTER INSERT OR DELETE
ON public."AuctionPlayerAllocation"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "auction_assert_allocation_consistency"();

CREATE CONSTRAINT TRIGGER "AuctionPlayer_allocation_consistency"
AFTER INSERT OR DELETE
ON public."AuctionPlayer"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "auction_assert_allocation_consistency"();

CREATE CONSTRAINT TRIGGER "AuctionRetainedPlayer_allocation_consistency"
AFTER INSERT OR DELETE
ON public."AuctionRetainedPlayer"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "auction_assert_allocation_consistency"();


-- Prevent truncation from bypassing row-level synchronization.

CREATE TRIGGER "AuctionPlayerAllocation_reject_truncate"
BEFORE TRUNCATE
ON public."AuctionPlayerAllocation"
FOR EACH STATEMENT
EXECUTE FUNCTION "auction_reject_snapshot_truncate"();

CREATE TRIGGER "AuctionRetainedPlayer_reject_truncate"
BEFORE TRUNCATE
ON public."AuctionRetainedPlayer"
FOR EACH STATEMENT
EXECUTE FUNCTION "auction_reject_snapshot_truncate"();




-- Formatted auction financial initialization safeguards.

CREATE FUNCTION "auction_protect_team_finances"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  a public."Auction"%ROWTYPE;
  r public."AuctionRulebook"%ROWTYPE;
  d public."AuctionDatasetTeam"%ROWTYPE;
  target_auction uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_auction := OLD."auctionId";
  ELSE
    target_auction := NEW."auctionId";
  END IF;

  SELECT * INTO a
  FROM public."Auction"
  WHERE "id" = target_auction
  FOR UPDATE;

  IF NOT FOUND THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;

    RAISE EXCEPTION 'Auction team parent missing'
      USING ERRCODE = '23503';
  END IF;

  IF a."format" IS NULL THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD."retentionInitializedAt" IS NOT NULL
       OR a."status" IS DISTINCT FROM 'DRAFT'
    THEN
      RAISE EXCEPTION 'Finalized team cannot be deleted'
        USING ERRCODE = '23514';
    END IF;

    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW."auctionId" IS DISTINCT FROM OLD."auctionId"
       OR NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."teamCode" IS DISTINCT FROM OLD."teamCode"
    THEN
      RAISE EXCEPTION 'Formatted team identity is immutable'
        USING ERRCODE = '23514';
    END IF;

    IF OLD."retentionInitializedAt" IS NOT NULL THEN
      IF NEW."retentionInitializedAt"
           IS DISTINCT FROM OLD."retentionInitializedAt"
         OR NEW."retentionDeduction"
           IS DISTINCT FROM OLD."retentionDeduction"
         OR NEW."totalPurse"
           IS DISTINCT FROM OLD."totalPurse"
      THEN
        RAISE EXCEPTION 'Finalized retention finances are immutable'
          USING ERRCODE = '23514';
      END IF;

      IF NEW."remainingPurse" < 0
         OR NEW."remainingPurse" = 'NaN'::numeric
         OR NEW."remainingPurse" >
            NEW."totalPurse" - NEW."retentionDeduction"
      THEN
        RAISE EXCEPTION 'Invalid remaining purse'
          USING ERRCODE = '23514';
      END IF;

      IF a."status" = 'DRAFT'
         AND NEW."remainingPurse"
             IS DISTINCT FROM OLD."remainingPurse"
      THEN
        RAISE EXCEPTION 'Finalized draft purse cannot change'
          USING ERRCODE = '23514';
      END IF;

      RETURN NEW;
    END IF;
  END IF;

  IF a."status" IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'Team initialization requires DRAFT status'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT r
  FROM public."AuctionRulebook"
  WHERE "id" = a."rulebookId";

  SELECT * INTO d
  FROM public."AuctionDatasetTeam"
  WHERE "datasetId" = a."datasetId"
    AND "teamCode" = NEW."teamCode";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team absent from verified dataset'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."totalPurse" IS DISTINCT FROM r."teamPurse" THEN
    RAISE EXCEPTION 'Team purse differs from rulebook'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."retentionInitializedAt" IS NULL THEN
    IF NEW."retentionDeduction" IS DISTINCT FROM 0
       OR NEW."remainingPurse"
          IS DISTINCT FROM NEW."totalPurse"
    THEN
      RAISE EXCEPTION 'Uninitialized team must have full purse'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF NOT isfinite(NEW."retentionInitializedAt") THEN
    RAISE EXCEPTION 'Invalid initialization timestamp'
      USING ERRCODE = '23514';
  END IF;

  IF a."format" = 'FRESH_SQUAD' THEN
    IF NEW."retentionDeduction" IS DISTINCT FROM 0
       OR NEW."remainingPurse"
          IS DISTINCT FROM r."teamPurse"
    THEN
      RAISE EXCEPTION 'Fresh Squad requires full purse'
        USING ERRCODE = '23514';
    END IF;

  ELSIF a."format" = 'OFFICIAL_RETENTION' THEN
    IF d."officialTotalSpent" IS NULL
       OR d."officialRemainingPurse" IS NULL
       OR d."officialTotalSpent" +
          d."officialRemainingPurse"
          IS DISTINCT FROM r."teamPurse"
       OR NEW."retentionDeduction"
          IS DISTINCT FROM d."officialTotalSpent"
       OR NEW."remainingPurse"
          IS DISTINCT FROM d."officialRemainingPurse"
    THEN
      RAISE EXCEPTION 'Official retention finances mismatch'
        USING ERRCODE = '23514';
    END IF;

  ELSE
    RAISE EXCEPTION 'Custom retention finalization is inactive'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionTeam_protect_format_finances"
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionTeam"
FOR EACH ROW
EXECUTE FUNCTION "auction_protect_team_finances"();


-- Freeze retained allocations after team financial finalization.

CREATE FUNCTION "auction_freeze_finalized_retention"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  target_auction uuid;
  target_team uuid;
  initialized_at timestamp;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_auction := OLD."auctionId";
    target_team := OLD."teamId";
  ELSE
    target_auction := NEW."auctionId";
    target_team := NEW."teamId";
  END IF;

  PERFORM 1
  FROM public."Auction"
  WHERE "id" = target_auction
  FOR UPDATE;

  IF NOT FOUND AND TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  SELECT "retentionInitializedAt"
  INTO initialized_at
  FROM public."AuctionTeam"
  WHERE "auctionId" = target_auction
    AND "id" = target_team
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Retention team missing'
      USING ERRCODE = '23503';
  END IF;

  IF initialized_at IS NOT NULL THEN
    RAISE EXCEPTION 'Finalized retained allocations are immutable'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionRetainedPlayer_freeze_finalized"
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionRetainedPlayer"
FOR EACH ROW
EXECUTE FUNCTION "auction_freeze_finalized_retention"();


-- Validate format-specific auction pool membership.

CREATE FUNCTION "auction_validate_pool_eligibility"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  a public."Auction"%ROWTYPE;
  p public."AuctionDatasetPlayer"%ROWTYPE;
BEGIN
  SELECT * INTO a
  FROM public."Auction"
  WHERE "id" = NEW."auctionId"
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pool auction missing'
      USING ERRCODE = '23503';
  END IF;

  IF a."format" IS NULL THEN
    RETURN NEW;
  END IF;

  IF a."status" IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'Pool eligibility changes require DRAFT'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO p
  FROM public."AuctionDatasetPlayer"
  WHERE "datasetId" = a."datasetId"
    AND "playerId" = NEW."playerId";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Player absent from verified dataset'
      USING ERRCODE = '23514';
  END IF;

  IF a."format" = 'FRESH_SQUAD' THEN
    IF NOT (
      p."isOfficialAuctionListed"
      OR p."isEligibleReleasedPlayer"
      OR p."officialRetainedTeamCode" IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'Player ineligible for Fresh Squad'
        USING ERRCODE = '23514';
    END IF;

  ELSIF a."format" = 'OFFICIAL_RETENTION' THEN
    IF p."officialRetainedTeamCode" IS NOT NULL
       OR NOT (
         p."isOfficialAuctionListed"
         OR p."isEligibleReleasedPlayer"
       )
    THEN
      RAISE EXCEPTION 'Player ineligible for Official Retention'
        USING ERRCODE = '23514';
    END IF;

  ELSE
    RAISE EXCEPTION 'Custom retention pool activation is inactive'
      USING ERRCODE = '23514';
  END IF;

  IF p."basePrice" IS NULL
     OR NEW."basePrice" IS DISTINCT FROM p."basePrice"
  THEN
    RAISE EXCEPTION 'Pool base price differs from verified dataset'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionPlayer_validate_format_eligibility"
BEFORE INSERT OR UPDATE OF "basePrice", "playerId", "auctionId"
ON public."AuctionPlayer"
FOR EACH ROW
EXECUTE FUNCTION "auction_validate_pool_eligibility"();


-- Prevent reassignment between legacy and formatted auctions.

CREATE FUNCTION "auction_protect_team_parent_identity"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  old_format public."AuctionFormat";
  new_format public."AuctionFormat";
BEGIN
  IF NEW."auctionId" IS NOT DISTINCT FROM OLD."auctionId"
     AND NEW."id" IS NOT DISTINCT FROM OLD."id"
     AND NEW."teamCode" IS NOT DISTINCT FROM OLD."teamCode"
  THEN
    RETURN NEW;
  END IF;

  SELECT "format" INTO old_format
  FROM public."Auction"
  WHERE "id" = OLD."auctionId";

  SELECT "format" INTO new_format
  FROM public."Auction"
  WHERE "id" = NEW."auctionId";

  IF old_format IS NOT NULL OR new_format IS NOT NULL THEN
    RAISE EXCEPTION
      'Formatted auction team identity cannot change'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionTeam_protect_parent_identity"
BEFORE UPDATE
ON public."AuctionTeam"
FOR EACH ROW
EXECUTE FUNCTION "auction_protect_team_parent_identity"();


-- Require the complete official retained roster before
-- finalizing an Official Retention team's finances.

CREATE FUNCTION "auction_require_complete_retained_roster"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  a public."Auction"%ROWTYPE;
  d public."AuctionDatasetTeam"%ROWTYPE;
  expected_count bigint;
  actual_count bigint;
  expected_overseas bigint;
BEGIN
  IF NEW."retentionInitializedAt" IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD."retentionInitializedAt" IS NOT NULL THEN
      RETURN NEW;
    END IF;
  END IF;

  SELECT * INTO a
  FROM public."Auction"
  WHERE "id" = NEW."auctionId"
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Auction parent missing'
      USING ERRCODE = '23503';
  END IF;

  IF a."format" IS DISTINCT FROM 'OFFICIAL_RETENTION' THEN
    RETURN NEW;
  END IF;

  SELECT * INTO d
  FROM public."AuctionDatasetTeam"
  WHERE "datasetId" = a."datasetId"
    AND "teamCode" = NEW."teamCode";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Official dataset team missing'
      USING ERRCODE = '23514';
  END IF;

  SELECT count(*),
         count(*) FILTER (WHERE "isOverseas" IS TRUE)
  INTO expected_count, expected_overseas
  FROM public."AuctionDatasetPlayer"
  WHERE "datasetId" = a."datasetId"
    AND "officialRetainedTeamCode" = NEW."teamCode";

  IF d."officialRetainedCount" IS NULL
     OR d."officialOverseasCount" IS NULL
     OR expected_count
        IS DISTINCT FROM d."officialRetainedCount"::bigint
     OR expected_overseas
        IS DISTINCT FROM d."officialOverseasCount"::bigint
  THEN
    RAISE EXCEPTION
      'Official dataset retained roster counts mismatch'
      USING ERRCODE = '23514';
  END IF;

  SELECT count(*) INTO actual_count
  FROM public."AuctionRetainedPlayer"
  WHERE "auctionId" = NEW."auctionId"
    AND "teamId" = NEW."id";

  IF actual_count IS DISTINCT FROM expected_count THEN
    RAISE EXCEPTION
      'Official retained roster is incomplete'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public."AuctionDatasetPlayer" p
    WHERE p."datasetId" = a."datasetId"
      AND p."officialRetainedTeamCode" = NEW."teamCode"
      AND NOT EXISTS (
        SELECT 1
        FROM public."AuctionRetainedPlayer" rp
        WHERE rp."auctionId" = NEW."auctionId"
          AND rp."teamId" = NEW."id"
          AND rp."playerId" = p."playerId"
      )
  ) THEN
    RAISE EXCEPTION
      'Required official retained player is missing'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public."AuctionRetainedPlayer" rp
    WHERE rp."auctionId" = NEW."auctionId"
      AND rp."teamId" = NEW."id"
      AND NOT EXISTS (
        SELECT 1
        FROM public."AuctionDatasetPlayer" p
        WHERE p."datasetId" = a."datasetId"
          AND p."officialRetainedTeamCode" = NEW."teamCode"
          AND p."playerId" = rp."playerId"
      )
  ) THEN
    RAISE EXCEPTION
      'Unexpected official retained player'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionTeam_require_complete_retention"
BEFORE INSERT OR UPDATE OF "retentionInitializedAt"
ON public."AuctionTeam"
FOR EACH ROW
EXECUTE FUNCTION "auction_require_complete_retained_roster"();


-- Temporary fail-closed activation fence.
-- Remove or replace only after the dedicated formatted
-- initialization and authorization workflows are verified.

CREATE FUNCTION "auction_block_unimplemented_activation"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF NEW."format" IS NOT NULL
     AND NEW."status" IN ('ACTIVE', 'COMPLETED')
  THEN
    RAISE EXCEPTION
      'Formatted auction activation is not enabled'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "Auction_block_unimplemented_activation"
BEFORE INSERT OR UPDATE OF "status"
ON public."Auction"
FOR EACH ROW
EXECUTE FUNCTION "auction_block_unimplemented_activation"();



-- Temporary fail-closed deletion fence for formatted
-- auctions. Existing legacy deletion remains unchanged.

CREATE FUNCTION "auction_protect_formatted_deletion"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF OLD."format" IS NOT NULL THEN
    RAISE EXCEPTION
      'Formatted auction hard deletion is not enabled'
      USING ERRCODE = '23514';
  END IF;

  RETURN OLD;
END;
$function$;

CREATE TRIGGER "Auction_protect_formatted_deletion"
BEFORE DELETE
ON public."Auction"
FOR EACH ROW
EXECUTE FUNCTION "auction_protect_formatted_deletion"();


-- Preserve legacy AuctionPlayer truncation when
-- no formatted auction pool rows exist.
--
-- PostgreSQL obtains an ACCESS EXCLUSIVE table lock
-- before executing BEFORE TRUNCATE triggers.

CREATE FUNCTION "auction_protect_pool_truncation"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public."AuctionPlayer" ap
    JOIN public."Auction" a
      ON a."id" = ap."auctionId"
    WHERE a."format" IS NOT NULL
  ) THEN
    RAISE EXCEPTION
      'Formatted auction pool truncation is prohibited'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public."AuctionPlayerAllocation"
    WHERE "allocationType" = 'AUCTION_POOL'
  ) THEN
    RAISE EXCEPTION
      'Auction pool allocation registry is not empty'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$function$;


-- Protect parent truncation independently of
-- foreign-key cascade ordering.

CREATE FUNCTION "auction_protect_parent_truncation"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public."Auction"
    WHERE "format" IS NOT NULL
  ) THEN
    RAISE EXCEPTION
      'Formatted auction truncation is prohibited'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$function$;

CREATE TRIGGER "Auction_protect_parent_truncation"
BEFORE TRUNCATE
ON public."Auction"
FOR EACH STATEMENT
EXECUTE FUNCTION "auction_protect_parent_truncation"();


CREATE TRIGGER "AuctionPlayer_reject_truncate"
BEFORE TRUNCATE
ON public."AuctionPlayer"
FOR EACH STATEMENT
EXECUTE FUNCTION "auction_protect_pool_truncation"();

ALTER TABLE public."AuctionDataset"
ADD CONSTRAINT "AuctionDataset_content_revision_check"
CHECK ("contentRevision" >= 0);

ALTER TABLE public."AuctionDataset"
ADD CONSTRAINT "AuctionDataset_format_readiness_check"
CHECK (
  (
    "verifiedAt" IS NULL
    AND NOT "freshSquadReady"
    AND NOT "officialRetentionReady"
    AND NOT "customRetentionReady"
  )
  OR
  (
    "verifiedAt" IS NOT NULL
    AND (
      "freshSquadReady"
      OR "officialRetentionReady"
      OR "customRetentionReady"
    )
  )
);


-- Require an unpublished dataset at creation.
-- Publication must occur after child data preparation.

CREATE FUNCTION "auction_require_unpublished_dataset"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF NEW."verifiedAt" IS NOT NULL
     OR NEW."contentDigest" IS NOT NULL
     OR NEW."freshSquadReady"
     OR NEW."officialRetentionReady"
     OR NEW."customRetentionReady"
     OR NEW."contentRevision" <> 0
  THEN
    RAISE EXCEPTION
      'Dataset must be created unpublished'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionDataset_require_unpublished"
BEFORE INSERT
ON public."AuctionDataset"
FOR EACH ROW
EXECUTE FUNCTION "auction_require_unpublished_dataset"();


-- Prevent revision rollback and changes during
-- the final publication update.

CREATE FUNCTION "auction_protect_dataset_revision"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF NEW."contentRevision" < OLD."contentRevision"
     OR NEW."contentRevision" >
        OLD."contentRevision" + 1
  THEN
    RAISE EXCEPTION
      'Invalid dataset content revision transition'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."verifiedAt" IS NOT NULL
     AND NEW."contentRevision"
         IS DISTINCT FROM OLD."contentRevision"
  THEN
    RAISE EXCEPTION
      'Dataset publication cannot change content revision'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionDataset_protect_revision"
BEFORE UPDATE
ON public."AuctionDataset"
FOR EACH ROW
EXECUTE FUNCTION "auction_protect_dataset_revision"();


-- Require readiness for the exact selected format.

CREATE FUNCTION "auction_require_format_dataset_readiness"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  d public."AuctionDataset"%ROWTYPE;
BEGIN
  IF NEW."format" IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO d
  FROM public."AuctionDataset"
  WHERE "id" = NEW."datasetId"
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Selected dataset does not exist'
      USING ERRCODE = '23503';
  END IF;

  IF d."verifiedAt" IS NULL
     OR d."contentDigest" IS NULL
  THEN
    RAISE EXCEPTION
      'Selected dataset is not published'
      USING ERRCODE = '23514';
  END IF;

  IF NOT (
    CASE NEW."format"
      WHEN 'FRESH_SQUAD'
        THEN d."freshSquadReady"
      WHEN 'OFFICIAL_RETENTION'
        THEN d."officialRetentionReady"
      WHEN 'CUSTOM_RETENTION'
        THEN d."customRetentionReady"
      ELSE FALSE
    END
  ) THEN
    RAISE EXCEPTION
      'Dataset is not ready for selected auction format'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "Auction_require_dataset_readiness"
BEFORE INSERT
ON public."Auction"
FOR EACH ROW
EXECUTE FUNCTION "auction_require_format_dataset_readiness"();


CREATE FUNCTION public.auction_require_draft_pool_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  parent_format public."AuctionFormat";
  parent_status text;
BEGIN
  SELECT "format", "status"::text
  INTO parent_format, parent_status
  FROM public."Auction"
  WHERE "id" = NEW."auctionId"
  FOR UPDATE;

  IF parent_format IS NULL THEN
    RETURN NEW;
  END IF;

  IF parent_status IS DISTINCT FROM 'DRAFT'
     OR NEW."status"::text IS DISTINCT FROM 'QUEUED'
     OR NEW."teamId" IS NOT NULL
     OR NEW."soldPrice" IS NOT NULL
  THEN
    RAISE EXCEPTION
      'Formatted auction pool must remain in draft state'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionPlayer_require_draft_state"
BEFORE INSERT OR UPDATE
ON public."AuctionPlayer"
FOR EACH ROW
EXECUTE FUNCTION public.auction_require_draft_pool_state();


CREATE FUNCTION public.auction_require_selected_team()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  parent_format public."AuctionFormat";
  selected jsonb;
BEGIN
  SELECT "format", "selectedTeams"
  INTO parent_format, selected
  FROM public."Auction"
  WHERE "id" = NEW."auctionId"
  FOR UPDATE;

  IF parent_format IS NULL THEN
    RETURN NEW;
  END IF;

  IF jsonb_typeof(selected) IS DISTINCT FROM 'array'
     OR NOT COALESCE(
       selected @> jsonb_build_array(NEW."teamCode"),
       false
     )
  THEN
    RAISE EXCEPTION
      'Team is not selected for this auction'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionTeam_require_selected_team"
BEFORE INSERT OR UPDATE
ON public."AuctionTeam"
FOR EACH ROW
EXECUTE FUNCTION public.auction_require_selected_team();


CREATE FUNCTION public.auction_protect_foundation_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF NEW."format" IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW."status"::text IS DISTINCT FROM 'DRAFT'
     OR NEW."phase"::text IS DISTINCT FROM 'IDLE'
  THEN
    RAISE EXCEPTION
      'Formatted auction activation is not implemented'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."selectedTeams" IS NOT NULL
     AND jsonb_typeof(NEW."selectedTeams")
         IS DISTINCT FROM 'array'
  THEN
    RAISE EXCEPTION
      'Selected teams must be a JSON array'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW."selectedTeams"
       IS DISTINCT FROM OLD."selectedTeams"
       AND EXISTS (
         SELECT 1
         FROM public."AuctionTeam"
         WHERE "auctionId" = OLD."id"
       )
    THEN
      RAISE EXCEPTION
        'Team selection is locked after initialization'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "Auction_protect_foundation_lifecycle"
BEFORE INSERT OR UPDATE
ON public."Auction"
FOR EACH ROW
EXECUTE FUNCTION public.auction_protect_foundation_lifecycle();
