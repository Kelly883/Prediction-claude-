import { logger } from './logger';

/**
 * Optional operational alerting. If ALERT_WEBHOOK_URL is set (e.g. a Slack/
 * Discord/generic webhook), failures are POSTed there; otherwise they are
 * only structured-logged. Never include secrets or personal data.
 * For full error tracking, set SENTRY_DSN and install @sentry/nextjs per
 * docs/production-operations.md — the app runs normally without it.
 */
export async function reportOperationalFailure(event: string, detail: Record<string, unknown> = {}): Promise<void> {
  const safe = { event, ...detail, at: new Date().toISOString() };
  logger.error(event, safe);
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: `[PredictPro] ${event}: ${JSON.stringify(detail).slice(0, 500)}` }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Alerting must never break the caller.
  }
}

/** Wrap a cron handler body: log + alert on failure, then rethrow. */
export async function withCronMonitoring<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const started = Date.now();
  try {
    const result = await fn();
    logger.info('cron.completed', { cron: name, durationMs: Date.now() - started });
    return result;
  } catch (err) {
    await reportOperationalFailure('cron.failed', {
      cron: name,
      durationMs: Date.now() - started,
      error: err instanceof Error ? err.message.slice(0, 300) : 'unknown',
    });
    throw err;
  }
}
