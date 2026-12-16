-- Payment production readiness.
-- New transaction states for refunds/reversals/disputes.
ALTER TYPE "TransactionStatus" ADD VALUE IF NOT EXISTS 'refunded';
ALTER TYPE "TransactionStatus" ADD VALUE IF NOT EXISTS 'reversed';
ALTER TYPE "TransactionStatus" ADD VALUE IF NOT EXISTS 'disputed';

-- Auto-renew consent evidence; new subscriptions default to no auto-renew.
ALTER TABLE "Subscription" ALTER COLUMN "autoRenew" SET DEFAULT false;
ALTER TABLE "Subscription" ADD COLUMN IF NOT EXISTS "autoRenewConsentAt" TIMESTAMP(3);
ALTER TABLE "Subscription" ADD COLUMN IF NOT EXISTS "autoRenewTermsVersion" TEXT;

-- Checkout reuse + consent captured at initialization; wider FX precision.
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "checkoutUrl" TEXT;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "autoRenewConsent" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Transaction" ALTER COLUMN "fxRateUsed" TYPE DECIMAL(18,10);

-- Durable webhook inbox.
CREATE TABLE IF NOT EXISTS "WebhookEvent" (
  "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "provider" "PaymentProvider" NOT NULL,
  "eventKey" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "reference" TEXT,
  "payload" JSONB NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processedAt" TIMESTAMP(3),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  CONSTRAINT "WebhookEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "WebhookEvent_eventKey_key" ON "WebhookEvent"("eventKey");
CREATE INDEX IF NOT EXISTS "WebhookEvent_processedAt_receivedAt_idx" ON "WebhookEvent"("processedAt", "receivedAt");
CREATE INDEX IF NOT EXISTS "WebhookEvent_reference_idx" ON "WebhookEvent"("reference");

-- Dedupe duplicate active subscriptions before the partial unique index:
-- keep the one with the latest endAt per user, expire the rest and stop
-- their auto-renewal so cron can never double-charge.
UPDATE "Subscription" s
SET "status" = 'expired', "autoRenew" = false, "renewalAuthCode" = NULL
WHERE s."status" = 'active'
  AND EXISTS (
    SELECT 1 FROM "Subscription" o
    WHERE o."userId" = s."userId" AND o."status" = 'active'
      AND (o."endAt" > s."endAt" OR (o."endAt" = s."endAt" AND o."id" > s."id"))
  );
CREATE UNIQUE INDEX IF NOT EXISTS "Subscription_one_active_per_user"
  ON "Subscription"("userId") WHERE "status" = 'active';

-- Money/date sanity at the database level.
ALTER TABLE "Plan" ADD CONSTRAINT "Plan_priceNGN_positive" CHECK ("priceNGN" > 0);
ALTER TABLE "Plan" ADD CONSTRAINT "Plan_durationDays_positive" CHECK ("durationDays" > 0 AND "durationDays" <= 3650);
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_dates_ordered" CHECK ("endAt" > "startAt");
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_renewalAttempts_nonneg" CHECK ("renewalAttempts" >= 0);
