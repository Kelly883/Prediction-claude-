import crypto from 'crypto';
import { prisma } from './prisma';
import { sanitizeRawPayload } from './payments';

/**
 * Durable webhook inbox: every authenticated provider event is persisted
 * before processing so unknown references, refund/dispute events, and
 * processing crashes leave a replayable record instead of vanishing once
 * provider retries exhaust. Best-effort: inbox failure never blocks the
 * payment path itself (transaction-state idempotency remains authoritative).
 */
export async function recordWebhookEvent(params: {
  provider: 'paystack' | 'flutterwave';
  eventType: string;
  reference?: string | null;
  providerTransactionId?: string | number | null;
  payload: unknown;
}): Promise<string | null> {
  try {
    const db: any = prisma as any;
    if (!db.webhookEvent?.upsert) return null;
    const payloadHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(params.payload ?? {}))
      .digest('hex')
      .slice(0, 16);
    const eventKey = [
      params.provider,
      params.eventType,
      params.reference ?? 'unknown',
      params.providerTransactionId ?? payloadHash,
    ].join(':');
    const row = await db.webhookEvent.upsert({
      where: { eventKey },
      create: {
        provider: params.provider,
        eventKey,
        eventType: params.eventType,
        reference: params.reference ?? null,
        payload: sanitizeRawPayload(params.payload) as any,
        attempts: 1,
      },
      update: { attempts: { increment: 1 } },
    });
    return row.id as string;
  } catch {
    return null;
  }
}

export async function markWebhookProcessed(id: string | null): Promise<void> {
  if (!id) return;
  try {
    await (prisma as any).webhookEvent?.update({
      where: { id },
      data: { processedAt: new Date(), lastError: null },
    });
  } catch {}
}

export async function markWebhookFailed(id: string | null, error: unknown): Promise<void> {
  if (!id) return;
  try {
    await (prisma as any).webhookEvent?.update({
      where: { id },
      data: { lastError: String((error as Error)?.message ?? error).slice(0, 500) },
    });
  } catch {}
}
