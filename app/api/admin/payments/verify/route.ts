import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requirePermissionWith2FA, errorResponse, ApiError } from '@/lib/rbac';
import { handleVerifiedWebhook } from '@/lib/payments';
import { paystackVerifyTransaction } from '@/lib/providers/paystack';
import { flutterwaveVerifyTransaction } from '@/lib/providers/flutterwave';
import { getRequestId } from '@/lib/request-id';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/permissions';
import { requireSameOrigin, requireCsrf } from '@/lib/csrf';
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
    // Financial mutation: enforces admin permission AND two-factor auth.
    const admin = await requirePermissionWith2FA(req, PERMISSIONS.pages.transactions);
    if (!(await checkRateLimit(paymentLimiter, [getClientIp(req), `admin:${admin.sub}`]))) {
      return NextResponse.json({ error: 'Too many requests, try again shortly' }, { status: 429 });
    }
    const body = await req.json();
    const { reference, provider } = body;
    // Recovery override for paid-but-stuck transactions (verification
    // mismatch, or previously marked failed/cancelled despite a successful
    // charge). Gated by the admin permission + 2FA check above and audited
    // below; never accepted from the user-facing verify endpoint.
    const overrideMismatch = body?.overrideMismatch === true;

    if (!reference || !provider) {
      throw new ApiError(400, 'reference and provider are required');
    }

    const tx = await prisma.transaction.findUnique({
      where: { providerReference: reference },
      include: { plan: true, user: true },
    });

    if (!tx) {
      throw new ApiError(404, 'Transaction not found');
    }

    if (tx.status === 'success') {
      return NextResponse.json({ status: 'success', message: 'Payment already confirmed', transactionId: tx.id });
    }

    if ((tx.status === 'failed' || tx.status === 'cancelled') && !overrideMismatch) {
      throw new ApiError(
        400,
        `Transaction already marked as ${tx.status}. Re-run with overrideMismatch to recover it if the provider confirms a successful charge.`,
      );
    }

    // The provider must match the one the transaction was created with; otherwise
    // a caller could probe a reference against the wrong provider's API.
    if (tx.provider && provider !== tx.provider) {
      throw new ApiError(400, 'Provider does not match this transaction');
    }

    let verification: { verified: boolean; conclusive?: boolean; status: string; amount: number; currency: string; customerEmail?: string; reusableToken?: string | null; reusableAuthorization?: string | null; providerTransactionId?: string | null; raw: unknown };

    if (provider === 'paystack') {
      verification = await paystackVerifyTransaction({ reference });
    } else if (provider === 'flutterwave') {
      // P-01: use the exact original provider reference (e.g. "pp_<uuid>")
      // that was sent as tx_ref at initialization — never strip/reconstruct.
      verification = await flutterwaveVerifyTransaction({ txRef: tx.providerReference });
    } else {
      throw new ApiError(400, 'Unsupported provider');
    }

    if (!verification.verified || !isSuccessStatus(verification.status)) {
      const inconclusive =
        verification.conclusive === false ||
        !['failed', 'cancelled', 'abandoned', 'reversed'].includes(verification.status);
      await writeAudit({
        actorId: admin.sub,
        action: inconclusive ? 'payment.admin_verify_inconclusive' : 'payment.admin_verify_failed',
        targetId: tx.id,
        metadata: { provider, reference, status: verification.status, conclusive: verification.conclusive, overrideMismatch },
      });
      if (inconclusive) {
        throw new ApiError(503, 'Payment verification is inconclusive with the provider. Please try again shortly.');
      }
      throw new ApiError(400, 'Payment verification failed with provider');
    }

    const amountMatches = Number(tx.amount).toFixed(2) === verification.amount.toFixed(2);
    const currencyMatches = tx.currency === verification.currency;
    const userMatches = !verification.customerEmail || !tx.user?.email || verification.customerEmail.toLowerCase().trim() === tx.user.email.toLowerCase().trim();

    if ((!amountMatches || !currencyMatches || !userMatches) && !overrideMismatch) {
      await writeAudit({
        actorId: admin.sub,
        action: 'payment.admin_verify_mismatch',
        targetId: tx.id,
        metadata: { provider, reference, amountMatches, currencyMatches, userMatches },
      });
      throw new ApiError(
        400,
        'Transaction verification mismatch (amount, currency, or customer). Re-run with overrideMismatch to activate anyway.',
      );
    }

    const result = await handleVerifiedWebhook({
      providerReference: reference,
      status: 'success',
      amountPaid: verification.amount,
      currencyPaid: verification.currency,
      customerEmail: verification.customerEmail,
      rawPayload: { adminVerification: true, provider, verification: verification.raw },
      // Paystack returns the reusable token as `reusableAuthorization`,
      // Flutterwave as `reusableToken` — accept either.
      renewalToken: verification.reusableToken ?? verification.reusableAuthorization ?? null,
      providerTransactionId: verification.providerTransactionId ?? null,
      overrideMismatch,
    });

    await writeAudit({
      actorId: admin.sub,
      action: overrideMismatch ? 'payment.admin_verify_override_success' : 'payment.admin_verify_success',
      targetId: (result as any)?.id ?? tx.id,
      metadata: {
        provider,
        reference,
        amount: verification.amount,
        currency: verification.currency,
        userId: tx.userId,
        overrideMismatch,
        amountMatches,
        currencyMatches,
        userMatches,
        previousStatus: tx.status,
      },
    });

    return NextResponse.json({ status: 'success', message: 'Payment verified and subscription activated', transactionId: (result as any)?.id ?? tx.id });
  } catch (err) {
    return errorResponse(err);
  }
}
