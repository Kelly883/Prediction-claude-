import { NextRequest, NextResponse } from 'next/server';
import { verifyPaystackSignature, handleVerifiedWebhook } from '@/lib/payments';
import { extractReusableAuthorization } from '@/lib/providers/paystack';
import { errorResponse } from '@/lib/rbac';
import { writeAudit } from '@/lib/audit';
import { checkRateLimit, publicLimiter, getClientIp } from '@/lib/ratelimit';
import { getRequestId } from '@/lib/request-id';
import { recordWebhookEvent, markWebhookProcessed, markWebhookFailed } from '@/lib/webhook-inbox';
import { handleProviderReversal } from '@/lib/payment-reversals';

export const runtime = 'nodejs';

// Signature is computed over the exact raw request bytes, so this handler
// reads req.text() FIRST and never calls req.json() before verifying —
// re-serializing a parsed body can produce different bytes (key order,
// whitespace) and silently break signature verification.
export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  let inboxId: string | null = null;
  try {
    const declaredLength = Number(req.headers.get('content-length') ?? 0);
    if (declaredLength > 256 * 1024) {
      return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
    }
    const rawBody = await req.text();
    if (rawBody.length > 256 * 1024) {
      return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
    }
    const signature = req.headers.get('x-paystack-signature');

    if (!verifyPaystackSignature(rawBody, signature)) {
      if (await checkRateLimit(publicLimiter, [getClientIp(req), 'webhook-rejected'])) await writeAudit({
        action: 'payment.webhook_rejected',
        metadata: { provider: 'paystack', reason: 'invalid_signature', requestId },
      });
      return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
    }

    const body = JSON.parse(rawBody);
    await writeAudit({
      action: 'payment.webhook_received',
      metadata: { provider: 'paystack', event: body.event, reference: body.data?.reference, requestId },
    });

    inboxId = await recordWebhookEvent({
      provider: 'paystack',
      eventType: String(body.event ?? 'unknown'),
      reference: body.data?.reference ?? body.data?.transaction_reference ?? null,
      providerTransactionId: body.data?.id ?? null,
      payload: body,
    });

    // Refunds/disputes must revoke entitlement, never ack-and-ignore.
    const reversalKind =
      body.event === 'refund.processed' ? 'refunded'
      : body.event === 'dispute.create' || body.event === 'charge.dispute.create' ? 'disputed'
      : null;
    if (reversalKind) {
      const reference = body.data?.reference ?? body.data?.transaction_reference ?? body.data?.transaction?.reference;
      if (reference) {
        await handleProviderReversal({ providerReference: reference, kind: reversalKind as any, provider: 'paystack', rawPayload: body });
      }
      await markWebhookProcessed(inboxId);
      return NextResponse.json({ received: true });
    }

    if (body.event !== 'charge.success') {
      await markWebhookProcessed(inboxId);
      const res = NextResponse.json({ received: true });
      res.headers.set('x-request-id', requestId);
      return res;
    }

    const customerEmail = body.data?.customer?.email ?? null;

    const result = await handleVerifiedWebhook({
      providerReference: body.data.reference,
      status: body.data.status === 'success' ? 'success' : 'failed',
      amountPaid: body.data.amount / 100, // Paystack sends kobo
      currencyPaid: body.data.currency,
      customerEmail,
      rawPayload: body,
      renewalToken: extractReusableAuthorization(body),
      providerTransactionId: body.data?.id,
    });

    await writeAudit({
      action: 'payment.webhook_processed',
      targetId: (result as any)?.id ?? body.data.reference,
      metadata: {
        provider: 'paystack',
        reference: body.data.reference,
        status: body.data.status,
        amount: body.data.amount,
        currency: body.data.currency,
        customerEmail,
      },
    });

    await markWebhookProcessed(inboxId);
    const res = NextResponse.json(result);
    res.headers.set('x-request-id', requestId);
    return res;
  } catch (err) {
    await markWebhookFailed(inboxId, err);
    // Unknown reference: recorded in the inbox for investigation; ack so
    // the provider does not retry for days and flood audit logs.
    if ((err as Error).message === 'Unknown transaction reference') {
      return NextResponse.json({ received: true, unknownReference: true });
    }
    await writeAudit({
      action: 'payment.webhook_error',
      metadata: { provider: 'paystack', error: (err as Error).message, requestId },
    });
    return errorResponse(err);
  }
}
