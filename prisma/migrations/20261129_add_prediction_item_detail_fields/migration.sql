-- Add structured match-detail fields to PredictionItem
--
-- Adds nullable columns so existing rows are unaffected, then backfills:
--   1. homeTeam / awayTeam split from `match` on " vs " (whole match -> homeTeam if no "vs")
--   2. kickoffTime defaults to the parent post's scheduledAt
-- All new columns are nullable to keep the migration safe and reversible-friendly.

-- Step 1: Add new columns (nullable)
ALTER TABLE "PredictionItem" ADD COLUMN "homeTeam" TEXT;
ALTER TABLE "PredictionItem" ADD COLUMN "awayTeam" TEXT;
ALTER TABLE "PredictionItem" ADD COLUMN "league" TEXT;
ALTER TABLE "PredictionItem" ADD COLUMN "kickoffTime" TIMESTAMP(3);
ALTER TABLE "PredictionItem" ADD COLUMN "odds" NUMERIC(10, 2);
ALTER TABLE "PredictionItem" ADD COLUMN "analysis" TEXT;

-- Step 2: Backfill homeTeam / awayTeam from `match` where it contains " vs "
UPDATE "PredictionItem"
SET "homeTeam" = trim(split_part("match", ' vs ', 1)),
    "awayTeam" = trim(split_part("match", ' vs ', 2))
WHERE "match" ILIKE '% vs %';

-- Step 3: For items without " vs ", put whole match text into homeTeam
UPDATE "PredictionItem"
SET "homeTeam" = trim("match")
WHERE "homeTeam" IS NULL
  AND "match" IS NOT NULL
  AND "match" NOT ILIKE '% vs %';

-- Step 4: Set kickoffTime = parent post's scheduledAt as fallback
UPDATE "PredictionItem" pi
SET "kickoffTime" = pp."scheduledAt"
FROM "PredictionPost" pp
WHERE pi."postId" = pp."id"
  AND pi."kickoffTime" IS NULL;
