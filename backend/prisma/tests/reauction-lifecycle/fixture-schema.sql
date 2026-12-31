SELECT (
    current_database() LIKE 'cp20_guard_fixture_%'
    AND current_setting('data_directory') = :'expected_data'
    AND (pg_control_system()).system_identifier::text = :'expected_system'
    AND current_setting('listen_addresses') = ''
) AS fixture_ok \gset

\if :fixture_ok
\else
SELECT 1 / 0;
\endif

CREATE TABLE public."Auction" (
    "id" uuid PRIMARY KEY,
    "format" text NOT NULL,
    "mode" text NOT NULL,
    "status" text NOT NULL,
    "phase" text NOT NULL,
    "emergencyPausedAt" timestamp(3),
    "emergencyPauseRemainingMs" integer,
    "emergencyPausePhase" text,
    "emergencyPausePlayerId" uuid,
    "finalReviewStartedAt" timestamp(3),
    "finalReviewEndsAt" timestamp(3),
    "completedAt" timestamp(3)
);

CREATE TABLE public."AuctionTeam" (
    "id" uuid PRIMARY KEY,
    "auctionId" uuid NOT NULL REFERENCES public."Auction"("id"),
    "ownerUserId" uuid,
    "squadCompletedAt" timestamp(3),
    "squadCompletionSource" text,
    UNIQUE ("auctionId", "id")
);

CREATE TABLE public."AuctionPlayer" (
    "id" uuid PRIMARY KEY,
    "auctionId" uuid NOT NULL REFERENCES public."Auction"("id"),
    "status" text NOT NULL,
    "basePrice" numeric(12,2) NOT NULL,
    "soldPrice" numeric(12,2),
    "teamId" uuid
);

CREATE TABLE public."Bid" (
    "id" uuid PRIMARY KEY,
    "auctionId" uuid NOT NULL,
    "auctionPlayerId" uuid NOT NULL,
    "teamId" uuid NOT NULL,
    "amount" numeric(12,2) NOT NULL,
    "status" text NOT NULL,
    "createdAt" timestamp(3) NOT NULL
);

CREATE TABLE public.cp20_disposable_fixture_marker (
    system_id text NOT NULL
);

INSERT INTO public.cp20_disposable_fixture_marker
VALUES (:'expected_system');
