\set ON_ERROR_STOP on

SELECT (
    current_database() LIKE 'cp20_guard_fixture_%'
    AND current_setting('data_directory') = :'expected_data'
    AND (pg_control_system()).system_identifier::text = :'expected_system'
    AND current_setting('listen_addresses') = ''
    AND EXISTS (
        SELECT 1 FROM public.cp20_disposable_fixture_marker
        WHERE system_id = :'expected_system'
    )
) AS fixture_ok \gset

\if :fixture_ok
\else
SELECT 1 / 0;
\endif

BEGIN;

CREATE FUNCTION pg_temp.u(n integer)
RETURNS uuid
LANGUAGE sql IMMUTABLE
AS $$
    SELECT (
        '00000000-0000-4000-8000-' ||
        lpad(n::text, 12, '0')
    )::uuid
$$;

CREATE FUNCTION pg_temp.reject_test(label text, command text)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    BEGIN
        EXECUTE command;
        SET CONSTRAINTS ALL IMMEDIATE;

        RAISE EXCEPTION 'Expected rejection did not occur: %', label;
    EXCEPTION
        WHEN check_violation THEN
            RAISE NOTICE 'PASS rejection: %', label;
    END;

    SET CONSTRAINTS ALL DEFERRED;
END;
$$;

INSERT INTO public."Auction"
("id", "format", "mode", "status", "phase")
VALUES
(pg_temp.u(1), 'FRESH_SQUAD', 'EXISTING_LEAGUE', 'ACTIVE', 'BIDDING');

INSERT INTO public."AuctionTeam"
("id", "auctionId", "ownerUserId")
VALUES
(pg_temp.u(2), pg_temp.u(1), pg_temp.u(102)),
(pg_temp.u(3), pg_temp.u(1), pg_temp.u(103));

INSERT INTO public."AuctionPlayer"
("id", "auctionId", "status", "basePrice")
SELECT pg_temp.u(n), pg_temp.u(1), 'UNSOLD', 50
FROM generate_series(11,14) n;

SELECT pg_temp.reject_test('existing staged round fence', $q$
    INSERT INTO public."ReauctionRound"
    ("id","auctionId","roundNumber","updatedAt")
    VALUES (pg_temp.u(21),pg_temp.u(1),1,'2026-01-01')
$q$);

SELECT pg_temp.reject_test('existing staged attempt fence', $q$
    DELETE FROM public."ReauctionAttempt" WHERE false
$q$);

SELECT pg_temp.reject_test('existing staged request fence', $q$
    DELETE FROM public."ReauctionRequest" WHERE false
$q$);

-- Test-only bypass inside the synthetic fixture transaction.
-- All changes, including the bypass, are rolled back below.
-- Never execute these statements against the full-schema databases.

ALTER TABLE public."ReauctionRound"
DISABLE TRIGGER "ReauctionRound_staged_write_fence";

ALTER TABLE public."ReauctionAttempt"
DISABLE TRIGGER "ReauctionAttempt_staged_write_fence";

ALTER TABLE public."ReauctionRequest"
DISABLE TRIGGER "ReauctionRequest_staged_write_fence";

ALTER TABLE public."Bid"
DROP CONSTRAINT "Bid_reauction_staged_write_fence";

INSERT INTO public."ReauctionRound"
("id","auctionId","roundNumber","createdAt","updatedAt")
VALUES
(pg_temp.u(21),pg_temp.u(1),1,'2026-01-01','2026-01-01');

SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

INSERT INTO public."ReauctionRequest"
("id","auctionId","roundId","auctionPlayerId","teamId","createdAt","updatedAt")
VALUES
(pg_temp.u(31),pg_temp.u(1),pg_temp.u(21),pg_temp.u(11),
 pg_temp.u(2),'2026-01-01','2026-01-01');

UPDATE public."ReauctionRequest"
SET "withdrawnAt" = '2026-01-01 00:00:05'
WHERE "id" = pg_temp.u(31);

UPDATE public."ReauctionRequest"
SET "withdrawnAt" = NULL
WHERE "id" = pg_temp.u(31);

SELECT pg_temp.reject_test('request identity mutation', $q$
    UPDATE public."ReauctionRequest"
    SET "teamId" = pg_temp.u(3)
    WHERE "id" = pg_temp.u(31)
$q$);

SELECT pg_temp.reject_test('request deletion', $q$
    DELETE FROM public."ReauctionRequest"
    WHERE "id" = pg_temp.u(31)
$q$);

SELECT pg_temp.reject_test('second unfinished round', $q$
    INSERT INTO public."ReauctionRound"
    ("id","auctionId","roundNumber","createdAt","updatedAt")
    VALUES (pg_temp.u(22),pg_temp.u(1),2,'2026-01-01','2026-01-01')
$q$);

SELECT pg_temp.reject_test('draft cannot commit attempts', $q$
    INSERT INTO public."ReauctionAttempt"
    ("id","auctionId","roundId","auctionPlayerId","queueOrder",
     "basePrice","createdAt","updatedAt")
    VALUES (pg_temp.u(41),pg_temp.u(1),pg_temp.u(21),pg_temp.u(11),
            1,50,'2026-01-01','2026-01-01')
$q$);

UPDATE public."ReauctionRound"
SET "status" = 'CANCELLED',
    "completedAt" = '2026-01-01 00:00:10'
WHERE "id" = pg_temp.u(21);

SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

SELECT pg_temp.reject_test('cancelled round reopening', $q$
    UPDATE public."ReauctionRound"
    SET "status" = 'DRAFT',"completedAt" = NULL
    WHERE "id" = pg_temp.u(21)
$q$);

SELECT pg_temp.reject_test('cancelled request mutation', $q$
    UPDATE public."ReauctionRequest"
    SET "withdrawnAt" = '2026-01-01 00:00:20'
    WHERE "id" = pg_temp.u(31)
$q$);

INSERT INTO public."ReauctionRound"
("id","auctionId","roundNumber","createdAt","updatedAt")
VALUES
(pg_temp.u(22),pg_temp.u(1),2,
 '2026-01-01 00:00:20','2026-01-01 00:00:20');

INSERT INTO public."ReauctionAttempt"
("id","auctionId","roundId","auctionPlayerId","queueOrder",
 "basePrice","createdAt","updatedAt")
VALUES
(pg_temp.u(41),pg_temp.u(1),pg_temp.u(22),pg_temp.u(11),
 1,50,'2026-01-01 00:00:25','2026-01-01 00:00:25'),
(pg_temp.u(42),pg_temp.u(1),pg_temp.u(22),pg_temp.u(12),
 2,50,'2026-01-01 00:00:25','2026-01-01 00:00:25');

UPDATE public."ReauctionRound"
SET "status" = 'FINALIZED',
    "finalizedAt" = '2026-01-01 00:00:30'
WHERE "id" = pg_temp.u(22);

SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

SELECT pg_temp.reject_test('finalized queue mutation', $q$
    UPDATE public."ReauctionAttempt"
    SET "basePrice" = 75
    WHERE "id" = pg_temp.u(41)
$q$);

SELECT pg_temp.reject_test('finalized attempt deletion', $q$
    DELETE FROM public."ReauctionAttempt"
    WHERE "id" = pg_temp.u(41)
$q$);

SELECT pg_temp.reject_test('out-of-order activation', $q$
    UPDATE public."ReauctionAttempt"
    SET "status" = 'LIVE',
        "biddingStartedAt" = '2026-01-01 00:01:00',
        "biddingEndsAt" = '2026-01-01 00:01:30'
    WHERE "id" = pg_temp.u(42)
$q$);

SELECT pg_temp.reject_test('premature parent final review', $q$
    UPDATE public."Auction"
    SET "phase" = 'FINAL_REVIEW'
    WHERE "id" = pg_temp.u(1)
$q$);

UPDATE public."ReauctionRound"
SET "status" = 'ACTIVE',
    "startedAt" = '2026-01-01 00:01:00'
WHERE "id" = pg_temp.u(22);

UPDATE public."ReauctionAttempt"
SET "status" = 'LIVE',
    "biddingStartedAt" = '2026-01-01 00:01:00',
    "biddingEndsAt" = '2026-01-01 00:01:30'
WHERE "id" = pg_temp.u(41);

SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

UPDATE public."ReauctionAttempt"
SET "biddingEndsAt" = '2026-01-01 00:01:40'
WHERE "id" = pg_temp.u(41);

INSERT INTO public."Bid"
("id","auctionId","auctionPlayerId","teamId",
 "amount","status","createdAt","reauctionAttemptId")
VALUES
(pg_temp.u(51),pg_temp.u(1),pg_temp.u(11),pg_temp.u(2),
 100,'VALID','2026-01-01 00:01:10',pg_temp.u(41));

SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

SELECT pg_temp.reject_test('bid history mutation', $q$
    UPDATE public."Bid" SET "amount" = 150
    WHERE "id" = pg_temp.u(51)
$q$);

SELECT pg_temp.reject_test('bid history deletion', $q$
    DELETE FROM public."Bid" WHERE "id" = pg_temp.u(51)
$q$);

SELECT pg_temp.reject_test('winning bid cannot settle unsold', $q$
    UPDATE public."ReauctionAttempt"
    SET "status" = 'UNSOLD',
        "completedAt" = '2026-01-01 00:01:40'
    WHERE "id" = pg_temp.u(41)
$q$);

SELECT pg_temp.reject_test('incorrect winning amount', $q$
    UPDATE public."ReauctionAttempt"
    SET "status" = 'SOLD',"teamId" = pg_temp.u(2),
        "soldPrice" = 90,
        "completedAt" = '2026-01-01 00:01:40'
    WHERE "id" = pg_temp.u(41)
$q$);

UPDATE public."ReauctionAttempt"
SET "status" = 'SOLD',"teamId" = pg_temp.u(2),
    "soldPrice" = 100,
    "completedAt" = '2026-01-01 00:01:40'
WHERE "id" = pg_temp.u(41);

UPDATE public."ReauctionAttempt"
SET "status" = 'LIVE',
    "biddingStartedAt" = '2026-01-01 00:01:41',
    "biddingEndsAt" = '2026-01-01 00:02:11'
WHERE "id" = pg_temp.u(42);

SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

UPDATE public."ReauctionAttempt"
SET "status" = 'UNSOLD',
    "completedAt" = '2026-01-01 00:02:11'
WHERE "id" = pg_temp.u(42);

UPDATE public."ReauctionRound"
SET "status" = 'COMPLETED',
    "completedAt" = '2026-01-01 00:02:11'
WHERE "id" = pg_temp.u(22);

SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

SELECT pg_temp.reject_test('completed round mutation', $q$
    UPDATE public."ReauctionRound"
    SET "completedAt" = '2026-01-01 00:03:00'
    WHERE "id" = pg_temp.u(22)
$q$);

INSERT INTO public."ReauctionRound"
("id","auctionId","roundNumber","createdAt","updatedAt")
VALUES
(pg_temp.u(23),pg_temp.u(1),3,
 '2026-01-01 00:03:00','2026-01-01 00:03:00');

INSERT INTO public."ReauctionAttempt"
("id","auctionId","roundId","auctionPlayerId","queueOrder",
 "basePrice","createdAt","updatedAt")
VALUES
(pg_temp.u(43),pg_temp.u(1),pg_temp.u(23),pg_temp.u(13),
 1,50,'2026-01-01 00:03:10','2026-01-01 00:03:10'),
(pg_temp.u(44),pg_temp.u(1),pg_temp.u(23),pg_temp.u(14),
 2,50,'2026-01-01 00:03:10','2026-01-01 00:03:10');

UPDATE public."ReauctionRound"
SET "status" = 'FINALIZED',
    "finalizedAt" = '2026-01-01 00:03:20'
WHERE "id" = pg_temp.u(23);

SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

SELECT pg_temp.reject_test('premature omission', $q$
    UPDATE public."ReauctionAttempt"
    SET "status" = 'NOT_AUCTIONED'
    WHERE "id" = pg_temp.u(43)
$q$);

UPDATE public."AuctionTeam"
SET "squadCompletedAt" = '2026-01-01 00:03:30',
    "squadCompletionSource" = 'DECLARE'
WHERE "auctionId" = pg_temp.u(1);

UPDATE public."ReauctionAttempt"
SET "status" = 'NOT_AUCTIONED'
WHERE "roundId" = pg_temp.u(23);

UPDATE public."ReauctionRound"
SET "status" = 'COMPLETED',
    "completedAt" = '2026-01-01 00:03:30'
WHERE "id" = pg_temp.u(23);

UPDATE public."Auction"
SET "phase" = 'FINAL_REVIEW',
    "finalReviewStartedAt" = '2026-01-01 00:03:30',
    "finalReviewEndsAt" = '2026-01-01 00:04:30'
WHERE "id" = pg_temp.u(1);

SET CONSTRAINTS ALL IMMEDIATE;

DO $$
BEGIN
    IF (SELECT count(*) FROM public."ReauctionRound") <> 3
        OR (SELECT count(*) FROM public."ReauctionAttempt"
            WHERE "status" = 'NOT_AUCTIONED') <> 2
        OR (SELECT count(*) FROM public."ReauctionRequest") <> 1
        OR (SELECT count(*) FROM public."Bid"
            WHERE "reauctionAttemptId" IS NOT NULL) <> 1
    THEN
        RAISE EXCEPTION 'Unexpected historical result';
    END IF;

    RAISE NOTICE 'PASS complete draft, live and unstarted terminal lifecycles';
END;
$$;

ROLLBACK;

DO $$
BEGIN
    IF (
        SELECT count(*)
        FROM pg_trigger
        WHERE tgname IN (
            'ReauctionRound_staged_write_fence',
            'ReauctionAttempt_staged_write_fence',
            'ReauctionRequest_staged_write_fence'
        )
        AND tgenabled = 'O'
    ) <> 3 OR NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'Bid_reauction_staged_write_fence'
          AND convalidated
    ) OR EXISTS (
        SELECT 1 FROM public."ReauctionRound"
    ) THEN
        RAISE EXCEPTION 'Fixture rollback integrity failed';
    END IF;

    RAISE NOTICE 'PASS staged fences restored and fixture data removed';
END;
$$;
