import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireUser, errorResponse, ApiError } from '@/lib/rbac';
import { requireSameOrigin, requireCsrf } from '@/lib/csrf';
import { handleVerifiedWebhook } from '@/lib/payments';
import { paystackVerifyTransaction } from '@/lib/providers/paystack';
import { flutterwaveVerifyTransaction } from '@/lib/providers/flutterwave';
import { getRequestId } from '@/lib/request-id';
import { writeAudit } from '@/lib/audit';
import { checkRateLimit, paymentLimiter, getClientIp } from '@/lib/ratelimit';

export const runtime = 'nodejs';

function isSuccessStatus(status: string): boolean {
  return status === 'success' || status === 'successful';
}

export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    requireSameOrigin(req);
    requireCsrf(req);
    const user = await requireUser(req);
    // Live provider verification per request: rate-limit to prevent
    // hammering provider APIs / probing references.
    if (!(await checkRateLimit(paymentLimiter, [getClientIp(req), `user:${user.sub}`]))) {
      return NextResponse.json({ error: 'Too many requests, try again shortly' }, { status: 429 });
    }
    const body = await req.json();
    const { reference, provider } = body;

    if (!reference || !provider) {
      throw new ApiError(400, 'reference and provider are required');
    }

    const tx = await prisma.transaction.findUnique({
      where: { providerReference: reference },
      include: { plan: true },
    });

    if (!tx) {
      throw new ApiError(404, 'Transaction not found');
    }

    if (tx.userId !== user.sub) {
      throw new ApiError(403, 'Not authorized to verify this transaction');
    }

    // The provider must match the one the transaction was created with; otherwise
    // a caller could probe a reference against the wrong provider's API.
    if (tx.provider && provider !== tx.provider) {
      throw new ApiError(400, 'Provider does not match transaction');
    }

    const dbUser = await prisma.user.findUnique({ where: { id: user.sub } });
    if (!dbUser) {
      throw new ApiError(404, 'User not found');
    }

    if (tx.status === 'success') {
      return NextResponse.json({ status: 'success', message: 'Payment already confirmed', transactionId: tx.id });
    }

    if (tx.status === 'failed' || tx.status === 'cancelled') {
      throw new ApiError(400, `Transaction already marked as ${tx.status}. Please contact support if you were charged.`);
    }

    let verification: { verified: boolean; conclusive?: boolean; status: string; amount: number; currency: string; customerEmail?: string; reusableToken?: string | null; reusableAuthorization?: string | null; providerTransactionId?: string | null; raw: unknown };

    if (provider === 'paystack') {
      verification = await paystackVerifyTransaction({ reference });
    } else if (provider === 'flutterwave') {
      // P-01: use the exact original provider reference (e.g. "pp_<uuid>")
      // that was sent as tx_ref at initialization. Stripping or reconstructing
      // it makes Flutterwave look up a reference that was never registered.
      verification = await flutterwaveVerifyTransaction({ txRef: tx.providerReference });
    } else {
      throw new ApiError(400, 'Unsupported provider');
    }

    if (!verification.verified || !isSuccessStatus(verification.status)) {
      const inconclusive =
        verification.conclusive === false ||
        !['failed', 'cancelled', 'abandoned', 'reversed'].includes(verification.status);
      await writeAudit({
        actorId: user.sub,
        action: inconclusive ? 'payment.manual_verify_inconclusive' : 'payment.manual_verify_failed',
        targetId: tx.id,
        metadata: { provider, reference, status: verification.status, conclusive: verification.conclusive },
      });
      // Inconclusive/pending verification must not fail the transaction —
      // it stays pending so a later webhook or retry can still confirm it.
      if (inconclusive) {
        throw new ApiError(503, 'Payment is still being confirmed with the provider. Please try again shortly.');
      }
      throw new ApiError(400, 'Payment verification failed with provider');
    }

    const amountMatches = Number(tx.amount).toFixed(2) === verification.amount.toFixed(2);
    const currencyMatches = tx.currency === verification.currency;
    const userMatches = !verification.customerEmail || !dbUser.email || verification.customerEmail.toLowerCase().trim() === dbUser.email.toLowerCase().trim();

    if (!amountMatches || !currencyMatches || !userMatches) {
      await writeAudit({
        actorId: user.sub,
        action: 'payment.manual_verify_mismatch',
        targetId: tx.id,
        metadata: { provider, reference, amountMatches, currencyMatches, userMatches },
      });
      throw new ApiError(400, 'Transaction verification mismatch (amount, currency, or customer). Please contact support if you were charged.');
    }

    const result = await handleVerifiedWebhook({
      providerReference: reference,
      status: 'success',
      amountPaid: verification.amount,
      currencyPaid: verification.currency,
      customerEmail: verification.customerEmail,
      rawPayload: { manualVerification: true, provider, verification: verification.raw },
      // Paystack returns the reusable token as `reusableAuthorization`,
      // Flutterwave as `reusableToken` — accept either.
      renewalToken: verification.reusableToken ?? verification.reusableAuthorization ?? null,
      providerTransactionId: verification.providerTransactionId ?? null,
    });

    await writeAudit({
      actorId: user.sub,
      action: 'payment.manual_verify_success',
      targetId: (result as any)?.id ?? tx.id,
      metadata: { provider, reference, amount: verification.amount, currency: verification.currency },
    });

    return NextResponse.json({ status: 'success', message: 'Payment verified and subscription activated', transactionId: (result as any)?.id ?? tx.id });
  } catch (err) {
    return errorResponse(err);
  }
}
