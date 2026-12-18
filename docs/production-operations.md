# PredictPro production operations

## Required Vercel Production environment variables
Startup validation (`lib/env.ts`, run from `instrumentation.ts`) fails closed
in production. The app will 500 on dynamic routes until all are set:

- `APP_URL=https://predictpro.online` (must be https)
- `DATABASE_URL` (pooled) and `DIRECT_URL` (direct, used by migrations)
- `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` (distinct, long random values)
- `CRON_SECRET`, `ADMIN_BOOTSTRAP_SECRET` (each at least 32 characters)
- `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (+ `S3_ENDPOINT` for R2)
- `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`
- `PAYSTACK_SECRET_KEY` (live), `FLUTTERWAVE_SECRET_KEY` (live),
  `FLUTTERWAVE_WEBHOOK_SECRET_HASH`, `PAYMENT_TOKEN_ENCRYPTION_KEY`
  (test payment keys are rejected in production unless
  `PAYMENTS_ALLOW_TEST_KEYS=true` is set deliberately for sandbox testing)

Optional: `RESEND_API_KEY`/`RESEND_FROM_EMAIL` (email), provider API keys,
`GOOGLE_SITE_VERIFICATION`, `BING_SITE_VERIFICATION`, `ALERT_WEBHOOK_URL`,
`NEXT_PUBLIC_SOCIAL_*_URL`. Optional integrations must not crash public routes.

After changing env vars, redeploy — changes do not apply to a running deployment.
Production builds run `prisma migrate deploy` first (see `scripts/vercel-build.mjs`);
preview deployments never migrate.

## Uptime monitoring (external service — not yet configured)
- Monitor `GET https://predictpro.online/api/health` every 1–5 minutes.
- Alert after 2 consecutive non-200 responses; enable recovery notifications.
- `/api/health` returns database status/latency and Redis status
  (`ok`/`degraded`); it exposes no secrets or infrastructure details.
- Also monitor `/` for content availability.

## Error tracking
Structured JSON logs (`lib/logger.ts`) plus optional `ALERT_WEBHOOK_URL`
alerts for cron/operational failures (`lib/monitoring.ts`) are built in.
For full error tracking, create a Sentry project and install
`@sentry/nextjs` following Sentry's Next.js guide, with
`tracesSampleRate` low and PII scrubbing on; never send passwords, tokens,
cookies or payment credentials. This is not yet installed/configured.

## Cron jobs (vercel.json)
renew (02:00 UTC), cleanup (03:00), provider-quota (05:55), daily-analysis
(06:00). All require the cron secret; renewal/cleanup are idempotent by
design (stable references, fencing, advisory locks). Daily-analysis failures
email superadmins; set `ALERT_WEBHOOK_URL` for failure alerts. There is no
dead-man's-switch yet — check Vercel cron logs after deploys.

## Domain / canonical host (manual Vercel steps)
Canonical host is `https://predictpro.online`. In Vercel project Domains:
add `predictpro.online` as primary and `www.predictpro.online` redirecting
to it (308). Verify http→https redirect, then confirm canonical/OG/sitemap
URLs use the apex domain (they derive from `APP_URL`).

## Search engines (manual)
Google Search Console: add domain property `predictpro.online`, verify via
DNS TXT (preferred) or set `GOOGLE_SITE_VERIFICATION` and redeploy; submit
`https://predictpro.online/sitemap.xml`; inspect `/`, `/predictions/today`,
league and guide URLs; monitor coverage/Core Web Vitals weekly.
Bing Webmaster Tools: import from Search Console or verify with
`BING_SITE_VERIFICATION`; submit the same sitemap.

## Backups
See `docs/backup-restore.md`. Owner must confirm provider automated
backups/PITR are enabled and rehearse a restore into a disposable database;
this has not been verified from the repository.

## Prediction settlement policy
Outcomes: `pending`, `won`, `lost`, `void` (postponed/abandoned/cancelled).
Win rate = won / (won + lost); voids are shown in history and counted
separately, never as wins or losses. Settled predictions are immutable;
corrections require a future audited procedure, not silent edits.
