import { NextRequest, NextResponse } from 'next/server';
import { verifyFlutterwaveSignature, handleVerifiedWebhook } from '@/lib/payments';
import { extractReusableToken, flutterwaveVerifyTransaction } from '@/lib/providers/flutterwave';
import { errorResponse } from '@/lib/rbac';
import { writeAudit } from '@/lib/audit';
import { checkRateLimit, publicLimiter, getClientIp } from '@/lib/ratelimit';
import { recordWebhookEvent, markWebhookProcessed, markWebhookFailed } from '@/lib/webhook-inbox';
import { handleProviderReversal } from '@/lib/payment-reversals';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  let inboxId: string | null = null;
  try {
    const declaredLength = Number(req.headers.get('content-length') ?? 0);
    if (declaredLength > 256 * 1024) {
      return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
    }
    const hash = req.headers.get('verif-hash');
    if (!verifyFlutterwaveSignature(hash)) {
      if (await checkRateLimit(publicLimiter, [getClientIp(req), 'webhook-rejected'])) await writeAudit({
        action: 'payment.webhook_rejected',
        metadata: { provider: 'flutterwave', reason: 'invalid_signature' },
      });
      return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
    }

    const rawBody = await req.text();
    if (rawBody.length > 256 * 1024) {
      return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
    }
    const body = JSON.parse(rawBody);

    await writeAudit({
      action: 'payment.webhook_received',
      metadata: { provider: 'flutterwave', event: body.event, txRef: body.data?.tx_ref, txId: body.data?.id },
    });

    inboxId = await recordWebhookEvent({
      provider: 'flutterwave',
      eventType: String(body.event ?? 'unknown'),
      reference: body.data?.tx_ref ?? null,
      providerTransactionId: body.data?.id ?? null,
      payload: body,
    });

    const reversalKind =
      body.event === 'charge.refunded' || body.data?.status === 'refunded' ? 'refunded'
      : body.data?.status === 'reversed' ? 'reversed'
      : body.event === 'charge.disputed' ? 'disputed'
      : null;
    if (reversalKind && body.data?.tx_ref) {
      await handleProviderReversal({ providerReference: body.data.tx_ref, kind: reversalKind as any, provider: 'flutterwave', rawPayload: body });
      await markWebhookProcessed(inboxId);
      return NextResponse.json({ received: true });
    }

    if (body.event !== 'charge.completed') {
      await markWebhookProcessed(inboxId);
      return NextResponse.json({ received: true });
    }

    const txRef = body.data?.tx_ref;
    const txId = body.data?.id;

    if (!txRef) {
      await writeAudit({
        action: 'payment.webhook_error',
        metadata: { provider: 'flutterwave', reason: 'missing_tx_ref' },
      });
      return NextResponse.json({ error: 'Missing transaction reference' }, { status: 400 });
    }

    // Independent API verification with Flutterwave to prevent webhook forgery/tampering
    const verification = await flutterwaveVerifyTransaction({
      id: txId,
      txRef,
    });

    if (!verification.verified || verification.status !== 'successful') {
      // Distinguish a CONCLUSIVE terminal failure from an inconclusive or
      // still-pending verification. Only the former may mark the transaction
      // failed. An inconclusive result (provider 5xx/timeout/malformed body)
      // or a pending status proves nothing about whether the customer paid;
      // marking it failed here is terminal and strands a paying customer
      // with no recovery path. Leave the transaction pending (503 for inconclusive verification so
      // Flutterwave retries; 202 for a conclusive-but-unsettled record);
      // manual verification can also recover it in the meantime.
      const conclusive = verification.conclusive !== false;
      const terminalFailureStatuses = ['failed', 'cancelled', 'abandoned'];
      const isTerminalFailure = conclusive && terminalFailureStatuses.includes(verification.status);

      await writeAudit({
        action: isTerminalFailure
          ? 'payment.webhook_verification_failed'
          : 'payment.webhook_verification_inconclusive',
        targetId: txRef,
        metadata: {
          provider: 'flutterwave',
          txId,
          txRef,
          status: verification.status,
          conclusive,
        },
      });

      // INCONCLUSIVE (network/timeout/5xx/malformed/partial record): we do NOT
      // know whether the charge happened. Marking the transaction failed here
      // would be terminal and would permanently block a later successful webhook
      // (handleVerifiedWebhook no-ops on failed for ordinary delivery). Ask
      // Flutterwave to retry instead, leaving the transaction pending.
      if (!verification.verified) {
        return NextResponse.json(
          { error: 'Transaction verification temporarily unavailable' },
          { status: 503 },
        );
      }

      // Conclusive record with a non-success status. Only an explicit terminal
      // failure is persisted as failed; pending/other statuses stay pending so a
      // later delivery can settle them.
      if (!isTerminalFailure) {
        return NextResponse.json(
          { received: true, status: verification.status },
          { status: 202 },
        );
      }

      await handleVerifiedWebhook({
        providerReference: txRef,
        status: 'failed',
        amountPaid: verification.amount,
        currencyPaid: verification.currency,
        customerEmail: verification.customerEmail,
        rawPayload: { webhook: body, verification: verification.raw },
        providerTransactionId: verification.providerTransactionId ?? txId,
      }).catch(() => {});

      return NextResponse.json({ error: 'Transaction verification failed' }, { status: 400 });
    }

    const result = await handleVerifiedWebhook({
      providerReference: verification.txRef || txRef,
      status: 'success',
      amountPaid: verification.amount,
      currencyPaid: verification.currency,
      customerEmail: verification.customerEmail,
      rawPayload: { webhook: body, verification: verification.raw },
      renewalToken: verification.reusableToken ?? extractReusableToken(body),
      providerTransactionId: verification.providerTransactionId ?? txId,
    });

    await writeAudit({
      action: 'payment.webhook_processed',
      targetId: (result as any)?.id ?? txRef,
      metadata: {
        provider: 'flutterwave',
        txRef,
        txId,
        status: 'success',
        amount: verification.amount,
        currency: verification.currency,
        customerEmail: verification.customerEmail,
      },
    });

    await markWebhookProcessed(inboxId);
    return NextResponse.json(result);
  } catch (err) {
    await markWebhookFailed(inboxId, err);
    if ((err as Error).message === 'Unknown transaction reference') {
      return NextResponse.json({ received: true, unknownReference: true });
    }
    await writeAudit({
      action: 'payment.webhook_error',
      metadata: { provider: 'flutterwave', error: (err as Error).message },
    });
    return errorResponse(err);
  }
}
